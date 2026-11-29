import { ACTIVE_STORY, DISTRICTS, ERAS } from '../story/activeStory';
import { LOCKED_PRESET, getMascotVoiceProfile } from '../story/lockedPreset';
import { MascotPose, MascotSpeaker, Point, StoryDistrict, StoryEra } from '../story/types';
import {
  buildOrganicPolygonPath,
  buildSeamCubicChain,
  easeCinematicRiver,
  edgeKey,
  evalGrowingCubicSeam,
} from './bezierMorph';
import { SubtitleWordEmphasis, getSubtitleWordEmphasis } from './hookHighlight';
import { SentenceTiming } from './sound';

export interface MascotRenderPos {
  x: number;
  y: number;
  angle: number | null;
  lookX: number;
  lookY: number;
  scale?: number;
}

export interface RenderFrameState {
  globalTimeSec: number;
  eraIndex: number;
  prevEraIndex: number;
  eraLocalMs: number;
  morphEased: number;
  isMorphingNow: boolean;
  hasBoundaryMorph: boolean;
  showCallouts: boolean;
  calloutElapsedMs: number;
  narrationProgress: number;
  narrationAmplitude: number;
  isTalking: boolean;
  sentenceTimings: SentenceTiming[];
  activeSentenceIndex: number;
  activeSentence: SentenceTiming;
  localProgress: number;
  activeWordLimit: number;
  cameraFocus: { cx: number; cy: number; zoom: number };
  activeTargetPoint: Point;
  mascotPos: MascotRenderPos;
  masLumPos?: MascotRenderPos;
  hasDialogue?: boolean;
  activeSpeaker?: MascotSpeaker;
  joniPose?: MascotPose;
  masLumPose?: MascotPose;
  isOpeningShout: boolean;
  isClosingSungkem: boolean;
  closingElapsedMs: number;
  particles: SparkleParticle[];
}

export interface SparkleParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;
  alpha: number;
  decay: number;
}

const DISTRICT_BY_ID = new Map(DISTRICTS.map((d) => [d.id, d]));
const SORTED_DISTRICTS = [...DISTRICTS].sort((a, b) => a.labelPos[1] - b.labelPos[1]);

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function lerpHex(hexA: string, hexB: string, t: number): string {
  if (t <= 0) return hexA;
  if (t >= 1) return hexB;
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  return `rgb(${Math.round(r1 + (r2 - r1) * t)}, ${Math.round(g1 + (g2 - g1) * t)}, ${Math.round(b1 + (b2 - b1) * t)})`;
}

function darkenColor(color: string, factor: number): string {
  if (color.startsWith('#')) {
    const [r, g, b] = hexToRgb(color);
    return `rgb(${Math.round(r * factor)}, ${Math.round(g * factor)}, ${Math.round(b * factor)})`;
  }
  const match = color.match(/\d+/g);
  if (match && match.length >= 3) {
    return `rgb(${Math.round(Number(match[0]) * factor)}, ${Math.round(Number(match[1]) * factor)}, ${Math.round(Number(match[2]) * factor)})`;
  }
  return '#071c26';
}

function getElevationFactor(dist: StoryDistrict): number {
  const latNorm = Math.min(1, Math.max(0, (dist.labelPos[1] - 195) / 365));
  const zoneBoost =
    dist.zone === 'Pegunungan Selatan' ? 0.24 : dist.zone === 'Dataran Tengah' ? 0.08 : 0;
  return Math.min(1, latNorm * 0.78 + zoneBoost);
}

function getDistrictStateAtEra(dist: StoryDistrict, idx: number) {
  const isSplit = dist.splitEra === undefined || idx >= dist.splitEra;
  const isAutonomous = dist.autonomyEra === undefined || idx >= dist.autonomyEra;
  const isTransferred = dist.exTerritoryEra !== undefined && idx >= dist.exTerritoryEra;
  const parent = dist.parentId ? DISTRICT_BY_ID.get(dist.parentId) : undefined;
  const fill = isTransferred
    ? LOCKED_PRESET.palette.externalFill
    : !isAutonomous
      ? LOCKED_PRESET.palette.mergedFill
      : isSplit
        ? dist.color
        : parent?.color ?? dist.color;
  return { isSplit, isAutonomous, isTransferred, fill };
}

function findDistrictRevealOrigin(
  dist: StoryDistrict,
  era: StoryEra,
): { origin: Point; maxRadius: number } {
  const ptSet = new Set(dist.pts.map((p) => `${p[0]},${p[1]}`));
  let origin: Point = dist.labelPos;
  for (const seam of era.splitSeams) {
    const match = seam.points.find((sp) => ptSet.has(`${sp[0]},${sp[1]}`));
    if (match) {
      origin = match;
      break;
    }
  }
  let maxRadius = 40;
  for (const pt of dist.pts) {
    const d = Math.hypot(pt[0] - origin[0], pt[1] - origin[1]);
    if (d > maxRadius) maxRadius = d;
  }
  return { origin, maxRadius: maxRadius + 16 };
}

/** Evaluates CSS cubic-bezier(p1x, p1y, p2x, p2y) accurately for smooth camera/target motion */
export function cubicBezierEase(t: number, p1x = 0.22, p1y = 1, p2x = 0.36, p2y = 1): number {
  const x = Math.max(0, Math.min(1, t));
  if (x <= 0) return 0;
  if (x >= 1) return 1;

  const sampleX = (u: number) =>
    3 * (1 - u) * (1 - u) * u * p1x + 3 * (1 - u) * u * u * p2x + u * u * u;
  const sampleDX = (u: number) =>
    3 * (1 - u) * (1 - u) * p1x + 6 * (1 - u) * u * (p2x - p1x) + 3 * u * u * (1 - p2x);
  const sampleY = (u: number) =>
    3 * (1 - u) * (1 - u) * u * p1y + 3 * (1 - u) * u * u * p2y + u * u * u;

  let u = x;
  for (let i = 0; i < 6; i++) {
    const err = sampleX(u) - x;
    const dx = sampleDX(u);
    if (Math.abs(err) < 1e-5 || Math.abs(dx) < 1e-6) break;
    u = Math.max(0, Math.min(1, u - err / dx));
  }
  return sampleY(u);
}

export function computeMapTransform(
  width: number,
  height: number,
  focus: { cx: number; cy: number; zoom: number },
) {
  const isPortrait = height > width;
  const { minScale } = LOCKED_PRESET.canvas;
  const baseFitWidth = isPortrait ? 740 : LOCKED_PRESET.canvas.baseFitWidth;
  const baseFitHeight = isPortrait ? 740 : LOCKED_PRESET.canvas.baseFitHeight;
  const cameraCenterYRatio = isPortrait ? 0.44 : LOCKED_PRESET.canvas.cameraCenterYRatio;
  const baseScale = Math.min(width / baseFitWidth, height / baseFitHeight);
  const scale = Math.max(minScale, baseScale * focus.zoom);
  const tx = width / 2 - focus.cx * scale;
  const ty = height * cameraCenterYRatio - focus.cy * scale;
  return { tx, ty, scale };
}

type OffscreenCanvasLike = HTMLCanvasElement | OffscreenCanvas;
type OffscreenCanvasFactory = (width: number, height: number) => OffscreenCanvasLike | null;

let customOffscreenCanvasFactory: OffscreenCanvasFactory | null = null;

export function setMp4OffscreenCanvasFactory(factory: OffscreenCanvasFactory | null): void {
  customOffscreenCanvasFactory = factory;
  viewportLayerCache = null;
  mapStaticLayersCache = null;
  settledHeaderCache.clear();
}

function createCacheCanvas(width: number, height: number): OffscreenCanvasLike | null {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (customOffscreenCanvasFactory) {
    return customOffscreenCanvasFactory(w, h);
  }
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(w, h);
  }
  return null;
}

function getCacheCtx(canvas: OffscreenCanvasLike): CanvasRenderingContext2D | null {
  return canvas.getContext('2d') as unknown as CanvasRenderingContext2D | null;
}

interface StaticPathCache {
  mascot: {
    armSleeve: Path2D;
    hand: Path2D;
    sash: Path2D;
    jacket: Path2D;
    lapel: Path2D;
    collar: Path2D;
    sweat: Path2D;
    browL: Path2D;
    browR: Path2D;
    sungkemEyeL: Path2D;
    sungkemEyeR: Path2D;
    eyeSparkleCentered: Path2D;
    nose: Path2D;
    blangkonCrown: Path2D;
    blangkonDiamonds: Path2D;
    blangkonBand: Path2D;
    blangkonStitch: Path2D;
    shoutArmL: Path2D;
    shoutArmR: Path2D;
    shoutPalmL: Path2D;
    shoutPalmR: Path2D;
    sungkemSleeveL: Path2D;
    sungkemSleeveR: Path2D;
    sungkemPalms: Path2D;
  };
  maslum: {
    armSleeve: Path2D;
    hand: Path2D;
    fillingBase: Path2D;
    body: Path2D;
    foldSeam: Path2D;
    foldHighlight: Path2D;
    scarf: Path2D;
    scarfTail: Path2D;
    sweat: Path2D;
    browL: Path2D;
    browR: Path2D;
    sungkemEyeL: Path2D;
    sungkemEyeR: Path2D;
    iketanKnot: Path2D;
    iketanCrown: Path2D;
    iketanDiamonds: Path2D;
    iketanBand: Path2D;
    shoutArmL: Path2D;
    shoutArmR: Path2D;
    shoutPalmL: Path2D;
    shoutPalmR: Path2D;
    sungkemSleeveL: Path2D;
    sungkemSleeveR: Path2D;
    sungkemPalms: Path2D;
  };
  compass: {
    ne: Path2D;
    sw: Path2D;
    se: Path2D;
    nw: Path2D;
    n: Path2D;
    s: Path2D;
    e: Path2D;
    w: Path2D;
  };
}

let cachedStaticPaths: StaticPathCache | null = null;

function getStaticPaths(): StaticPathCache {
  if (cachedStaticPaths) return cachedStaticPaths;
  cachedStaticPaths = {
    mascot: {
      armSleeve: new Path2D('M 23 -5 L 47 -4.2 L 47 4.2 L 23 5 Z'),
      hand: new Path2D(
        'M 47 -3.4 L 54 -2.8 C 57.5 -2.4 58.5 -0.8 58.5 0 C 58.5 0.8 57.5 2.4 54 2.8 L 47 3.4 Z',
      ),
      sash: new Path2D('M 25 94 Q 50 100 75 94 L 73 101 Q 50 106 27 101 Z'),
      jacket: new Path2D('M 23 95 C 23 78 32 71 50 71 C 68 71 77 78 77 95 Q 50 100 23 95 Z'),
      lapel: new Path2D('M 41 72 L 54 79 L 54 96'),
      collar: new Path2D('M 38 70.5 Q 50 75.5 62 70.5 L 60 76 Q 50 80.5 40 76 Z'),
      sweat: new Path2D(
        'M 73.5 34.5 C 76.4 39.2 77.2 42.4 74.6 44.2 C 72.2 45.6 69.8 43.4 70.8 40.5 Z',
      ),
      browL: new Path2D('M 33.5 38.2 Q 39 35 44.5 37.8'),
      browR: new Path2D('M 55.5 37.8 Q 61 35 66.5 38.2'),
      sungkemEyeL: new Path2D('M 33.6 46.8 Q 39 40.8 44.4 46.8'),
      sungkemEyeR: new Path2D('M 55.6 46.8 Q 61 40.8 66.4 46.8'),
      eyeSparkleCentered: new Path2D('M 0 -2.2 L 0.6 -0.6 L 2.2 0 L 0.6 0.6 L 0 2.2 L -0.6 0.6 L -2.2 0 L -0.6 -0.6 Z'),
      nose: new Path2D('M 48.8 50.8 Q 50 52.8 51.4 51.6'),
      blangkonCrown: new Path2D(
        'M 20.5 35.5 C 19.5 16 33 9.5 50 9.5 C 67 9.5 80.5 16 79.5 35.5 Q 50 28 20.5 35.5 Z',
      ),
      blangkonDiamonds: new Path2D(
        'M 35 21.5 L 39 17.5 L 43 21.5 L 39 25.5 Z M 46 19 L 50 15 L 54 19 L 50 23 Z M 57 21.5 L 61 17.5 L 65 21.5 L 61 25.5 Z',
      ),
      blangkonBand: new Path2D(
        'M 20.5 34.5 Q 50 26.5 79.5 34.5 L 78.2 39.2 Q 50 32 21.8 39.2 Z',
      ),
      blangkonStitch: new Path2D('M 25 33 Q 50 27.2 75 33'),
      shoutArmL: new Path2D(
        'M 23.5 85.5 C 12.5 79 11 66 17.5 56.5 L 25 60 C 21 67 22.5 74.5 28 77.5 Z',
      ),
      shoutArmR: new Path2D(
        'M 76.5 85.5 C 87.5 79 89 66 82.5 56.5 L 75 60 C 79 67 77.5 74.5 72 77.5 Z',
      ),
      shoutPalmL: new Path2D(
        'M 18.2 57.5 C 15.8 51.5 17.8 45.2 21.8 45.4 C 24.4 45.5 26 49 25.6 54.5 L 24.2 58.6 Z',
      ),
      shoutPalmR: new Path2D(
        'M 81.8 57.5 C 84.2 51.5 82.2 45.2 78.2 45.4 C 75.6 45.5 74 49 74.4 54.5 L 75.8 58.6 Z',
      ),
      sungkemSleeveL: new Path2D(
        'M 22.5 83.5 Q 28 93.5 44.5 86.5 L 46.2 79.2 Q 33.5 82.5 26 75.5 Z',
      ),
      sungkemSleeveR: new Path2D(
        'M 77.5 83.5 Q 72 93.5 55.5 86.5 L 53.8 79.2 Q 66.5 82.5 74 75.5 Z',
      ),
      sungkemPalms: new Path2D(
        'M 50 65.5 C 46.2 67.2 44.2 74.5 45.2 83.2 L 50 86.2 L 54.8 83.2 C 55.8 74.5 53.8 67.2 50 65.5 Z',
      ),
    },
    maslum: {
      armSleeve: new Path2D('M 23 -4.8 L 46 -4 L 46 4 L 23 4.8 Z'),
      hand: new Path2D(
        'M 46 -3.3 L 54 -2.7 C 57.5 -2.3 58.5 -0.8 58.5 0 C 58.5 0.8 57.5 2.3 54 2.7 L 46 3.3 Z',
      ),
      fillingBase: new Path2D('M 27 89 Q 50 96 73 89 L 70 97 Q 50 103 30 97 Z'),
      body: new Path2D(
        'M 24.5 34 C 24.5 22 75.5 22 75.5 34 L 77.5 79 C 77.5 92 67 98 50 98 C 33 98 22.5 92 22.5 79 Z',
      ),
      foldSeam: new Path2D('M 23.8 66 Q 50 58 76.2 70 L 75.4 77.5 Q 50 66 24.4 74 Z'),
      foldHighlight: new Path2D('M 27 65.5 Q 50 58.2 73.5 69'),
      scarf: new Path2D('M 23 73 Q 50 81 77 73 L 75.5 79.5 Q 50 87 24.5 79.5 Z'),
      scarfTail: new Path2D('M 62 77 L 70 88 L 65 90 L 58 79 Z'),
      sweat: new Path2D(
        'M 71.5 34.5 C 74.4 39.2 75.2 42.4 72.6 44.2 C 70.2 45.6 67.8 43.4 68.8 40.5 Z',
      ),
      browL: new Path2D('M 33.5 37.5 Q 39 34 44.5 37.2'),
      browR: new Path2D('M 55.5 37.2 Q 61 34 66.5 37.5'),
      sungkemEyeL: new Path2D('M 33.6 45.8 Q 39 39.8 44.4 45.8'),
      sungkemEyeR: new Path2D('M 55.6 45.8 Q 61 39.8 66.4 45.8'),
      iketanKnot: new Path2D('M 73 22 Q 86 15 86.5 27 L 76 30 Z'),
      iketanCrown: new Path2D(
        'M 22.5 32.5 C 22.5 14 34 11.5 50 11.5 C 66 11.5 77.5 14 77.5 32.5 Q 50 26 22.5 32.5 Z',
      ),
      iketanDiamonds: new Path2D(
        'M 35 21 L 39 17 L 43 21 L 39 25 Z M 46 19.5 L 50 15.5 L 54 19.5 L 50 23.5 Z M 57 21 L 61 17 L 65 21 L 61 25 Z',
      ),
      iketanBand: new Path2D('M 21.8 31.5 Q 50 24.5 78.2 31.5 L 77 36.2 Q 50 29.8 23 36.2 Z'),
      shoutArmL: new Path2D(
        'M 24 81 C 13 75 11.5 63 18 54.5 L 25 58 C 21.5 64 22.8 71 28 74 Z',
      ),
      shoutArmR: new Path2D(
        'M 76 81 C 87 75 88.5 63 82 54.5 L 75 58 C 78.5 64 77.2 71 72 74 Z',
      ),
      shoutPalmL: new Path2D(
        'M 18.5 55.5 C 16.2 49.5 18.2 43.8 22.2 44 C 24.8 44.1 26.2 47.6 25.8 53 L 24.4 56.8 Z',
      ),
      shoutPalmR: new Path2D(
        'M 81.5 55.5 C 83.8 49.5 81.8 43.8 77.8 44 C 75.2 44.1 73.8 47.6 74.2 53 L 75.6 56.8 Z',
      ),
      sungkemSleeveL: new Path2D('M 23.5 81 Q 29 90.5 44.5 84 L 46.2 77 Q 34 80 27 73.5 Z'),
      sungkemSleeveR: new Path2D('M 76.5 81 Q 71 90.5 55.5 84 L 53.8 77 Q 66 80 73 73.5 Z'),
      sungkemPalms: new Path2D(
        'M 50 64.5 C 46.2 66.2 44.2 73.5 45.2 81.8 L 50 84.8 L 54.8 81.8 C 55.8 73.5 53.8 66.2 50 64.5 Z',
      ),
    },
    compass: {
      ne: new Path2D('M 50 50 L 67 33 L 54 48 Z'),
      sw: new Path2D('M 50 50 L 33 67 L 46 52 Z'),
      se: new Path2D('M 50 50 L 67 67 L 48 54 Z'),
      nw: new Path2D('M 50 50 L 33 33 L 52 46 Z'),
      n: new Path2D('M 50 15 L 54.5 46 L 50 50 L 45.5 46 Z'),
      s: new Path2D('M 50 85 L 54.5 54 L 50 50 L 45.5 54 Z'),
      e: new Path2D('M 85 50 L 54 54.5 L 50 50 L 54 45.5 Z'),
      w: new Path2D('M 15 50 L 46 54.5 L 50 50 L 46 45.5 Z'),
    },
  };
  return cachedStaticPaths;
}

interface MapGeometries {
  neighbors: { p: Path2D; label: string; labelPos: Point; highlight: boolean }[];
  seaWavesA: { p: Path2D; stroke: string; width: number }[];
  seaWavesB: { p: Path2D; stroke: string; width: number }[];
  contours: { p: Path2D; stroke: string; width: number }[];
  rivers: { p: Path2D; width: number }[];
  storyLandClip: Path2D;
  staticDistrictPaths: Map<string, Path2D>;
  bottomWaveBack: Path2D;
  bottomWaveBackLine: Path2D;
  bottomWaveFront: Path2D;
  bottomWaveFrontLine: Path2D;
}

let cachedMapGeometries: MapGeometries | null = null;

function getMapGeometries(): MapGeometries {
  if (cachedMapGeometries) return cachedMapGeometries;

  const staticDistrictPaths = new Map<string, Path2D>();
  const storyLandClip = new Path2D();
  for (const dist of SORTED_DISTRICTS) {
    const d = buildOrganicPolygonPath(dist.pts, new Set(), 0);
    const p = new Path2D(d);
    staticDistrictPaths.set(dist.id, p);
    storyLandClip.addPath(p);
  }

  cachedMapGeometries = {
    neighbors: ACTIVE_STORY.neighbors.map((n) => ({
      p: new Path2D(n.pathD),
      label: n.label,
      labelPos: n.labelPos,
      highlight: n.tone === 'highlight',
    })),
    seaWavesA: ACTIVE_STORY.seaWavesA.map((w) => ({
      p: new Path2D(w.d),
      stroke: w.stroke,
      width: w.width,
    })),
    seaWavesB: ACTIVE_STORY.seaWavesB.map((w) => ({
      p: new Path2D(w.d),
      stroke: w.stroke,
      width: w.width,
    })),
    contours: ACTIVE_STORY.contours.map((c) => ({
      p: new Path2D(c.d),
      stroke: c.stroke,
      width: c.width,
    })),
    rivers: ACTIVE_STORY.rivers.map((r) => ({
      p: new Path2D(r.d),
      width: r.width,
    })),
    storyLandClip,
    staticDistrictPaths,
    bottomWaveBack: new Path2D(
      'M0,78 C180,44 340,108 540,76 C740,44 910,104 1110,72 C1260,48 1360,72 1440,86 L1440,180 L0,180 Z',
    ),
    bottomWaveBackLine: new Path2D(
      'M0,78 C180,44 340,108 540,76 C740,44 910,104 1110,72 C1260,48 1360,72 1440,86',
    ),
    bottomWaveFront: new Path2D(
      'M0,108 C210,136 390,74 610,106 C820,136 1010,78 1220,108 C1330,124 1395,112 1440,100 L1440,180 L0,180 Z',
    ),
    bottomWaveFrontLine: new Path2D(
      'M0,108 C210,136 390,74 610,106 C820,136 1010,78 1220,108 C1330,124 1395,112 1440,100',
    ),
  };
  return cachedMapGeometries;
}

interface ViewportLayerCache {
  key: string;
  backdrop: OffscreenCanvasLike | null;
  vignette: OffscreenCanvasLike | null;
  compass: OffscreenCanvasLike | null;
  compassX: number;
  compassY: number;
  compassSize: number;
  footerScrim: OffscreenCanvasLike | null;
  footerScrimH: number;
  waveBack: OffscreenCanvasLike | null;
  waveFront: OffscreenCanvasLike | null;
  waveW: number;
  waveH: number;
  barGrad: CanvasGradient | null;
}

let viewportLayerCache: ViewportLayerCache | null = null;

interface MapStaticLayersCache {
  neighbors: OffscreenCanvasLike | null;
  coastalHalo: OffscreenCanvasLike | null;
  landOverlay: OffscreenCanvasLike | null;
  riversOverlay: OffscreenCanvasLike | null;
  landAndRivers: OffscreenCanvasLike | null;
}

let mapStaticLayersCache: MapStaticLayersCache | null = null;

interface SettledEraDistrictsCache {
  key: string;
  canvas: OffscreenCanvasLike;
  liftYs: Map<string, number>;
}

let settledEraDistrictsCache: SettledEraDistrictsCache | null = null;
let softCloudSprite: OffscreenCanvasLike | null | undefined = undefined;

function getSoftCloudSprite(): OffscreenCanvasLike | null {
  if (softCloudSprite !== undefined) return softCloudSprite;
  const size = 192;
  const r = size / 2;
  const c = createCacheCanvas(size, size);
  if (c) {
    const gctx = getCacheCtx(c);
    if (gctx) {
      const cg = gctx.createRadialGradient(r, r, 0, r, r, r);
      cg.addColorStop(0, 'rgba(224,242,254,0.08)');
      cg.addColorStop(0.65, 'rgba(224,242,254,0.03)');
      cg.addColorStop(1, 'rgba(224,242,254,0)');
      gctx.fillStyle = cg;
      gctx.beginPath();
      gctx.arc(r, r, r, 0, Math.PI * 2);
      gctx.fill();
      softCloudSprite = c;
      return softCloudSprite;
    }
  }
  softCloudSprite = null;
  return null;
}

const ctxGradientCache = new WeakMap<
  CanvasRenderingContext2D,
  {
    beskapGrad: CanvasGradient;
    blangkonGrad: CanvasGradient;
    skinGrad: CanvasGradient;
    shimmerGrad: CanvasGradient;
    lumpiaBodyGrad: CanvasGradient;
    lumpiaFoldGrad: CanvasGradient;
    iketanBatikGrad: CanvasGradient;
    daunBawangGrad: CanvasGradient;
  }
>();

function getCtxGradients(ctx: CanvasRenderingContext2D) {
  let cached = ctxGradientCache.get(ctx);
  if (cached) return cached;

  const beskapGrad = ctx.createLinearGradient(23, 71, 77, 100);
  beskapGrad.addColorStop(0, '#1b4358');
  beskapGrad.addColorStop(1, '#091f2c');

  const blangkonGrad = ctx.createLinearGradient(20, 10, 80, 38);
  blangkonGrad.addColorStop(0, '#945a37');
  blangkonGrad.addColorStop(1, '#4e2b18');

  const skinGrad = ctx.createRadialGradient(43, 38, 2, 50, 46.5, 30);
  skinGrad.addColorStop(0, '#ffe5cc');
  skinGrad.addColorStop(1, '#f0ba8e');

  const shimmerGrad = ctx.createLinearGradient(140, 140, 820, 610);
  shimmerGrad.addColorStop(0, 'rgba(255,210,63,0.95)');
  shimmerGrad.addColorStop(0.5, 'rgba(255,255,255,0.95)');
  shimmerGrad.addColorStop(1, 'rgba(52,211,153,0.95)');

  const lumpiaBodyGrad = ctx.createLinearGradient(32, 22, 70, 98);
  lumpiaBodyGrad.addColorStop(0, '#ffe19e');
  lumpiaBodyGrad.addColorStop(0.48, '#e89a38');
  lumpiaBodyGrad.addColorStop(1, '#a65214');

  const lumpiaFoldGrad = ctx.createLinearGradient(24, 58, 76, 78);
  lumpiaFoldGrad.addColorStop(0, '#f3b255');
  lumpiaFoldGrad.addColorStop(1, '#94430d');

  const iketanBatikGrad = ctx.createLinearGradient(22, 11, 78, 36);
  iketanBatikGrad.addColorStop(0, '#854724');
  iketanBatikGrad.addColorStop(1, '#3d1e0e');

  const daunBawangGrad = ctx.createLinearGradient(23, 73, 77, 87);
  daunBawangGrad.addColorStop(0, '#34d399');
  daunBawangGrad.addColorStop(1, '#059669');

  cached = {
    beskapGrad,
    blangkonGrad,
    skinGrad,
    shimmerGrad,
    lumpiaBodyGrad,
    lumpiaFoldGrad,
    iketanBatikGrad,
    daunBawangGrad,
  };
  ctxGradientCache.set(ctx, cached);
  return cached;
}

export function releaseMp4RendererCaches(): void {
  viewportLayerCache = null;
  mapStaticLayersCache = null;
  settledEraDistrictsCache = null;
  softCloudSprite = undefined;
  settledHeaderCache.clear();
  subtitleLayoutCache.clear();
}

function getMapStaticLayers(): MapStaticLayersCache {
  if (mapStaticLayersCache) return mapStaticLayersCache;

  const geom = getMapGeometries();
  const SCALE = 2; // 2000x1440 for crisp zoom up to 2x in 1000x720 map space
  const cw = 1000 * SCALE;
  const ch = 720 * SCALE;

  let neighbors: OffscreenCanvasLike | null = createCacheCanvas(cw, ch);
  if (neighbors) {
    const nctx = getCacheCtx(neighbors);
    if (nctx) {
      nctx.scale(SCALE, SCALE);
      nctx.lineJoin = 'round';
      nctx.lineWidth = 1.5;
      for (const n of geom.neighbors) {
        nctx.fillStyle = n.highlight
          ? LOCKED_PRESET.palette.neighborHighlightFill
          : LOCKED_PRESET.palette.neighborFill;
        nctx.strokeStyle = n.highlight
          ? LOCKED_PRESET.palette.neighborHighlightStroke
          : LOCKED_PRESET.palette.neighborStroke;
        nctx.fill(n.p);
        nctx.stroke(n.p);
      }
      nctx.font = '800 11px "Plus Jakarta Sans", sans-serif';
      nctx.textAlign = 'center';
      for (const n of geom.neighbors) {
        nctx.fillStyle = n.highlight ? 'rgba(253,164,175,0.8)' : 'rgba(148,197,219,0.55)';
        nctx.fillText(n.label, n.labelPos[0], n.labelPos[1]);
      }
    } else {
      neighbors = null;
    }
  }

  let coastalHalo: OffscreenCanvasLike | null = createCacheCanvas(cw, ch);
  if (coastalHalo) {
    const hctx = getCacheCtx(coastalHalo);
    if (hctx) {
      hctx.scale(SCALE, SCALE);
      hctx.translate(0, 1.5);
      hctx.lineJoin = 'round';
      hctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
      hctx.lineWidth = 10;
      for (const dist of SORTED_DISTRICTS) {
        hctx.stroke(geom.staticDistrictPaths.get(dist.id)!);
      }
      hctx.strokeStyle = 'rgba(255, 210, 63, 0.12)';
      hctx.lineWidth = 3.2;
      for (const dist of SORTED_DISTRICTS) {
        hctx.stroke(geom.staticDistrictPaths.get(dist.id)!);
      }
    } else {
      coastalHalo = null;
    }
  }

  let landOverlay: OffscreenCanvasLike | null = createCacheCanvas(cw, ch);
  if (landOverlay) {
    const lctx = getCacheCtx(landOverlay);
    if (lctx) {
      lctx.scale(SCALE, SCALE);
      lctx.translate(0, -3.8);
      lctx.clip(geom.storyLandClip);
      const sheen = lctx.createLinearGradient(230, 140, 770, 620);
      sheen.addColorStop(0, 'rgba(255, 248, 220, 0.09)');
      sheen.addColorStop(0.48, 'rgba(255, 255, 255, 0)');
      sheen.addColorStop(1, 'rgba(4, 17, 24, 0.08)');
      lctx.fillStyle = sheen;
      lctx.fillRect(120, 140, 760, 480);
      lctx.lineCap = 'round';
      lctx.lineJoin = 'round';
      for (const c of geom.contours) {
        lctx.strokeStyle = c.stroke;
        lctx.lineWidth = c.width;
        lctx.stroke(c.p);
      }
      lctx.font = '700 6.8px "JetBrains Mono", monospace';
      lctx.textAlign = 'center';
      lctx.lineWidth = 1.4;
      lctx.strokeStyle = 'rgba(48, 22, 6, 0.65)';
      lctx.fillStyle = 'rgba(245, 206, 118, 0.62)';
      for (const e of ACTIVE_STORY.elevationLabels) {
        lctx.strokeText(e.label, e.x, e.y);
        lctx.fillText(e.label, e.x, e.y);
      }
    } else {
      landOverlay = null;
    }
  }

  let riversOverlay: OffscreenCanvasLike | null = createCacheCanvas(cw, ch);
  if (riversOverlay) {
    const rctx = getCacheCtx(riversOverlay);
    if (rctx) {
      rctx.scale(SCALE, SCALE);
      rctx.translate(0, -3.2);
      rctx.globalAlpha = 0.48;
      rctx.strokeStyle = '#7dd3fc';
      rctx.lineCap = 'round';
      for (const r of geom.rivers) {
        rctx.lineWidth = r.width;
        rctx.stroke(r.p);
      }
    } else {
      riversOverlay = null;
    }
  }

  let landAndRivers: OffscreenCanvasLike | null = null;
  if (landOverlay && riversOverlay) {
    landAndRivers = createCacheCanvas(cw, ch);
    if (landAndRivers) {
      const lrCtx = getCacheCtx(landAndRivers);
      if (lrCtx) {
        lrCtx.drawImage(landOverlay as CanvasImageSource, 0, 0);
        lrCtx.drawImage(riversOverlay as CanvasImageSource, 0, 0);
      } else {
        landAndRivers = null;
      }
    }
  }

  mapStaticLayersCache = { neighbors, coastalHalo, landOverlay, riversOverlay, landAndRivers };
  return mapStaticLayersCache;
}

const settledHeaderCache = new Map<string, OffscreenCanvasLike>();

interface CachedSubtitleWord {
  word: string;
  idx: number;
  width: number;
  emphasis: SubtitleWordEmphasis;
}

interface CachedSubtitleLayout {
  lines: CachedSubtitleWord[][];
  spaceW: number;
  subMaxW: number;
  subLeft: number;
  fontSize: number;
  lineHeight: number;
  baseFont: string;
  boldFont: string;
  subBarGrad: CanvasGradient | null;
}

const subtitleLayoutCache = new Map<string, CachedSubtitleLayout>();

export interface EraMorphPrecomputed {
  activeEdges: Set<string>;
  edgeSeedMap: Map<string, number>;
  districtHasActiveEdge: Set<string>;
  specs: Map<
    string,
    {
      prevState: { isSplit: boolean; isAutonomous: boolean; isTransferred: boolean; fill: string };
      nextState: { isSplit: boolean; isAutonomous: boolean; isTransferred: boolean; fill: string };
      isSplittingHere: boolean;
      startElev: number;
      endElev: number;
      origin: Point;
      maxRadius: number;
    }
  >;
}

export function precomputeEraMorph(eraIndex: number, prevEraIndex: number): EraMorphPrecomputed {
  const era = ERAS[eraIndex];
  const activeEdges = new Set<string>();
  const edgeSeedMap = new Map<string, number>();

  era.splitSeams.forEach((seam) => {
    for (let i = 0; i < seam.points.length - 1; i++) {
      const key = edgeKey(seam.points[i], seam.points[i + 1]);
      activeEdges.add(key);
      edgeSeedMap.set(key, i % 2 === 0 ? 1 : -1);
    }
  });

  const districtHasActiveEdge = new Set<string>();
  SORTED_DISTRICTS.forEach((dist) => {
    for (let i = 0; i < dist.pts.length; i++) {
      const a = dist.pts[i];
      const b = dist.pts[(i + 1) % dist.pts.length];
      if (activeEdges.has(edgeKey(a, b))) {
        districtHasActiveEdge.add(dist.id);
        break;
      }
    }
  });

  const specs = new Map<
    string,
    {
      prevState: { isSplit: boolean; isAutonomous: boolean; isTransferred: boolean; fill: string };
      nextState: { isSplit: boolean; isAutonomous: boolean; isTransferred: boolean; fill: string };
      isSplittingHere: boolean;
      startElev: number;
      endElev: number;
      origin: Point;
      maxRadius: number;
    }
  >();

  for (const dist of SORTED_DISTRICTS) {
    const prevState = getDistrictStateAtEra(dist, prevEraIndex);
    const nextState = getDistrictStateAtEra(dist, eraIndex);
    const isSplittingHere = !prevState.isSplit && nextState.isSplit;
    const parent = dist.parentId ? DISTRICT_BY_ID.get(dist.parentId) : undefined;
    const startElev =
      !prevState.isSplit && parent ? getElevationFactor(parent) : getElevationFactor(dist);
    const endElev =
      !nextState.isSplit && parent ? getElevationFactor(parent) : getElevationFactor(dist);
    const { origin, maxRadius } = isSplittingHere
      ? findDistrictRevealOrigin(dist, era)
      : { origin: dist.labelPos, maxRadius: 80 };

    specs.set(dist.id, {
      prevState,
      nextState,
      isSplittingHere,
      startElev,
      endElev,
      origin,
      maxRadius,
    });
  }

  return { activeEdges, edgeSeedMap, districtHasActiveEdge, specs };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function drawNarratorMascotCanvas(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  sizePx: number,
  timeSec: number,
  talking: boolean,
  amplitude: number,
  pointingAngle: number | null,
  lookX: number,
  lookY: number,
  pose: MascotPose = 'point',
) {
  const isSungkem = pose === 'sungkem';
  const isShout = pose === 'shout';
  const amp = talking ? Math.min(1, Math.max(0, amplitude)) : isShout ? 0.55 : 0;
  const lx = isSungkem || isShout ? 0 : Math.max(-1, Math.min(1, lookX));
  const ly = isSungkem ? 0.28 : isShout ? -0.15 : Math.max(-1, Math.min(1, lookY));

  const floatPhase = (timeSec % 3.2) / 3.2;
  const floatWave = Math.sin(floatPhase * Math.PI * 2 - Math.PI / 2) * 0.5 + 0.5;
  const sungkemWave = Math.sin(((timeSec % 2.4) / 2.4) * Math.PI * 2 - Math.PI / 2) * 0.5 + 0.5;
  const shoutPhase = ((timeSec % 0.44) / 0.44) * Math.PI * 2;
  const shoutJump = isShout ? (Math.sin(shoutPhase * 2 - Math.PI / 2) * 0.5 + 0.5) * -9.5 : 0;
  const shoutTiltDeg = isShout ? Math.sin(shoutPhase) * 6.2 : 0;
  const shoutJitterX = isShout ? Math.sin(shoutPhase) * -2.8 : 0;
  const shoutPopScale = isShout ? 1 + (Math.sin(shoutPhase * 2 - Math.PI / 2) * 0.5 + 0.5) * 0.065 : 1;

  const floatY = isShout ? shoutJump : isSungkem ? 3 * sungkemWave : -7 * floatWave;
  const floatRot = isShout
    ? (shoutTiltDeg * Math.PI) / 180
    : isSungkem
      ? (4.5 * sungkemWave * Math.PI) / 180
      : ((-3 + 6 * floatWave) * Math.PI) / 180;

  ctx.save();
  ctx.translate(x + shoutJitterX, y + floatY);
  ctx.rotate(floatRot);
  ctx.scale(shoutPopScale, shoutPopScale);

  // Map 100x108 viewBox onto sizePx x (sizePx * 1.08)
  const scale = sizePx / 100;
  ctx.translate(-sizePx / 2, -(sizePx * 1.08) / 2);
  ctx.scale(scale, scale);

  const { beskapGrad, blangkonGrad, skinGrad } = getCtxGradients(ctx);
  const paths = getStaticPaths().mascot;

  // Pointing arm (hidden during sungkem and shout poses, or when pointingAngle is null)
  if (!isSungkem && !isShout && pointingAngle !== null && Number.isFinite(pointingAngle)) {
    const nudge = Math.sin((timeSec / 0.85) * Math.PI * 2) * 2.25 + 2.25;
    ctx.save();
    ctx.translate(50, 76);
    ctx.rotate((pointingAngle * Math.PI) / 180);
    ctx.translate(nudge, 0);

    ctx.save();
    ctx.strokeStyle = 'rgba(255,210,63,0.72)';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(56, 0);
    ctx.lineTo(78, 0);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = beskapGrad;
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.fill(paths.armSleeve);
    ctx.stroke(paths.armSleeve);

    ctx.strokeStyle = '#ffd23f';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(45, -4.2);
    ctx.lineTo(45, 4.2);
    ctx.stroke();

    ctx.fillStyle = '#fbd1a7';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 2;
    ctx.fill(paths.hand);
    ctx.stroke(paths.hand);

    ctx.fillStyle = '#ffd23f';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(58.5, 0, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // Torso
  ctx.save();
  ctx.translate(lx * 0.9, ly * 0.6);
  ctx.fillStyle = '#7c4a2d';
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 1.2;
  ctx.fill(paths.sash);
  ctx.stroke(paths.sash);

  ctx.fillStyle = beskapGrad;
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 2.2;
  ctx.lineJoin = 'round';
  ctx.fill(paths.jacket);
  ctx.stroke(paths.jacket);

  ctx.strokeStyle = 'rgba(255, 210, 63, 0.75)';
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'round';
  ctx.stroke(paths.lapel);

  ctx.fillStyle = '#0a2330';
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 1.6;
  ctx.fill(paths.collar);
  ctx.stroke(paths.collar);

  ctx.fillStyle = '#ffd23f';
  for (const cy of [81, 87, 93]) {
    ctx.beginPath();
    ctx.arc(50, cy, 1.7, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Mondolan knot
  const headCheerY = (isSungkem ? 3.4 : isShout ? -2.2 : 0) - amp * (isShout ? 2.0 : 1.4);
  ctx.save();
  ctx.translate(-lx * 4.4, ly * 1.4 + (isShout ? -4.5 : 0));
  ctx.globalAlpha = Math.abs(lx) > 0.18 ? 0.94 : 0.55;
  ctx.fillStyle = '#5c341d';
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.ellipse(52 - lx * 14, 33, 8, 7, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Ears
  ctx.save();
  ctx.translate(-lx * 1.4, ly * 0.9 + headCheerY * 0.7);
  ctx.fillStyle = '#f0ba8e';
  ctx.strokeStyle = '#071e29';
  ctx.lineWidth = 2;
  for (const ex of [20.5, 79.5]) {
    ctx.beginPath();
    ctx.arc(ex, 48, 5.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();

  // Head base
  ctx.save();
  ctx.translate(lx * 1.7, ly * 1.3 + headCheerY);
  ctx.fillStyle = skinGrad;
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.ellipse(50, 46.5, 28.5, 26.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Face features
  ctx.save();
  ctx.translate(lx * 5.1, ly * 3.9 + headCheerY * 0.85);

  const blushOpacity = (isSungkem ? 0.56 : isShout ? 0.62 : 0.42) + amp * 0.32;
  const blushScale = 1 + amp * 0.14;
  for (const [cx, lines] of [
    [32.5, [[30.5, 54.8, 32, 52.4], [33.2, 54.8, 34.7, 52.4]]],
    [67.5, [[65.3, 54.8, 66.8, 52.4], [68, 54.8, 69.5, 52.4]]],
  ] as [number, number[][]][]) {
    ctx.save();
    ctx.globalAlpha = blushOpacity;
    ctx.translate(cx, 53.5);
    ctx.scale(blushScale, blushScale);
    ctx.translate(-cx, -53.5);
    ctx.fillStyle = '#ff6b81';
    ctx.beginPath();
    ctx.ellipse(cx, 53.5, 5.8, 3.8, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineWidth = 0.9;
    ctx.lineCap = 'round';
    for (const [x1, y1, x2, y2] of lines) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Cartoon sweat drop on temple during shocked scream
  if (isShout) {
    ctx.fillStyle = '#7dd3fc';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 1.4;
    ctx.lineJoin = 'round';
    ctx.fill(paths.sweat);
    ctx.stroke(paths.sweat);
  }

  // Eyebrows
  const eyebrowLift = isShout ? -5.2 - amp * 2.4 : -amp * 2.8;
  const eyebrowBounce = ((isShout ? 18 : amp * 4.5) * Math.PI) / 180;
  ctx.save();
  ctx.translate(0, eyebrowLift);
  ctx.strokeStyle = '#3d2112';
  ctx.lineWidth = isShout ? 2.6 : 2.3;
  ctx.lineCap = 'round';
  ctx.save();
  ctx.translate(39, 37);
  ctx.rotate(-eyebrowBounce);
  ctx.translate(-39, -37);
  ctx.stroke(paths.browL);
  ctx.restore();
  ctx.save();
  ctx.translate(61, 37);
  ctx.rotate(eyebrowBounce);
  ctx.translate(-61, -37);
  ctx.stroke(paths.browR);
  ctx.restore();
  ctx.restore();

  // Wide bulging shock eyes (shout), warm closed smiling eyes (sungkem), or blinking eyes
  if (isSungkem) {
    ctx.save();
    ctx.strokeStyle = '#2d170c';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.stroke(paths.sungkemEyeL);
    ctx.stroke(paths.sungkemEyeR);
    ctx.restore();
  } else if (isShout) {
    ctx.save();
    for (const ex of [38.5, 61.5]) {
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#071e29';
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      ctx.ellipse(ex, 44.8, 6.6, 7.4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#071e29';
      ctx.beginPath();
      ctx.arc(ex, 45.2, 1.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(ex + 2.1, 42.4, 1.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  } else {
    const blinkCycle = (timeSec % 4) / 4;
    const blinkScaleY =
      blinkCycle > 0.92 ? 1 - 0.9 * Math.sin(((blinkCycle - 0.92) / 0.08) * Math.PI) : 1;
    ctx.save();
    ctx.translate(50, 46.2);
    ctx.scale(1, blinkScaleY);
    ctx.translate(-50, -46.2);

    ctx.fillStyle = '#ffffff';
    for (const ex of [39, 61]) {
      ctx.beginPath();
      ctx.ellipse(ex, 46.2, 5.2, 5.9, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.save();
    ctx.translate(lx * 1.9, ly * 1.5);
    ctx.fillStyle = '#071e29';
    for (const ex of [39, 61]) {
      ctx.beginPath();
      ctx.arc(ex, 46.6, 3.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#ffffff';
    for (const ex of [40.3, 62.3]) {
      ctx.beginPath();
      ctx.arc(ex, 44.9, 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#bae6fd';
    for (const ex of [37.6, 59.6]) {
      ctx.beginPath();
      ctx.arc(ex, 48.2, 0.7, 0, Math.PI * 2);
      ctx.fill();
    }

    const sparkleScale = (talking ? 0.85 + amp * 0.55 : 0.45) * 0.62;
    const sparkleOpacity = talking ? 0.55 + amp * 0.45 : 0.25;
    ctx.globalAlpha = sparkleOpacity;
    ctx.fillStyle = '#fffbeb';
    for (const ex of [39, 61]) {
      ctx.save();
      ctx.translate(ex, 44.8);
      ctx.scale(sparkleScale, sparkleScale);
      ctx.fill(paths.eyeSparkleCentered);
      ctx.restore();
    }
    ctx.restore();
    ctx.restore();
  }

  // Nose
  ctx.strokeStyle = '#c98b5b';
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'round';
  ctx.stroke(paths.nose);

  // Screaming giant mouth (shout) OR Expressive Mouth
  if (isShout) {
    const rx = 7.2 + amp * 2.1;
    const ry = 5.4 + amp * 3.5;
    ctx.save();
    ctx.fillStyle = '#071e29';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.ellipse(50, 61.2, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(50 - rx * 0.68, 61.2 - ry * 0.56);
    ctx.quadraticCurveTo(50, 61.2 - ry * 0.88, 50 + rx * 0.68, 61.2 - ry * 0.56);
    ctx.lineTo(50 + rx * 0.52, 61.2 - ry * 0.34);
    ctx.lineTo(50 - rx * 0.52, 61.2 - ry * 0.34);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#ff6b81';
    ctx.beginPath();
    ctx.ellipse(50, 61.2 + ry * 0.42, rx * 0.56, ry * 0.36, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  } else {
    const mouthDrop = (isSungkem ? 61.2 : 59.5) + amp * 4.2;
    const mouthWidthOffset = amp * 1.3;
    const talkPulse = talking && amp > 0.04 ? Math.sin((timeSec / 0.14) * Math.PI) * 0.5 + 0.5 : 0;
    const mouthScaleY = 1 + amp * (0.14 + talkPulse * 0.58);
    const mouthScaleX = 1 + amp * (0.03 - talkPulse * 0.09);

    ctx.save();
    ctx.translate(50, 57.5);
    ctx.scale(mouthScaleX, mouthScaleY);
    ctx.translate(-50, -57.5);
    const leftX = 42.2 - mouthWidthOffset;
    const rightX = 57.8 + mouthWidthOffset;
    ctx.beginPath();
    ctx.moveTo(leftX, 56.2);
    ctx.quadraticCurveTo(50, mouthDrop, rightX, 56.2);
    if (amp > 0.14) {
      ctx.quadraticCurveTo(50, 55.2, leftX, 56.2);
      ctx.closePath();
      ctx.fillStyle = '#071e29';
      ctx.fill();
    }
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 2.3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore(); // end face features

  // Tilted Blangkon (jumps upward in shock!)
  const blangkonShiftY = ly * 1.9 + headCheerY * 1.1 + (isShout ? -6.2 - amp * 2.6 : 0);
  const blangkonTilt =
    (((isShout ? -14.5 : isSungkem ? -4.2 : -7.5) + lx * 4.2 + amp * (isShout ? 2.8 : 1.2)) *
      Math.PI) /
    180;
  ctx.save();
  ctx.translate(lx * 2.7, blangkonShiftY);
  ctx.translate(50, 35);
  ctx.rotate(blangkonTilt);
  ctx.translate(-50, -35);

  ctx.fillStyle = blangkonGrad;
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.fill(paths.blangkonCrown);
  ctx.stroke(paths.blangkonCrown);

  ctx.fillStyle = 'rgba(255, 210, 63, 0.32)';
  ctx.fill(paths.blangkonDiamonds);

  ctx.fillStyle = '#63361e';
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 1.4;
  ctx.fill(paths.blangkonBand);
  ctx.stroke(paths.blangkonBand);

  ctx.strokeStyle = 'rgba(255, 210, 63, 0.55)';
  ctx.lineWidth = 1;
  ctx.stroke(paths.blangkonStitch);

  ctx.fillStyle = '#ffd23f';
  ctx.strokeStyle = '#4e2b18';
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.arc(50, 30.8, 2.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Crisp comic shock starburst lines + ?! (zero radial glow)
  if (isShout) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#ffd23f';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(15, 22);
    ctx.lineTo(7, 14);
    ctx.moveTo(85, 22);
    ctx.lineTo(93, 14);
    ctx.stroke();

    ctx.strokeStyle = '#ff5a5f';
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    ctx.moveTo(21, 12);
    ctx.lineTo(17, 3);
    ctx.moveTo(79, 12);
    ctx.lineTo(83, 3);
    ctx.stroke();

    ctx.font = '900 16px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 3.2;
    ctx.strokeText('?!', 88, 6);
    ctx.fillStyle = '#ff5a5f';
    ctx.fillText('?!', 88, 6);
    ctx.restore();
  } else {
    ctx.font = '700 12px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffd23f';
    ctx.fillText('✦', 84, 17);
    ctx.font = '700 9.5px "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = 'rgba(186,230,253,0.78)';
    ctx.fillText('✦', 16, 22);
  }

  // Heboh Hands-on-Cheeks Shock Beskap Arms (😱)
  if (isShout) {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.fillStyle = beskapGrad;
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 2;

    ctx.fill(paths.shoutArmL);
    ctx.stroke(paths.shoutArmL);
    ctx.fill(paths.shoutArmR);
    ctx.stroke(paths.shoutArmR);

    ctx.strokeStyle = '#ffd23f';
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(17.5, 56.5);
    ctx.lineTo(25, 60);
    ctx.moveTo(82.5, 56.5);
    ctx.lineTo(75, 60);
    ctx.stroke();

    ctx.fillStyle = '#ffe0c2';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 1.9;
    ctx.fill(paths.shoutPalmL);
    ctx.stroke(paths.shoutPalmL);
    ctx.fill(paths.shoutPalmR);
    ctx.stroke(paths.shoutPalmR);
    ctx.restore();
  }

  // Javanese Sungkem Sleeves & Pressed Sembah Palms in Front of Chest
  if (isSungkem) {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.fillStyle = beskapGrad;
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 2;

    ctx.fill(paths.sungkemSleeveL);
    ctx.stroke(paths.sungkemSleeveL);
    ctx.fill(paths.sungkemSleeveR);
    ctx.stroke(paths.sungkemSleeveR);

    ctx.strokeStyle = '#ffd23f';
    ctx.lineWidth = 2.1;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(44.2, 86.5);
    ctx.lineTo(46.2, 79.2);
    ctx.moveTo(55.8, 86.5);
    ctx.lineTo(53.8, 79.2);
    ctx.stroke();

    ctx.fillStyle = '#ffe0c2';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 1.9;
    ctx.fill(paths.sungkemPalms);
    ctx.stroke(paths.sungkemPalms);

    ctx.strokeStyle = '#c98b5b';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(50, 66.6);
    ctx.lineTo(50, 85.2);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

function drawMasLumMascotCanvas(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  sizePx: number,
  timeSec: number,
  talking: boolean,
  amplitude: number,
  pointingAngle: number | null,
  lookX: number,
  lookY: number,
  pose: MascotPose = 'point',
) {
  const isSungkem = pose === 'sungkem';
  const isShout = pose === 'shout';
  const amp = talking ? Math.min(1, Math.max(0, amplitude)) : isShout ? 0.55 : 0;
  const lx = isSungkem || isShout ? 0 : Math.max(-1, Math.min(1, lookX));
  const ly = isSungkem ? 0.28 : isShout ? -0.15 : Math.max(-1, Math.min(1, lookY));

  const floatPhase = ((timeSec + 0.55) % 3.2) / 3.2;
  const floatWave = Math.sin(floatPhase * Math.PI * 2 - Math.PI / 2) * 0.5 + 0.5;
  const sungkemWave = Math.sin(((timeSec % 2.4) / 2.4) * Math.PI * 2 - Math.PI / 2) * 0.5 + 0.5;
  const shoutPhase = ((timeSec % 0.44) / 0.44) * Math.PI * 2;
  const shoutJump = isShout ? (Math.sin(shoutPhase * 2 - Math.PI / 2) * 0.5 + 0.5) * -9.5 : 0;
  const shoutTiltDeg = isShout ? Math.sin(shoutPhase) * 6.2 : 0;
  const shoutJitterX = isShout ? Math.sin(shoutPhase) * -2.8 : 0;
  const shoutPopScale = isShout ? 1 + (Math.sin(shoutPhase * 2 - Math.PI / 2) * 0.5 + 0.5) * 0.065 : 1;

  const floatY = isShout ? shoutJump : isSungkem ? 3 * sungkemWave : -7 * floatWave;
  const floatRot = isShout
    ? (shoutTiltDeg * Math.PI) / 180
    : isSungkem
      ? (4.5 * sungkemWave * Math.PI) / 180
      : ((-3 + 6 * floatWave) * Math.PI) / 180;

  ctx.save();
  ctx.translate(x + shoutJitterX, y + floatY);
  ctx.rotate(floatRot);
  ctx.scale(shoutPopScale, shoutPopScale);

  const scale = sizePx / 100;
  ctx.translate(-sizePx / 2, -(sizePx * 1.08) / 2);
  ctx.scale(scale, scale);

  const { lumpiaBodyGrad, lumpiaFoldGrad, iketanBatikGrad, daunBawangGrad } = getCtxGradients(ctx);
  const staticPaths = getStaticPaths();
  const paths = staticPaths.maslum;
  const eyeSparkle = staticPaths.mascot.eyeSparkleCentered;

  // Ground shadow ellipse
  ctx.fillStyle = 'rgba(2, 9, 16, 0.44)';
  ctx.beginPath();
  ctx.ellipse(50, 103, isShout ? 18 : 22, isShout ? 3.4 : 4.2, 0, 0, Math.PI * 2);
  ctx.fill();

  // Animated crispy lumpia pointing arm
  if (!isSungkem && !isShout && pointingAngle !== null && Number.isFinite(pointingAngle)) {
    const nudge = Math.sin((timeSec / 0.85) * Math.PI * 2) * 2.25 + 2.25;
    ctx.save();
    ctx.translate(50, 74);
    ctx.rotate((pointingAngle * Math.PI) / 180);
    ctx.translate(nudge, 0);

    ctx.save();
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.78)';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(56, 0);
    ctx.lineTo(78, 0);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = '#e89a38';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 2.1;
    ctx.lineJoin = 'round';
    ctx.fill(paths.armSleeve);
    ctx.stroke(paths.armSleeve);

    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(44, -4);
    ctx.lineTo(44, 4);
    ctx.stroke();

    ctx.fillStyle = '#ffe19e';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 2;
    ctx.fill(paths.hand);
    ctx.stroke(paths.hand);

    ctx.fillStyle = '#ffd23f';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(58.5, 0, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  const headCheerY = (isSungkem ? 3.4 : isShout ? -2.2 : 0) - amp * (isShout ? 2.0 : 1.4);

  // Crispy Golden Lumpia Body Cylinder
  ctx.save();
  ctx.translate(lx * 1.7, ly * 1.3 + headCheerY);

  ctx.fillStyle = '#7c3810';
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 1.3;
  ctx.fill(paths.fillingBase);
  ctx.stroke(paths.fillingBase);

  ctx.fillStyle = lumpiaBodyGrad;
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 2.5;
  ctx.lineJoin = 'round';
  ctx.fill(paths.body);
  ctx.stroke(paths.body);

  ctx.save();
  ctx.globalAlpha = 0.88;
  ctx.fillStyle = lumpiaFoldGrad;
  ctx.strokeStyle = '#7c3810';
  ctx.lineWidth = 1.3;
  ctx.fill(paths.foldSeam);
  ctx.stroke(paths.foldSeam);
  ctx.restore();

  ctx.strokeStyle = 'rgba(255, 243, 196, 0.55)';
  ctx.lineWidth = 1.1;
  ctx.lineCap = 'round';
  ctx.stroke(paths.foldHighlight);

  ctx.save();
  ctx.fillStyle = '#fde68a';
  ctx.globalAlpha = 0.7;
  ctx.beginPath();
  ctx.arc(31, 79, 1.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(62, 74, 1.1, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#9a4b10';
  ctx.globalAlpha = 0.55;
  ctx.beginPath();
  ctx.arc(67, 83, 1.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 0.5;
  ctx.beginPath();
  ctx.arc(37, 86, 1.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Emerald Daun Bawang Scarf Knot
  ctx.lineJoin = 'round';
  ctx.fillStyle = daunBawangGrad;
  ctx.strokeStyle = '#071e29';
  ctx.lineWidth = 1.6;
  ctx.fill(paths.scarf);
  ctx.stroke(paths.scarf);

  ctx.fillStyle = '#34d399';
  ctx.lineWidth = 1.4;
  ctx.fill(paths.scarfTail);
  ctx.stroke(paths.scarfTail);

  ctx.fillStyle = '#ffd23f';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.arc(60, 78, 3.1, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Expressive Face on the Crispy Lumpia
  ctx.save();
  ctx.translate(lx * 5.1, ly * 3.9 + headCheerY * 0.85);

  const blushOpacity = (isSungkem ? 0.56 : isShout ? 0.62 : 0.42) + amp * 0.32;
  const blushScale = 1 + amp * 0.14;
  for (const cx of [32.5, 67.5]) {
    ctx.save();
    ctx.globalAlpha = blushOpacity;
    ctx.translate(cx, 52.5);
    ctx.scale(blushScale, blushScale);
    ctx.fillStyle = '#ff6b81';
    ctx.beginPath();
    ctx.ellipse(0, 0, 5.6, 3.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  if (isShout) {
    ctx.fillStyle = '#7dd3fc';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 1.4;
    ctx.lineJoin = 'round';
    ctx.fill(paths.sweat);
    ctx.stroke(paths.sweat);
  }

  // Eyebrows
  const eyebrowLift = isShout ? -5.2 - amp * 2.4 : -amp * 2.8;
  const eyebrowBounce = ((isShout ? 18 : amp * 4.5) * Math.PI) / 180;
  ctx.save();
  ctx.translate(0, eyebrowLift);
  ctx.strokeStyle = '#4a2109';
  ctx.lineWidth = isShout ? 2.7 : 2.4;
  ctx.lineCap = 'round';
  ctx.save();
  ctx.translate(39, 36.5);
  ctx.rotate(-eyebrowBounce);
  ctx.translate(-39, -36.5);
  ctx.stroke(paths.browL);
  ctx.restore();
  ctx.save();
  ctx.translate(61, 36.5);
  ctx.rotate(eyebrowBounce);
  ctx.translate(-61, -36.5);
  ctx.stroke(paths.browR);
  ctx.restore();
  ctx.restore();

  // Eyes
  if (isSungkem) {
    ctx.save();
    ctx.strokeStyle = '#3b1906';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.stroke(paths.sungkemEyeL);
    ctx.stroke(paths.sungkemEyeR);
    ctx.restore();
  } else if (isShout) {
    ctx.save();
    for (const ex of [38.5, 61.5]) {
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#071e29';
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      ctx.ellipse(ex, 44.2, 6.5, 7.3, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#071e29';
      ctx.beginPath();
      ctx.arc(ex, 44.6, 1.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(ex + 2.1, 41.8, 1.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  } else {
    const blinkCycle = ((timeSec + 1.3) % 4) / 4;
    const blinkScaleY =
      blinkCycle > 0.92 ? 1 - 0.9 * Math.sin(((blinkCycle - 0.92) / 0.08) * Math.PI) : 1;
    ctx.save();
    ctx.translate(50, 45.2);
    ctx.scale(1, blinkScaleY);
    ctx.translate(-50, -45.2);

    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 1.1;
    for (const ex of [39, 61]) {
      ctx.beginPath();
      ctx.ellipse(ex, 45.2, 5.1, 5.8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.save();
    ctx.translate(lx * 1.9, ly * 1.5);
    ctx.fillStyle = '#071e29';
    for (const ex of [39, 61]) {
      ctx.beginPath();
      ctx.arc(ex, 45.6, 3.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#ffffff';
    for (const ex of [40.3, 62.3]) {
      ctx.beginPath();
      ctx.arc(ex, 43.9, 1.4, 0, Math.PI * 2);
      ctx.fill();
    }

    const sparkleScale = (talking ? 0.85 + amp * 0.55 : 0.45) * 0.62;
    const sparkleOpacity = talking ? 0.55 + amp * 0.45 : 0.25;
    ctx.globalAlpha = sparkleOpacity;
    ctx.fillStyle = '#fffbeb';
    for (const ex of [39, 61]) {
      ctx.save();
      ctx.translate(ex, 43.8);
      ctx.scale(sparkleScale, sparkleScale);
      ctx.fill(eyeSparkle);
      ctx.restore();
    }
    ctx.restore();
    ctx.restore();
  }

  // Mouth
  if (isShout) {
    const rx = 7.2 + amp * 2.1;
    const ry = 5.4 + amp * 3.5;
    ctx.save();
    ctx.fillStyle = '#071e29';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.ellipse(50, 59.8, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(50 - rx * 0.68, 59.8 - ry * 0.56);
    ctx.quadraticCurveTo(50, 59.8 - ry * 0.88, 50 + rx * 0.68, 59.8 - ry * 0.56);
    ctx.lineTo(50 + rx * 0.52, 59.8 - ry * 0.34);
    ctx.lineTo(50 - rx * 0.52, 59.8 - ry * 0.34);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#ff6b81';
    ctx.beginPath();
    ctx.ellipse(50, 59.8 + ry * 0.42, rx * 0.56, ry * 0.36, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  } else {
    const lumMouthY = isSungkem ? 58.2 : 55.2;
    const lumMouthDrop = (isSungkem ? 62.6 : 60.2) + amp * 4.2;
    const mouthWidthOffset = amp * 1.3;
    const talkPulse = talking && amp > 0.04 ? Math.sin((timeSec / 0.14) * Math.PI) * 0.5 + 0.5 : 0;
    const mouthScaleY = 1 + amp * (0.14 + talkPulse * 0.58);
    const mouthScaleX = 1 + amp * (0.03 - talkPulse * 0.09);

    ctx.save();
    ctx.translate(50, 56.8);
    ctx.scale(mouthScaleX, mouthScaleY);
    ctx.translate(-50, -56.8);
    const leftX = 42.2 - mouthWidthOffset;
    const rightX = 57.8 + mouthWidthOffset;
    ctx.beginPath();
    ctx.moveTo(leftX, lumMouthY);
    ctx.quadraticCurveTo(50, lumMouthDrop, rightX, lumMouthY);
    if (amp > 0.14) {
      ctx.quadraticCurveTo(50, lumMouthY - 1, leftX, lumMouthY);
      ctx.closePath();
      ctx.fillStyle = '#071e29';
      ctx.fill();
    }
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 2.3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore(); // end face features

  // Expressive Peci / Iketan Batik Khas Semarang
  const blangkonShiftY = ly * 1.9 + headCheerY * 1.1 + (isShout ? -6.2 - amp * 2.6 : 0);
  const blangkonTilt =
    (((isShout ? -14.5 : isSungkem ? -4.2 : 6.5) + lx * 4.2 + amp * (isShout ? 2.8 : 1.2)) *
      Math.PI) /
    180;
  ctx.save();
  ctx.translate(lx * 2.7, blangkonShiftY);
  ctx.translate(50, 30);
  ctx.rotate(blangkonTilt);
  ctx.translate(-50, -30);

  ctx.lineJoin = 'round';
  ctx.fillStyle = '#5e2f16';
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 1.6;
  ctx.fill(paths.iketanKnot);
  ctx.stroke(paths.iketanKnot);

  ctx.fillStyle = iketanBatikGrad;
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 2;
  ctx.fill(paths.iketanCrown);
  ctx.stroke(paths.iketanCrown);

  ctx.fillStyle = 'rgba(255, 210, 63, 0.36)';
  ctx.fill(paths.iketanDiamonds);

  ctx.fillStyle = '#6e381c';
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 1.4;
  ctx.fill(paths.iketanBand);
  ctx.stroke(paths.iketanBand);

  ctx.fillStyle = '#34d399';
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(50, 29.2, 2.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Comic Shock Starburst + ?! OR Sparkles
  if (isShout) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#ffd23f';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(15, 22);
    ctx.lineTo(7, 14);
    ctx.moveTo(85, 22);
    ctx.lineTo(93, 14);
    ctx.stroke();

    ctx.strokeStyle = '#ff5a5f';
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    ctx.moveTo(21, 12);
    ctx.lineTo(17, 3);
    ctx.moveTo(79, 12);
    ctx.lineTo(83, 3);
    ctx.stroke();

    ctx.font = '900 16px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 3.2;
    ctx.strokeText('?!', 13, 7);
    ctx.fillStyle = '#ff5a5f';
    ctx.fillText('?!', 13, 7);
    ctx.restore();
  } else {
    ctx.font = '700 11.5px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#34d399';
    ctx.fillText('✦', 84, 17);
    ctx.font = '700 9.5px "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = 'rgba(255, 210, 63, 0.82)';
    ctx.fillText('✦', 16, 22);
  }

  // Panicked Hands-on-Cheeks Pose
  if (isShout) {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.fillStyle = '#e89a38';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 2;
    ctx.fill(paths.shoutArmL);
    ctx.stroke(paths.shoutArmL);
    ctx.fill(paths.shoutArmR);
    ctx.stroke(paths.shoutArmR);

    ctx.fillStyle = '#ffe19e';
    ctx.lineWidth = 1.9;
    ctx.fill(paths.shoutPalmL);
    ctx.stroke(paths.shoutPalmL);
    ctx.fill(paths.shoutPalmR);
    ctx.stroke(paths.shoutPalmR);
    ctx.restore();
  }

  // Sungkem Closing Pose
  if (isSungkem) {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.fillStyle = '#e89a38';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 2;
    ctx.fill(paths.sungkemSleeveL);
    ctx.stroke(paths.sungkemSleeveL);
    ctx.fill(paths.sungkemSleeveR);
    ctx.stroke(paths.sungkemSleeveR);

    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2.1;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(44.2, 84);
    ctx.lineTo(46.2, 77);
    ctx.moveTo(55.8, 84);
    ctx.lineTo(53.8, 77);
    ctx.stroke();

    ctx.fillStyle = '#ffe19e';
    ctx.strokeStyle = '#071e29';
    ctx.lineWidth = 1.9;
    ctx.fill(paths.sungkemPalms);
    ctx.stroke(paths.sungkemPalms);

    ctx.strokeStyle = '#9a4b10';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(50, 65.8);
    ctx.lineTo(50, 83.8);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

function drawCompassRoseAtOrigin(ctx: CanvasRenderingContext2D, size: number) {
  const cp = getStaticPaths().compass;
  const s = size / 100;

  ctx.save();
  ctx.globalAlpha = 0.8;
  ctx.scale(s, s);

  ctx.save();
  ctx.strokeStyle = 'rgba(186,230,253,0.22)';
  ctx.lineWidth = 0.9;
  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  ctx.arc(50, 50, 38, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  ctx.strokeStyle = 'rgba(186,230,253,0.18)';
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.arc(50, 50, 27, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = 'rgba(186,230,253,0.25)';
  ctx.fill(cp.ne);
  ctx.fill(cp.sw);
  ctx.fillStyle = 'rgba(186,230,253,0.2)';
  ctx.fill(cp.se);
  ctx.fill(cp.nw);

  ctx.fillStyle = 'rgba(255,210,63,0.88)';
  ctx.fill(cp.n);
  ctx.fillStyle = 'rgba(186,230,253,0.34)';
  ctx.fill(cp.s);
  ctx.fill(cp.e);
  ctx.fill(cp.w);

  ctx.fillStyle = '#071e29';
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(50, 50, 2.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.font = '700 8px "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = '#ffd23f';
  ctx.fillText('U', 50, 10.5);
  ctx.font = '600 7px "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = 'rgba(186,230,253,0.55)';
  ctx.fillText('T', 92, 52.5);
  ctx.fillText('S', 50, 95);
  ctx.fillText('B', 8, 52.5);

  ctx.restore();
}

function drawSeaBackdrop(ctx: CanvasRenderingContext2D, width: number, height: number, uiScale: number) {
  const seaGrad = ctx.createRadialGradient(
    width * 0.5,
    height * 0.3,
    0,
    width * 0.5,
    height * 0.3,
    Math.max(width, height) * 0.85,
  );
  seaGrad.addColorStop(0, '#103f54');
  seaGrad.addColorStop(0.56, '#092635');
  seaGrad.addColorStop(1, '#041118');
  ctx.fillStyle = seaGrad;
  ctx.fillRect(0, 0, width, height);

  const northGlow = ctx.createRadialGradient(
    width * 0.48,
    height * 0.24,
    0,
    width * 0.48,
    height * 0.24,
    Math.max(width, height) * 0.52,
  );
  northGlow.addColorStop(0, 'rgba(56, 189, 248, 0.14)');
  northGlow.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.fillStyle = northGlow;
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.strokeStyle = 'rgba(186, 230, 253, 0.028)';
  ctx.lineWidth = 1;
  const gridStep = 46 * uiScale;
  ctx.beginPath();
  for (let gx = 0; gx < width; gx += gridStep) {
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, height);
  }
  for (let gy = 0; gy < height; gy += gridStep) {
    ctx.moveTo(0, gy);
    ctx.lineTo(width, gy);
  }
  ctx.stroke();
  ctx.restore();
}

function getViewportCache(width: number, height: number, uiScale: number): ViewportLayerCache {
  const key = `${width}x${height}`;
  if (viewportLayerCache && viewportLayerCache.key === key) {
    return viewportLayerCache;
  }

  // Clear dimension-dependent caches when switching export layout or resolution
  settledHeaderCache.clear();
  subtitleLayoutCache.clear();

  const geom = getMapGeometries();
  const isPortrait = height > width;

  // 1. Backdrop cache
  let backdrop = createCacheCanvas(width, height);
  if (backdrop) {
    const bctx = getCacheCtx(backdrop);
    if (bctx) {
      drawSeaBackdrop(bctx, width, height, uiScale);
    } else {
      backdrop = null;
    }
  }

  // 2. Vignette cache
  let vignette = createCacheCanvas(width, height);
  if (vignette) {
    const vctx = getCacheCtx(vignette);
    if (vctx) {
      const vig = vctx.createLinearGradient(0, 0, 0, height);
      vig.addColorStop(0, 'rgba(4, 13, 19, 0.85)');
      vig.addColorStop(0.22, 'rgba(4, 13, 19, 0)');
      vig.addColorStop(0.72, 'rgba(4, 13, 19, 0)');
      vig.addColorStop(1, 'rgba(4, 13, 19, 0.9)');
      vctx.fillStyle = vig;
      vctx.fillRect(0, 0, width, height);
    } else {
      vignette = null;
    }
  }

  // 3. Compass rose cache
  const compassSize = Math.round((isPortrait ? 54 : 72) * uiScale);
  const compassX = width - Math.round((isPortrait ? 24 : 41) * uiScale) - compassSize;
  const compassY = Math.round((isPortrait ? 50 : 48) * uiScale);
  let compass = createCacheCanvas(compassSize, compassSize);
  if (compass) {
    const cctx = getCacheCtx(compass);
    if (cctx) {
      drawCompassRoseAtOrigin(cctx, compassSize);
    } else {
      compass = null;
    }
  }

  // 4. Footer scrim cache
  const footerScrimH = Math.ceil((isPortrait ? 336 : 228) * uiScale);
  let footerScrim = createCacheCanvas(width, footerScrimH);
  if (footerScrim) {
    const fctx = getCacheCtx(footerScrim);
    if (fctx) {
      const footerGrad = fctx.createLinearGradient(0, 0, 0, footerScrimH);
      footerGrad.addColorStop(0, 'rgba(3, 13, 20, 0)');
      footerGrad.addColorStop(0.35, 'rgba(3, 13, 20, 0.82)');
      footerGrad.addColorStop(1, 'rgba(2, 8, 13, 0.98)');
      fctx.fillStyle = footerGrad;
      fctx.fillRect(0, 0, width, footerScrimH);
    } else {
      footerScrim = null;
    }
  }

  // 5. Bottom sea waves cache
  const waveW = Math.ceil(width * 1.12);
  const waveH = Math.ceil(height * 0.24);
  let waveBack = createCacheCanvas(waveW, waveH);
  if (waveBack) {
    const wbCtx = getCacheCtx(waveBack);
    if (wbCtx) {
      wbCtx.scale(waveW / 1440, waveH / 180);
      const wgBack = wbCtx.createLinearGradient(0, 0, 0, 180);
      wgBack.addColorStop(0, 'rgba(56,189,248,0.11)');
      wgBack.addColorStop(0.55, 'rgba(12,74,110,0.16)');
      wgBack.addColorStop(1, 'rgba(4,17,24,0.24)');
      wbCtx.fillStyle = wgBack;
      wbCtx.fill(geom.bottomWaveBack);
      wbCtx.strokeStyle = 'rgba(186,230,253,0.18)';
      wbCtx.lineWidth = 1.2;
      wbCtx.stroke(geom.bottomWaveBackLine);
    } else {
      waveBack = null;
    }
  }

  let waveFront = createCacheCanvas(waveW, waveH);
  if (waveFront) {
    const wfCtx = getCacheCtx(waveFront);
    if (wfCtx) {
      wfCtx.scale(waveW / 1440, waveH / 180);
      const wgFront = wfCtx.createLinearGradient(0, 0, 0, 180);
      wgFront.addColorStop(0, 'rgba(125,211,252,0.12)');
      wgFront.addColorStop(0.48, 'rgba(7,89,133,0.2)');
      wgFront.addColorStop(1, 'rgba(3,11,16,0.32)');
      wfCtx.fillStyle = wgFront;
      wfCtx.fill(geom.bottomWaveFront);
      wfCtx.strokeStyle = 'rgba(125,211,252,0.22)';
      wfCtx.lineWidth = 1.4;
      wfCtx.stroke(geom.bottomWaveFrontLine);
    } else {
      waveFront = null;
    }
  }

  viewportLayerCache = {
    key,
    backdrop,
    vignette,
    compass,
    compassX,
    compassY,
    compassSize,
    footerScrim,
    footerScrimH,
    waveBack,
    waveFront,
    waveW,
    waveH,
    barGrad: null,
  };
  return viewportLayerCache;
}

export function renderMp4Frame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: RenderFrameState,
  precomputedEras: EraMorphPrecomputed[],
): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.setLineDash([]);

  const era = ERAS[state.eraIndex];
  const precomputed = precomputedEras[state.eraIndex];
  const geom = getMapGeometries();
  const { tx, ty, scale } = computeMapTransform(width, height, state.cameraFocus);
  const zoomFactor = Math.min(1, Math.max(0, (state.cameraFocus.zoom - 1.04) / 0.62));
  const isPortrait = height > width;
  const uiScale = isPortrait ? width / 720 : width / 1280;
  const vpCache = getViewportCache(width, height, uiScale);
  const mapLayers = getMapStaticLayers();
  const ctxGrads = getCtxGradients(ctx);

  // 1. Deep Sea Backdrop + Northern Sunlight Illumination + Grid (cached)
  if (vpCache.backdrop) {
    ctx.drawImage(vpCache.backdrop as CanvasImageSource, 0, 0);
  } else {
    drawSeaBackdrop(ctx, width, height, uiScale);
  }

  // 2. Map Camera Space (1000x720 -> Viewport)
  ctx.save();
  ctx.translate(tx, ty);
  ctx.scale(scale, scale);

  // Neighboring regencies (cached 2x)
  if (mapLayers.neighbors) {
    ctx.drawImage(mapLayers.neighbors as CanvasImageSource, 0, 0, 1000, 720);
  } else {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 1.5;
    for (const n of geom.neighbors) {
      ctx.fillStyle = n.highlight
        ? LOCKED_PRESET.palette.neighborHighlightFill
        : LOCKED_PRESET.palette.neighborFill;
      ctx.strokeStyle = n.highlight
        ? LOCKED_PRESET.palette.neighborHighlightStroke
        : LOCKED_PRESET.palette.neighborStroke;
      ctx.fill(n.p);
      ctx.stroke(n.p);
    }

    ctx.font = '800 11px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    for (const n of geom.neighbors) {
      ctx.fillStyle = n.highlight ? 'rgba(253,164,175,0.8)' : 'rgba(148,197,219,0.55)';
      ctx.fillText(n.label, n.labelPos[0], n.labelPos[1]);
    }
    ctx.restore();
  }

  // Sea label & animated waves
  ctx.save();
  ctx.font = '800 14px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(186,230,253,0.45)';
  const spacedSeaText = ACTIVE_STORY.seaLabel.text.split('').join(' ').replace(/   /g, '   ');
  ctx.fillText(spacedSeaText, ACTIVE_STORY.seaLabel.x, ACTIVE_STORY.seaLabel.y);

  const wavePhaseA = Math.sin((state.globalTimeSec / 6.5) * Math.PI * 2);
  ctx.save();
  ctx.translate(2 + wavePhaseA * 16, -1.5 - wavePhaseA * 1.5);
  ctx.globalAlpha = 0.35 + wavePhaseA * 0.1;
  ctx.lineCap = 'round';
  for (const w of geom.seaWavesA) {
    ctx.strokeStyle = w.stroke;
    ctx.lineWidth = w.width;
    ctx.stroke(w.p);
  }
  ctx.restore();

  const wavePhaseB = Math.sin((state.globalTimeSec / 8) * Math.PI * 2);
  ctx.save();
  ctx.translate(-wavePhaseB * 16, wavePhaseB * 1.5);
  ctx.globalAlpha = 0.29 - wavePhaseB * 0.09;
  ctx.lineCap = 'round';
  for (const w of geom.seaWavesB) {
    ctx.strokeStyle = w.stroke;
    ctx.lineWidth = w.width;
    ctx.stroke(w.p);
  }
  ctx.restore();
  ctx.restore();

  const eased = state.morphEased;
  const isSettledFrame = !state.isMorphingNow && (eased <= 0.001 || eased >= 0.999);
  const settledPhase = eased >= 0.999 ? 1 : 0;

  const drawDistrictsPass = (
    targetCtx: CanvasRenderingContext2D,
    passEased: number,
    isMorphingPass: boolean,
    flexAmt: number,
    outRuntime: Map<string, { path2d: Path2D; liftY: number }>,
    outLiftYs: Map<string, number>,
  ) => {
    for (const dist of SORTED_DISTRICTS) {
      const spec = precomputed.specs.get(dist.id)!;
      const { prevState, nextState, isSplittingHere, startElev, endElev, origin, maxRadius } = spec;
      const touchesSeam = precomputed.districtHasActiveEdge.has(dist.id);

      const path2d =
        touchesSeam && Math.abs(flexAmt) > 0.002
          ? new Path2D(
              buildOrganicPolygonPath(
                dist.pts,
                precomputed.activeEdges,
                flexAmt,
                precomputed.edgeSeedMap,
              ),
            )
          : geom.staticDistrictPaths.get(dist.id)!;

      const isGainingAutonomy = !prevState.isAutonomous && nextState.isAutonomous;
      const waveOffset = isGainingAutonomy
        ? Math.max(0, Math.min(0.28, ((dist.labelPos[0] - 190) / 560) * 0.28))
        : 0;
      const localEased = isGainingAutonomy
        ? easeCinematicRiver(Math.max(0, Math.min(1, (passEased - waveOffset) / (1 - waveOffset))))
        : passEased;

      const splitAlpha =
        prevState.isSplit === nextState.isSplit
          ? nextState.isSplit
            ? 1
            : 0
          : prevState.isSplit
            ? 1 - localEased
            : localEased;

      const autonomyAlpha =
        prevState.isAutonomous === nextState.isAutonomous
          ? nextState.isAutonomous
            ? 1
            : 0
          : prevState.isAutonomous
            ? 1 - localEased
            : localEased;

      const transferredAlpha =
        prevState.isTransferred === nextState.isTransferred
          ? nextState.isTransferred
            ? 1
            : 0
          : prevState.isTransferred
            ? 1 - localEased
            : localEased;

      const currentElev = startElev + (endElev - startElev) * localEased;
      const statusReliefScale = (1 - transferredAlpha * 0.52) * (0.5 + 0.5 * autonomyAlpha);
      const liftY = (1.4 + currentElev * 6.2) * statusReliefScale;
      const shadowDx = 1.6 + currentElev * 4.2;
      const shadowDy = 2.6 + currentElev * 6.0;

      outRuntime.set(dist.id, { path2d, liftY });
      outLiftYs.set(dist.id, liftY);

      const effectiveFill = isSplittingHere
        ? prevState.fill
        : lerpHex(prevState.fill, nextState.fill, localEased);
      const cliffColor = darkenColor(
        isSplittingHere ? lerpHex(prevState.fill, nextState.fill, localEased) : effectiveFill,
        0.41,
      );

      let strokeColor = `rgba(255,255,255,${(0.92 * splitAlpha).toFixed(2)})`;
      let strokeWidth = 1.5;

      if (isSplittingHere) {
        strokeColor = prevState.fill;
        strokeWidth = 1.2;
      } else if (splitAlpha < 0.05) {
        strokeColor = effectiveFill;
        strokeWidth = 1.2;
      } else if (era.highlightIds.includes(dist.id) && localEased > 0.25 && localEased < 0.99) {
        strokeColor = LOCKED_PRESET.palette.gold;
        strokeWidth = 2.4;
      } else if (transferredAlpha > 0.35) {
        strokeColor = `rgba(255, 90, 95, ${(0.38 + 0.16 * transferredAlpha).toFixed(2)})`;
        strokeWidth = 1.4;
      } else if (autonomyAlpha < 0.99) {
        const sr = Math.round(148 + (255 - 148) * autonomyAlpha);
        const sg = Math.round(197 + (255 - 197) * autonomyAlpha);
        const sb = Math.round(219 + (255 - 219) * autonomyAlpha);
        const sa = 0.38 + 0.54 * splitAlpha * autonomyAlpha;
        strokeColor = `rgba(${sr}, ${sg}, ${sb}, ${sa.toFixed(2)})`;
        strokeWidth = 1.25 + 0.25 * autonomyAlpha;
      } else {
        strokeColor = `rgba(255,255,255,${(0.92 * splitAlpha).toFixed(2)})`;
      }

      // Shadow
      targetCtx.save();
      targetCtx.translate(shadowDx, shadowDy);
      const baseShadowOpacity = isMorphingPass
        ? 0.18 + currentElev * 0.2
        : 0.26 + currentElev * 0.34;
      targetCtx.fillStyle = `rgba(2, 9, 16, ${baseShadowOpacity.toFixed(2)})`;
      targetCtx.fill(path2d);
      targetCtx.restore();

      // Cliff
      targetCtx.save();
      targetCtx.translate(0, Math.max(0.5, 1.8 - liftY * 0.2));
      targetCtx.globalAlpha = 0.94;
      targetCtx.fillStyle = cliffColor;
      targetCtx.fill(path2d);
      targetCtx.restore();

      // Raised base polygon
      targetCtx.save();
      targetCtx.translate(0, -liftY);
      const restOpacity = 0.88 + 0.04 * autonomyAlpha * (1 - transferredAlpha);
      const highlightBoost = era.highlightIds.includes(dist.id)
        ? 0.06 * Math.min(1, Math.max(0, (localEased - 0.2) / 0.3))
        : 0;
      targetCtx.globalAlpha = Math.min(0.98, restOpacity + highlightBoost);
      targetCtx.fillStyle = effectiveFill;
      targetCtx.fill(path2d);

      targetCtx.globalAlpha = 1;
      targetCtx.strokeStyle = strokeColor;
      targetCtx.lineWidth = strokeWidth;
      targetCtx.lineJoin = 'round';
      if (transferredAlpha > 0.5 || autonomyAlpha < 0.45) {
        targetCtx.setLineDash([5, 3]);
      }
      targetCtx.stroke(path2d);
      targetCtx.restore();

      // Radial clipped color reveal for splitting child district
      if (isSplittingHere && localEased > 0.015) {
        const revealSpan = Math.min(1, Math.max(0, (localEased - 0.05) / 0.9));
        const revealEase = 1 - Math.pow(1 - revealSpan, 3);
        const radius = maxRadius * revealEase;

        targetCtx.save();
        targetCtx.beginPath();
        targetCtx.arc(origin[0], origin[1], Math.max(0.1, radius), 0, Math.PI * 2);
        targetCtx.clip();
        targetCtx.translate(0, -liftY);
        targetCtx.globalAlpha = nextState.isTransferred ? 0.88 : 0.94;
        targetCtx.fillStyle = nextState.fill;
        targetCtx.fill(path2d);
        targetCtx.globalAlpha = 1;
        targetCtx.strokeStyle = nextState.isTransferred
          ? `rgba(255, 90, 95, ${(0.54 * Math.min(1, localEased * 1.15)).toFixed(2)})`
          : `rgba(255,255,255,${(0.92 * Math.min(1, localEased * 1.15)).toFixed(2)})`;
        targetCtx.lineWidth = nextState.isTransferred ? 1.4 : 1.5;
        targetCtx.lineJoin = 'round';
        if (nextState.isTransferred) {
          targetCtx.setLineDash([5, 3]);
        }
        targetCtx.stroke(path2d);
        targetCtx.restore();
      }
    }
  };

  const districtRuntimeCache = new Map<string, { path2d: Path2D; liftY: number }>();
  let settledLiftYs: Map<string, number> | null = null;
  let usedSettledBlit = false;

  if (isSettledFrame) {
    const cacheKey = `${state.eraIndex}:${state.prevEraIndex}:${settledPhase}`;
    if (!settledEraDistrictsCache || settledEraDistrictsCache.key !== cacheKey) {
      const bakedCanvas = createCacheCanvas(2000, 1440);
      if (bakedCanvas) {
        const bctx = getCacheCtx(bakedCanvas);
        if (bctx) {
          bctx.scale(2, 2);
          if (mapLayers.coastalHalo) {
            bctx.drawImage(mapLayers.coastalHalo as CanvasImageSource, 0, 0, 1000, 720);
          } else {
            bctx.save();
            bctx.translate(0, 1.5);
            bctx.lineJoin = 'round';
            bctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
            bctx.lineWidth = 10;
            for (const dist of SORTED_DISTRICTS) {
              bctx.stroke(geom.staticDistrictPaths.get(dist.id)!);
            }
            bctx.strokeStyle = 'rgba(255, 210, 63, 0.12)';
            bctx.lineWidth = 3.2;
            for (const dist of SORTED_DISTRICTS) {
              bctx.stroke(geom.staticDistrictPaths.get(dist.id)!);
            }
            bctx.restore();
          }
          const liftYs = new Map<string, number>();
          drawDistrictsPass(bctx, settledPhase, false, 0, new Map(), liftYs);
          settledEraDistrictsCache = { key: cacheKey, canvas: bakedCanvas, liftYs };
        }
      }
    }

    if (settledEraDistrictsCache && settledEraDistrictsCache.key === cacheKey) {
      ctx.drawImage(settledEraDistrictsCache.canvas as CanvasImageSource, 0, 0, 1000, 720);
      settledLiftYs = settledEraDistrictsCache.liftYs;
      usedSettledBlit = true;
    }
  }

  const flexAmount =
    state.hasBoundaryMorph && eased > 0 && eased < 1
      ? Math.sin(eased * Math.PI) * (1 - eased * 0.16)
      : 0;

  if (!usedSettledBlit) {
    // Coastal continental-shelf halo behind Batang landmass (cached 2x)
    if (mapLayers.coastalHalo) {
      ctx.drawImage(mapLayers.coastalHalo as CanvasImageSource, 0, 0, 1000, 720);
    } else {
      ctx.save();
      ctx.translate(0, 1.5);
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
      ctx.lineWidth = 10;
      for (const dist of SORTED_DISTRICTS) {
        ctx.stroke(geom.staticDistrictPaths.get(dist.id)!);
      }
      ctx.strokeStyle = 'rgba(255, 210, 63, 0.12)';
      ctx.lineWidth = 3.2;
      for (const dist of SORTED_DISTRICTS) {
        ctx.stroke(geom.staticDistrictPaths.get(dist.id)!);
      }
      ctx.restore();
    }

    drawDistrictsPass(
      ctx,
      eased,
      state.isMorphingNow,
      flexAmount,
      districtRuntimeCache,
      new Map(),
    );
  }

  // Golden Shimmer Borders on Highlighted Districts
  const shimmerOffset = -((state.globalTimeSec / 3.6) * 120);
  for (const dist of SORTED_DISTRICTS) {
    const spec = precomputed.specs.get(dist.id)!;
    const showShimmer =
      era.highlightIds.includes(dist.id) &&
      eased >= 0.72 &&
      (spec.nextState.isSplit || eased < 0.8);
    if (!showShimmer) continue;

    const path2d =
      districtRuntimeCache.get(dist.id)?.path2d ?? geom.staticDistrictPaths.get(dist.id)!;
    const liftY = districtRuntimeCache.get(dist.id)?.liftY ?? settledLiftYs?.get(dist.id) ?? 2;

    ctx.save();
    ctx.translate(0, -liftY);
    ctx.globalAlpha = 0.72;
    ctx.strokeStyle = ctxGrads.shimmerGrad;
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash([24, 96]);
    ctx.lineDashOffset = shimmerOffset;
    ctx.stroke(path2d);
    ctx.restore();
  }

  const hasVisibleSeams = state.isMorphingNow && eased > 0.002 && eased < 1;

  if (!hasVisibleSeams && mapLayers.landAndRivers) {
    ctx.drawImage(mapLayers.landAndRivers as CanvasImageSource, 0, 0, 1000, 720);
  } else {
    // Topographic Contours + Directional Sunlit Landmass Sheen (cached 2x)
    if (mapLayers.landOverlay) {
      ctx.drawImage(mapLayers.landOverlay as CanvasImageSource, 0, 0, 1000, 720);
    } else {
      ctx.save();
      ctx.translate(0, -3.8);
      ctx.clip(geom.storyLandClip);
      const sheen = ctx.createLinearGradient(230, 140, 770, 620);
      sheen.addColorStop(0, 'rgba(255, 248, 220, 0.09)');
      sheen.addColorStop(0.48, 'rgba(255, 255, 255, 0)');
      sheen.addColorStop(1, 'rgba(4, 17, 24, 0.08)');
      ctx.fillStyle = sheen;
      ctx.fillRect(120, 140, 760, 480);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const c of geom.contours) {
        ctx.strokeStyle = c.stroke;
        ctx.lineWidth = c.width;
        ctx.stroke(c.p);
      }
      ctx.font = '700 6.8px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = 'rgba(48, 22, 6, 0.65)';
      ctx.fillStyle = 'rgba(245, 206, 118, 0.62)';
      for (const e of ACTIVE_STORY.elevationLabels) {
        ctx.strokeText(e.label, e.x, e.y);
        ctx.fillText(e.label, e.x, e.y);
      }
      ctx.restore();
    }

    // Growing Cubic Bezier River Split Seams
    if (hasVisibleSeams) {
      const growRatio = Math.min(1, eased * 1.16);
      const fadeOut =
        eased > 0.78 ? Math.max(0, 1 - (eased - 0.78) / 0.22) : Math.min(1, eased * 5);

      ctx.save();
      ctx.translate(0, -3.5);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (const seam of era.splitSeams) {
        const chain = buildSeamCubicChain(seam.points, flexAmount, precomputed.edgeSeedMap);
        const { d, tip } = evalGrowingCubicSeam(chain, growRatio);
        if (!d) continue;
        const seamPath = new Path2D(d);

        ctx.save();
        ctx.globalAlpha = fadeOut * 0.44;
        ctx.strokeStyle = seam.color;
        ctx.lineWidth = 7;
        ctx.stroke(seamPath);
        ctx.restore();

        ctx.save();
        ctx.globalAlpha = fadeOut;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.6;
        ctx.stroke(seamPath);
        ctx.restore();

        if (tip) {
          const tipFade = growRatio < 0.96 ? fadeOut : fadeOut * (1 - (growRatio - 0.96) / 0.04);
          ctx.save();
          ctx.globalAlpha = Math.max(0, tipFade);
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = seam.color;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(tip[0], tip[1], 4.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }
      ctx.restore();
    }

    // Rivers (cached 2x)
    if (mapLayers.riversOverlay) {
      ctx.drawImage(mapLayers.riversOverlay as CanvasImageSource, 0, 0, 1000, 720);
    } else {
      ctx.save();
      ctx.translate(0, -3.2);
      ctx.globalAlpha = 0.48;
      ctx.strokeStyle = '#7dd3fc';
      ctx.lineCap = 'round';
      for (const r of geom.rivers) {
        ctx.lineWidth = r.width;
        ctx.stroke(r.p);
      }
      ctx.restore();
    }
  }

  // Drifting Clouds (using pre-rendered sprite; zero per-frame createRadialGradient)
  const cloudSprite = getSoftCloudSprite();
  const drawSoftCloud = (cx: number, cy: number, rx: number, ry: number, period: number, offset: number) => {
    const p = ((state.globalTimeSec + offset) % period) / period;
    const dx = -80 + 240 * p;
    const alpha = p < 0.15 ? p / 0.15 : p > 0.85 ? (1 - p) / 0.15 : 1;
    if (cloudSprite) {
      ctx.globalAlpha = alpha;
      ctx.drawImage(cloudSprite as CanvasImageSource, cx + dx - rx, cy - ry, rx * 2, ry * 2);
    } else {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(cx + dx, cy);
      ctx.scale(1, ry / rx);
      const cg = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
      cg.addColorStop(0, 'rgba(224,242,254,0.08)');
      cg.addColorStop(0.65, 'rgba(224,242,254,0.03)');
      cg.addColorStop(1, 'rgba(224,242,254,0)');
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  };
  ctx.save();
  for (const cloud of ACTIVE_STORY.cloudAnchors) {
    drawSoftCloud(cloud.cx, cloud.cy, cloud.rx, cloud.ry, cloud.period, cloud.offset);
    drawSoftCloud(
      cloud.cx + 36,
      cloud.cy + 7,
      Math.round(cloud.rx * 0.68),
      Math.round(cloud.ry * 0.72),
      cloud.period,
      cloud.offset,
    );
  }
  ctx.restore();

  // District Labels
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  for (const dist of SORTED_DISTRICTS) {
    const spec = precomputed.specs.get(dist.id)!;
    const { prevState, nextState } = spec;
    const labelOpacity =
      prevState.isSplit === nextState.isSplit
        ? nextState.isSplit
          ? 1
          : 0
        : nextState.isSplit
          ? Math.max(0, (eased - 0.32) / 0.68)
          : Math.max(0, 1 - eased * 1.4);

    if (labelOpacity <= 0.01) continue;

    const isGainingAutonomy = !prevState.isAutonomous && nextState.isAutonomous;
    const waveOffset = isGainingAutonomy
      ? Math.max(0, Math.min(0.28, ((dist.labelPos[0] - 190) / 560) * 0.28))
      : 0;
    const localEased = isGainingAutonomy
      ? easeCinematicRiver(Math.max(0, Math.min(1, (eased - waveOffset) / (1 - waveOffset))))
      : eased;

    const autonomyAlpha =
      prevState.isAutonomous === nextState.isAutonomous
        ? nextState.isAutonomous
          ? 1
          : 0
        : prevState.isAutonomous
          ? 1 - localEased
          : localEased;

    const isTransferred =
      nextState.isTransferred && (prevState.isTransferred || localEased > 0.55);
    const isMerged = autonomyAlpha < 0.55;
    const baseScale = dist.labelScale ?? 0.9;
    const adaptiveFontSize = 9.8 * (baseScale + (1.02 - baseScale) * zoomFactor);
    const liftY = districtRuntimeCache.get(dist.id)?.liftY ?? settledLiftYs?.get(dist.id) ?? 2;

    let rawLabelX = dist.labelPos[0];
    let rawLabelY = dist.labelPos[1];
    if (dist.labelPosBeforeSplit) {
      const childSpec = precomputed.specs.get(dist.labelPosBeforeSplit.childId);
      const childRatio = childSpec
        ? childSpec.prevState.isSplit === childSpec.nextState.isSplit
          ? childSpec.nextState.isSplit
            ? 1
            : 0
          : childSpec.nextState.isSplit
            ? eased
            : 1 - eased
        : 1;
      rawLabelX =
        dist.labelPosBeforeSplit.pos[0] +
        (dist.labelPos[0] - dist.labelPosBeforeSplit.pos[0]) * childRatio;
      rawLabelY =
        dist.labelPosBeforeSplit.pos[1] +
        (dist.labelPos[1] - dist.labelPosBeforeSplit.pos[1]) * childRatio;
    }

    ctx.globalAlpha = labelOpacity * (isMerged ? 0.82 : 1);
    ctx.font = `800 ${adaptiveFontSize.toFixed(2)}px "Plus Jakarta Sans", sans-serif`;
    ctx.lineWidth = 2.5;
    ctx.strokeStyle =
      isTransferred || isMerged ? 'rgba(6, 24, 34, 0.95)' : 'rgba(255, 255, 255, 0.94)';
    ctx.fillStyle = isTransferred ? '#fda4af' : isMerged ? '#cbd5e1' : '#061822';
    ctx.strokeText(dist.name, rawLabelX, rawLabelY - liftY);
    ctx.fillText(dist.name, rawLabelX, rawLabelY - liftY);
  }
  ctx.restore();

  // Glowing Spotlight Target Ring
  ctx.save();
  ctx.translate(state.activeTargetPoint[0], state.activeTargetPoint[1] - 4);
  ctx.fillStyle = 'rgba(255, 210, 63, 0.16)';
  ctx.beginPath();
  ctx.arc(0, 0, 28, 0, Math.PI * 2);
  ctx.fill();

  const pulseCycle = (state.globalTimeSec % 2.1) / 2.1;
  const pulseEase = cubicBezierEase(pulseCycle, 0.16, 1, 0.3, 1);
  const ringScale = 0.76 + (1.62 - 0.76) * pulseEase;
  const ringAlpha = pulseEase < 0.7 ? 0.9 - (pulseEase / 0.7) * 0.74 : 0.16 * (1 - (pulseEase - 0.7) / 0.3);
  ctx.save();
  ctx.scale(ringScale, ringScale);
  ctx.globalAlpha = Math.max(0, ringAlpha);
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(0, 0, 22, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.globalAlpha = 0.85;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.6;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.arc(0, 0, 13, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = '#ffd23f';
  ctx.strokeStyle = '#071e29';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.arc(0, 0, 3.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Callout Speech Bubbles (map space)
  if (state.showCallouts && era.callouts.length > 0) {
    const popT = Math.min(1, state.calloutElapsedMs / 620);
    const popEase = cubicBezierEase(popT, 0.22, 1, 0.36, 1);
    const midEase = cubicBezierEase(0.58, 0.22, 1, 0.36, 1);
    const popScale =
      popT < 0.58
        ? 0.78 + (1.035 - 0.78) * (popEase / Math.max(0.001, midEase))
        : 1.035 - 0.035 * ((popT - 0.58) / 0.42);
    const popAlpha = Math.min(1, popT / 0.35);

    ctx.save();
    ctx.font = '800 11.5px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (const c of era.callouts) {
      const textW = ctx.measureText(c.text).width;
      const boxW = textW + 24;
      const boxH = 26;
      const bg = c.tone === 'coral' ? '#ff5a5f' : c.tone === 'emerald' ? '#34d399' : '#ffd23f';
      const fg = c.tone === 'coral' ? '#ffffff' : c.tone === 'emerald' ? '#041017' : '#071e29';

      ctx.save();
      ctx.globalAlpha = popAlpha;
      ctx.translate(c.x, c.y - boxH / 2);
      ctx.scale(popScale, popScale);

      // Solid comic drop shadow
      ctx.fillStyle = '#071e29';
      drawRoundedRect(ctx, -boxW / 2, -boxH / 2 + 4, boxW, boxH, 12);
      ctx.fill();

      ctx.fillStyle = bg;
      ctx.strokeStyle = '#071e29';
      ctx.lineWidth = 2;
      drawRoundedRect(ctx, -boxW / 2, -boxH / 2, boxW, boxH, 12);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = fg;
      ctx.fillText(c.text, 0, 0.5);
      ctx.restore();
    }
    ctx.restore();
  }

  ctx.restore(); // End Map Camera Transform

  // 3. Atmospheric Viewport Layers (Bottom Sea Waves cached + Vignette)
  ctx.save();
  const waveH = height * 0.24;
  const waveBaseY = height - waveH;
  const swayB = Math.sin((state.globalTimeSec / 14.5) * Math.PI * 2);
  const bx = (-0.06 + 0.022 * swayB) * width;
  const by = waveBaseY + (1 - swayB) * 3 * uiScale;
  if (vpCache.waveBack) {
    ctx.drawImage(vpCache.waveBack as CanvasImageSource, bx, by);
  } else {
    ctx.save();
    ctx.translate(bx, by);
    ctx.scale((width * 1.12) / 1440, waveH / 180);
    const wgBack = ctx.createLinearGradient(0, 0, 0, 180);
    wgBack.addColorStop(0, 'rgba(56,189,248,0.11)');
    wgBack.addColorStop(0.55, 'rgba(12,74,110,0.16)');
    wgBack.addColorStop(1, 'rgba(4,17,24,0.24)');
    ctx.fillStyle = wgBack;
    ctx.fill(geom.bottomWaveBack);
    ctx.strokeStyle = 'rgba(186,230,253,0.18)';
    ctx.lineWidth = 1.2;
    ctx.stroke(geom.bottomWaveBackLine);
    ctx.restore();
  }

  const swayA = Math.sin((state.globalTimeSec / 11) * Math.PI * 2);
  const fx = (-0.06 - 0.025 * swayA) * width;
  const fy = waveBaseY + (1 + swayA) * 2.5 * uiScale;
  if (vpCache.waveFront) {
    ctx.drawImage(vpCache.waveFront as CanvasImageSource, fx, fy);
  } else {
    ctx.save();
    ctx.translate(fx, fy);
    ctx.scale((width * 1.12) / 1440, waveH / 180);
    const wgFront = ctx.createLinearGradient(0, 0, 0, 180);
    wgFront.addColorStop(0, 'rgba(125,211,252,0.12)');
    wgFront.addColorStop(0.48, 'rgba(7,89,133,0.2)');
    wgFront.addColorStop(1, 'rgba(3,11,16,0.32)');
    ctx.fillStyle = wgFront;
    ctx.fill(geom.bottomWaveFront);
    ctx.strokeStyle = 'rgba(125,211,252,0.22)';
    ctx.lineWidth = 1.4;
    ctx.stroke(geom.bottomWaveFrontLine);
    ctx.restore();
  }

  // Map Vignette (cached)
  if (vpCache.vignette) {
    ctx.drawImage(vpCache.vignette as CanvasImageSource, 0, 0);
  } else {
    const vig = ctx.createLinearGradient(0, 0, 0, height);
    vig.addColorStop(0, 'rgba(4, 13, 19, 0.85)');
    vig.addColorStop(0.22, 'rgba(4, 13, 19, 0)');
    vig.addColorStop(0.72, 'rgba(4, 13, 19, 0)');
    vig.addColorStop(1, 'rgba(4, 13, 19, 0.9)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.restore();

  // 4. Sparkle Particles (batched without per-particle save/restore)
  if (state.particles.length > 0) {
    for (const p of state.particles) {
      if (p.alpha <= 0.01) continue;
      ctx.globalAlpha = Math.max(0, p.alpha);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // 5. Floating Map-Roaming Dual Mascots: Mas Lum & Joni (Companion behind, Active Speaker in Spotlight)
  const activeSpeaker: MascotSpeaker = state.activeSpeaker ?? 'joni';
  const joniPose: MascotPose =
    state.joniPose ?? (state.isClosingSungkem ? 'sungkem' : state.isOpeningShout ? 'shout' : 'point');
  const masLumPose: MascotPose =
    state.masLumPose ??
    (state.isClosingSungkem
      ? 'sungkem'
      : state.isOpeningShout && activeSpeaker === 'maslum'
        ? 'shout'
        : 'point');
  const baseMascotPx = (state.isOpeningShout ? 88 : state.isClosingSungkem ? 84 : 74) * uiScale;

  const drawJoni = () => {
    const jScale = state.mascotPos.scale ?? 1;
    drawNarratorMascotCanvas(
      ctx,
      state.mascotPos.x,
      state.mascotPos.y,
      baseMascotPx * jScale,
      state.globalTimeSec,
      state.isTalking && (!state.hasDialogue || activeSpeaker === 'joni'),
      !state.hasDialogue || activeSpeaker === 'joni' ? state.narrationAmplitude : 0,
      state.mascotPos.angle,
      state.mascotPos.lookX,
      state.mascotPos.lookY,
      joniPose,
    );
  };

  const drawMasLum = () => {
    if (!state.hasDialogue || !state.masLumPos) return;
    const mScale = state.masLumPos.scale ?? 1;
    drawMasLumMascotCanvas(
      ctx,
      state.masLumPos.x,
      state.masLumPos.y,
      baseMascotPx * mScale,
      state.globalTimeSec,
      state.isTalking && activeSpeaker === 'maslum',
      activeSpeaker === 'maslum' ? state.narrationAmplitude : 0,
      state.masLumPos.angle,
      state.masLumPos.lookX,
      state.masLumPos.lookY,
      masLumPose,
    );
  };

  if (state.hasDialogue && state.masLumPos) {
    if (activeSpeaker === 'maslum') {
      drawJoni();
      drawMasLum();
    } else {
      drawMasLum();
      drawJoni();
    }
  } else {
    drawJoni();
  }

  // 5a. Opening Mystery Hook Banner above Subtitles (Era 1 Hook Sentences)
  if (state.eraIndex === 0 && state.activeSentenceIndex <= 1 && ACTIVE_STORY.intro.hookLine) {
    const hookT = Math.min(1, Math.max(0, state.eraLocalMs / 480));
    const hookEase = cubicBezierEase(hookT, ...LOCKED_PRESET.easings.cameraControlPoints);
    if (hookEase > 0.01) {
      ctx.save();
      ctx.globalAlpha = hookEase;
      const boxW = Math.min(isPortrait ? 560 * uiScale : 468 * uiScale, width - 48 * uiScale);
      const boxH = 54 * uiScale;
      const boxX = (width - boxW) / 2;
      const baseAnchorY = isPortrait ? 338 : 218;
      const boxY = height - (baseAnchorY - 10 * (1 - hookEase)) * uiScale - boxH / 2;

      ctx.fillStyle = 'rgba(6, 24, 34, 0.94)';
      ctx.strokeStyle = 'rgba(255, 210, 63, 0.55)';
      ctx.lineWidth = 1.5 * uiScale;
      drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 12 * uiScale);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      if (ACTIVE_STORY.intro.hookTag) {
        const spacedTag = ACTIVE_STORY.intro.hookTag
          .toUpperCase()
          .split('')
          .join(' ')
          .replace(/   /g, '   ');
        ctx.font = `700 ${(10 * uiScale).toFixed(1)}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = '#ff8589';
        ctx.fillText(spacedTag, width / 2, boxY + 9 * uiScale);
      }

      ctx.font = `800 ${((isPortrait ? 15.5 : 16.5) * uiScale).toFixed(1)}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = '#ffd23f';
      ctx.fillText(ACTIVE_STORY.intro.hookLine, width / 2, boxY + 25 * uiScale);
      ctx.restore();
    }
  }

  // 5b. Closing Like · Follow · Comment Prompt Bar above Subtitles
  if (state.isClosingSungkem) {
    const ctaT = Math.min(1, Math.max(0, state.closingElapsedMs / 550));
    const ctaEase = cubicBezierEase(ctaT, ...LOCKED_PRESET.easings.cameraControlPoints);
    if (ctaEase > 0.01) {
      ctx.save();
      ctx.globalAlpha = ctaEase;
      const boxW = Math.min(372 * uiScale, width - 48 * uiScale);
      const boxH = 34 * uiScale;
      const boxX = (width - boxW) / 2;
      const baseAnchorY = isPortrait ? 330 : 208;
      const boxY = height - (baseAnchorY - 10 * (1 - ctaEase)) * uiScale - boxH / 2;

      ctx.fillStyle = 'rgba(6, 24, 34, 0.92)';
      ctx.strokeStyle = 'rgba(255, 210, 63, 0.5)';
      ctx.lineWidth = 1.4 * uiScale;
      drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 10 * uiScale);
      ctx.fill();
      ctx.stroke();

      ctx.font = `700 ${(13 * uiScale).toFixed(1)}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffd23f';
      ctx.fillText('♥ Like   ·   + Follow   ·   Komen Daerahmu!', width / 2, boxY + boxH / 2 + 0.5 * uiScale);
      ctx.restore();
    }
  }

  // 6. Top Progress Hairline Bar
  const progressFraction = (state.eraIndex + 1) / ERAS.length;
  ctx.fillStyle = 'rgba(255,255,255,0.1)';
  ctx.fillRect(0, 0, width, 3 * uiScale);
  if (!vpCache.barGrad) {
    const bg = ctx.createLinearGradient(0, 0, width, 0);
    bg.addColorStop(0, '#38bdf8');
    bg.addColorStop(0.35, '#34d399');
    bg.addColorStop(0.7, '#ffd23f');
    bg.addColorStop(1, '#ff5a5f');
    vpCache.barGrad = bg;
  }
  ctx.fillStyle = vpCache.barGrad;
  ctx.fillRect(0, 0, width * progressFraction, 3 * uiScale);

  // 7. Top-Right Compass Rose (cached)
  if (vpCache.compass) {
    ctx.drawImage(
      vpCache.compass as CanvasImageSource,
      vpCache.compassX,
      vpCache.compassY,
    );
  } else {
    ctx.save();
    ctx.translate(vpCache.compassX, vpCache.compassY);
    drawCompassRoseAtOrigin(ctx, vpCache.compassSize);
    ctx.restore();
  }

  // 8. Top-Left Editorial Header with Smooth Cinematic Glide (cached once settled)
  const headerT = Math.min(1, Math.max(0, state.eraLocalMs / 620));
  const headerEase = cubicBezierEase(headerT, ...LOCKED_PRESET.easings.cameraControlPoints);

  const drawEditorialHeader = (
    targetCtx: CanvasRenderingContext2D,
    alpha: number,
    slideYOffset: number,
    useShadowBlur: boolean,
  ) => {
    targetCtx.save();
    targetCtx.globalAlpha = alpha;
    const hx = (isPortrait ? 24 : 28) * uiScale;
    const hy = ((isPortrait ? 48 : 26) + slideYOffset) * uiScale;
    targetCtx.textAlign = 'left';
    targetCtx.textBaseline = 'top';

    targetCtx.font = `600 ${((isPortrait ? 11.5 : 12) * uiScale).toFixed(1)}px "Plus Jakarta Sans", sans-serif`;
    targetCtx.fillStyle = 'rgba(186, 230, 253, 0.85)';
    const metaPrefix = `Geografi · ${ACTIVE_STORY.geoHeaderLabel} · `;
    targetCtx.fillText(metaPrefix, hx, hy);
    const prefixW = targetCtx.measureText(metaPrefix).width;
    targetCtx.font = `700 ${((isPortrait ? 11.5 : 12) * uiScale).toFixed(1)}px "JetBrains Mono", monospace`;
    targetCtx.fillStyle = '#6ee7b7';
    targetCtx.fillText(era.badge, hx + prefixW, hy);

    const titleY = hy + 20 * uiScale;
    const titleFontPx = (isPortrait ? 30 : 36) * uiScale;
    targetCtx.font = `800 ${titleFontPx.toFixed(1)}px "Plus Jakarta Sans", sans-serif`;
    if (useShadowBlur) {
      targetCtx.shadowColor = 'rgba(0,0,0,0.8)';
      targetCtx.shadowBlur = 12 * uiScale;
      targetCtx.shadowOffsetY = 3 * uiScale;
    } else {
      targetCtx.fillStyle = 'rgba(0,0,0,0.72)';
      targetCtx.fillText(era.year, hx, titleY + 2 * uiScale);
    }
    targetCtx.fillStyle = '#ffd23f';
    targetCtx.fillText(era.year, hx, titleY);
    const yearW = targetCtx.measureText(era.year).width;

    if (useShadowBlur) {
      targetCtx.shadowBlur = 6 * uiScale;
    }
    targetCtx.font = `700 ${((isPortrait ? 13 : 14) * uiScale).toFixed(1)}px "JetBrains Mono", monospace`;
    targetCtx.fillStyle = '#e2e8f0';
    const countLabel = `${era.districtCount} Kecamatan Aktif`;
    const countW = targetCtx.measureText(countLabel).width;
    const inlineCountX = hx + yearW + 12 * uiScale;
    const maxHeaderRowW = width - hx - (isPortrait ? 88 : 112) * uiScale;
    let subtitleStartY = titleY + (isPortrait ? 40 : 46) * uiScale;
    if (isPortrait && yearW + 12 * uiScale + countW > maxHeaderRowW) {
      targetCtx.fillText(countLabel, hx, titleY + 34 * uiScale);
      subtitleStartY = titleY + 56 * uiScale;
    } else {
      targetCtx.fillText(countLabel, inlineCountX, titleY + (isPortrait ? 13 : 17) * uiScale);
    }

    if (useShadowBlur) {
      targetCtx.shadowColor = 'rgba(0,0,0,0.9)';
      targetCtx.shadowBlur = 8 * uiScale;
      targetCtx.shadowOffsetY = 2 * uiScale;
    }
    targetCtx.font = `500 ${((isPortrait ? 13.5 : 14) * uiScale).toFixed(1)}px "Plus Jakarta Sans", sans-serif`;
    const subtitleMaxW = isPortrait ? width - hx * 2 : width - hx - 110 * uiScale;
    const subWords = era.subtitle.split(/\s+/).filter(Boolean);
    let subLine = '';
    let subLineIdx = 0;
    const drawSubLine = (textLine: string, idx: number) => {
      const ly = subtitleStartY + idx * 19 * uiScale;
      if (!useShadowBlur) {
        targetCtx.fillStyle = 'rgba(0,0,0,0.75)';
        targetCtx.fillText(textLine, hx, ly + 1.5 * uiScale);
      }
      targetCtx.fillStyle = 'rgba(241, 245, 249, 0.92)';
      targetCtx.fillText(textLine, hx, ly);
    };
    for (const sw of subWords) {
      const candidate = subLine ? `${subLine} ${sw}` : sw;
      if (subLine && targetCtx.measureText(candidate).width > subtitleMaxW) {
        drawSubLine(subLine, subLineIdx);
        subLine = sw;
        subLineIdx += 1;
      } else {
        subLine = candidate;
      }
    }
    if (subLine) {
      drawSubLine(subLine, subLineIdx);
    }
    targetCtx.restore();
  };

  if (headerT >= 1) {
    const hKey = `${width}x${height}:${state.eraIndex}`;
    let hCanvas = settledHeaderCache.get(hKey) ?? null;
    if (!hCanvas) {
      const maxH = Math.ceil((isPortrait ? 260 : 200) * uiScale);
      hCanvas = createCacheCanvas(width, maxH);
      if (hCanvas) {
        const hctx = getCacheCtx(hCanvas);
        if (hctx) {
          drawEditorialHeader(hctx, 1, 0, true);
          settledHeaderCache.set(hKey, hCanvas);
        } else {
          hCanvas = null;
        }
      }
    }
    if (hCanvas) {
      ctx.drawImage(hCanvas as CanvasImageSource, 0, 0);
    } else {
      drawEditorialHeader(ctx, 1, 0, false);
    }
  } else {
    drawEditorialHeader(ctx, headerEase, 8 * (1 - headerEase), false);
  }

  // 9. Bottom Cinematic Word-by-Word Karaoke Subtitles
  ctx.save();
  if (vpCache.footerScrim) {
    ctx.drawImage(
      vpCache.footerScrim as CanvasImageSource,
      0,
      height - vpCache.footerScrimH,
    );
  } else {
    const footerScrimH = vpCache.footerScrimH;
    const footerGrad = ctx.createLinearGradient(0, height - footerScrimH, 0, height);
    footerGrad.addColorStop(0, 'rgba(3, 13, 20, 0)');
    footerGrad.addColorStop(0.35, 'rgba(3, 13, 20, 0.82)');
    footerGrad.addColorStop(1, 'rgba(2, 8, 13, 0.98)');
    ctx.fillStyle = footerGrad;
    ctx.fillRect(0, height - footerScrimH, width, footerScrimH);
  }

  const subKey = `${width}x${height}:${state.eraIndex}:${state.activeSentenceIndex}`;
  let subLayout = subtitleLayoutCache.get(subKey);
  if (!subLayout) {
    const subMaxW = isPortrait
      ? width - 92 * uiScale
      : Math.min(768 * uiScale, width - 64 * uiScale);
    const subLeft = isPortrait ? 32 * uiScale : (width - subMaxW) / 2;
    const fontSize = (isPortrait ? 20 : 21) * uiScale;
    const lineHeight = fontSize * 1.48;
    const baseFont = `600 ${fontSize.toFixed(1)}px "Plus Jakarta Sans", sans-serif`;
    const boldFont = `800 ${fontSize.toFixed(1)}px "Plus Jakarta Sans", sans-serif`;

    ctx.font = baseFont;
    const words = state.activeSentence.words;
    const spaceW = ctx.measureText(' ').width;
    const lines: CachedSubtitleWord[][] = [[]];
    let curLineW = 0;

    words.forEach((word, idx) => {
      const emphasis = getSubtitleWordEmphasis(word, state.eraIndex, state.activeSentenceIndex);
      const displayWord =
        emphasis === 'hook-alert' && state.eraIndex === 0 && state.activeSentenceIndex <= 1
          ? word.toUpperCase()
          : word;
      ctx.font = emphasis !== 'normal' ? boldFont : baseFont;
      const w = ctx.measureText(displayWord).width;
      const needed = curLineW === 0 ? w : spaceW + w;
      if (curLineW > 0 && curLineW + needed > subMaxW) {
        lines.push([{ word: displayWord, idx, width: w, emphasis }]);
        curLineW = w;
      } else {
        lines[lines.length - 1].push({ word: displayWord, idx, width: w, emphasis });
        curLineW += needed;
      }
    });

    const subBarGrad = ctx.createLinearGradient(subLeft, 0, subLeft + subMaxW, 0);
    subBarGrad.addColorStop(0, 'rgba(52,211,153,0.9)');
    subBarGrad.addColorStop(0.5, '#ffd23f');
    subBarGrad.addColorStop(1, 'rgba(56,189,248,0.9)');

    subLayout = {
      lines,
      spaceW,
      subMaxW,
      subLeft,
      fontSize,
      lineHeight,
      baseFont,
      boldFont,
      subBarGrad,
    };
    subtitleLayoutCache.set(subKey, subLayout);
  }

  const { lines, spaceW, subMaxW, subLeft, lineHeight, baseFont, boldFont, subBarGrad } =
    subLayout;

  const bottomPad = (isPortrait ? 148 : 66) * uiScale;
  const barY = height - bottomPad;
  const textBottomY = barY - 14 * uiScale;
  const textTopY = textBottomY - lines.length * lineHeight;
  const kickerY = textTopY - 22 * uiScale;

  // Kicker (Dynamic active speaker: Joni or Mas Lum)
  const voiceProfile = getMascotVoiceProfile(activeSpeaker);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = `600 ${(11 * uiScale).toFixed(1)}px "Plus Jakarta Sans", sans-serif`;
  ctx.fillStyle =
    activeSpeaker === 'maslum' ? 'rgba(255, 210, 63, 0.9)' : 'rgba(186, 230, 253, 0.78)';
  ctx.fillText(`${voiceProfile.mascotName} · ${voiceProfile.mascotRole}`, subLeft, kickerY);

  // Karaoke words with Hook Keyword Emphasis (fast crisp drop shadow, zero per-frame blur)
  const dropOffsetY = 1.6 * uiScale;
  lines.forEach((line, lIdx) => {
    let cursorX = subLeft;
    const ly = textTopY + lIdx * lineHeight;
    line.forEach((token, wPos) => {
      const spoken = token.idx < state.activeWordLimit;
      const isCurrentWord = token.idx === state.activeWordLimit - 1 && state.isTalking;

      ctx.font = token.emphasis !== 'normal' || isCurrentWord ? boldFont : baseFont;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
      ctx.fillText(token.word, cursorX, ly + dropOffsetY);

      if (isCurrentWord) {
        ctx.fillStyle = token.emphasis === 'hook-alert' ? '#ff9a9e' : '#ffe680';
      } else if (spoken) {
        ctx.fillStyle =
          token.emphasis === 'hook-alert'
            ? '#ff8589'
            : token.emphasis === 'hook-gold'
              ? '#ffd23f'
              : '#ffffff';
      } else {
        ctx.fillStyle =
          token.emphasis === 'hook-alert'
            ? 'rgba(255, 133, 137, 0.7)'
            : token.emphasis === 'hook-gold'
              ? 'rgba(255, 210, 63, 0.65)'
              : 'rgba(226, 232, 240, 0.45)';
      }
      ctx.fillText(token.word, cursorX, ly);

      cursorX += token.width + (wPos < line.length - 1 ? spaceW : 0);
    });
  });

  // Segmented sentence progress hairlines
  const segCount = Math.max(1, state.sentenceTimings.length);
  const segGap = 6 * uiScale;
  const segW = (subMaxW - segGap * (segCount - 1)) / segCount;
  const segH = 2.2 * uiScale;

  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  for (let sIdx = 0; sIdx < segCount; sIdx++) {
    const sx = subLeft + sIdx * (segW + segGap);
    ctx.fillRect(sx, barY, segW, segH);
  }

  ctx.fillStyle = subBarGrad || '#ffd23f';
  for (let sIdx = 0; sIdx < segCount; sIdx++) {
    const sx = subLeft + sIdx * (segW + segGap);
    const fill =
      sIdx < state.activeSentenceIndex
        ? 1
        : sIdx === state.activeSentenceIndex
          ? state.localProgress
          : 0;
    if (fill > 0) {
      ctx.fillRect(sx, barY, segW * fill, segH);
    }
  }

  ctx.restore();
}
