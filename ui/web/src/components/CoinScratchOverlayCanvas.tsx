import {
  forwardRef,
  memo,
  MutableRefObject,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import type { HeroCoinScreenAnchor } from './VoiceWaveVisualizerCanvas';
import { drawIrisForegroundClipMask } from './IrisApertureBackdropCanvas';

export interface ScratchRecoilDirection {
  dirX: number;
  dirY: number;
}

export interface CoinScratchOverlayHandle {
  /** Animates a physical multi-bristle zig-zag scratch for strokeIndex (0..3) */
  scratchStep: (strokeIndex: number) => ScratchRecoilDirection;
  /** Smoothly restores the most recently scratched band back to silver-platinum foil */
  unscratchToCount: (remainingCount: number) => void;
  /** Rapid ~420ms 4-stroke Biometric Mega-Scratch flurry clearing all remaining foil */
  triggerMegaScratch: (
    onStroke?: (strokeIndex: number, dir: ScratchRecoilDirection) => void,
    onAllCleared?: () => void,
  ) => void;
  /** Fires a crisp golden specular sheen sweep across the freshly uncovered coin */
  triggerRevealSheen: () => void;
  /** Resets foil to 100% intact brushed silver-platinum & clears particles */
  reset: () => void;
}

export interface CoinScratchOverlayCanvasProps {
  active: boolean;
  coinAnchorRef: MutableRefObject<HeroCoinScreenAnchor>;
}

const FOIL_BUF_SIZE = 360;
const FOIL_HALF = FOIL_BUF_SIZE / 2;
const FOIL_DRAW_RADIUS = FOIL_HALF - 2;
const SHAVING_COLORS = ['#B8BEC8', '#E2E5EB', '#8E95A2'] as const;

interface StrokePoint {
  x: number; // Normalized coin coordinates [-1..1]
  y: number;
}

interface StrokeSpec {
  points: readonly StrokePoint[];
  brushWidth: number; // Normalized to FOIL_HALF
  durationMs: number;
  recoil: ScratchRecoilDirection;
  clearsAllAtEnd?: boolean;
}

/**
 * 4 intersecting diagonal zig-zag strokes (25% / 50% / 75% / 100% + full polish):
 * - Digit 1 (25%): upper-left band revealing gleaming brass rim
 * - Digit 2 (50%): intersecting diagonal across upper-right / center-left
 * - Digit 3 (75%): bold lower-left / center sweep exposing `1 ТИЙИН` relief
 * - Digit 4 (100%): energetic double-stroke clearing final 25% completely
 */
const SCRATCH_STROKES: readonly StrokeSpec[] = [
  {
    points: [
      { x: -1.02, y: -0.34 },
      { x: -0.18, y: -1.0 },
      { x: 0.14, y: -0.74 },
      { x: -0.94, y: 0.04 },
      { x: -0.56, y: -0.16 },
      { x: -0.02, y: -0.62 },
    ],
    brushWidth: 0.36,
    durationMs: 220,
    recoil: { dirX: 0.9, dirY: -0.78 },
  },
  {
    points: [
      { x: -0.86, y: 0.36 },
      { x: 0.42, y: -0.94 },
      { x: 0.86, y: -0.58 },
      { x: -0.44, y: 0.54 },
      { x: 0.24, y: -0.22 },
      { x: 0.94, y: -0.34 },
    ],
    brushWidth: 0.38,
    durationMs: 220,
    recoil: { dirX: 1.0, dirY: -0.84 },
  },
  {
    points: [
      { x: -0.92, y: 0.68 },
      { x: 0.72, y: -0.36 },
      { x: 0.98, y: 0.08 },
      { x: -0.42, y: 0.92 },
      { x: 0.34, y: 0.18 },
      { x: 0.86, y: -0.02 },
    ],
    brushWidth: 0.4,
    durationMs: 220,
    recoil: { dirX: 0.94, dirY: -0.56 },
  },
  {
    points: [
      { x: -0.26, y: 1.02 },
      { x: 1.02, y: 0.18 },
      { x: 0.92, y: 0.66 },
      { x: 0.06, y: 1.04 },
      { x: 0.78, y: 0.78 },
      { x: -0.92, y: -0.88 },
      { x: 0.96, y: 0.92 },
    ],
    brushWidth: 0.46,
    durationMs: 235,
    recoil: { dirX: 0.88, dirY: 0.74 },
    clearsAllAtEnd: true,
  },
];

interface ActiveStrokeAnim {
  strokeIndex: number;
  startTimeMs: number;
  durationMs: number;
  lastT: number;
  spawnedCount: number;
  targetShavings: number;
  finished: boolean;
}

interface FoilShavingParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  aspect: number;
  angle: number;
  vr: number;
  alpha: number;
  life: number;
  maxLife: number;
  color: string;
  shapeSeed: number;
}

// Deterministic micro-random helper for consistent jagged bristle shapes & grain
function seededHash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function easeOutCubic(u: number): number {
  const t = Math.min(1, Math.max(0, u));
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Generates and caches a realistic 360x360 brushed metallic silver-platinum scratch-off foil texture:
 * linear-gradient(135deg, #D4D8DF 0%, #B4BAC4 45%, #CFD4DC 65%, #9FA6B2 100%)
 * + fine diagonal metallic micro-grain + shimmering specular foil noise.
 */
let cachedSilverFoilCanvas: HTMLCanvasElement | null = null;

function getSilverFoilCanvas(): HTMLCanvasElement {
  if (cachedSilverFoilCanvas) return cachedSilverFoilCanvas;

  const c = document.createElement('canvas');
  c.width = FOIL_BUF_SIZE;
  c.height = FOIL_BUF_SIZE;
  const ctx = c.getContext('2d')!;

  ctx.save();
  ctx.beginPath();
  ctx.arc(FOIL_HALF, FOIL_HALF, FOIL_DRAW_RADIUS, 0, Math.PI * 2);
  ctx.clip();

  // 1. Base brushed silver-platinum diagonal metallic gradient (135deg: top-left -> bottom-right)
  const baseGrad = ctx.createLinearGradient(0, 0, FOIL_BUF_SIZE, FOIL_BUF_SIZE);
  baseGrad.addColorStop(0.0, '#D4D8DF');
  baseGrad.addColorStop(0.45, '#B4BAC4');
  baseGrad.addColorStop(0.65, '#CFD4DC');
  baseGrad.addColorStop(1.0, '#9FA6B2');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, FOIL_BUF_SIZE, FOIL_BUF_SIZE);

  // 2. Subtle satin sheen band along 135deg metallic reflection axis
  const sheenGrad = ctx.createLinearGradient(0, FOIL_BUF_SIZE * 0.15, FOIL_BUF_SIZE, FOIL_BUF_SIZE * 0.85);
  sheenGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.0)');
  sheenGrad.addColorStop(0.32, 'rgba(255, 255, 255, 0.22)');
  sheenGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.05)');
  sheenGrad.addColorStop(0.72, 'rgba(255, 255, 255, 0.18)');
  sheenGrad.addColorStop(1.0, 'rgba(92, 98, 112, 0.14)');
  ctx.fillStyle = sheenGrad;
  ctx.fillRect(0, 0, FOIL_BUF_SIZE, FOIL_BUF_SIZE);

  // 3. Fine diagonal brushed metallic micro-grain hairlines
  ctx.save();
  ctx.translate(FOIL_HALF, FOIL_HALF);
  ctx.rotate(-Math.PI / 4);
  for (let i = 0; i < 340; i++) {
    const y = (seededHash(i * 3 + 1) - 0.5) * FOIL_BUF_SIZE * 1.45;
    const xStart = (seededHash(i * 3 + 2) - 0.5) * FOIL_BUF_SIZE * 1.4;
    const len = 32 + seededHash(i * 3 + 3) * 140;
    const bright = seededHash(i * 5 + 7) > 0.48;
    const alpha = 0.05 + seededHash(i * 7 + 2) * 0.11;
    ctx.strokeStyle = bright
      ? `rgba(248, 250, 253, ${alpha.toFixed(3)})`
      : `rgba(88, 94, 106, ${(alpha * 0.92).toFixed(3)})`;
    ctx.lineWidth = 0.65 + seededHash(i * 11) * 0.85;
    ctx.beginPath();
    ctx.moveTo(xStart, y);
    ctx.lineTo(xStart + len, y);
    ctx.stroke();
  }
  ctx.restore();

  // 4. Shimmering matte metallic foil micro-sparkles & powder grain
  for (let i = 0; i < 650; i++) {
    const px = seededHash(i * 13 + 5) * FOIL_BUF_SIZE;
    const py = seededHash(i * 17 + 9) * FOIL_BUF_SIZE;
    const r = 0.55 + seededHash(i * 19 + 3) * 1.15;
    const isGlint = seededHash(i * 23 + 1) > 0.6;
    const alpha = isGlint
      ? 0.12 + seededHash(i * 29) * 0.28
      : 0.06 + seededHash(i * 31) * 0.13;
    ctx.fillStyle = isGlint
      ? `rgba(255, 255, 255, ${alpha.toFixed(3)})`
      : `rgba(104, 110, 124, ${alpha.toFixed(3)})`;
    ctx.fillRect(px, py, r * 1.35, r);
  }

  // 5. Subtle tactile raised foil bevel shading around the circular rim
  const rimGrad = ctx.createRadialGradient(
    FOIL_HALF - 26,
    FOIL_HALF - 28,
    FOIL_DRAW_RADIUS * 0.25,
    FOIL_HALF,
    FOIL_HALF,
    FOIL_DRAW_RADIUS,
  );
  rimGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.08)');
  rimGrad.addColorStop(0.84, 'rgba(255, 255, 255, 0.0)');
  rimGrad.addColorStop(0.95, 'rgba(84, 90, 104, 0.2)');
  rimGrad.addColorStop(1.0, 'rgba(64, 70, 82, 0.38)');
  ctx.fillStyle = rimGrad;
  ctx.fillRect(0, 0, FOIL_BUF_SIZE, FOIL_BUF_SIZE);

  // Crisp subtle platinum edge highlight
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(FOIL_HALF, FOIL_HALF, FOIL_DRAW_RADIUS - 1, Math.PI * 0.85, Math.PI * 1.85);
  ctx.stroke();

  ctx.restore();
  cachedSilverFoilCanvas = c;
  return c;
}

/**
 * Evaluates position & tangent along a polyline stroke at normalized progress t in [0..1].
 */
function samplePolyline(
  points: readonly StrokePoint[],
  t: number,
): { x: number; y: number; dx: number; dy: number } {
  if (points.length <= 1) {
    return { x: points[0]?.x ?? 0, y: points[0]?.y ?? 0, dx: 1, dy: 0 };
  }
  const segLengths: number[] = [];
  let totalLen = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const len = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
    segLengths.push(len);
    totalLen += len;
  }
  const targetDist = Math.min(1, Math.max(0, t)) * totalLen;
  let acc = 0;
  for (let i = 0; i < segLengths.length; i++) {
    const segLen = segLengths[i];
    if (acc + segLen >= targetDist || i === segLengths.length - 1) {
      const localU = segLen > 1e-5 ? (targetDist - acc) / segLen : 0;
      const p0 = points[i];
      const p1 = points[i + 1];
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const norm = Math.hypot(dx, dy) || 1;
      return {
        x: p0.x + dx * localU,
        y: p0.y + dy * localU,
        dx: dx / norm,
        dy: dy / norm,
      };
    }
    acc += segLen;
  }
  const last = points[points.length - 1];
  return { x: last.x, y: last.y, dx: 1, dy: 0 };
}

/**
 * Stamps a multi-bristle jagged scratch brush into `foilCtx` using `destination-out`
 * between progress `fromT` and `toT` so every revealed edge looks physically scraped off.
 */
function stampJaggedScratchSegment(
  foilCtx: CanvasRenderingContext2D,
  spec: StrokeSpec,
  fromT: number,
  toT: number,
  strokeSeed: number,
): { tipX: number; tipY: number; dirX: number; dirY: number } {
  const start = Math.max(0, Math.min(1, fromT));
  const end = Math.max(start, Math.min(1, toT));
  const steps = Math.max(2, Math.ceil((end - start) * 52));
  const halfWidthPx = spec.brushWidth * FOIL_HALF * 0.5;

  foilCtx.save();
  foilCtx.globalCompositeOperation = 'destination-out';
  foilCtx.fillStyle = '#000000';

  let lastSample = samplePolyline(spec.points, end);

  for (let s = 0; s <= steps; s++) {
    const u = start + ((end - start) * s) / steps;
    const sample = samplePolyline(spec.points, u);
    lastSample = sample;

    const cx = FOIL_HALF + sample.x * FOIL_DRAW_RADIUS;
    const cy = FOIL_HALF + sample.y * FOIL_DRAW_RADIUS;
    // Perpendicular vector for ragged bristle offsets across the scratch ribbon width
    const nx = -sample.dy;
    const ny = sample.dx;

    // 1. Solid irregular core scratch pass
    const coreJitter = (seededHash(strokeSeed * 1000 + u * 417) - 0.5) * 6;
    foilCtx.beginPath();
    foilCtx.ellipse(
      cx + nx * coreJitter,
      cy + ny * coreJitter,
      halfWidthPx * 0.84,
      halfWidthPx * 0.62,
      Math.atan2(sample.dy, sample.dx),
      0,
      Math.PI * 2,
    );
    foilCtx.fill();

    // 2. 6 jagged multi-bristle outer teeth carving authentic rough silver foil borders
    for (let b = 0; b < 6; b++) {
      const h1 = seededHash(strokeSeed * 313 + Math.floor(u * 240) * 19 + b * 7);
      const h2 = seededHash(strokeSeed * 521 + Math.floor(u * 240) * 23 + b * 11);
      const offsetAcross = (h1 * 2 - 1) * halfWidthPx * 1.18;
      const offsetAlong = (h2 * 2 - 1) * 7.5;
      const bristleR = 4.2 + h1 * 8.4;

      const bx = cx + nx * offsetAcross + sample.dx * offsetAlong;
      const by = cy + ny * offsetAcross + sample.dy * offsetAlong;

      foilCtx.beginPath();
      foilCtx.ellipse(
        bx,
        by,
        bristleR * 1.35,
        bristleR * 0.58,
        Math.atan2(sample.dy, sample.dx) + (h2 - 0.5) * 0.35,
        0,
        Math.PI * 2,
      );
      foilCtx.fill();
    }
  }

  foilCtx.restore();

  return {
    tipX: lastSample.x,
    tipY: lastSample.y,
    dirX: lastSample.dx,
    dirY: lastSample.dy,
  };
}

export const CoinScratchOverlayCanvas = memo(
  forwardRef<CoinScratchOverlayHandle, CoinScratchOverlayCanvasProps>(
    function CoinScratchOverlayCanvas({ active, coinAnchorRef }, ref) {
      const canvasRef = useRef<HTMLCanvasElement | null>(null);
      const activeRef = useRef(active);
      activeRef.current = active;

      // Offscreen 360x360 mutable foil mask canvas (keeps coin-local scratch state crisp during hops/recoils)
      const foilBufferRef = useRef<HTMLCanvasElement | null>(null);
      const foilCtxRef = useRef<CanvasRenderingContext2D | null>(null);
      // Secondary buffer used for smooth 170ms Backspace foil re-coat blend
      const prevFoilBufferRef = useRef<HTMLCanvasElement | null>(null);

      const completedStrokesRef = useRef<Set<number>>(new Set());
      const activeAnimsRef = useRef<ActiveStrokeAnim[]>([]);
      const shavingsRef = useRef<FoilShavingParticle[]>([]);
      const recoatBlendRef = useRef<{ startMs: number; durationMs: number; active: boolean }>({
        startMs: 0,
        durationMs: 170,
        active: false,
      });
      const sheenRef = useRef<{ startMs: number; durationMs: number; active: boolean }>({
        startMs: 0,
        durationMs: 320,
        active: false,
      });
      const fullyClearedRef = useRef(false);
      const megaTimersRef = useRef<number[]>([]);
      const megaSessionRef = useRef(0);
      const wakeRafRef = useRef<(() => void) | null>(null);

      const ensureBuffers = () => {
        if (!foilBufferRef.current) {
          const buf = document.createElement('canvas');
          buf.width = FOIL_BUF_SIZE;
          buf.height = FOIL_BUF_SIZE;
          const ctx = buf.getContext('2d')!;
          ctx.drawImage(getSilverFoilCanvas(), 0, 0);
          foilBufferRef.current = buf;
          foilCtxRef.current = ctx;
        }
        if (!prevFoilBufferRef.current) {
          const prevBuf = document.createElement('canvas');
          prevBuf.width = FOIL_BUF_SIZE;
          prevBuf.height = FOIL_BUF_SIZE;
          prevFoilBufferRef.current = prevBuf;
        }
        return foilCtxRef.current!;
      };

      const clearMegaTimers = () => {
        megaSessionRef.current += 1;
        megaTimersRef.current.forEach((id) => window.clearTimeout(id));
        megaTimersRef.current = [];
      };

      const rebuildFoilForCount = (count: number) => {
        const foilCtx = ensureBuffers();
        foilCtx.save();
        foilCtx.globalCompositeOperation = 'source-over';
        foilCtx.clearRect(0, 0, FOIL_BUF_SIZE, FOIL_BUF_SIZE);
        foilCtx.drawImage(getSilverFoilCanvas(), 0, 0);
        foilCtx.restore();

        const clamped = Math.max(0, Math.min(SCRATCH_STROKES.length, count));
        completedStrokesRef.current.clear();
        for (let i = 0; i < clamped; i++) {
          stampJaggedScratchSegment(foilCtx, SCRATCH_STROKES[i], 0, 1, i + 1);
          completedStrokesRef.current.add(i);
        }
        if (clamped >= SCRATCH_STROKES.length) {
          foilCtx.clearRect(0, 0, FOIL_BUF_SIZE, FOIL_BUF_SIZE);
          fullyClearedRef.current = true;
        } else {
          fullyClearedRef.current = false;
        }
      };

      const spawnShavingsAtTip = (
        normX: number,
        normY: number,
        dirX: number,
        dirY: number,
        count: number,
        boost = 1.0,
      ) => {
        const anchor = coinAnchorRef.current;
        const canvas = canvasRef.current;
        const fallbackCx = canvas ? canvas.clientWidth * 0.5 : 200;
        const fallbackCy = canvas ? canvas.clientHeight * 0.335 : 285;
        const cx = anchor.valid ? anchor.cx : fallbackCx;
        const cy = anchor.valid ? anchor.cy : fallbackCy;
        const radius = anchor.valid && anchor.radiusPx > 24 ? anchor.radiusPx : 78;

        const screenX = cx + normX * radius;
        const screenY = cy + normY * radius;

        for (let i = 0; i < count; i++) {
          const scatterAngle = Math.atan2(dirY, dirX) + (Math.random() - 0.5) * 1.9;
          const speed = (1.6 + Math.random() * 3.4) * boost;
          shavingsRef.current.push({
            x: screenX + (Math.random() - 0.5) * 12,
            y: screenY + (Math.random() - 0.5) * 12,
            vx: Math.cos(scatterAngle) * speed + (Math.random() - 0.5) * 1.4,
            vy: Math.sin(scatterAngle) * speed - (1.1 + Math.random() * 1.9) * boost,
            size: 2.1 + Math.random() * 2.4, // 2.1px - 4.5px crisp metallic flakes
            aspect: 0.45 + Math.random() * 0.5,
            angle: Math.random() * Math.PI * 2,
            vr: (Math.random() - 0.5) * 0.34,
            alpha: 0.96,
            life: 0,
            maxLife: 30 + Math.random() * 22,
            color: SHAVING_COLORS[Math.floor(Math.random() * SHAVING_COLORS.length)],
            shapeSeed: Math.random(),
          });
        }
      };

      const enqueueScratchStroke = (strokeIndex: number, durationOverrideMs?: number) => {
        const idx = Math.max(0, Math.min(SCRATCH_STROKES.length - 1, strokeIndex));
        const spec = SCRATCH_STROKES[idx];
        ensureBuffers();
        recoatBlendRef.current.active = false;
        completedStrokesRef.current.add(idx);

        activeAnimsRef.current.push({
          strokeIndex: idx,
          startTimeMs: performance.now(),
          durationMs: durationOverrideMs ?? spec.durationMs,
          lastT: 0,
          spawnedCount: 0,
          targetShavings: 12 + Math.floor(Math.random() * 5), // 12-16 metallic foil flakes per stroke
          finished: false,
        });
        wakeRafRef.current?.();
        return spec.recoil;
      };

      useImperativeHandle(
        ref,
        () => ({
          scratchStep: (strokeIndex) => {
            return enqueueScratchStroke(strokeIndex);
          },
          unscratchToCount: (remainingCount) => {
            clearMegaTimers();
            ensureBuffers();
            // Snapshot current foil mask for smooth 170ms re-coat restore transition
            const prevCtx = prevFoilBufferRef.current?.getContext('2d');
            if (prevCtx && foilBufferRef.current) {
              prevCtx.clearRect(0, 0, FOIL_BUF_SIZE, FOIL_BUF_SIZE);
              prevCtx.drawImage(foilBufferRef.current, 0, 0);
              recoatBlendRef.current = {
                startMs: performance.now(),
                durationMs: 170,
                active: true,
              };
            }
            activeAnimsRef.current = [];
            rebuildFoilForCount(remainingCount);
            wakeRafRef.current?.();
          },
          triggerMegaScratch: (onStroke, onAllCleared) => {
            clearMegaTimers();
            ensureBuffers();
            const sid = megaSessionRef.current;

            // Find remaining strokes (or replay all 4 if already empty/partial)
            const remaining: number[] = [];
            for (let i = 0; i < SCRATCH_STROKES.length; i++) {
              if (!completedStrokesRef.current.has(i)) {
                remaining.push(i);
              }
            }
            const sequence = remaining.length > 0 ? remaining : [0, 1, 2, 3];
            const totalFlurryMs = 420;
            const staggerMs = sequence.length > 1 ? Math.floor((totalFlurryMs - 120) / (sequence.length - 1)) : 0;
            const perStrokeMs = Math.max(95, Math.min(130, Math.floor(totalFlurryMs / Math.max(2, sequence.length)) + 32));

            sequence.forEach((strokeIdx, order) => {
              const delay = order * staggerMs;
              const timerId = window.setTimeout(() => {
                if (megaSessionRef.current !== sid) return;
                const recoil = enqueueScratchStroke(strokeIdx, perStrokeMs);
                onStroke?.(strokeIdx, recoil);
              }, delay);
              megaTimersRef.current.push(timerId);
            });

            const finishTimerId = window.setTimeout(() => {
              if (megaSessionRef.current !== sid) return;
              const foilCtx = ensureBuffers();
              foilCtx.clearRect(0, 0, FOIL_BUF_SIZE, FOIL_BUF_SIZE);
              fullyClearedRef.current = true;
              sheenRef.current = {
                startMs: performance.now(),
                durationMs: 320,
                active: true,
              };
              wakeRafRef.current?.();
              onAllCleared?.();
            }, totalFlurryMs);
            megaTimersRef.current.push(finishTimerId);
          },
          triggerRevealSheen: () => {
            sheenRef.current = {
              startMs: performance.now(),
              durationMs: 320,
              active: true,
            };
            wakeRafRef.current?.();
          },
          reset: () => {
            clearMegaTimers();
            activeAnimsRef.current = [];
            shavingsRef.current = [];
            recoatBlendRef.current.active = false;
            sheenRef.current.active = false;
            fullyClearedRef.current = false;
            rebuildFoilForCount(0);
            wakeRafRef.current?.();
          },
        }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [],
      );

      useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        ensureBuffers();

        let rafId = 0;
        let running = false;
        let lastFrameMs = performance.now();
        let width = 0;
        let height = 0;

        const resize = () => {
          const parent = canvas.parentElement;
          if (!parent) return;
          const rect = parent.getBoundingClientRect();
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          width = Math.max(1, rect.width);
          height = Math.max(1, rect.height);
          const targetW = Math.round(width * dpr);
          const targetH = Math.round(height * dpr);
          if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        };

        resize();
        const resizeObs = new ResizeObserver(() => {
          resize();
          startLoop();
        });
        if (canvas.parentElement) {
          resizeObs.observe(canvas.parentElement);
        }

        const renderFrame = (nowMs: number) => {
          rafId = 0;
          const dtMs = Math.min(34, Math.max(4, nowMs - lastFrameMs));
          const dt60 = dtMs / 16.6667;
          lastFrameMs = nowMs;

          ctx.clearRect(0, 0, width, height);

          const isStageActive = activeRef.current;
          const foilCtx = foilCtxRef.current;
          const foilBuf = foilBufferRef.current;

          // 1. Advance active multi-bristle jagged scratch strokes & emit foil shavings
          if (foilCtx && activeAnimsRef.current.length > 0) {
            for (let i = activeAnimsRef.current.length - 1; i >= 0; i--) {
              const anim = activeAnimsRef.current[i];
              const spec = SCRATCH_STROKES[anim.strokeIndex];
              const rawU = (nowMs - anim.startTimeMs) / Math.max(1, anim.durationMs);
              const easedT = easeOutCubic(rawU);

              if (easedT > anim.lastT) {
                const seg = stampJaggedScratchSegment(
                  foilCtx,
                  spec,
                  anim.lastT,
                  easedT,
                  anim.strokeIndex + 1,
                );
                anim.lastT = easedT;

                // Distribute 12-16 silver metallic shavings smoothly along the moving scratch tip
                const desiredSpawned = Math.min(
                  anim.targetShavings,
                  Math.floor(easedT * anim.targetShavings) + 1,
                );
                const toSpawn = desiredSpawned - anim.spawnedCount;
                if (toSpawn > 0) {
                  const fastBoost = anim.durationMs < 160 ? 1.25 : 1.0;
                  spawnShavingsAtTip(seg.tipX, seg.tipY, seg.dirX, seg.dirY, toSpawn, fastBoost);
                  anim.spawnedCount = desiredSpawned;
                }
              }

              if (rawU >= 1) {
                if (spec.clearsAllAtEnd) {
                  foilCtx.clearRect(0, 0, FOIL_BUF_SIZE, FOIL_BUF_SIZE);
                  fullyClearedRef.current = true;
                }
                anim.finished = true;
                activeAnimsRef.current.splice(i, 1);
              }
            }
          }

          const anchor = coinAnchorRef.current;
          const drawCx = anchor.valid ? anchor.cx : width * 0.5;
          const drawCy = anchor.valid ? anchor.cy : height * 0.335;
          // Pad radius by +1.4px so silver foil neatly covers the outer antialiased rim of the 3D coin
          const drawRadius = anchor.valid && anchor.radiusPx > 10 ? anchor.radiusPx + 1.4 : 79.4;
          const coinScaleX = anchor.valid && anchor.scaleX !== undefined ? anchor.scaleX : 1;
          const coinScaleY = anchor.valid && anchor.scaleY !== undefined ? anchor.scaleY : 1;
          const coinRotZ = anchor.valid && anchor.rotZ !== undefined ? anchor.rotZ : 0;
          const coinFoilAlpha = anchor.valid && anchor.foilAlpha !== undefined ? anchor.foilAlpha : 1;
          const coinOpacity = anchor.valid && anchor.opacity !== undefined ? anchor.opacity : 1;
          const coinDarken = anchor.valid && anchor.darken !== undefined ? anchor.darken : 0;
          const coinHidden = anchor.valid && anchor.hidden === true;
          const effectiveFoilAlpha = coinFoilAlpha * coinOpacity;
          const irisOpen = anchor.valid && anchor.irisOpen ? anchor.irisOpen : 0;
          const irisClipActive =
            isStageActive &&
            anchor.valid &&
            anchor.irisClipActive === true &&
            irisOpen > 0.005 &&
            anchor.irisCx !== undefined &&
            anchor.irisCy !== undefined &&
            anchor.irisInnerR !== undefined &&
            anchor.irisInnerR > 1;

          // 2. Draw circular clip-masked brushed silver-platinum foil locked pixel-perfectly to 3D coin
          if (
            isStageActive &&
            !coinHidden &&
            coinScaleX > 0.025 &&
            effectiveFoilAlpha > 0.01 &&
            foilBuf &&
            (!fullyClearedRef.current || recoatBlendRef.current.active)
          ) {
            ctx.save();
            if (irisClipActive) {
              ctx.beginPath();
              ctx.arc(anchor.irisCx!, anchor.irisCy!, anchor.irisInnerR!, 0, Math.PI * 2);
              ctx.clip();
            }
            ctx.globalAlpha = effectiveFoilAlpha;
            ctx.translate(drawCx, drawCy);
            if (Math.abs(coinRotZ) > 0.0005) {
              ctx.rotate(-coinRotZ);
            }
            ctx.scale(coinScaleX, coinScaleY);
            ctx.beginPath();
            ctx.arc(0, 0, drawRadius, 0, Math.PI * 2);
            ctx.clip();

            const dx = -drawRadius;
            const dy = -drawRadius;
            const diameter = drawRadius * 2;

            if (recoatBlendRef.current.active && prevFoilBufferRef.current) {
              const u = (nowMs - recoatBlendRef.current.startMs) / recoatBlendRef.current.durationMs;
              const eased = easeOutCubic(u);
              ctx.globalAlpha = effectiveFoilAlpha;
              ctx.drawImage(prevFoilBufferRef.current, dx, dy, diameter, diameter);
              ctx.globalAlpha = effectiveFoilAlpha * eased;
              ctx.drawImage(foilBuf, dx, dy, diameter, diameter);
              if (u >= 1) {
                recoatBlendRef.current.active = false;
              }
            } else {
              ctx.drawImage(foilBuf, dx, dy, diameter, diameter);
            }

            // Progressively darken silver foil in lockstep as the coin tumbles into the dark obsidian vault pit
            if (coinDarken > 0.01) {
              ctx.globalCompositeOperation = 'source-atop';
              ctx.fillStyle = `rgba(5, 5, 7, ${(coinDarken * 0.88).toFixed(3)})`;
              ctx.fillRect(dx, dy, diameter, diameter);
            }

            ctx.restore();
          }

          // 3. Draw crisp diagonal golden specular sheen sweep across uncovered 1 Tiyin coin
          if (isStageActive && !coinHidden && sheenRef.current.active) {
            const u = (nowMs - sheenRef.current.startMs) / sheenRef.current.durationMs;
            if (u >= 1) {
              sheenRef.current.active = false;
            } else {
              const sweep = easeOutCubic(u);
              const sweepOffset = -drawRadius * 2.1 + sweep * drawRadius * 4.2;
              const sheenAlpha = Math.sin(sweep * Math.PI) * 0.72;

              ctx.save();
              ctx.translate(drawCx, drawCy);
              ctx.scale(coinScaleX, coinScaleY);
              ctx.beginPath();
              ctx.arc(0, 0, drawRadius, 0, Math.PI * 2);
              ctx.clip();

              ctx.rotate(-Math.PI / 4);
              const grad = ctx.createLinearGradient(sweepOffset - 38, 0, sweepOffset + 38, 0);
              grad.addColorStop(0, 'rgba(255, 250, 224, 0)');
              grad.addColorStop(0.45, `rgba(255, 247, 214, ${(sheenAlpha * 0.92).toFixed(3)})`);
              grad.addColorStop(0.55, `rgba(255, 255, 255, ${sheenAlpha.toFixed(3)})`);
              grad.addColorStop(1, 'rgba(243, 220, 139, 0)');
              ctx.fillStyle = grad;
              ctx.fillRect(-drawRadius * 1.5, -drawRadius * 1.5, drawRadius * 3, drawRadius * 3);
              ctx.restore();
            }
          }

          // 3.5. Strict Circular Mechanical Iris Clip Mask (Beat 2 Vault Drop)
          // Clips the falling 3D WebGL coin strictly inside the live inner radius of the open 8-blade iris
          // so it visibly passes beneath the retracted titanium blades and never overlaps the white stage or keypad.
          if (irisClipActive) {
            drawIrisForegroundClipMask(
              ctx,
              anchor.irisCx!,
              anchor.irisCy!,
              anchor.irisOuterR ?? 92,
              anchor.irisInnerR!,
              irisOpen,
            );
          }

          // 4. Update & draw falling irregular metallic silver foil shavings (vy += 0.35 gravity + spin + fade)
          if (shavingsRef.current.length > 0) {
            for (let i = shavingsRef.current.length - 1; i >= 0; i--) {
              const p = shavingsRef.current[i];
              p.life += dt60;
              if (p.life >= p.maxLife) {
                shavingsRef.current.splice(i, 1);
                continue;
              }
              p.vx *= Math.pow(0.985, dt60);
              p.vy += 0.35 * dt60; // Tactile downward gravity
              p.x += p.vx * dt60;
              p.y += p.vy * dt60;
              p.angle += p.vr * dt60;

              const progress = p.life / p.maxLife;
              const alpha = progress < 0.65 ? 0.95 : 0.95 * (1 - (progress - 0.65) / 0.35);

              ctx.save();
              ctx.translate(p.x, p.y);
              ctx.rotate(p.angle);
              ctx.globalAlpha = Math.max(0, alpha);
              ctx.fillStyle = p.color;

              // Irregular 4-vertex shaved metallic sliver polygon
              const w = p.size;
              const h = p.size * p.aspect;
              const skew = (p.shapeSeed - 0.5) * w * 0.55;
              ctx.beginPath();
              ctx.moveTo(-w * 0.65, -h * 0.5);
              ctx.lineTo(w * 0.55 + skew, -h * 0.35);
              ctx.lineTo(w * 0.72, h * 0.48);
              ctx.lineTo(-w * 0.45 - skew * 0.6, h * 0.55);
              ctx.closePath();
              ctx.fill();

              // Crisp tiny metallic highlight edge on flake
              ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
              ctx.fillRect(-w * 0.35, -h * 0.3, w * 0.55, Math.max(0.7, h * 0.25));
              ctx.restore();
            }
          }

          const hasLiveEffects =
            activeAnimsRef.current.length > 0 ||
            shavingsRef.current.length > 0 ||
            recoatBlendRef.current.active ||
            sheenRef.current.active;

          if (isStageActive || hasLiveEffects) {
            rafId = window.requestAnimationFrame(renderFrame);
          } else {
            running = false;
          }
        };

        const startLoop = () => {
          if (running) return;
          running = true;
          lastFrameMs = performance.now();
          rafId = window.requestAnimationFrame(renderFrame);
        };

        wakeRafRef.current = startLoop;

        if (activeRef.current) {
          startLoop();
        }

        return () => {
          clearMegaTimers();
          wakeRafRef.current = null;
          resizeObs.disconnect();
          if (rafId) {
            window.cancelAnimationFrame(rafId);
          }
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);

      // Wake loop cleanly whenever active toggles
      useEffect(() => {
        if (active) {
          wakeRafRef.current?.();
        }
      }, [active]);

      return (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          data-testid="coin-scratch-canvas"
          className={`absolute inset-0 z-[34] h-full w-full pointer-events-none transition-opacity duration-[220ms] ease-out ${
            active ? 'opacity-100' : 'opacity-0'
          }`}
        />
      );
    },
  ),
);
