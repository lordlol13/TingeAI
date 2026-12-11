import { memo, useEffect, useRef, useState } from 'react';
import { formatUzsNumberOnly } from '../../types/mainApp';

/**
 * 12-glyph seamless cyclic vertical strip:
 * index 0 = '9' (top wrap pad), indices 1..10 = '0'..'9', index 11 = '0' (bottom wrap pad).
 * Mapping any continuous wheel value `v` to `stripPos = (((v % 10) + 10) % 10) + 1`
 * guarantees pixel-identical continuous vertical scrolling across 9 <-> 0 in BOTH directions
 * with zero backwards snapping.
 */
const CYCLIC_DIGITS = ['9', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0'] as const;
const SLOT_HEIGHT_EM = 1.2;

export interface OdometerBalanceProps {
  amountUzs: number;
  /** Active card identifier so we distinguish same-card balance updates from card switches */
  accountKey?: string;
  /** Defers the vertical scroll animation until the wallet header is visible (e.g. after returning from Пополнить / Переводы / Tiyin) */
  isVisible?: boolean;
  /** Fires right when the visible balance counter starts scrolling (deltaUzs + whether same card updated) */
  onCounterStart?: (deltaUzs: number, isSameAccount: boolean) => void;
  className?: string;
  'data-testid'?: string;
}

interface ColumnScrollPlan {
  place: number;
  fromWheel: number;
  toWheel: number;
  delayMs: number;
  durationMs: number;
  entering: boolean;
  exiting: boolean;
}

function getDigitAtPlace(value: number, place: number): number {
  const pow = Math.pow(10, place);
  return Math.floor(Math.max(0, Math.round(value)) / pow) % 10;
}

function findLowestChangedPlace(absDiff: number): number {
  if (absDiff <= 0) return -1;
  let remaining = Math.round(absDiff);
  let place = 0;
  while (remaining > 0 && remaining % 10 === 0) {
    remaining = Math.floor(remaining / 10);
    place += 1;
  }
  return place;
}

/**
 * Balanced mechanical drum curve: brief smooth acceleration into visible vertical travel,
 * followed by a crisp cubic deceleration and whisper-soft weighted settle at landing
 * so the eye clearly tracks digits rolling vertically through the masked viewport.
 */
function easeMechanicalOdometer(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  // Gentle ramp-in (t^1.18) prevents instant teleportation on frame 1 while staying responsive
  const ramped = Math.pow(t, 1.18);
  const inv = 1 - ramped;
  const cubicOut = 1 - inv * inv * inv;
  // Subtle damped mechanical lock-in near landing (max ~0.8% of 1 slot)
  const settle = t > 0.68 ? Math.sin((t - 0.68) * Math.PI * 3.125) * (1 - t) * 0.016 : 0;
  return cubicOut + settle;
}

function wheelToStripTranslate(wheelVal: number): string {
  const wrapped = ((wheelVal % 10) + 10) % 10;
  const stripIndex = wrapped + 1; // Always in [1, 11)
  const pct = (stripIndex / CYCLIC_DIGITS.length) * 100;
  return `translate3d(0, -${pct.toFixed(5)}%, 0)`;
}

function buildColumnPlans(
  fromVal: number,
  toVal: number,
  isSameAccount: boolean
): { maxPlaces: number; plans: ColumnScrollPlan[] } {
  const safeFrom = Math.max(0, Math.round(fromVal));
  const safeTo = Math.max(0, Math.round(toVal));
  const fromDigitsLen = String(safeFrom).length;
  const toDigitsLen = String(safeTo).length;
  const maxPlaces = Math.max(fromDigitsLen, toDigitsLen);

  const diff = safeTo - safeFrom;
  const dir = diff >= 0 ? 1 : -1;
  const lowestChanged = findLowestChangedPlace(Math.abs(diff));
  const baseDuration = isSameAccount ? 920 : 780;

  const plans: ColumnScrollPlan[] = [];

  for (let place = maxPlaces - 1; place >= 0; place -= 1) {
    const pow = Math.pow(10, place);
    const fromDigit = getDigitAtPlace(safeFrom, place);
    const toDigit = getDigitAtPlace(safeTo, place);
    const entering = place >= fromDigitsLen && place < toDigitsLen;
    const exiting = place < fromDigitsLen && place >= toDigitsLen;

    let fromWheel = fromDigit;
    let toWheel = toDigit;

    if (entering) {
      // New leading digit rolls cleanly in from adjacent slot in the travel direction
      fromWheel = toDigit - dir * 1.6;
      toWheel = toDigit;
    } else if (exiting) {
      // Departing leading digit rolls cleanly out in the travel direction
      fromWheel = fromDigit;
      toWheel = fromDigit + dir * 1.6;
    } else {
      const placeDiff = Math.floor(safeTo / pow) - Math.floor(safeFrom / pow);

      if (placeDiff === 0) {
        fromWheel = fromDigit;
        toWheel = fromDigit;
      } else if (lowestChanged >= 0 && place < lowestChanged - 1) {
        // Keep trailing unchanged zeros rock-steady for crisp currency readability
        fromWheel = fromDigit;
        toWheel = fromDigit;
      } else if (lowestChanged >= 0 && place === lowestChanged - 1) {
        // One smooth mechanical carry revolution on the wheel right beside the lowest changed digit
        fromWheel = fromDigit;
        toWheel = fromDigit + dir * 10;
      } else {
        // True directional vertical roll: always moves in `dir`, capped to 1 extra full revolution
        const directSteps =
          dir > 0
            ? (toDigit - fromDigit + 10) % 10
            : -((fromDigit - toDigit + 10) % 10);
        const absPlaceDiff = Math.abs(placeDiff);
        const extraTurns = absPlaceDiff >= 10 ? 1 : 0;
        let totalSteps = directSteps + dir * extraTurns * 10;
        if (totalSteps === 0) {
          totalSteps = dir * 10;
        }
        fromWheel = fromDigit;
        toWheel = fromDigit + totalSteps;
      }
    }

    // Subtle right-to-left stagger so lower wheels lead the mechanical cascade into higher digits
    const staggerIdx = Math.max(0, place - Math.max(0, lowestChanged - 1));
    const delayMs = Math.min(200, staggerIdx * 34);
    const stepCount = Math.abs(toWheel - fromWheel);
    const durationMs =
      stepCount > 0 ? baseDuration + Math.min(180, Math.round(stepCount * 10)) : baseDuration;

    plans.push({
      place,
      fromWheel,
      toWheel,
      delayMs,
      durationMs,
      entering,
      exiting,
    });
  }

  return { maxPlaces, plans };
}

/**
 * Precision vertical-scrolling mechanical odometer for wallet balances.
 * Drives seamless cyclic 12-glyph vertical digit ribbons directly via rAF at 60 FPS
 * (zero per-frame React re-renders, zero 9 <-> 0 snap-back), with deferred playback
 * when returning to Кошелёк after a top-up, transfer, or Tiyin Chat payment.
 */
export const OdometerBalance = memo(function OdometerBalance({
  amountUzs,
  accountKey,
  isVisible = true,
  onCounterStart,
  className = '',
  'data-testid': testId,
}: OdometerBalanceProps) {
  const safeTarget = Math.max(0, Math.round(amountUzs));

  const [settledAmount, setSettledAmount] = useState(safeTarget);
  const [renderedPlaces, setRenderedPlaces] = useState(() => String(safeTarget).length);
  const [isScrolling, setIsScrolling] = useState(false);
  const [direction, setDirection] = useState<'up' | 'down' | 'idle'>('idle');
  const [pulseClass, setPulseClass] = useState('');

  // Stable refs for 60 FPS direct-DOM drum transforms (never remounts digit columns!)
  const stripElRefs = useRef<Record<number, HTMLSpanElement | null>>({});
  const colWrapElRefs = useRef<Record<number, HTMLSpanElement | null>>({});
  const spacerElRefs = useRef<Record<number, HTMLSpanElement | null>>({});
  const committedValRef = useRef(safeTarget);
  const currentWheelRef = useRef<Record<number, number>>({});
  const lastAccountKeyRef = useRef(accountKey);
  const onCounterStartRef = useRef(onCounterStart);
  const rafRef = useRef<number | null>(null);
  const deferTimerRef = useRef<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const pendingFromHiddenRef = useRef(false);

  onCounterStartRef.current = onCounterStart;

  // Initialize wheel positions on first render
  if (Object.keys(currentWheelRef.current).length === 0) {
    const len = String(safeTarget).length;
    for (let p = 0; p < len; p += 1) {
      currentWheelRef.current[p] = getDigitAtPlace(safeTarget, p);
    }
  }

  // Sync static DOM wheel transforms whenever settledAmount or renderedPlaces settles
  useEffect(() => {
    if (isScrolling) return;
    const len = String(settledAmount).length;
    for (let p = 0; p < Math.max(len, renderedPlaces); p += 1) {
      const digit = getDigitAtPlace(settledAmount, p);
      currentWheelRef.current[p] = digit;
      const stripEl = stripElRefs.current[p];
      if (stripEl) {
        stripEl.style.transform = wheelToStripTranslate(digit);
      }
      const wrapEl = colWrapElRefs.current[p];
      if (wrapEl) {
        wrapEl.style.width = '0.62em';
        wrapEl.style.opacity = '1';
      }
      const spacerEl = spacerElRefs.current[p];
      if (spacerEl) {
        spacerEl.style.width = '0.25em';
      }
    }
  }, [settledAmount, renderedPlaces, isScrolling]);

  useEffect(() => {
    // Hold previous balance while wallet header is hidden behind Пополнить / Переводы / Tiyin Chat
    // so the user watches the full vertical digit scroll live upon returning to Кошелёк.
    if (!isVisible) {
      if (committedValRef.current !== safeTarget) {
        pendingFromHiddenRef.current = true;
      }
      return;
    }

    const fromVal = committedValRef.current;
    const toVal = safeTarget;
    const prevAccount = lastAccountKeyRef.current;
    const isSameAccount =
      prevAccount === undefined || accountKey === undefined || prevAccount === accountKey;
    lastAccountKeyRef.current = accountKey;

    if (fromVal === toVal) {
      pendingFromHiddenRef.current = false;
      return;
    }

    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (deferTimerRef.current !== null) {
      window.clearTimeout(deferTimerRef.current);
      deferTimerRef.current = null;
    }

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion) {
      pendingFromHiddenRef.current = false;
      committedValRef.current = toVal;
      setSettledAmount(toVal);
      setRenderedPlaces(String(toVal).length);
      setIsScrolling(false);
      setDirection('idle');
      return;
    }

    const diff = toVal - fromVal;
    const nextDir: 'up' | 'down' = diff > 0 ? 'up' : 'down';
    const wasDeferred = pendingFromHiddenRef.current;
    pendingFromHiddenRef.current = false;

    const { maxPlaces, plans } = buildColumnPlans(fromVal, toVal, isSameAccount);
    setRenderedPlaces(maxPlaces);

    const launchScroll = () => {
      setDirection(nextDir);
      setIsScrolling(true);
      onCounterStartRef.current?.(diff, isSameAccount);

      // Trigger subtle directional glow/scale pulse on same-account balance updates without remounting drums
      if (isSameAccount) {
        if (pulseTimerRef.current !== null) {
          window.clearTimeout(pulseTimerRef.current);
        }
        setPulseClass('');
        window.requestAnimationFrame(() => {
          setPulseClass(
            nextDir === 'up' ? 'balance-counter-pulse-up' : 'balance-counter-pulse-down'
          );
        });
        pulseTimerRef.current = window.setTimeout(() => {
          setPulseClass('');
          pulseTimerRef.current = null;
        }, 820);
      }

      // Snap initial drum poses right before frame 1 so entering/changing columns start at exact origin
      for (const plan of plans) {
        const stripEl = stripElRefs.current[plan.place];
        if (stripEl) {
          stripEl.style.transform = wheelToStripTranslate(plan.fromWheel);
        }
        const wrapEl = colWrapElRefs.current[plan.place];
        if (wrapEl) {
          if (plan.entering) {
            wrapEl.style.width = '0em';
            wrapEl.style.opacity = '0';
          } else {
            wrapEl.style.width = '0.62em';
            wrapEl.style.opacity = '1';
          }
        }
        const spacerEl = spacerElRefs.current[plan.place];
        if (spacerEl) {
          spacerEl.style.width = plan.entering ? '0em' : '0.25em';
        }
      }

      let startTime: number | null = null;
      const totalEndMs = plans.reduce(
        (acc, p) => Math.max(acc, p.delayMs + p.durationMs),
        700
      );

      const tick = (now: number) => {
        if (startTime === null) {
          startTime = now;
        }
        const elapsed = Math.max(0, now - startTime);

        for (const plan of plans) {
          const localElapsed = Math.max(0, elapsed - plan.delayMs);
          const rawT = Math.max(0, Math.min(1, localElapsed / plan.durationMs));
          const eased = easeMechanicalOdometer(rawT);

          const wheelVal = plan.fromWheel + (plan.toWheel - plan.fromWheel) * eased;
          currentWheelRef.current[plan.place] = wheelVal;

          const stripEl = stripElRefs.current[plan.place];
          if (stripEl) {
            stripEl.style.transform = wheelToStripTranslate(wheelVal);
          }

          const wrapEl = colWrapElRefs.current[plan.place];
          const spacerEl = spacerElRefs.current[plan.place];
          if (plan.entering) {
            const enterT = Math.min(1, rawT * 2.2);
            const smoothEnter = 1 - Math.pow(1 - enterT, 3);
            if (wrapEl) {
              wrapEl.style.width = `${(0.62 * smoothEnter).toFixed(4)}em`;
              wrapEl.style.opacity = smoothEnter.toFixed(3);
            }
            if (spacerEl) {
              spacerEl.style.width = `${(0.25 * smoothEnter).toFixed(4)}em`;
            }
          } else if (plan.exiting) {
            const exitT = Math.min(1, rawT * 1.85);
            const smoothExit = 1 - Math.pow(1 - exitT, 3);
            if (wrapEl) {
              wrapEl.style.width = `${(0.62 * (1 - smoothExit)).toFixed(4)}em`;
              wrapEl.style.opacity = (1 - smoothExit).toFixed(3);
            }
            if (spacerEl) {
              spacerEl.style.width = `${(0.25 * (1 - smoothExit)).toFixed(4)}em`;
            }
          }
        }

        if (elapsed >= totalEndMs) {
          committedValRef.current = toVal;
          const finalLen = String(toVal).length;
          for (let p = 0; p < finalLen; p += 1) {
            const finalDigit = getDigitAtPlace(toVal, p);
            currentWheelRef.current[p] = finalDigit;
            const stripEl = stripElRefs.current[p];
            if (stripEl) {
              stripEl.style.transform = wheelToStripTranslate(finalDigit);
            }
            const wrapEl = colWrapElRefs.current[p];
            if (wrapEl) {
              wrapEl.style.width = '0.62em';
              wrapEl.style.opacity = '1';
            }
            const spacerEl = spacerElRefs.current[p];
            if (spacerEl) {
              spacerEl.style.width = '0.25em';
            }
          }
          setSettledAmount(toVal);
          setRenderedPlaces(finalLen);
          setIsScrolling(false);
          rafRef.current = null;
          return;
        }

        rafRef.current = window.requestAnimationFrame(tick);
      };

      rafRef.current = window.requestAnimationFrame(tick);
    };

    if (wasDeferred) {
      deferTimerRef.current = window.setTimeout(() => {
        deferTimerRef.current = null;
        launchScroll();
      }, 160);
    } else {
      // Wait 1 paint frame if renderedPlaces expanded so new column refs are mounted
      rafRef.current = window.requestAnimationFrame(() => {
        launchScroll();
      });
    }

    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (deferTimerRef.current !== null) {
        window.clearTimeout(deferTimerRef.current);
        deferTimerRef.current = null;
      }
    };
  }, [safeTarget, accountKey, isVisible]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      if (deferTimerRef.current !== null) window.clearTimeout(deferTimerRef.current);
      if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
    };
  }, []);

  const targetFormatted = formatUzsNumberOnly(safeTarget);
  const placesDesc: number[] = [];
  for (let p = renderedPlaces - 1; p >= 0; p -= 1) {
    placesDesc.push(p);
  }

  const digitTintClass = isScrolling
    ? direction === 'up'
      ? 'text-[#D1FAE5]'
      : 'text-[#FEF3C7]'
    : '';

  return (
    <p
      data-testid={testId}
      data-animating={isScrolling ? 'true' : 'false'}
      data-target-balance={safeTarget}
      data-balance-direction={direction}
      aria-label={`${targetFormatted} UZS`}
      className={`inline-flex items-baseline justify-center tabular-nums ${className}`}
    >
      <span className="sr-only">{targetFormatted} UZS</span>
      <span
        aria-hidden="true"
        className={`inline-flex items-baseline transition-colors duration-300 ${pulseClass} ${digitTintClass}`}
      >
        {placesDesc.map((place) => {
          const showTrailingSpacer = place > 0 && place % 3 === 0;

          return (
            <span key={`slot-${place}`} className="inline-flex items-baseline">
              <span
                ref={(el) => {
                  colWrapElRefs.current[place] = el;
                  if (el && !el.dataset.odometerWrapInit) {
                    el.dataset.odometerWrapInit = '1';
                    el.style.width = '0.62em';
                    el.style.opacity = '1';
                  }
                }}
                data-testid={`odometer-col-${place}`}
                style={{
                  height: `${SLOT_HEIGHT_EM}em`,
                  lineHeight: `${SLOT_HEIGHT_EM}em`,
                  maskImage:
                    'linear-gradient(180deg, transparent 0%, #000 18%, #000 82%, transparent 100%)',
                  WebkitMaskImage:
                    'linear-gradient(180deg, transparent 0%, #000 18%, #000 82%, transparent 100%)',
                  willChange: 'width, opacity',
                }}
                className="relative inline-block overflow-hidden align-top"
              >
                <span
                  ref={(el) => {
                    stripElRefs.current[place] = el;
                    if (el && !el.dataset.odometerStripInit) {
                      el.dataset.odometerStripInit = '1';
                      const initWheel =
                        currentWheelRef.current[place] ??
                        getDigitAtPlace(settledAmount, place);
                      el.style.transform = wheelToStripTranslate(initWheel);
                    }
                  }}
                  style={{
                    willChange: 'transform',
                  }}
                  className="flex flex-col items-center"
                >
                  {CYCLIC_DIGITS.map((glyph, glyphIdx) => (
                    <span
                      key={glyphIdx}
                      style={{
                        height: `${SLOT_HEIGHT_EM}em`,
                        lineHeight: `${SLOT_HEIGHT_EM}em`,
                      }}
                      className="flex shrink-0 items-center justify-center"
                    >
                      {glyph}
                    </span>
                  ))}
                </span>
              </span>
              {showTrailingSpacer && (
                <span
                  ref={(el) => {
                    spacerElRefs.current[place] = el;
                    if (el && !el.dataset.odometerSpacerInit) {
                      el.dataset.odometerSpacerInit = '1';
                      el.style.width = '0.25em';
                    }
                  }}
                  className="inline-block overflow-hidden"
                >
                  &nbsp;
                </span>
              )}
            </span>
          );
        })}
        <span className="ml-[0.24em]">UZS</span>
      </span>
    </p>
  );
});
