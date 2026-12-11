import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { formatUzs, type WalletTransaction } from '../../types/mainApp';
import type { ProgressiveBankId } from '../../utils/blankCardTextures';

export interface SpendingWaveSectionProps {
  bankId: ProgressiveBankId;
  cardId: string;
  transactions: WalletTransaction[];
  isVisible: boolean;
}

interface DailySpendPoint {
  dayLabel: string;
  shortLabel: string;
  amountUzs: number;
}

const BANK_ACCENTS: Record<ProgressiveBankId, { accentHex: string; accentRgb: readonly [number, number, number] }> = {
  uzum: { accentHex: '#7C3AED', accentRgb: [124, 58, 237] },
  monix: { accentHex: '#10B981', accentRgb: [16, 185, 129] },
  avo: { accentHex: '#D4AF37', accentRgb: [212, 175, 55] },
  tez: { accentHex: '#18181B', accentRgb: [24, 24, 27] },
  tbc: { accentHex: '#57534E', accentRgb: [87, 83, 78] },
  humo: { accentHex: '#B48A22', accentRgb: [180, 138, 34] },
  uzcard: { accentHex: '#1D4ED8', accentRgb: [29, 78, 216] },
};

const RU_MONTHS_GEN = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];
const RU_MONTHS_SHORT = [
  'янв', 'фев', 'мар', 'апр', 'май', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек',
];

function buildDailyPointsFromTransactions(
  cardId: string,
  transactions: WalletTransaction[],
): { points: DailySpendPoint[]; monthlyTotalUzs: number; txCount: number } {
  const DAYS = 10;
  const now = new Date();
  now.setHours(0, 0, 0, 0);

  const buckets = new Map<string, number>();
  let monthlyTotalUzs = 0;
  let txCount = 0;

  for (const tx of transactions) {
    if (tx.cardId !== cardId || tx.amountUzs >= 0) continue;
    const spend = Math.abs(tx.amountUzs);
    monthlyTotalUzs += spend;
    txCount += 1;

    const d = tx.occurredAt ? new Date(tx.occurredAt * 1000) : new Date();
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    buckets.set(key, (buckets.get(key) ?? 0) + spend);
  }

  const points: DailySpendPoint[] = [];
  for (let offset = DAYS - 1; offset >= 0; offset--) {
    const d = new Date(now);
    d.setDate(now.getDate() - offset);
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    const day = d.getDate();
    const monthIdx = d.getMonth();
    points.push({
      dayLabel: `${day} ${RU_MONTHS_GEN[monthIdx] ?? ''}`,
      shortLabel: `${day} ${RU_MONTHS_SHORT[monthIdx] ?? ''}`,
      amountUzs: buckets.get(key) ?? 0,
    });
  }

  return { points, monthlyTotalUzs, txCount };
}

const VB_W = 400;
const VB_H = 180;
/** Top & bottom Y bounds in viewBox coordinates so peaks leave room for the mini-pill and valleys ride cleanly above the bottom nav */
const Y_PEAK = 36;
const Y_VALLEY = 112;
const FLAT_BASELINE_Y = 104;

interface Point2D {
  x: number;
  y: number;
}

interface CubicSegment {
  p0: Point2D;
  c1: Point2D;
  c2: Point2D;
  p3: Point2D;
}

function normalizePointsToY(points: readonly DailySpendPoint[]): number[] {
  let min = Infinity;
  let max = -Infinity;
  for (const pt of points) {
    if (pt.amountUzs < min) min = pt.amountUzs;
    if (pt.amountUzs > max) max = pt.amountUzs;
  }
  if (max <= 0) {
    return points.map(() => FLAT_BASELINE_Y);
  }
  const span = Math.max(1, max - min);
  return points.map((pt) => {
    const t = (pt.amountUzs - min) / span;
    return Y_VALLEY - t * (Y_VALLEY - Y_PEAK);
  });
}

function buildCatmullRomSegments(yValues: readonly number[]): CubicSegment[] {
  const n = yValues.length;
  const pts: Point2D[] = yValues.map((y, i) => ({
    x: n > 1 ? (i / (n - 1)) * VB_W : 0,
    y,
  }));

  const segments: CubicSegment[] = [];
  const tension = 0.2; // Smooth, natural cubic spline with zero overshoot spikes
  for (let i = 0; i < n - 1; i++) {
    const pPrev = pts[Math.max(0, i - 1)];
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const pNext = pts[Math.min(n - 1, i + 2)];

    const c1: Point2D = {
      x: p0.x + (p1.x - pPrev.x) * tension,
      y: Math.max(Y_PEAK - 6, Math.min(Y_VALLEY + 6, p0.y + (p1.y - pPrev.y) * tension)),
    };
    const c2: Point2D = {
      x: p1.x - (pNext.x - p0.x) * tension,
      y: Math.max(Y_PEAK - 6, Math.min(Y_VALLEY + 6, p1.y - (pNext.y - p0.y) * tension)),
    };
    segments.push({ p0, c1, c2, p3: p1 });
  }
  return segments;
}

function segmentsToPaths(segments: readonly CubicSegment[]): { strokeD: string; fillD: string } {
  if (segments.length === 0) return { strokeD: '', fillD: '' };
  const first = segments[0].p0;
  let d = `M ${first.x.toFixed(2)} ${first.y.toFixed(2)}`;
  for (const s of segments) {
    d += ` C ${s.c1.x.toFixed(2)} ${s.c1.y.toFixed(2)}, ${s.c2.x.toFixed(2)} ${s.c2.y.toFixed(2)}, ${s.p3.x.toFixed(2)} ${s.p3.y.toFixed(2)}`;
  }
  const fillD = `${d} L ${VB_W} ${VB_H} L 0 ${VB_H} Z`;
  return { strokeD: d, fillD };
}

function evaluateSplineYAtRatio(segments: readonly CubicSegment[], xRatio: number): number {
  const n = segments.length;
  if (n === 0) return FLAT_BASELINE_Y;
  const clamped = Math.max(0, Math.min(1, xRatio));
  const scaled = clamped * n;
  const segIdx = Math.min(n - 1, Math.floor(scaled));
  const t = Math.max(0, Math.min(1, scaled - segIdx));
  const s = segments[segIdx];
  const omt = 1 - t;
  return (
    omt * omt * omt * s.p0.y +
    3 * omt * omt * t * s.c1.y +
    3 * omt * t * t * s.c2.y +
    t * t * t * s.p3.y
  );
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

export const SpendingWaveSection = memo(function SpendingWaveSection({
  bankId,
  cardId,
  transactions,
  isVisible,
}: SpendingWaveSectionProps) {
  const accent = BANK_ACCENTS[bankId] ?? BANK_ACCENTS.uzum;
  const { points, monthlyTotalUzs, txCount } = useMemo(
    () => buildDailyPointsFromTransactions(cardId, transactions),
    [cardId, transactions],
  );
  const profile = useMemo(
    () => ({
      ...accent,
      points,
      monthlyTotalUzs,
      normBadgeText: txCount > 0 ? `${txCount} операц.` : 'Нет трат',
    }),
    [accent, monthlyTotalUzs, points, txCount],
  );
  const targetYs = useMemo(() => normalizePointsToY(profile.points), [profile.points]);

  const [scrubbedIndex, setScrubbedIndex] = useState<number | null>(null);
  const isScrubbing = scrubbedIndex !== null;
  const activeDay = scrubbedIndex !== null ? profile.points[scrubbedIndex] ?? null : null;

  // Direct-DOM refs for zero-lag 60 FPS curve morphing, color crossfade & finger scrubbing
  const waveSurfaceRef = useRef<HTMLDivElement | null>(null);
  const strokePathRef = useRef<SVGPathElement | null>(null);
  const fillPathRef = useRef<SVGPathElement | null>(null);
  const gradStopTopRef = useRef<SVGStopElement | null>(null);
  const gradStopMidRef = useRef<SVGStopElement | null>(null);
  const gradStopBotRef = useRef<SVGStopElement | null>(null);
  const hairlineRef = useRef<HTMLDivElement | null>(null);
  const nodeDotRef = useRef<HTMLDivElement | null>(null);
  const nodeRingRef = useRef<HTMLSpanElement | null>(null);
  const nodeHaloRef = useRef<HTMLSpanElement | null>(null);
  const miniPillRef = useRef<HTMLDivElement | null>(null);

  const currentYsRef = useRef<number[]>(targetYs.map(() => FLAT_BASELINE_Y));
  const currentSegmentsRef = useRef<CubicSegment[]>(
    buildCatmullRomSegments(currentYsRef.current),
  );
  const currentRgbRef = useRef<[number, number, number]>([...profile.accentRgb]);
  const morphRafRef = useRef<number | null>(null);
  const scrubRatioRef = useRef<number | null>(null);
  const pointerDownRef = useRef<boolean>(false);

  const applyColorToDom = (rgb: readonly [number, number, number]) => {
    const r = Math.round(rgb[0]);
    const g = Math.round(rgb[1]);
    const b = Math.round(rgb[2]);
    const solid = `rgb(${r}, ${g}, ${b})`;
    if (strokePathRef.current) strokePathRef.current.setAttribute('stroke', solid);
    if (gradStopTopRef.current) gradStopTopRef.current.setAttribute('stop-color', solid);
    if (gradStopMidRef.current) gradStopMidRef.current.setAttribute('stop-color', solid);
    if (gradStopBotRef.current) gradStopBotRef.current.setAttribute('stop-color', solid);
    if (nodeRingRef.current) nodeRingRef.current.style.borderColor = solid;
    if (nodeHaloRef.current) {
      nodeHaloRef.current.style.backgroundColor = `rgba(${r}, ${g}, ${b}, 0.24)`;
    }
  };

  const positionScrubIndicator = (xRatio: number | null) => {
    const surface = waveSurfaceRef.current;
    const hairline = hairlineRef.current;
    const dot = nodeDotRef.current;
    const pill = miniPillRef.current;
    if (!surface || !hairline || !dot || !pill) return;

    if (xRatio === null) {
      hairline.style.opacity = '0';
      dot.style.opacity = '0';
      dot.style.transform = 'translate3d(-999px, -999px, 0) scale(0.7)';
      pill.style.opacity = '0';
      return;
    }

    const rect = surface.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const clampedRatio = Math.max(0.015, Math.min(0.985, xRatio));
    const yVb = evaluateSplineYAtRatio(currentSegmentsRef.current, clampedRatio);
    const xPx = clampedRatio * rect.width;
    const yPx = (yVb / VB_H) * rect.height;

    hairline.style.opacity = '1';
    hairline.style.transform = `translate3d(${xPx.toFixed(1)}px, 0, 0)`;

    dot.style.opacity = '1';
    dot.style.transform = `translate3d(${xPx.toFixed(1)}px, ${yPx.toFixed(1)}px, 0) scale(1)`;

    // Clamp floating mini-pill horizontally so it never clips off left/right screen edges
    const pillHalfW = 34;
    const clampedPillX = Math.max(pillHalfW + 10, Math.min(rect.width - pillHalfW - 10, xPx));
    const clampedPillY = Math.max(16, yPx - 28);
    pill.style.opacity = '1';
    pill.style.transform = `translate3d(${clampedPillX.toFixed(1)}px, ${clampedPillY.toFixed(1)}px, 0)`;
  };

  // Smoothly draw-in on mount and morph curve + adaptive color whenever active bank changes
  useEffect(() => {
    if (!isVisible) return;
    if (morphRafRef.current !== null) {
      window.cancelAnimationFrame(morphRafRef.current);
      morphRafRef.current = null;
    }

    const fromYs = [...currentYsRef.current];
    const toYs = targetYs;
    const fromRgb: [number, number, number] = [...currentRgbRef.current];
    const toRgb = profile.accentRgb;
    const startMs = performance.now();
    const durationMs = 460;

    const tick = (now: number) => {
      const rawT = Math.min(1, (now - startMs) / durationMs);
      const t = easeOutCubic(rawT);

      const nextYs = toYs.map((targetY, idx) => {
        const startY = fromYs[idx] ?? FLAT_BASELINE_Y;
        return startY + (targetY - startY) * t;
      });
      currentYsRef.current = nextYs;
      const segs = buildCatmullRomSegments(nextYs);
      currentSegmentsRef.current = segs;
      const { strokeD, fillD } = segmentsToPaths(segs);

      if (strokePathRef.current) strokePathRef.current.setAttribute('d', strokeD);
      if (fillPathRef.current) fillPathRef.current.setAttribute('d', fillD);

      const nextRgb: [number, number, number] = [
        fromRgb[0] + (toRgb[0] - fromRgb[0]) * t,
        fromRgb[1] + (toRgb[1] - fromRgb[1]) * t,
        fromRgb[2] + (toRgb[2] - fromRgb[2]) * t,
      ];
      currentRgbRef.current = nextRgb;
      applyColorToDom(nextRgb);

      if (scrubRatioRef.current !== null) {
        positionScrubIndicator(scrubRatioRef.current);
      }

      if (rawT < 1) {
        morphRafRef.current = window.requestAnimationFrame(tick);
      } else {
        morphRafRef.current = null;
      }
    };

    morphRafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (morphRafRef.current !== null) {
        window.cancelAnimationFrame(morphRafRef.current);
        morphRafRef.current = null;
      }
    };
  }, [bankId, isVisible, profile.accentRgb, targetYs]);

  const updateScrubFromClientX = (clientX: number) => {
    const surface = waveSurfaceRef.current;
    if (!surface) return;
    const rect = surface.getBoundingClientRect();
    if (rect.width <= 0) return;

    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    scrubRatioRef.current = ratio;
    positionScrubIndicator(ratio);

    const maxIdx = profile.points.length - 1;
    const nextIdx = Math.max(0, Math.min(maxIdx, Math.round(ratio * maxIdx)));
    setScrubbedIndex((prev) => (prev === nextIdx ? prev : nextIdx));
  };

  const clearScrub = () => {
    pointerDownRef.current = false;
    scrubRatioRef.current = null;
    positionScrubIndicator(null);
    setScrubbedIndex(null);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    pointerDownRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
    updateScrubFromClientX(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointerDownRef.current && e.pointerType === 'touch') return;
    updateScrubFromClientX(e.clientX);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerDownRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
    }
    clearScrub();
  };

  // Freeze mount-only baseline path and color so React never overwrites rAF-driven DOM morphs on bank switch
  const mountSeedRef = useRef<{
    fillD: string;
    strokeD: string;
    accentHex: string;
    haloBg: string;
  } | null>(null);
  if (mountSeedRef.current === null) {
    const basePaths = segmentsToPaths(currentSegmentsRef.current);
    mountSeedRef.current = {
      fillD: basePaths.fillD,
      strokeD: basePaths.strokeD,
      accentHex: profile.accentHex,
      haloBg: `rgba(${profile.accentRgb[0]}, ${profile.accentRgb[1]}, ${profile.accentRgb[2]}, 0.24)`,
    };
  }
  const mountSeed = mountSeedRef.current;

  return (
    <section
      data-testid="wallet-spending-wave-section"
      data-wave-bank={bankId}
      data-wave-scrubbing={isScrubbing ? '1' : '0'}
      aria-label="Траты за декабрь"
      className="relative flex flex-1 min-h-0 flex-col justify-between pt-3.5"
    >
      {/* Live Metric Header: dynamically updates to scrubbed day & daily spend while dragging */}
      <div className="flex shrink-0 items-start justify-between gap-3 px-5">
        <div className="min-w-0">
          <p
            data-testid="spending-wave-label"
            className="text-[12.5px] leading-[16px] font-medium tracking-[-0.01em] text-[#71717A] transition-colors duration-150"
          >
            {activeDay ? activeDay.dayLabel : 'Траты по карте'}
          </p>
          <p
            data-testid="spending-wave-amount"
            className="mt-0.5 text-[22px] leading-[27px] font-semibold tracking-[-0.025em] text-[#111114] tabular-nums"
          >
            {formatUzs(activeDay ? activeDay.amountUzs : profile.monthlyTotalUzs)}
          </p>
        </div>

        <span
          data-testid="spending-wave-badge"
          className="mt-0.5 shrink-0 rounded-full bg-[#ECFDF5] px-2.5 py-1 text-[11.5px] leading-none font-medium text-[#059669] whitespace-nowrap"
        >
          {profile.normBadgeText}
        </span>
      </div>

      {/* Full-Width Edge-to-Edge Interactive Cubic Bézier Spending Wave */}
      <div
        ref={waveSurfaceRef}
        data-testid="spending-wave-surface"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={clearScrub}
        className="relative mt-1 w-full flex-1 min-h-[120px] touch-none select-none cursor-ew-resize overflow-hidden"
      >
        <svg
          viewBox={`0 0 ${VB_W} ${VB_H}`}
          preserveAspectRatio="none"
          aria-hidden="true"
          className="pointer-events-none block h-full w-full"
        >
          <defs>
            <linearGradient id="tiyin-wave-fill-grad" x1="0" y1="0" x2="0" y2="1">
              <stop
                ref={gradStopTopRef}
                offset="0%"
                stopColor={mountSeed.accentHex}
                stopOpacity="0.22"
              />
              <stop
                ref={gradStopMidRef}
                offset="58%"
                stopColor={mountSeed.accentHex}
                stopOpacity="0.08"
              />
              <stop
                ref={gradStopBotRef}
                offset="100%"
                stopColor={mountSeed.accentHex}
                stopOpacity="0"
              />
            </linearGradient>
          </defs>

          <path
            ref={fillPathRef}
            d={mountSeed.fillD}
            fill="url(#tiyin-wave-fill-grad)"
          />
          <path
            ref={strokePathRef}
            d={mountSeed.strokeD}
            fill="none"
            stroke={mountSeed.accentHex}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>

        {/* Crisp 1px Vertical Dashed Hairline Tracking Scrub Position */}
        <div
          ref={hairlineRef}
          aria-hidden="true"
          data-testid="spending-wave-hairline"
          style={{
            opacity: 0,
            transform: 'translate3d(0px, 0, 0)',
            borderLeft: '1px dashed rgba(17, 17, 20, 0.22)',
            transition: 'opacity 140ms ease-out',
            willChange: 'transform, opacity',
          }}
          className="pointer-events-none absolute bottom-0 top-2 left-0 w-px"
        />

        {/* Subtle Floating Mini-Pill Above the Scrubbed Node */}
        <div
          ref={miniPillRef}
          aria-hidden="true"
          data-testid="spending-wave-pill"
          style={{
            opacity: 0,
            transform: 'translate3d(-999px, -999px, 0)',
            marginLeft: '-34px',
            marginTop: '-11px',
            transition: 'opacity 140ms ease-out',
            willChange: 'transform, opacity',
          }}
          className="pointer-events-none absolute left-0 top-0 flex h-[22px] w-[68px] items-center justify-center rounded-full bg-[#111114] px-2 text-[10.5px] font-medium tracking-[-0.01em] text-white shadow-[0_4px_12px_rgba(17,17,20,0.18)] tabular-nums whitespace-nowrap"
        >
          {activeDay ? activeDay.shortLabel : ''}
        </div>

        {/* Glowing Active Node Dot Snapped Directly Onto Spline Curve */}
        <div
          ref={nodeDotRef}
          aria-hidden="true"
          data-testid="spending-wave-dot"
          style={{
            opacity: 0,
            transform: 'translate3d(-999px, -999px, 0) scale(0.7)',
            marginLeft: '-12px',
            marginTop: '-12px',
            transition: 'opacity 140ms ease-out',
            willChange: 'transform, opacity',
          }}
          className="pointer-events-none absolute left-0 top-0 flex h-6 w-6 items-center justify-center"
        >
          <span
            ref={nodeHaloRef}
            style={{ backgroundColor: mountSeed.haloBg }}
            className="absolute inset-0 rounded-full"
          />
          <span
            ref={nodeRingRef}
            style={{ borderColor: mountSeed.accentHex }}
            className="relative h-[11px] w-[11px] rounded-full border-[2.5px] bg-white shadow-[0_2px_6px_rgba(17,17,20,0.18)]"
          />
        </div>
      </div>
    </section>
  );
});
