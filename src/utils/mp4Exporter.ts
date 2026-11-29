import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { ACTIVE_STORY, ERAS } from '../story/activeStory';
import { LOCKED_PRESET } from '../story/lockedPreset';
import { ChimeType, MascotPose, MascotSpeaker, Point } from '../story/types';
import { easeCinematicRiver } from './bezierMorph';
import {
  EraMorphPrecomputed,
  MascotRenderPos,
  RenderFrameState,
  SparkleParticle,
  computeMapTransform,
  cubicBezierEase,
  precomputeEraMorph,
  releaseMp4RendererCaches,
  renderMp4Frame,
} from './mp4Renderer';
import {
  SentenceTiming,
  analyzeAudioBufferSentenceTimings,
  computeFallbackSentenceTimings,
  fetchAiNarrationAudio,
} from './sound';

export type Mp4ExportResolution = '720p' | '1080p';
export type Mp4ExportLayout = 'landscape' | 'tiktok';

export interface Mp4ExportProgress {
  phase: 'audio' | 'render' | 'encode';
  progress: number; // 0..1
  message: string;
}

export interface Mp4ExportResult {
  blob: Blob;
  url: string;
  durationSec: number;
  width: number;
  height: number;
  layout: Mp4ExportLayout;
  filename: string;
  usedFallbackAudio: boolean;
}

interface EraTimelinePlan {
  eraIndex: number;
  fromIndex: number;
  startMs: number;
  endMs: number;
  focusDelayMs: number;
  narrationDelayMs: number;
  narrationDurationMs: number;
  morphDurationMs: number;
  hasBoundaryMorph: boolean;
  milestoneMs: number;
  chimeType: ChimeType;
  audioBuffer: AudioBuffer | null;
  hasAudio: boolean;
  sentenceTimings: SentenceTiming[];
  ampEnvelope: Float32Array; // sampled at 30 Hz
}

const MORPH_DURATION_MS = LOCKED_PRESET.timings.morphDurationMs;
const AUDIO_SAMPLE_RATE = 48000;
const AUDIO_CHANNELS = 2;
const DEFAULT_FPS = 30;

function computeAmplitudeEnvelope(buffer: AudioBuffer, fps: number): Float32Array {
  const durationSec = Math.max(0.1, buffer.duration);
  const totalFrames = Math.max(1, Math.ceil(durationSec * fps));
  const env = new Float32Array(totalFrames);
  const channel = buffer.getChannelData(0);
  const sampleRate = buffer.sampleRate;
  const windowSamples = Math.max(1, Math.floor(sampleRate / fps));

  let smoothed = 0;
  for (let f = 0; f < totalFrames; f++) {
    const start = f * windowSamples;
    const end = Math.min(channel.length, start + windowSamples);
    let sumSq = 0;
    const count = Math.max(1, end - start);
    for (let i = start; i < end; i++) {
      const s = channel[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / count);
    const gated = Math.max(0, rms - 0.012);
    const instantAmp = Math.min(1, Math.pow(gated * 7.2, 0.78));
    smoothed =
      instantAmp > smoothed
        ? smoothed * 0.32 + instantAmp * 0.68
        : smoothed * 0.7 + instantAmp * 0.3;
    env[f] = smoothed;
  }
  return env;
}

function scheduleOfflineChime(
  ctx: OfflineAudioContext,
  type: 'start' | 'split' | 'transfer' | 'finale',
  whenSec: number,
): void {
  const notesMap: Record<typeof type, number[]> = {
    start: [523.25, 659.25, 783.99],
    split: [587.33, 739.99, 880],
    transfer: [440, 392, 349.23],
    finale: [523.25, 659.25, 783.99, 1046.5],
  };

  notesMap[type].forEach((freq, idx) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type === 'transfer' ? 'triangle' : 'sine';
    const startTime = whenSec + idx * 0.085;
    const duration = 0.36;
    osc.frequency.setValueAtTime(freq, startTime);
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.exponentialRampToValueAtTime(0.065, startTime + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  });
}

function audioBufferToWavArrayBuffer(buffer: AudioBuffer): ArrayBuffer {
  // Export mono 48kHz PCM WAV (~50% smaller, safely under 32 MB proxy limits; FFmpeg upmixes to stereo AAC)
  const numChannels = 1;
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataByteLength = length * blockAlign;
  const wavBuffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(wavBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);

  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;

  let offset = 44;
  for (let i = 0; i < length; i++) {
    const raw = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
    const sample = Math.max(-1, Math.min(1, raw));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += 2;
  }

  return wavBuffer;
}

interface MascotSimPos {
  x: number;
  y: number;
  angle: number;
  lookX: number;
  lookY: number;
  scale: number;
}

function dampAngle(current: number, target: number, alpha: number): number {
  let diff = ((target - current + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return current + diff * alpha;
}

function computeEraFrameState(
  plan: EraTimelinePlan,
  eraLocalMs: number,
  globalTimeSec: number,
  width: number,
  height: number,
  particles: SparkleParticle[],
  prevState: {
    targetPt: Point;
    mascotPos: MascotSimPos;
    masLumPos: MascotSimPos;
  },
  dtSec: number,
): RenderFrameState {
  const era = ERAS[plan.eraIndex];
  const prevEra = ERAS[plan.fromIndex];

  // Smooth camera pan/zoom using LOCKED_PRESET timing & easing
  const camT = Math.min(1, Math.max(0, eraLocalMs / LOCKED_PRESET.timings.cameraPanDurationMs));
  const camEase = cubicBezierEase(camT, ...LOCKED_PRESET.easings.cameraControlPoints);
  const cameraFocus = {
    cx: prevEra.focus.cx + (era.focus.cx - prevEra.focus.cx) * camEase,
    cy: prevEra.focus.cy + (era.focus.cy - prevEra.focus.cy) * camEase,
    zoom: prevEra.focus.zoom + (era.focus.zoom - prevEra.focus.zoom) * camEase,
  };

  // Boundary morph
  let morphEased = plan.hasBoundaryMorph ? 0 : 1;
  let isMorphingNow = false;
  if (plan.hasBoundaryMorph && eraLocalMs >= plan.focusDelayMs) {
    const morphRaw = Math.min(1, (eraLocalMs - plan.focusDelayMs) / plan.morphDurationMs);
    morphEased = easeCinematicRiver(morphRaw);
    isMorphingNow = morphRaw < 1;
  }

  const showCallouts = eraLocalMs >= plan.milestoneMs;
  const calloutElapsedMs = showCallouts ? eraLocalMs - plan.milestoneMs : 0;

  // Narration progress & voice amplitude
  let narrationProgress = 0;
  let narrationAmplitude = 0;
  let isTalking = false;

  if (eraLocalMs >= plan.narrationDelayMs) {
    const narrElapsedMs = eraLocalMs - plan.narrationDelayMs;
    if (narrElapsedMs < plan.narrationDurationMs) {
      narrationProgress = Math.min(1, narrElapsedMs / plan.narrationDurationMs);
      isTalking = true;
      if (plan.hasAudio) {
        const envIdx = Math.min(
          plan.ampEnvelope.length - 1,
          Math.max(0, Math.floor((narrElapsedMs / 1000) * DEFAULT_FPS)),
        );
        narrationAmplitude = plan.ampEnvelope[envIdx] ?? 0;
      } else {
        const activeSeg = plan.sentenceTimings.find(
          (s) => narrationProgress >= s.startRatio && narrationProgress <= s.endRatio,
        );
        const nearBoundary =
          activeSeg &&
          (narrationProgress - activeSeg.startRatio < 0.015 ||
            activeSeg.endRatio - narrationProgress < 0.015);
        narrationAmplitude = nearBoundary
          ? 0.04
          : Math.min(
              0.85,
              0.28 +
                0.34 * Math.abs(Math.sin(narrElapsedMs * 0.013)) +
                0.14 * Math.sin(narrElapsedMs * 0.031),
            );
      }
    } else {
      narrationProgress = 1;
      isTalking = false;
      narrationAmplitude = 0;
    }
  }

  // Active sentence & word limit
  const timings = plan.sentenceTimings;
  let activeSentenceIndex = timings.findIndex(
    (s, i) =>
      narrationProgress >= s.startRatio &&
      (narrationProgress < s.endRatio || i === timings.length - 1),
  );
  if (activeSentenceIndex === -1) {
    activeSentenceIndex = narrationProgress >= 1 ? Math.max(0, timings.length - 1) : 0;
  }
  const activeSentence = timings[activeSentenceIndex] ?? {
    text: era.narration,
    words: era.narration.split(/\s+/).filter(Boolean),
    startRatio: 0,
    endRatio: 1,
  };
  const span = Math.max(0.001, activeSentence.endRatio - activeSentence.startRatio);
  const localProgress =
    narrationProgress <= 0
      ? 0
      : narrationProgress >= 1
        ? 1
        : Math.min(1, Math.max(0, (narrationProgress - activeSentence.startRatio) / span));
  const activeWordLimit =
    localProgress <= 0
      ? 0
      : localProgress >= 1
        ? activeSentence.words.length
        : Math.max(1, Math.ceil(localProgress * activeSentence.words.length));

  // Target point smoothing
  const targets = era.sentenceTargets;
  const entry = targets[Math.min(activeSentenceIndex, Math.max(0, targets.length - 1))];
  const desiredTarget: Point = entry
    ? entry.midPoint && localProgress >= 0.48
      ? entry.midPoint
      : entry.point
    : [era.focus.cx, era.focus.cy];

  const targetAlpha = 1 - Math.exp(-dtSec / 0.32);
  const activeTargetPoint: Point = [
    prevState.targetPt[0] + (desiredTarget[0] - prevState.targetPt[0]) * targetAlpha,
    prevState.targetPt[1] + (desiredTarget[1] - prevState.targetPt[1]) * targetAlpha,
  ];
  prevState.targetPt = activeTargetPoint;

  const hasDialogue = Boolean(era.dialogue && era.dialogue.length > 0);
  const activeSpeaker: MascotSpeaker =
    activeSentence.speaker ?? era.dialogue?.[activeSentenceIndex]?.speaker ?? 'joni';
  const activeTurnPose =
    activeSentence.pose ?? era.dialogue?.[activeSentenceIndex]?.pose;

  // Detect opening shock shout & final closing sungkem moments
  const isOpeningShout =
    plan.eraIndex === 0 &&
    (activeTurnPose === 'shout' || (!hasDialogue && activeSentenceIndex === 0));
  const lastSentenceIdx = Math.max(0, timings.length - 1);
  const isClosingSungkem =
    plan.eraIndex === ERAS.length - 1 &&
    (activeTurnPose === 'sungkem' ||
      (activeSentenceIndex >= lastSentenceIdx && eraLocalMs >= plan.narrationDelayMs));
  const closingStartRatio = timings[lastSentenceIdx]?.startRatio ?? 0;
  const closingStartMs = plan.narrationDelayMs + closingStartRatio * plan.narrationDurationMs;
  const closingElapsedMs = isClosingSungkem ? Math.max(0, eraLocalMs - closingStartMs) : 0;

  // Compute desired Joni & Mas Lum mascot screen placements matching App.tsx
  const { tx, ty, scale } = computeMapTransform(width, height, cameraFocus);
  const isPortrait = height > width;
  const uiScale = isPortrait ? width / 720 : width / 1280;
  const targetScreenX = activeTargetPoint[0] * scale + tx;
  const targetScreenY = activeTargetPoint[1] * scale + ty;

  const minY = (isPortrait ? 186 : 138) * uiScale;
  const maxY = Math.max(minY + 40, height - (isPortrait ? 372 : 214) * uiScale);
  const maxRight = width - 58 * uiScale;
  const duoSpread = (isPortrait ? 48 : 62) * uiScale;

  let desiredJoni: { x: number; y: number; showArm: boolean; lookX: number; lookY: number; scale: number };
  let desiredMasLum: { x: number; y: number; showArm: boolean; lookX: number; lookY: number; scale: number };

  if (isOpeningShout) {
    const centerX = width * 0.5;
    const centerY = Math.max(154 * uiScale, height - (isPortrait ? 418 : 298) * uiScale);
    if (hasDialogue) {
      desiredMasLum = {
        x: centerX - duoSpread,
        y: centerY,
        showArm: false,
        lookX: activeSpeaker === 'maslum' ? 0 : 0.72,
        lookY: -0.15,
        scale: activeSpeaker === 'maslum' ? 1.06 : 0.92,
      };
      desiredJoni = {
        x: centerX + duoSpread,
        y: centerY,
        showArm: false,
        lookX: activeSpeaker === 'joni' ? 0 : -0.72,
        lookY: -0.15,
        scale: activeSpeaker === 'joni' ? 1.06 : 0.92,
      };
    } else {
      desiredJoni = {
        x: centerX,
        y: centerY,
        showArm: false,
        lookX: 0,
        lookY: -0.15,
        scale: 1,
      };
      desiredMasLum = { ...desiredJoni };
    }
  } else if (isClosingSungkem) {
    const centerX = width * 0.5;
    const centerY = Math.max(152 * uiScale, height - (isPortrait ? 408 : 288) * uiScale);
    if (hasDialogue) {
      desiredMasLum = {
        x: centerX - duoSpread,
        y: centerY,
        showArm: false,
        lookX: 0,
        lookY: 0.28,
        scale: 1,
      };
      desiredJoni = {
        x: centerX + duoSpread,
        y: centerY,
        showArm: false,
        lookX: 0,
        lookY: 0.28,
        scale: 1,
      };
    } else {
      desiredJoni = {
        x: centerX,
        y: centerY,
        showArm: false,
        lookX: 0,
        lookY: 0.28,
        scale: 1,
      };
      desiredMasLum = { ...desiredJoni };
    }
  } else {
    const placeLeft = targetScreenX > width * 0.46;
    const placeAbove = targetScreenY > height * 0.44;
    const offsetX = (placeLeft ? -96 : 96) * uiScale;
    const offsetY = (placeAbove ? -76 : 72) * uiScale;
    const primaryX = Math.max(58 * uiScale, Math.min(maxRight, targetScreenX + offsetX));
    const primaryY = Math.max(minY, Math.min(maxY, targetScreenY + offsetY));

    const companionDir = primaryX > targetScreenX ? 1 : -1;
    let companionX = primaryX + companionDir * 74 * uiScale;
    if (companionX < 48 * uiScale || companionX > width - 48 * uiScale) {
      companionX = primaryX - companionDir * 74 * uiScale;
    }
    companionX = Math.max(48 * uiScale, Math.min(width - 48 * uiScale, companionX));
    const companionY = Math.max(
      minY,
      Math.min(maxY, primaryY + (placeAbove ? 14 : -14) * uiScale),
    );

    const primaryEntry = {
      x: primaryX,
      y: primaryY,
      showArm: true,
      lookX: 0,
      lookY: 0,
      scale: 1,
    };
    const companionEntry = {
      x: companionX,
      y: companionY,
      showArm: false,
      lookX: 0,
      lookY: 0,
      scale: 0.84,
    };

    if (hasDialogue && activeSpeaker === 'maslum') {
      desiredMasLum = primaryEntry;
      desiredJoni = companionEntry;
    } else {
      desiredJoni = primaryEntry;
      desiredMasLum = companionEntry;
    }
  }

  const mascotAlpha = 1 - Math.exp(-dtSec / 0.34);

  const stepMascot = (
    prev: MascotSimPos,
    desired: typeof desiredJoni,
    isCentered: boolean,
  ): { sim: MascotSimPos; render: MascotRenderPos } => {
    const mx = prev.x + (desired.x - prev.x) * mascotAlpha;
    const my = prev.y + (desired.y - prev.y) * mascotAlpha;
    const mScale = prev.scale + (desired.scale - prev.scale) * mascotAlpha;
    const dx = targetScreenX - mx;
    const dy = targetScreenY - my;
    const targetAngle = (Math.atan2(dy, dx) * 180) / Math.PI;
    const angle = dampAngle(prev.angle, targetAngle, mascotAlpha);
    const dist = Math.hypot(dx, dy);
    const intensity = Math.min(1, dist / (120 * uiScale));
    const targetLookX = isCentered ? desired.lookX : dist > 1 ? (dx / dist) * intensity : 0;
    const targetLookY = isCentered ? desired.lookY : dist > 1 ? (dy / dist) * intensity : 0;
    const lookX = prev.lookX + (targetLookX - prev.lookX) * mascotAlpha;
    const lookY = prev.lookY + (targetLookY - prev.lookY) * mascotAlpha;
    return {
      sim: { x: mx, y: my, angle, lookX, lookY, scale: mScale },
      render: { x: mx, y: my, angle: desired.showArm ? angle : null, lookX, lookY, scale: mScale },
    };
  };

  const isCenteredPose = isOpeningShout || isClosingSungkem;
  const joniStepped = stepMascot(prevState.mascotPos, desiredJoni, isCenteredPose);
  const masLumStepped = stepMascot(prevState.masLumPos, desiredMasLum, isCenteredPose);
  prevState.mascotPos = joniStepped.sim;
  prevState.masLumPos = masLumStepped.sim;

  const joniPose: MascotPose = isClosingSungkem ? 'sungkem' : isOpeningShout ? 'shout' : 'point';
  const masLumPose: MascotPose = isClosingSungkem
    ? 'sungkem'
    : isOpeningShout && activeSpeaker === 'maslum'
      ? 'shout'
      : 'point';

  return {
    globalTimeSec,
    eraIndex: plan.eraIndex,
    prevEraIndex: plan.fromIndex,
    eraLocalMs,
    morphEased,
    isMorphingNow,
    hasBoundaryMorph: plan.hasBoundaryMorph,
    showCallouts,
    calloutElapsedMs,
    narrationProgress,
    narrationAmplitude,
    isTalking,
    sentenceTimings: timings,
    activeSentenceIndex,
    activeSentence,
    localProgress,
    activeWordLimit,
    cameraFocus,
    activeTargetPoint,
    mascotPos: joniStepped.render,
    masLumPos: hasDialogue ? masLumStepped.render : undefined,
    hasDialogue,
    activeSpeaker,
    joniPose,
    masLumPose,
    isOpeningShout,
    isClosingSungkem,
    closingElapsedMs,
    particles,
  };
}

async function checkWebCodecsMp4Support(
  width: number,
  height: number,
  fps: number,
): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') {
    return null;
  }

  const isFullHd = Math.max(width, height) >= 1920;
  const bitrate = isFullHd ? 6_000_000 : 3_500_000;
  // Prefer Constrained Baseline (0x42) first so hardware/software encoders NEVER emit B-frames (mp4-muxer assumes DTS == PTS)
  const videoCodecs = isFullHd
    ? ['avc1.42002a', 'avc1.420028', 'avc1.4d002a', 'avc1.64002a']
    : ['avc1.42001f', 'avc1.420028', 'avc1.42E01E', 'avc1.4d002a'];

  let supportedVideoConfig: VideoEncoderConfig | null = null;
  for (const codec of videoCodecs) {
    const candidates: VideoEncoderConfig[] = [
      {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        latencyMode: 'realtime',
        avc: { format: 'avc' },
      },
      {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        latencyMode: 'realtime',
      },
      {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
      },
    ];
    for (const cfg of candidates) {
      try {
        const check = await VideoEncoder.isConfigSupported(cfg);
        if (check.supported) {
          supportedVideoConfig = cfg;
          break;
        }
      } catch {
        // Try next candidate
      }
    }
    if (supportedVideoConfig) break;
  }
  if (!supportedVideoConfig) return null;

  try {
    const audioCheck = await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate: AUDIO_SAMPLE_RATE,
      numberOfChannels: AUDIO_CHANNELS,
      bitrate: 128_000,
    });
    if (!audioCheck.supported) return null;
  } catch {
    return null;
  }

  return supportedVideoConfig;
}

async function encodeViaWebCodecs(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  fps: number,
  videoConfig: VideoEncoderConfig,
  mixedAudio: AudioBuffer,
  totalFrames: number,
  drawFrameAt: (frameIdx: number) => void,
  onProgress: (p: Mp4ExportProgress) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: 'avc', width, height, frameRate: fps },
    audio: { codec: 'aac', numberOfChannels: AUDIO_CHANNELS, sampleRate: AUDIO_SAMPLE_RATE },
    fastStart: 'in-memory',
  });

  let encodeError: Error | null = null;

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => {
      try {
        muxer.addVideoChunk(chunk, meta);
      } catch (err) {
        encodeError = err instanceof Error ? err : new Error(String(err));
      }
    },
    error: (err) => {
      encodeError = err instanceof Error ? err : new Error(String(err));
    },
  });

  const audioEncoder = new AudioEncoder({
    output: (chunk, meta) => {
      try {
        muxer.addAudioChunk(chunk, meta);
      } catch (err) {
        encodeError = err instanceof Error ? err : new Error(String(err));
      }
    },
    error: (err) => {
      encodeError = err instanceof Error ? err : new Error(String(err));
    },
  });

  try {
    videoEncoder.configure(videoConfig);

    audioEncoder.configure({
      codec: 'mp4a.40.2',
      sampleRate: AUDIO_SAMPLE_RATE,
      numberOfChannels: AUDIO_CHANNELS,
      bitrate: 128_000,
    });

    // Encode stereo AudioBuffer in 1024-frame planar chunks with buffer reuse & queue backpressure
    const left = mixedAudio.getChannelData(0);
    const right = mixedAudio.numberOfChannels > 1 ? mixedAudio.getChannelData(1) : left;
    const chunkFrames = 1024;
    const reusablePlanar = new Float32Array(chunkFrames * AUDIO_CHANNELS);
    for (let offset = 0; offset < mixedAudio.length; offset += chunkFrames) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (encodeError) throw encodeError;
      if (audioEncoder.state === 'closed') {
        throw new Error('AudioEncoder tertutup saat pengodean audio.');
      }

      const count = Math.min(chunkFrames, mixedAudio.length - offset);
      const planar =
        count === chunkFrames ? reusablePlanar : new Float32Array(count * AUDIO_CHANNELS);
      planar.set(left.subarray(offset, offset + count), 0);
      planar.set(right.subarray(offset, offset + count), count);

      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: AUDIO_SAMPLE_RATE,
        numberOfFrames: count,
        numberOfChannels: AUDIO_CHANNELS,
        timestamp: Math.round((offset / AUDIO_SAMPLE_RATE) * 1_000_000),
        data: planar,
      });
      audioEncoder.encode(audioData);
      audioData.close();

      while (audioEncoder.encodeQueueSize > 32) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (encodeError) throw encodeError;
        if (audioEncoder.state !== 'configured') break;
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    for (let f = 0; f < totalFrames; f++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (encodeError) throw encodeError;
      if (videoEncoder.state === 'closed') {
        throw new Error('VideoEncoder tertutup saat pengodean frame.');
      }

      drawFrameAt(f);

      const timestamp = Math.round((f * 1_000_000) / fps);
      const nextTimestamp = Math.round(((f + 1) * 1_000_000) / fps);
      const frame = new VideoFrame(canvas, {
        timestamp,
        duration: Math.max(1, nextTimestamp - timestamp),
      });
      videoEncoder.encode(frame, { keyFrame: f % (fps * 2) === 0 });
      frame.close();

      while (videoEncoder.encodeQueueSize > 12) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (encodeError) throw encodeError;
        if (videoEncoder.state !== 'configured') break;
        await new Promise((r) => setTimeout(r, 0));
      }

      if (f % 20 === 0 || f === totalFrames - 1) {
        onProgress({
          phase: 'render',
          progress: (f + 1) / totalFrames,
          message: `Merender & mengodekan frame ${f + 1} / ${totalFrames}...`,
        });
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    onProgress({ phase: 'encode', progress: 0.96, message: 'Menyelesaikan file MP4...' });
    await Promise.all([videoEncoder.flush(), audioEncoder.flush()]);
    if (encodeError) throw encodeError;

    muxer.finalize();
    const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
    if (blob.size < 4096) {
      throw new Error('Hasil berkas MP4 WebCodecs kosong atau rusak.');
    }
    return blob;
  } finally {
    try {
      if (videoEncoder.state !== 'closed') videoEncoder.close();
    } catch {
      // Ignore cleanup error
    }
    try {
      if (audioEncoder.state !== 'closed') audioEncoder.close();
    } catch {
      // Ignore cleanup error
    }
  }
}

function canvasToJpegBytes(canvas: HTMLCanvasElement, quality = 0.92): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          reject(new Error('Gagal mengonversi frame canvas ke JPEG.'));
          return;
        }
        const buf = await blob.arrayBuffer();
        resolve(new Uint8Array(buf));
      },
      'image/jpeg',
      quality,
    );
  });
}

function packFrameBatch(frames: Uint8Array[]): ArrayBuffer {
  let totalBytes = 4;
  for (const f of frames) {
    totalBytes += 4 + f.byteLength;
  }
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  view.setUint32(0, frames.length, true);
  let offset = 4;
  for (const f of frames) {
    view.setUint32(offset, f.byteLength, true);
    offset += 4;
    out.set(f, offset);
    offset += f.byteLength;
  }
  return out.buffer;
}

async function encodeViaServerFfmpeg(
  canvas: HTMLCanvasElement,
  fps: number,
  filename: string,
  mixedAudio: AudioBuffer,
  totalFrames: number,
  drawFrameAt: (frameIdx: number) => void,
  onProgress: (p: Mp4ExportProgress) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const startRes = await fetch('/api/mp4/start', { method: 'POST', signal });
  if (!startRes.ok) {
    throw new Error('Gagal memulai sesi konversi MP4 pada server.');
  }
  const { jobId } = (await startRes.json()) as { jobId: string };

  try {
    // Upload mixed stereo WAV audio
    const wavBuf = audioBufferToWavArrayBuffer(mixedAudio);
    const audioRes = await fetch(`/api/mp4/audio/${jobId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/wav' },
      body: wavBuf,
      signal,
    });
    if (!audioRes.ok) {
      throw new Error('Gagal mengunggah audio ke server FFmpeg.');
    }

    // Render and upload frames in pipelined batches of 25 (~3-5 MB per batch, safe under proxy limits)
    const batchSize = 25;
    let batch: Uint8Array[] = [];
    let batchStartIdx = 0;
    let pendingUpload: Promise<void> | null = null;
    let uploadError: Error | null = null;

    const uploadBatch = async (framesBatch: Uint8Array[], startIdx: number) => {
      const payload = packFrameBatch(framesBatch);
      const res = await fetch(`/api/mp4/frames/${jobId}?startIndex=${startIdx}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: payload,
        signal,
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `Gagal mengirim batch frame ke server FFmpeg (HTTP ${res.status}).`);
      }
    };

    for (let f = 0; f < totalFrames; f++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (uploadError) throw uploadError;
      drawFrameAt(f);
      const jpeg = await canvasToJpegBytes(canvas, 0.82);
      batch.push(jpeg);

      if (batch.length === batchSize || f === totalFrames - 1) {
        if (pendingUpload) {
          await pendingUpload;
          if (uploadError) throw uploadError;
        }
        const batchToSend = batch;
        const startIdxToSend = batchStartIdx;
        pendingUpload = uploadBatch(batchToSend, startIdxToSend).catch((err) => {
          uploadError = err instanceof Error ? err : new Error(String(err));
        });
        batchStartIdx = f + 1;
        batch = [];

        onProgress({
          phase: 'render',
          progress: (f + 1) / totalFrames,
          message: `Merender frame ${f + 1} / ${totalFrames}...`,
        });
      }
    }

    if (pendingUpload) {
      await pendingUpload;
      if (uploadError) throw uploadError;
    }

    onProgress({
      phase: 'encode',
      progress: 0.9,
      message: 'Menyusun video H.264 MP4 dengan FFmpeg...',
    });

    const encodeRes = await fetch(
      `/api/mp4/encode/${jobId}?fps=${fps}&filename=${encodeURIComponent(filename)}`,
      {
        method: 'POST',
        signal,
      },
    );
    if (!encodeRes.ok) {
      const errData = (await encodeRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || 'Gagal menyusun video MP4.');
    }

    return await encodeRes.blob();
  } catch (err) {
    fetch(`/api/mp4/${jobId}`, { method: 'DELETE' }).catch(() => {});
    throw err;
  }
}

export async function exportStoryToMp4(options: {
  layout?: Mp4ExportLayout;
  resolution?: Mp4ExportResolution;
  fps?: number;
  onProgress: (p: Mp4ExportProgress) => void;
  signal?: AbortSignal;
}): Promise<Mp4ExportResult> {
  const layout: Mp4ExportLayout = options.layout ?? 'landscape';
  const resolution = options.resolution ?? '720p';
  const fps = options.fps ?? DEFAULT_FPS;
  const isFullHd = resolution === '1080p';
  const width = layout === 'tiktok' ? (isFullHd ? 1080 : 720) : isFullHd ? 1920 : 1280;
  const height = layout === 'tiktok' ? (isFullHd ? 1920 : 1280) : isFullHd ? 1080 : 720;
  const filename =
    layout === 'tiktok'
      ? `${ACTIVE_STORY.exportFilename.replace(/\.mp4$/i, '')}-tiktok.mp4`
      : ACTIVE_STORY.exportFilename;

  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready;
  }

  options.onProgress({
    phase: 'audio',
    progress: 0.05,
    message: `Memuat suara dialog AI ${LOCKED_PRESET.voice.mascotName} & ${LOCKED_PRESET.companionVoice.mascotName} untuk semua era...`,
  });

  // 1. Decode AudioBuffers for all eras
  const decodeCtx = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE });
  let usedFallbackAudio = false;
  const eraPlans: EraTimelinePlan[] = [];
  let cursorMs = 0;

  try {
    const rawResults = new Array<{
      audioBuffer: AudioBuffer | null;
      sentenceTimings: SentenceTiming[];
      ampEnvelope: Float32Array;
    }>(ERAS.length);

    let nextIdx = 0;
    let completedAudio = 0;
    const workerCount = Math.min(3, ERAS.length);

    const runAudioWorker = async () => {
      while (nextIdx < ERAS.length) {
        if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const idx = nextIdx++;
        const era = ERAS[idx];
        let audioBuffer: AudioBuffer | null = null;
        let sentenceTimings = computeFallbackSentenceTimings(era.narration, era.dialogue);

        try {
          const payload = await fetchAiNarrationAudio(
            era.narration,
            era.voiceStyleOverride,
            era.dialogue,
          );
          audioBuffer = await decodeCtx.decodeAudioData(payload.bytes.slice().buffer);
          sentenceTimings = analyzeAudioBufferSentenceTimings(
            era.narration,
            audioBuffer,
            era.dialogue,
          );
        } catch {
          usedFallbackAudio = true;
        }

        const ampEnvelope = audioBuffer
          ? computeAmplitudeEnvelope(audioBuffer, fps)
          : new Float32Array(0);

        rawResults[idx] = { audioBuffer, sentenceTimings, ampEnvelope };
        completedAudio += 1;
        options.onProgress({
          phase: 'audio',
          progress: 0.1 + 0.7 * (completedAudio / ERAS.length),
          message: `Menyiapkan audio era ${completedAudio} / ${ERAS.length} (${era.shortTab})...`,
        });
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runAudioWorker()));

    for (let i = 0; i < ERAS.length; i++) {
      const era = ERAS[i];
      const { audioBuffer, sentenceTimings, ampEnvelope } = rawResults[i];
      const fromIndex = i === 0 ? 0 : i - 1;
      const hasBoundaryMorph = fromIndex !== i;
      const focusDelayMs = LOCKED_PRESET.timings.focusDelayMs;
      const narrationDelayMs = hasBoundaryMorph
        ? LOCKED_PRESET.timings.narrationDelayMorphMs
        : LOCKED_PRESET.timings.narrationDelayStaticMs;

      const narrationDurationMs = audioBuffer
        ? Math.ceil(audioBuffer.duration * 1000)
        : Math.max(
            LOCKED_PRESET.timings.fallbackMinDurationMs,
            era.narration.trim().length * LOCKED_PRESET.timings.fallbackCharsPerMs,
          );

      const morphEndMs = hasBoundaryMorph ? focusDelayMs + MORPH_DURATION_MS : focusDelayMs;
      const milestoneMs = hasBoundaryMorph
        ? focusDelayMs + Math.round(MORPH_DURATION_MS * 0.63)
        : focusDelayMs;
      const tailHoldMs =
        i === ERAS.length - 1
          ? LOCKED_PRESET.timings.finalEraTailHoldMs
          : LOCKED_PRESET.timings.normalEraTailHoldMs;
      const eraTotalMs = Math.max(narrationDelayMs + narrationDurationMs, morphEndMs) + tailHoldMs;

      eraPlans.push({
        eraIndex: i,
        fromIndex,
        startMs: cursorMs,
        endMs: cursorMs + eraTotalMs,
        focusDelayMs,
        narrationDelayMs,
        narrationDurationMs,
        morphDurationMs: MORPH_DURATION_MS,
        hasBoundaryMorph,
        milestoneMs,
        chimeType: era.chimeType,
        audioBuffer,
        hasAudio: Boolean(audioBuffer),
        sentenceTimings,
        ampEnvelope,
      });

      cursorMs += eraTotalMs;
    }
  } finally {
    decodeCtx.close().catch(() => {});
  }

  const totalDurationSec = cursorMs / 1000;
  const totalFrames = Math.max(1, Math.ceil(totalDurationSec * fps));

  // 2. Mix chimes + AI narration into a single stereo OfflineAudioContext buffer
  options.onProgress({
    phase: 'audio',
    progress: 0.9,
    message: 'Menggabungkan trek audio narasi & efek suara...',
  });

  const offlineCtx = new OfflineAudioContext(
    AUDIO_CHANNELS,
    Math.ceil(totalDurationSec * AUDIO_SAMPLE_RATE),
    AUDIO_SAMPLE_RATE,
  );

  for (const plan of eraPlans) {
    scheduleOfflineChime(offlineCtx, plan.chimeType, (plan.startMs + plan.focusDelayMs) / 1000);
    if (plan.audioBuffer) {
      const src = offlineCtx.createBufferSource();
      src.buffer = plan.audioBuffer;
      src.connect(offlineCtx.destination);
      src.start((plan.startMs + plan.narrationDelayMs) / 1000);
    }
  }

  const mixedAudio = await offlineCtx.startRendering();
  // Release per-era decoded AudioBuffers now that amplitude envelopes & mixedAudio are built
  for (const plan of eraPlans) {
    plan.audioBuffer = null;
  }

  // 3. Prepare offscreen rendering canvas & deterministic simulation state
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser tidak mendukung Canvas 2D untuk merender video.');
  }

  const precomputedEras: EraMorphPrecomputed[] = eraPlans.map((p) =>
    precomputeEraMorph(p.eraIndex, p.fromIndex),
  );

  const particles: SparkleParticle[] = [];
  const firedBursts = new Set<number>();
  const initialTarget: Point = ERAS[0].sentenceTargets[0]?.point ?? [ERAS[0].focus.cx, ERAS[0].focus.cy];
  const isPortrait = height > width;
  const uiScale = isPortrait ? width / 720 : width / 1280;
  const duoSpread = (isPortrait ? 48 : 62) * uiScale;
  const era0HasDialogue = Boolean(ERAS[0].dialogue && ERAS[0].dialogue.length > 0);
  const initialMascotY = Math.max(154 * uiScale, height - (isPortrait ? 418 : 298) * uiScale);
  const simState = {
    targetPt: [...initialTarget] as Point,
    mascotPos: {
      x: era0HasDialogue ? width * 0.5 + duoSpread : width * 0.5,
      y: initialMascotY,
      angle: 0,
      lookX: era0HasDialogue ? -0.72 : 0,
      lookY: -0.15,
      scale: era0HasDialogue ? 0.92 : 1,
    },
    masLumPos: {
      x: width * 0.5 - duoSpread,
      y: initialMascotY,
      angle: 0,
      lookX: 0,
      lookY: -0.15,
      scale: 1.06,
    },
  };

  // Deterministic pseudo-random generator for identical crisp sparkles
  let rngState = 133742;
  const rand = () => {
    rngState = (rngState * 1664525 + 1013904223) >>> 0;
    return rngState / 4294967296;
  };

  const dtSec = 1 / fps;
  const dtFrameScale = 60 / fps;

  const drawFrameAt = (frameIdx: number) => {
    const timeMs = (frameIdx / fps) * 1000;
    const globalTimeSec = frameIdx / fps;
    let plan = eraPlans[eraPlans.length - 1];
    for (const p of eraPlans) {
      if (timeMs < p.endMs) {
        plan = p;
        break;
      }
    }
    const eraLocalMs = Math.max(0, timeMs - plan.startMs);

    // Step existing sparkle particles
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx * dtFrameScale;
      p.y += p.vy * dtFrameScale;
      p.vy += 0.08 * dtFrameScale;
      p.vx *= Math.pow(0.985, dtFrameScale);
      p.alpha -= p.decay * dtFrameScale;
      if (p.alpha <= 0) particles.splice(i, 1);
    }

    const frameState = computeEraFrameState(
      plan,
      eraLocalMs,
      globalTimeSec,
      width,
      height,
      particles,
      simState,
      dtSec,
    );

    // Trigger burst particles once when era milestone arrives
    if (frameState.showCallouts && !firedBursts.has(plan.eraIndex)) {
      firedBursts.add(plan.eraIndex);
      const era = ERAS[plan.eraIndex];
      if (era.burstPts.length > 0) {
        const { tx, ty, scale } = computeMapTransform(width, height, frameState.cameraFocus);
        const palette =
          era.burstPalette ??
          (era.chimeType === 'transfer'
            ? LOCKED_PRESET.burstPalettes.transfer
            : LOCKED_PRESET.burstPalettes.default);

        for (const [bx, by] of era.burstPts) {
          const sx = bx * scale + tx;
          const sy = by * scale + ty;
          for (let i = 0; i < 24; i++) {
            const angle = (Math.PI * 2 * i) / 24 + (rand() - 0.5) * 0.3;
            const speed = (1.6 + rand() * 4.2) * uiScale;
            particles.push({
              x: sx,
              y: sy,
              vx: Math.cos(angle) * speed,
              vy: Math.sin(angle) * speed - 0.8 * uiScale,
              radius: (2 + rand() * 3) * uiScale,
              color: palette[Math.floor(rand() * palette.length)],
              alpha: 1,
              decay: 0.016 + rand() * 0.015,
            });
          }
        }
      }
    }

    renderMp4Frame(ctx, width, height, frameState, precomputedEras);
  };

  // 4. Try fast client-side WebCodecs H.264/AAC first; fall back seamlessly to server FFmpeg
  let blob: Blob;
  try {
    const webCodecsCodec = await checkWebCodecsMp4Support(width, height, fps);

    if (webCodecsCodec) {
      try {
        blob = await encodeViaWebCodecs(
          canvas,
          width,
          height,
          fps,
          webCodecsCodec,
          mixedAudio,
          totalFrames,
          drawFrameAt,
          options.onProgress,
          options.signal,
        );
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') throw err;
        // Reset particle/sim state before server fallback
        particles.length = 0;
        firedBursts.clear();
        rngState = 133742;
        simState.targetPt = [...initialTarget];
        simState.mascotPos = {
          x: era0HasDialogue ? width * 0.5 + duoSpread : width * 0.5,
          y: initialMascotY,
          angle: 0,
          lookX: era0HasDialogue ? -0.72 : 0,
          lookY: -0.15,
          scale: era0HasDialogue ? 0.92 : 1,
        };
        simState.masLumPos = {
          x: width * 0.5 - duoSpread,
          y: initialMascotY,
          angle: 0,
          lookX: 0,
          lookY: -0.15,
          scale: 1.06,
        };
        blob = await encodeViaServerFfmpeg(
          canvas,
          fps,
          filename,
          mixedAudio,
          totalFrames,
          drawFrameAt,
          options.onProgress,
          options.signal,
        );
      }
    } else {
      blob = await encodeViaServerFfmpeg(
        canvas,
        fps,
        filename,
        mixedAudio,
        totalFrames,
        drawFrameAt,
        options.onProgress,
        options.signal,
      );
    }
  } finally {
    releaseMp4RendererCaches();
  }

  options.onProgress({ phase: 'encode', progress: 1, message: 'Video MP4 siap diunduh!' });

  const url = URL.createObjectURL(blob);
  return {
    blob,
    url,
    durationSec: totalDurationSec,
    width,
    height,
    layout,
    filename,
    usedFallbackAudio,
  };
}
