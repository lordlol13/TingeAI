import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';

export interface HoldToConfirmButtonProps {
  label: string;
  holdHint?: string;
  completedLabel?: string;
  disabled?: boolean;
  onConfirm: () => void;
  className?: string;
  heightClass?: string;
  'data-testid'?: string;
}

const HOLD_DURATION_MS = 650;
const AUTO_FILL_MS = 380;

const SPARK_OFFSETS: ReadonlyArray<{ x: number; y: number; size: number; delay: number }> = [
  { x: -42, y: -22, size: 5, delay: 0 },
  { x: -24, y: -32, size: 4, delay: 20 },
  { x: -8, y: -36, size: 6, delay: 10 },
  { x: 10, y: -34, size: 4, delay: 30 },
  { x: 28, y: -28, size: 5, delay: 15 },
  { x: 44, y: -18, size: 4, delay: 35 },
  { x: -34, y: 20, size: 4, delay: 25 },
  { x: -12, y: 26, size: 5, delay: 15 },
  { x: 16, y: 26, size: 4, delay: 20 },
  { x: 36, y: 18, size: 5, delay: 10 },
];

/**
 * Signature Tiyin fintech Hold-to-Confirm pill button:
 * - Hold for 650ms -> coin-gold liquid (#D4AF37) sweeps smoothly L->R inside the black pill
 * - Short tap fallback (<240ms) -> auto-sweeps the gold liquid smoothly in 380ms and confirms
 * - Completion -> spring checkmark pop + golden radial particle spark burst
 */
export function HoldToConfirmButton({
  label,
  holdHint,
  completedLabel = 'Выполнено',
  disabled = false,
  onConfirm,
  className = '',
  heightClass = 'h-[48px]',
  'data-testid': testId,
}: HoldToConfirmButtonProps) {
  const [phase, setPhase] = useState<'idle' | 'holding' | 'completing' | 'done'>('idle');
  const [showSparks, setShowSparks] = useState(false);

  const fillElRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const progressRef = useRef(0);
  const downTimeRef = useRef(0);
  const modeRef = useRef<'none' | 'hold' | 'auto' | 'drain'>('none');
  const confirmedRef = useRef(false);
  const onConfirmRef = useRef(onConfirm);
  onConfirmRef.current = onConfirm;

  const stopLoop = () => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  useEffect(() => {
    return () => stopLoop();
  }, []);

  const applyFillDom = (val: number) => {
    if (fillElRef.current) {
      fillElRef.current.style.transform = `scaleX(${val.toFixed(4)})`;
      fillElRef.current.style.opacity = val > 0.005 ? '1' : '0';
    }
  };

  const triggerCompletion = () => {
    if (confirmedRef.current) return;
    confirmedRef.current = true;
    modeRef.current = 'none';
    progressRef.current = 1;
    applyFillDom(1);
    setPhase('done');
    setShowSparks(true);

    window.setTimeout(() => {
      onConfirmRef.current();
    }, 240);

    window.setTimeout(() => {
      setShowSparks(false);
      // Reset internally in case parent keeps button mounted (e.g. Переводы screen)
      confirmedRef.current = false;
      progressRef.current = 0;
      applyFillDom(0);
      setPhase('idle');
    }, 950);
  };

  const startLoop = () => {
    stopLoop();
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(48, Math.max(0, now - lastTs));
      lastTs = now;

      const mode = modeRef.current;
      if (mode === 'hold') {
        progressRef.current = Math.min(1, progressRef.current + dt / HOLD_DURATION_MS);
        applyFillDom(progressRef.current);
        if (progressRef.current >= 1) {
          stopLoop();
          triggerCompletion();
          return;
        }
      } else if (mode === 'auto') {
        progressRef.current = Math.min(1, progressRef.current + dt / AUTO_FILL_MS);
        applyFillDom(progressRef.current);
        if (progressRef.current >= 1) {
          stopLoop();
          triggerCompletion();
          return;
        }
      } else if (mode === 'drain') {
        progressRef.current = Math.max(0, progressRef.current - dt / 240);
        applyFillDom(progressRef.current);
        if (progressRef.current <= 0) {
          modeRef.current = 'none';
          setPhase('idle');
          stopLoop();
          return;
        }
      } else {
        stopLoop();
        return;
      }

      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled || confirmedRef.current || phase === 'completing' || phase === 'done') return;
    downTimeRef.current = performance.now();
    modeRef.current = 'hold';
    setPhase('holding');
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
    startLoop();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    if (disabled || confirmedRef.current) return;
    if (modeRef.current !== 'hold') return;

    const elapsed = performance.now() - downTimeRef.current;
    // Short tap (< 240ms) -> graceful tap-to-auto-fill sweep so quick clicks feel magical too
    if (elapsed < 240) {
      modeRef.current = 'auto';
      setPhase('completing');
      startLoop();
      return;
    }

    // Released mid-hold before finishing -> smoothly drain coin-gold liquid back
    if (progressRef.current < 1) {
      modeRef.current = 'drain';
      setPhase('idle');
      startLoop();
    }
  };

  const handlePointerCancel = () => {
    if (confirmedRef.current || modeRef.current !== 'hold') return;
    modeRef.current = 'drain';
    setPhase('idle');
    startLoop();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || confirmedRef.current) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      modeRef.current = 'auto';
      setPhase('completing');
      startLoop();
    }
  };

  const isPressed = phase === 'holding' || phase === 'completing';

  return (
    <div className={`relative w-full ${className}`}>
      <button
        type="button"
        data-testid={testId}
        data-hold-phase={phase}
        disabled={disabled}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onKeyDown={handleKeyDown}
        className={`relative flex ${heightClass} w-full items-center justify-center overflow-hidden rounded-full text-[14px] font-medium tracking-[-0.01em] select-none transition-transform duration-150 ${
          disabled
            ? 'bg-[#111114]/15 text-[#111114]/45 cursor-not-allowed'
            : isPressed
              ? 'scale-[0.97] bg-[#111114] text-white shadow-[0_6px_20px_rgba(212,175,55,0.28)] cursor-pointer'
              : 'bg-[#111114] text-white shadow-[0_6px_18px_rgba(17,17,20,0.16)] hover:bg-zinc-800 cursor-pointer'
        }`}
      >
        {/* Coin-gold liquid fill sweeping smoothly from left to right */}
        <div
          ref={fillElRef}
          aria-hidden="true"
          style={{
            transform: 'scaleX(0)',
            transformOrigin: 'left center',
            opacity: 0,
            background:
              'linear-gradient(90deg, #B48A22 0%, #D4AF37 62%, #F3DC8B 100%)',
            willChange: 'transform, opacity',
          }}
          className="pointer-events-none absolute inset-0 rounded-full"
        />

        {/* Button Content */}
        <span className="relative z-10 inline-flex items-center gap-2">
          {phase === 'done' ? (
            <span className="spring-check-pop inline-flex items-center gap-1.5 font-semibold text-[#111114]">
              <Check className="h-[17px] w-[17px]" strokeWidth={2.7} />
              <span>{completedLabel}</span>
            </span>
          ) : (
            <>
              <span className={isPressed ? 'text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.25)]' : ''}>
                {phase === 'holding' ? (holdHint ?? 'Удерживайте...') : label}
              </span>
            </>
          )}
        </span>
      </button>

      {/* Subtle Golden Particle Spark Burst on Completion */}
      {showSparks && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center overflow-visible"
        >
          {SPARK_OFFSETS.map((s, idx) => (
            <span
              key={idx}
              style={
                {
                  width: s.size,
                  height: s.size,
                  animationDelay: `${s.delay}ms`,
                  '--spark-x': `${s.x}px`,
                  '--spark-y': `${s.y}px`,
                  background: idx % 2 === 0 ? '#F3DC8B' : '#D4AF37',
                } as React.CSSProperties
              }
              className="gold-spark-burst absolute rounded-full shadow-[0_0_6px_rgba(212,175,55,0.65)]"
            />
          ))}
        </div>
      )}
    </div>
  );
}
