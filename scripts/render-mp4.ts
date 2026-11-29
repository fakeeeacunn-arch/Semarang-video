import { GoogleGenAI } from '@google/genai';
import { createCanvas, Path2D as CanvasPath2D } from '@napi-rs/canvas';
import { spawn } from 'child_process';
import crypto from 'crypto';
import 'dotenv/config';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { ACTIVE_STORY, ERAS } from '../src/story/activeStory';
import { LOCKED_PRESET, getMascotVoiceProfile } from '../src/story/lockedPreset';
import { ChimeType, DialogueTurn, MascotPose, MascotSpeaker, Point } from '../src/story/types';
import { easeCinematicRiver } from '../src/utils/bezierMorph';
import { SentenceTiming, computeFallbackSentenceTimings, splitIntoSentences } from '../src/utils/sound';

// Polyfill browser Path2D before importing mp4Renderer so module-level Path2D geometry initializes cleanly
(globalThis as unknown as { Path2D: typeof CanvasPath2D }).Path2D = CanvasPath2D;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DISK_CACHE_DIR = path.join(ROOT_DIR, '.tts-cache');

const DEFAULT_VOICE = LOCKED_PRESET.voice.voiceName;
const DEFAULT_STYLE = LOCKED_PRESET.voice.style;
const AUDIO_SAMPLE_RATE = 48000;
const MORPH_DURATION_MS = LOCKED_PRESET.timings.morphDurationMs;

interface ParsedWav {
  sampleRate: number;
  channels: number;
  samples: Float32Array; // mono or interleaved normalized [-1, 1]
  durationSec: number;
}

interface EraPlan {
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
  wav: ParsedWav | null;
  sentenceTimings: SentenceTiming[];
  ampEnvelope: Float32Array;
}

function parseArgs(argv: string[]) {
  let layout: 'landscape' | 'tiktok' = 'landscape';
  let resolution: '720p' | '1080p' = '720p';
  let fps = 30;
  let outPath: string | null = null;
  let eraFilter: number | null = null;
  let skipTtsApi = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--layout' && argv[i + 1]) {
      layout = argv[++i] === 'tiktok' ? 'tiktok' : 'landscape';
    } else if (arg === '--res' && argv[i + 1]) {
      resolution = argv[++i] === '1080p' ? '1080p' : '720p';
    } else if (arg === '--fps' && argv[i + 1]) {
      fps = Math.min(60, Math.max(15, Math.round(Number(argv[++i]) || 30)));
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = path.resolve(process.cwd(), argv[++i]);
    } else if (arg === '--era' && argv[i + 1]) {
      const val = argv[++i];
      if (val !== 'all') {
        const idx = Number(val);
        if (Number.isInteger(idx) && idx >= 0 && idx < ERAS.length) {
          eraFilter = idx;
        }
      }
    } else if (arg === '--no-tts') {
      skipTtsApi = true;
    }
  }

  const defaultFilename =
    layout === 'tiktok'
      ? `${ACTIVE_STORY.exportFilename.replace(/\.mp4$/i, '')}-tiktok.mp4`
      : ACTIVE_STORY.exportFilename;

  return {
    layout,
    resolution,
    fps,
    outPath: outPath ?? path.join(ROOT_DIR, defaultFilename),
    eraFilter,
    skipTtsApi,
  };
}

function getCacheHash(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 24);
}

function getSingleCacheHash(
  text: string,
  voiceName: string = DEFAULT_VOICE,
  styleOverride?: string,
): string {
  const effectiveStyle = styleOverride || DEFAULT_STYLE;
  return getCacheHash(`${voiceName}::${effectiveStyle}::${text}`);
}

function parseWavBuffer(buf: Buffer): ParsedWav | null {
  if (buf.length < 44) return null;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF') return null;
  if (buf.subarray(8, 12).toString('ascii') !== 'WAVE') return null;

  let offset = 12;
  let channels = 1;
  let sampleRate = 24000;
  let bitsPerSample = 16;
  let dataStart = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ') {
      channels = buf.readUInt16LE(offset + 10);
      sampleRate = buf.readUInt32LE(offset + 12);
      bitsPerSample = buf.readUInt16LE(offset + 22);
    } else if (chunkId === 'data') {
      dataStart = offset + 8;
      dataSize = Math.min(chunkSize, buf.length - dataStart);
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  if (dataStart < 0 || bitsPerSample !== 16) return null;

  const totalSamples = Math.floor(dataSize / 2);
  const frameCount = Math.floor(totalSamples / Math.max(1, channels));
  const mono = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      const sample = buf.readInt16LE(dataStart + (i * channels + c) * 2) / 32768;
      sum += sample;
    }
    mono[i] = sum / channels;
  }

  return {
    sampleRate,
    channels: 1,
    samples: mono,
    durationSec: frameCount / sampleRate,
  };
}

function wrapPcmWithWavHeader(pcm: Buffer, sampleRate = 24000): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 4, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 4, 'ascii');
  header.write('fmt ', 12, 4, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 4, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function extractWavPcm(wavBuf: Buffer): { pcm: Buffer; sampleRate: number } {
  const hasRiff =
    wavBuf.length >= 44 &&
    wavBuf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    wavBuf.subarray(8, 12).toString('ascii') === 'WAVE';
  if (!hasRiff) {
    return { pcm: wavBuf, sampleRate: 24000 };
  }
  let offset = 12;
  let sampleRate = 24000;
  while (offset + 8 <= wavBuf.length) {
    const chunkId = wavBuf.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = wavBuf.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ' && offset + 20 <= wavBuf.length) {
      sampleRate = wavBuf.readUInt32LE(offset + 12);
    } else if (chunkId === 'data') {
      const start = offset + 8;
      const end = Math.min(wavBuf.length, start + chunkSize);
      return { pcm: wavBuf.subarray(start, end), sampleRate };
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return { pcm: wavBuf.subarray(44), sampleRate };
}

function normalizeInlineAudioToWav(dataBase64: string, mimeType?: string): Buffer {
  const rawBuf = Buffer.from(dataBase64, 'base64');
  const isRiff =
    rawBuf.length >= 12 &&
    rawBuf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    rawBuf.subarray(8, 12).toString('ascii') === 'WAVE';
  const rateMatch = mimeType?.match(/rate=(\d+)/i);
  const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
  return isRiff ? rawBuf : wrapPcmWithWavHeader(rawBuf, sampleRate);
}

async function loadOrFetchSingleWavBuffer(
  ai: GoogleGenAI | null,
  text: string,
  voiceName: string,
  style: string,
  skipTtsApi: boolean,
): Promise<Buffer | null> {
  const hash = getSingleCacheHash(text, voiceName, style);
  const wavPath = path.join(DISK_CACHE_DIR, `${hash}.wav`);
  try {
    const cached = await fs.readFile(wavPath);
    if (parseWavBuffer(cached)) return cached;
  } catch {
    // Cache miss
  }

  if (skipTtsApi || !ai) return null;

  for (const model of ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'] as const) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [{ text, speechMetadata: { style } }],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName } },
          },
        },
      });
      const part = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (!part?.data) continue;
      const wavBuf = normalizeInlineAudioToWav(part.data, part.mimeType);
      await fs.mkdir(DISK_CACHE_DIR, { recursive: true });
      await fs.writeFile(wavPath, wavBuf);
      return wavBuf;
    } catch {
      // Try next fallback model
    }
  }
  return null;
}

async function loadOrFetchEraWav(
  text: string,
  skipTtsApi: boolean,
  styleOverride?: string,
  dialogue?: DialogueTurn[],
): Promise<ParsedWav | null> {
  const hasDialogue = Boolean(dialogue && dialogue.length > 0);
  const turns = hasDialogue
    ? dialogue!.map((d) => {
        const profile = getMascotVoiceProfile(d.speaker);
        const combinedStyle = d.styleOverride
          ? `${profile.style} ${d.styleOverride}`
          : profile.style;
        return {
          speaker: profile.mascotName,
          voiceName: profile.voiceName,
          text: d.text.trim(),
          style: combinedStyle.trim(),
        };
      })
    : [];

  const hash = hasDialogue
    ? getCacheHash(
        `multi-v2::${turns
          .map((t) => `${t.speaker}:${t.voiceName}:${t.style || ''}:${t.text}`)
          .join('|')}`,
      )
    : getSingleCacheHash(text, DEFAULT_VOICE, styleOverride);
  const wavPath = path.join(DISK_CACHE_DIR, `${hash}.wav`);

  try {
    const cached = await fs.readFile(wavPath);
    const parsed = parseWavBuffer(cached);
    if (parsed) return parsed;
  } catch {
    // Cache miss
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (skipTtsApi || !apiKey) {
    return null;
  }

  const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1alpha' });

  if (hasDialogue) {
    try {
      const uniqueSpeakers = new Map<string, string>();
      for (const t of turns) {
        if (!uniqueSpeakers.has(t.speaker)) {
          uniqueSpeakers.set(t.speaker, t.voiceName);
        }
      }
      if (!uniqueSpeakers.has('Joni') && uniqueSpeakers.size < 2) {
        uniqueSpeakers.set('Joni', 'Puck');
      }
      if (!uniqueSpeakers.has('Mas Lum') && uniqueSpeakers.size < 2) {
        uniqueSpeakers.set('Mas Lum', 'Fenrir');
      }
      const speakerVoiceConfigs = Array.from(uniqueSpeakers.entries())
        .slice(0, 2)
        .map(([speaker, voiceName]) => ({
          speaker,
          voiceConfig: { prebuiltVoiceConfig: { voiceName } },
        }));

      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash-tts',
        contents: [
          {
            role: 'user',
            parts: turns.map((t) => ({
              text: t.text,
              speechMetadata: { speaker: t.speaker, style: t.style || DEFAULT_STYLE },
            })),
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            multiSpeakerVoiceConfig: { speakerVoiceConfigs },
          },
        },
      });
      const part = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (part?.data) {
        const wavBuf = normalizeInlineAudioToWav(part.data, part.mimeType);
        await fs.mkdir(DISK_CACHE_DIR, { recursive: true });
        await fs.writeFile(wavPath, wavBuf);
        return parseWavBuffer(wavBuf);
      }
    } catch {
      // Fall through to individual turn stitching
    }

    try {
      const pcmSegments: Buffer[] = [];
      let baseRate = 24000;
      for (let i = 0; i < turns.length; i++) {
        const t = turns[i];
        const turnWav = await loadOrFetchSingleWavBuffer(
          ai,
          t.text,
          t.voiceName,
          t.style || DEFAULT_STYLE,
          skipTtsApi,
        );
        if (!turnWav) return null;
        const { pcm, sampleRate } = extractWavPcm(turnWav);
        if (i === 0) baseRate = sampleRate;
        pcmSegments.push(pcm);
        if (i < turns.length - 1) {
          pcmSegments.push(Buffer.alloc(Math.floor(baseRate * 0.15) * 2));
        }
      }
      const stitchedWav = wrapPcmWithWavHeader(Buffer.concat(pcmSegments), baseRate);
      await fs.mkdir(DISK_CACHE_DIR, { recursive: true });
      await fs.writeFile(wavPath, stitchedWav);
      return parseWavBuffer(stitchedWav);
    } catch {
      return null;
    }
  }

  const singleBuf = await loadOrFetchSingleWavBuffer(
    ai,
    text,
    DEFAULT_VOICE,
    styleOverride || DEFAULT_STYLE,
    skipTtsApi,
  );
  return singleBuf ? parseWavBuffer(singleBuf) : null;
}

function analyzePcmSentenceTimings(
  text: string,
  wav: ParsedWav,
  dialogue?: DialogueTurn[],
): SentenceTiming[] {
  const hasDialogue = Boolean(dialogue && dialogue.length > 0);
  const fallback = computeFallbackSentenceTimings(text, dialogue);
  if (fallback.length <= 1 || wav.durationSec <= 0.4) return fallback;

  const frameSize = Math.max(1, Math.floor(wav.sampleRate * 0.02));
  const frameCount = Math.floor(wav.samples.length / frameSize);
  if (frameCount < 20) return fallback;

  const rmsFrames = new Float32Array(frameCount);
  let peakRms = 0;
  for (let f = 0; f < frameCount; f++) {
    let sumSq = 0;
    const offset = f * frameSize;
    for (let i = 0; i < frameSize; i++) {
      const s = wav.samples[offset + i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / frameSize);
    rmsFrames[f] = rms;
    if (rms > peakRms) peakRms = rms;
  }
  if (peakRms <= 0.002) return fallback;

  const speechThreshold = Math.max(0.008, peakRms * 0.065);
  let firstSpeechFrame = 0;
  let lastSpeechFrame = frameCount - 1;
  for (let f = 0; f < frameCount; f++) {
    if (rmsFrames[f] >= speechThreshold) {
      firstSpeechFrame = f;
      break;
    }
  }
  for (let f = frameCount - 1; f >= firstSpeechFrame; f--) {
    if (rmsFrames[f] >= speechThreshold) {
      lastSpeechFrame = f;
      break;
    }
  }

  const speechStartRatio = Math.max(0, (firstSpeechFrame - 1) / frameCount);
  const speechEndRatio = Math.min(1, (lastSpeechFrame + 2) / frameCount);
  const activeSpan = Math.max(0.2, speechEndRatio - speechStartRatio);

  const pauseThreshold = Math.max(0.01, peakRms * 0.095);
  const breathCenters: { ratio: number; score: number }[] = [];
  let runStart = -1;
  for (let f = firstSpeechFrame; f <= lastSpeechFrame; f++) {
    if (rmsFrames[f] < pauseThreshold) {
      if (runStart === -1) runStart = f;
    } else if (runStart !== -1) {
      const runLen = f - runStart;
      if (runLen >= 5) {
        const centerFrame = (runStart + f - 1) / 2;
        const avgEnergy =
          rmsFrames.slice(runStart, f).reduce((a, b) => a + b, 0) / Math.max(1, runLen);
        breathCenters.push({
          ratio: centerFrame / frameCount,
          score: runLen / Math.max(0.001, avgEnergy + 0.005),
        });
      }
      runStart = -1;
    }
  }

  const sentences = hasDialogue
    ? dialogue!.map((d) => d.text.trim()).filter(Boolean)
    : splitIntoSentences(text);
  const weights = sentences.map((s) => {
    const chars = s.replace(/\s+/g, '').length;
    const pauses = (s.match(/[,;—:]/g) ?? []).length * 4;
    return Math.max(8, chars + pauses + 6);
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  const boundaries: number[] = [0];
  let cumulativeWeight = 0;
  for (let i = 0; i < sentences.length - 1; i++) {
    cumulativeWeight += weights[i];
    const targetRatio = speechStartRatio + (cumulativeWeight / totalWeight) * activeSpan;
    const prevBoundary = boundaries[boundaries.length - 1];
    const minAllowed = Math.max(prevBoundary + 0.08, targetRatio - 0.14);
    const maxAllowed = Math.min(speechEndRatio - 0.08, targetRatio + 0.14);

    let bestPauseRatio = targetRatio;
    let bestScore = -1;
    for (const pause of breathCenters) {
      if (pause.ratio >= minAllowed && pause.ratio <= maxAllowed) {
        const proximityBoost = 1 - Math.abs(pause.ratio - targetRatio) / 0.18;
        const combined = pause.score * (0.45 + 0.55 * proximityBoost);
        if (combined > bestScore) {
          bestScore = combined;
          bestPauseRatio = pause.ratio;
        }
      }
    }
    boundaries.push(Math.max(prevBoundary + 0.06, Math.min(0.94, bestPauseRatio)));
  }
  boundaries.push(1);

  return sentences.map((sentence, idx) => {
    const turn = hasDialogue ? dialogue![idx] : undefined;
    return {
      text: sentence,
      words: sentence.split(/\s+/).filter(Boolean),
      startRatio: boundaries[idx],
      endRatio: boundaries[idx + 1],
      ...(turn ? { speaker: turn.speaker, pose: turn.pose } : {}),
    };
  });
}

function computeAmplitudeEnvelope(wav: ParsedWav, fps: number): Float32Array {
  const totalFrames = Math.max(1, Math.ceil(wav.durationSec * fps));
  const env = new Float32Array(totalFrames);
  const windowSamples = Math.max(1, Math.floor(wav.sampleRate / fps));
  let smoothed = 0;

  for (let f = 0; f < totalFrames; f++) {
    const start = f * windowSamples;
    const end = Math.min(wav.samples.length, start + windowSamples);
    let sumSq = 0;
    const count = Math.max(1, end - start);
    for (let i = start; i < end; i++) {
      const s = wav.samples[i];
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

function mixChimeIntoPcm(
  pcmStereo: Float32Array,
  sampleRate: number,
  type: 'start' | 'split' | 'transfer' | 'finale',
  whenSec: number,
): void {
  const notesMap: Record<typeof type, number[]> = {
    start: [523.25, 659.25, 783.99],
    split: [587.33, 739.99, 880],
    transfer: [440, 392, 349.23],
    finale: [523.25, 659.25, 783.99, 1046.5],
  };

  const totalFrames = Math.floor(pcmStereo.length / 2);
  notesMap[type].forEach((freq, idx) => {
    const startSec = whenSec + idx * 0.085;
    const duration = 0.36;
    const startSample = Math.max(0, Math.floor(startSec * sampleRate));
    const endSample = Math.min(totalFrames, Math.floor((startSec + duration) * sampleRate));

    for (let s = startSample; s < endSample; s++) {
      const t = (s - startSample) / sampleRate;
      const env =
        t < 0.025
          ? 0.001 + (0.064 * t) / 0.025
          : 0.065 * Math.pow(0.001 / 0.065, (t - 0.025) / (duration - 0.025));
      const phase = 2 * Math.PI * freq * t;
      const osc =
        type === 'transfer'
          ? (2 / Math.PI) * Math.asin(Math.sin(phase))
          : Math.sin(phase);
      const val = osc * env;
      pcmStereo[s * 2] += val;
      pcmStereo[s * 2 + 1] += val;
    }
  });
}

function mixWavIntoPcm(pcmStereo: Float32Array, targetRate: number, wav: ParsedWav, whenSec: number) {
  const startFrame = Math.max(0, Math.floor(whenSec * targetRate));
  const totalTargetFrames = Math.floor(pcmStereo.length / 2);
  const outCount = Math.floor(wav.durationSec * targetRate);
  const ratio = wav.sampleRate / targetRate;

  for (let i = 0; i < outCount; i++) {
    const outIdx = startFrame + i;
    if (outIdx >= totalTargetFrames) break;
    const srcPos = i * ratio;
    const i0 = Math.floor(srcPos);
    const i1 = Math.min(wav.samples.length - 1, i0 + 1);
    const frac = srcPos - i0;
    const sample = wav.samples[i0] * (1 - frac) + wav.samples[i1] * frac;
    pcmStereo[outIdx * 2] += sample;
    pcmStereo[outIdx * 2 + 1] += sample;
  }
}

function writeStereoWavFile(pcmStereo: Float32Array, sampleRate: number): Buffer {
  const frameCount = Math.floor(pcmStereo.length / 2);
  const dataBytes = frameCount * 4;
  const out = Buffer.alloc(44 + dataBytes);

  out.write('RIFF', 0, 4, 'ascii');
  out.writeUInt32LE(36 + dataBytes, 4);
  out.write('WAVE', 8, 4, 'ascii');
  out.write('fmt ', 12, 4, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(2, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 4, 28);
  out.writeUInt16LE(4, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 4, 'ascii');
  out.writeUInt32LE(dataBytes, 40);

  let offset = 44;
  for (let i = 0; i < pcmStereo.length; i++) {
    const clamped = Math.max(-1, Math.min(1, pcmStereo[i]));
    out.writeInt16LE(clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff), offset);
    offset += 2;
  }
  return out;
}

async function main() {
  const { layout, resolution, fps, outPath, eraFilter, skipTtsApi } = parseArgs(process.argv.slice(2));
  const isFullHd = resolution === '1080p';
  const width = layout === 'tiktok' ? (isFullHd ? 1080 : 720) : isFullHd ? 1920 : 1280;
  const height = layout === 'tiktok' ? (isFullHd ? 1920 : 1280) : isFullHd ? 1080 : 720;
  const isPortrait = height > width;

  const {
    precomputeEraMorph,
    computeMapTransform,
    cubicBezierEase,
    renderMp4Frame,
    setMp4OffscreenCanvasFactory,
  } = await import('../src/utils/mp4Renderer');

  setMp4OffscreenCanvasFactory((w, h) => createCanvas(w, h) as unknown as HTMLCanvasElement);

  const indices = eraFilter !== null ? [eraFilter] : ERAS.map((_, i) => i);
  console.log(`Menyiapkan render MP4 (${width}x${height} @ ${fps} FPS) untuk ${indices.length} era...`);

  const eraPlans: EraPlan[] = [];
  let cursorMs = 0;

  for (const idx of indices) {
    const era = ERAS[idx];
    const fromIndex = idx === 0 ? 0 : idx - 1;
    const hasBoundaryMorph = fromIndex !== idx;
    const focusDelayMs = LOCKED_PRESET.timings.focusDelayMs;
    const narrationDelayMs = hasBoundaryMorph
      ? LOCKED_PRESET.timings.narrationDelayMorphMs
      : LOCKED_PRESET.timings.narrationDelayStaticMs;

    const wav = await loadOrFetchEraWav(
      era.narration,
      skipTtsApi,
      era.voiceStyleOverride,
      era.dialogue,
    );
    const sentenceTimings = wav
      ? analyzePcmSentenceTimings(era.narration, wav, era.dialogue)
      : computeFallbackSentenceTimings(era.narration, era.dialogue);
    const narrationDurationMs = wav
      ? Math.ceil(wav.durationSec * 1000)
      : Math.max(
          LOCKED_PRESET.timings.fallbackMinDurationMs,
          era.narration.trim().length * LOCKED_PRESET.timings.fallbackCharsPerMs,
        );
    const ampEnvelope = wav ? computeAmplitudeEnvelope(wav, fps) : new Float32Array(0);

    const morphEndMs = hasBoundaryMorph ? focusDelayMs + MORPH_DURATION_MS : focusDelayMs;
    const milestoneMs = hasBoundaryMorph
      ? focusDelayMs + Math.round(MORPH_DURATION_MS * 0.63)
      : focusDelayMs;
    const tailHoldMs =
      idx === ERAS.length - 1
        ? LOCKED_PRESET.timings.finalEraTailHoldMs
        : LOCKED_PRESET.timings.normalEraTailHoldMs;
    const eraTotalMs = Math.max(narrationDelayMs + narrationDurationMs, morphEndMs) + tailHoldMs;

    const chimeType = era.chimeType;

    console.log(
      `  [${era.shortTab}] durasi ${(eraTotalMs / 1000).toFixed(1)}s (${wav ? 'Audio AI' : 'Subtitle Timed'})`,
    );

    eraPlans.push({
      eraIndex: idx,
      fromIndex,
      startMs: cursorMs,
      endMs: cursorMs + eraTotalMs,
      focusDelayMs,
      narrationDelayMs,
      narrationDurationMs,
      morphDurationMs: MORPH_DURATION_MS,
      hasBoundaryMorph,
      milestoneMs,
      chimeType,
      wav,
      sentenceTimings,
      ampEnvelope,
    });
    cursorMs += eraTotalMs;
  }

  const totalDurationSec = cursorMs / 1000;
  const totalFrames = Math.max(1, Math.ceil(totalDurationSec * fps));
  const pcmStereo = new Float32Array(Math.ceil(totalDurationSec * AUDIO_SAMPLE_RATE) * 2);

  for (const plan of eraPlans) {
    mixChimeIntoPcm(pcmStereo, AUDIO_SAMPLE_RATE, plan.chimeType, (plan.startMs + plan.focusDelayMs) / 1000);
    if (plan.wav) {
      mixWavIntoPcm(pcmStereo, AUDIO_SAMPLE_RATE, plan.wav, (plan.startMs + plan.narrationDelayMs) / 1000);
    }
  }

  const tmpWavPath = path.join(os.tmpdir(), `${ACTIVE_STORY.id}-audio-${Date.now()}.wav`);
  await fs.writeFile(tmpWavPath, writeStereoWavFile(pcmStereo, AUDIO_SAMPLE_RATE));

  const precomputedEras = ERAS.map((_, i) => precomputeEraMorph(i, i === 0 ? 0 : i - 1));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;

  const particles: {
    x: number;
    y: number;
    vx: number;
    vy: number;
    radius: number;
    color: string;
    alpha: number;
    decay: number;
  }[] = [];
  const firedBursts = new Set<number>();

  const firstEra = ERAS[eraPlans[0].eraIndex];
  const initialTarget: Point = firstEra.sentenceTargets[0]?.point ?? [firstEra.focus.cx, firstEra.focus.cy];
  const initialCam = computeMapTransform(width, height, firstEra.focus);
  const uiScale = isPortrait ? width / 720 : width / 1280;
  const duoSpread = (isPortrait ? 48 : 62) * uiScale;
  const firstHasDialogue = Boolean(firstEra.dialogue && firstEra.dialogue.length > 0);
  const startsWithShout = eraPlans[0].eraIndex === 0;
  const initialCenterY = Math.max(154 * uiScale, height - (isPortrait ? 418 : 298) * uiScale);

  const dampAngle = (current: number, target: number, alpha: number): number => {
    let diff = ((target - current + 540) % 360) - 180;
    if (diff < -180) diff += 360;
    return current + diff * alpha;
  };

  const simState = {
    targetPt: [...initialTarget] as Point,
    mascotPos: {
      x: startsWithShout
        ? firstHasDialogue
          ? width * 0.5 + duoSpread
          : width * 0.5
        : initialTarget[0] * initialCam.scale + initialCam.tx - 96 * uiScale,
      y: startsWithShout
        ? initialCenterY
        : initialTarget[1] * initialCam.scale + initialCam.ty + 72 * uiScale,
      angle: 0,
      lookX: startsWithShout && firstHasDialogue ? -0.72 : 0,
      lookY: startsWithShout ? -0.15 : 0,
      scale: startsWithShout && firstHasDialogue ? 0.92 : 1,
    },
    masLumPos: {
      x: startsWithShout
        ? width * 0.5 - duoSpread
        : initialTarget[0] * initialCam.scale + initialCam.tx - 170 * uiScale,
      y: startsWithShout
        ? initialCenterY
        : initialTarget[1] * initialCam.scale + initialCam.ty + 72 * uiScale,
      angle: 0,
      lookX: 0,
      lookY: startsWithShout ? -0.15 : 0,
      scale: startsWithShout ? 1.06 : 0.84,
    },
  };

  let rngState = 133742;
  const rand = () => {
    rngState = (rngState * 1664525 + 1013904223) >>> 0;
    return rngState / 4294967296;
  };

  const ffmpegArgs = [
    '-y',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    '-s',
    `${width}x${height}`,
    '-r',
    String(fps),
    '-i',
    '-',
    '-i',
    tmpWavPath,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-threads',
    '0',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '160k',
    '-shortest',
    '-movflags',
    '+faststart',
    outPath,
  ];

  const ff = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  ff.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
    if (stderr.length > 4000) stderr = stderr.slice(-4000);
  });

  const ffDone = new Promise<void>((resolve, reject) => {
    ff.on('error', reject);
    ff.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg keluar dengan kode ${code}:\n${stderr.slice(-500)}`));
    });
  });

  const dtSec = 1 / fps;
  const dtFrameScale = 60 / fps;

  try {
    for (let f = 0; f < totalFrames; f++) {
      const timeMs = (f / fps) * 1000;
      const globalTimeSec = f / fps;
      let plan = eraPlans[eraPlans.length - 1];
      for (const p of eraPlans) {
        if (timeMs < p.endMs) {
          plan = p;
          break;
        }
      }
      const eraLocalMs = Math.max(0, timeMs - plan.startMs);
      const era = ERAS[plan.eraIndex];
      const prevEra = ERAS[plan.fromIndex];

      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.x += p.vx * dtFrameScale;
        p.y += p.vy * dtFrameScale;
        p.vy += 0.08 * dtFrameScale;
        p.vx *= Math.pow(0.985, dtFrameScale);
        p.alpha -= p.decay * dtFrameScale;
        if (p.alpha <= 0) particles.splice(i, 1);
      }

      const camT = Math.min(1, Math.max(0, eraLocalMs / LOCKED_PRESET.timings.cameraPanDurationMs));
      const camEase = cubicBezierEase(camT, ...LOCKED_PRESET.easings.cameraControlPoints);
      const cameraFocus = {
        cx: prevEra.focus.cx + (era.focus.cx - prevEra.focus.cx) * camEase,
        cy: prevEra.focus.cy + (era.focus.cy - prevEra.focus.cy) * camEase,
        zoom: prevEra.focus.zoom + (era.focus.zoom - prevEra.focus.zoom) * camEase,
      };

      let morphEased = plan.hasBoundaryMorph ? 0 : 1;
      let isMorphingNow = false;
      if (plan.hasBoundaryMorph && eraLocalMs >= plan.focusDelayMs) {
        const morphRaw = Math.min(1, (eraLocalMs - plan.focusDelayMs) / plan.morphDurationMs);
        morphEased = easeCinematicRiver(morphRaw);
        isMorphingNow = morphRaw < 1;
      }

      const showCallouts = eraLocalMs >= plan.milestoneMs;
      const calloutElapsedMs = showCallouts ? eraLocalMs - plan.milestoneMs : 0;

      let narrationProgress = 0;
      let narrationAmplitude = 0;
      let isTalking = false;
      if (eraLocalMs >= plan.narrationDelayMs) {
        const narrElapsedMs = eraLocalMs - plan.narrationDelayMs;
        if (narrElapsedMs < plan.narrationDurationMs) {
          narrationProgress = Math.min(1, narrElapsedMs / plan.narrationDurationMs);
          isTalking = true;
          if (plan.wav) {
            const envIdx = Math.min(
              plan.ampEnvelope.length - 1,
              Math.max(0, Math.floor((narrElapsedMs / 1000) * fps)),
            );
            narrationAmplitude = plan.ampEnvelope[envIdx] ?? 0;
          } else {
            narrationAmplitude = Math.min(
              0.85,
              0.28 +
                0.34 * Math.abs(Math.sin(narrElapsedMs * 0.013)) +
                0.14 * Math.sin(narrElapsedMs * 0.031),
            );
          }
        } else {
          narrationProgress = 1;
        }
      }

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

      const targets = era.sentenceTargets;
      const entry = targets[Math.min(activeSentenceIndex, Math.max(0, targets.length - 1))];
      const desiredTarget: Point = entry
        ? entry.midPoint && localProgress >= 0.48
          ? entry.midPoint
          : entry.point
        : [era.focus.cx, era.focus.cy];

      const targetAlpha = 1 - Math.exp(-dtSec / 0.32);
      const activeTargetPoint: Point = [
        simState.targetPt[0] + (desiredTarget[0] - simState.targetPt[0]) * targetAlpha,
        simState.targetPt[1] + (desiredTarget[1] - simState.targetPt[1]) * targetAlpha,
      ];
      simState.targetPt = activeTargetPoint;

      const hasDialogue = Boolean(era.dialogue && era.dialogue.length > 0);
      const activeSpeaker: MascotSpeaker =
        activeSentence.speaker ?? era.dialogue?.[activeSentenceIndex]?.speaker ?? 'joni';
      const activeTurnPose =
        activeSentence.pose ?? era.dialogue?.[activeSentenceIndex]?.pose;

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

      const { tx, ty, scale } = computeMapTransform(width, height, cameraFocus);
      const targetScreenX = activeTargetPoint[0] * scale + tx;
      const targetScreenY = activeTargetPoint[1] * scale + ty;
      const minY = (isPortrait ? 186 : 138) * uiScale;
      const maxY = Math.max(minY + 40, height - (isPortrait ? 372 : 214) * uiScale);
      const maxRight = width - 58 * uiScale;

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
          desiredJoni = { x: centerX, y: centerY, showArm: false, lookX: 0, lookY: -0.15, scale: 1 };
          desiredMasLum = { ...desiredJoni };
        }
      } else if (isClosingSungkem) {
        const centerX = width * 0.5;
        const centerY = Math.max(152 * uiScale, height - (isPortrait ? 408 : 288) * uiScale);
        if (hasDialogue) {
          desiredMasLum = { x: centerX - duoSpread, y: centerY, showArm: false, lookX: 0, lookY: 0.28, scale: 1 };
          desiredJoni = { x: centerX + duoSpread, y: centerY, showArm: false, lookX: 0, lookY: 0.28, scale: 1 };
        } else {
          desiredJoni = { x: centerX, y: centerY, showArm: false, lookX: 0, lookY: 0.28, scale: 1 };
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
        const companionY = Math.max(minY, Math.min(maxY, primaryY + (placeAbove ? 14 : -14) * uiScale));

        const primaryEntry = { x: primaryX, y: primaryY, showArm: true, lookX: 0, lookY: 0, scale: 1 };
        const companionEntry = { x: companionX, y: companionY, showArm: false, lookX: 0, lookY: 0, scale: 0.84 };

        if (hasDialogue && activeSpeaker === 'maslum') {
          desiredMasLum = primaryEntry;
          desiredJoni = companionEntry;
        } else {
          desiredJoni = primaryEntry;
          desiredMasLum = companionEntry;
        }
      }

      const mascotAlpha = 1 - Math.exp(-dtSec / 0.34);
      const isCenteredPose = isOpeningShout || isClosingSungkem;

      const stepMascot = (
        prev: typeof simState.mascotPos,
        desired: typeof desiredJoni,
      ) => {
        const mx = prev.x + (desired.x - prev.x) * mascotAlpha;
        const my = prev.y + (desired.y - prev.y) * mascotAlpha;
        const mScale = prev.scale + (desired.scale - prev.scale) * mascotAlpha;
        const dx = targetScreenX - mx;
        const dy = targetScreenY - my;
        const targetAngle = (Math.atan2(dy, dx) * 180) / Math.PI;
        const angle = dampAngle(prev.angle, targetAngle, mascotAlpha);
        const dist = Math.hypot(dx, dy);
        const intensity = Math.min(1, dist / (120 * uiScale));
        const targetLookX = isCenteredPose ? desired.lookX : dist > 1 ? (dx / dist) * intensity : 0;
        const targetLookY = isCenteredPose ? desired.lookY : dist > 1 ? (dy / dist) * intensity : 0;
        const lookX = prev.lookX + (targetLookX - prev.lookX) * mascotAlpha;
        const lookY = prev.lookY + (targetLookY - prev.lookY) * mascotAlpha;
        return {
          sim: { x: mx, y: my, angle, lookX, lookY, scale: mScale },
          render: { x: mx, y: my, angle: desired.showArm ? angle : null, lookX, lookY, scale: mScale },
        };
      };

      const joniStepped = stepMascot(simState.mascotPos, desiredJoni);
      const masLumStepped = stepMascot(simState.masLumPos, desiredMasLum);
      simState.mascotPos = joniStepped.sim;
      simState.masLumPos = masLumStepped.sim;

      const joniPose: MascotPose = isClosingSungkem ? 'sungkem' : isOpeningShout ? 'shout' : 'point';
      const masLumPose: MascotPose = isClosingSungkem
        ? 'sungkem'
        : isOpeningShout && activeSpeaker === 'maslum'
          ? 'shout'
          : 'point';

      if (showCallouts && !firedBursts.has(plan.eraIndex)) {
        firedBursts.add(plan.eraIndex);
        if (era.burstPts.length > 0) {
          const palette =
            era.burstPalette ??
            (era.chimeType === 'transfer'
              ? LOCKED_PRESET.burstPalettes.transfer
              : LOCKED_PRESET.burstPalettes.default);
          for (const [bx, by] of era.burstPts) {
            const sx = bx * scale + tx;
            const sy = by * scale + ty;
            for (let i = 0; i < 24; i++) {
              const pAngle = (Math.PI * 2 * i) / 24 + (rand() - 0.5) * 0.3;
              const speed = (1.6 + rand() * 4.2) * uiScale;
              particles.push({
                x: sx,
                y: sy,
                vx: Math.cos(pAngle) * speed,
                vy: Math.sin(pAngle) * speed - 0.8 * uiScale,
                radius: (2 + rand() * 3) * uiScale,
                color: palette[Math.floor(rand() * palette.length)],
                alpha: 1,
                decay: 0.016 + rand() * 0.015,
              });
            }
          }
        }
      }

      renderMp4Frame(
        ctx,
        width,
        height,
        {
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
        },
        precomputedEras,
      );

      const rawRgba = canvas.data();
      if (!ff.stdin.write(rawRgba)) {
        await new Promise<void>((resolve) => ff.stdin.once('drain', resolve));
      }

      if ((f + 1) % 60 === 0 || f === totalFrames - 1) {
        const pct = Math.round(((f + 1) / totalFrames) * 100);
        process.stdout.write(`\rMerender frame ${f + 1}/${totalFrames} (${pct}%)`);
      }
    }

    process.stdout.write('\nMenyelesaikan pengodean MP4...\n');
    ff.stdin.end();
    await ffDone;

    const stat = await fs.stat(outPath);
    console.log(
      `Selesai! File tersimpan di: ${outPath} (${(stat.size / (1024 * 1024)).toFixed(2)} MB, ${totalDurationSec.toFixed(1)}s)`,
    );
  } finally {
    await fs.rm(tmpWavPath, { force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('Gagal merender MP4:', err);
  process.exit(1);
});
