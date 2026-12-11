import { forwardRef, memo, MutableRefObject, useEffect, useImperativeHandle, useRef } from 'react';
import { VoiceAudioFrame } from '../utils/voiceInputMonitor';

export interface HeroCoinScreenAnchor {
  cx: number;
  cy: number;
  radiusPx: number;
  valid: boolean;
  scaleX?: number;
  scaleY?: number;
  rotZ?: number;
  foilAlpha?: number;
  darken?: number;
  opacity?: number;
  hidden?: boolean;
  irisCx?: number;
  irisCy?: number;
  irisOuterR?: number;
  irisInnerR?: number;
  irisOpen?: number;
  irisClipActive?: boolean;
}

export interface VoiceWaveVisualizerHandle {
  pushAudioFrame: (frame: VoiceAudioFrame) => void;
  setListening: (listening: boolean) => void;
  triggerTapRipple: () => void;
  triggerCelebrationBurst: () => void;
  reset: () => void;
}

export interface VoiceWaveVisualizerCanvasProps {
  active: boolean;
  coinAnchorRef: MutableRefObject<HeroCoinScreenAnchor>;
}

interface GoldPressureRipple {
  active: boolean;
  age: number;
  duration: number;
  startR: number;
  endR: number;
  champagne: boolean;
  strength: number;
  bandWidth: number;
}

const RIPPLE_POOL_SIZE = 10;

function easeOutCubic(u: number): number {
  const t = Math.min(1, Math.max(0, u));
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Pure 60 FPS HiDPI 2D Warm Coin-Gold & Soft Champagne Liquid Blur Pulse canvas
 * positioned directly behind the 3D 1 Tiyin brass coin on the pure #FAFAFC white stage.
 * Renders 3 organic out-of-phase feathered liquid-gold lobes + expanding golden pressure
 * ripples with dramatic QUIET (<0.30) vs. LOUD (>=0.55) reactivity and zero React re-renders.
 */
export const VoiceWaveVisualizerCanvas = memo(
  forwardRef<VoiceWaveVisualizerHandle, VoiceWaveVisualizerCanvasProps>(
    function VoiceWaveVisualizerCanvas({ active, coinAnchorRef }, ref) {
      const canvasRef = useRef<HTMLCanvasElement>(null);
      const activeRef = useRef(active);
      activeRef.current = active;

      const actionsRef = useRef<VoiceWaveVisualizerHandle | null>(null);
      const wakeLoopRef = useRef<(() => void) | null>(null);

      useImperativeHandle(
        ref,
        () => ({
          pushAudioFrame: (frame) => actionsRef.current?.pushAudioFrame(frame),
          setListening: (listening) => actionsRef.current?.setListening(listening),
          triggerTapRipple: () => actionsRef.current?.triggerTapRipple(),
          triggerCelebrationBurst: () => actionsRef.current?.triggerCelebrationBurst(),
          reset: () => actionsRef.current?.reset(),
        }),
        [],
      );

      useEffect(() => {
        if (active) {
          wakeLoopRef.current?.();
        }
      }, [active]);

      useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d', { alpha: true });
        if (!ctx) return;

        let disposed = false;
        let rafId = 0;
        let loopRunning = false;
        let width = 388;
        let height = 860;
        let dpr = Math.min(window.devicePixelRatio || 1, 2);

        const reducedMotion =
          typeof window !== 'undefined' &&
          window.matchMedia &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        // Mutable audio state — zero GC, zero React re-renders
        const audio = {
          listening: false,
          targetAmp: 0,
          targetLow: 0,
          targetMid: 0,
          targetHigh: 0,
          smoothAmp: 0,
          listenMix: 0,
          stageAlpha: 0,
          celebrationFlash: 0,
          phase: 0,
        };

        const ripples: GoldPressureRipple[] = Array.from({ length: RIPPLE_POOL_SIZE }, () => ({
          active: false,
          age: 0,
          duration: 0.88,
          startR: 54,
          endR: 185,
          champagne: false,
          strength: 1,
          bandWidth: 28,
        }));

        const getCoinMetrics = () => {
          const anchor = coinAnchorRef.current;
          if (anchor.valid && anchor.radiusPx > 12) {
            return { cx: anchor.cx, cy: anchor.cy, r: anchor.radiusPx };
          }
          return {
            cx: width * 0.5,
            cy: height * 0.445,
            r: Math.max(46, Math.min(62, width * 0.14)),
          };
        };

        const spawnPressureRipple = (
          champagne: boolean,
          strength: number,
          extraEndR = 0,
          bandWidth = 28,
        ) => {
          const { r } = getCoinMetrics();
          let slot: GoldPressureRipple | null = null;
          let oldestAge = -1;
          for (let i = 0; i < ripples.length; i++) {
            if (!ripples[i].active) {
              slot = ripples[i];
              break;
            }
            if (ripples[i].age > oldestAge) {
              oldestAge = ripples[i].age;
              slot = ripples[i];
            }
          }
          if (!slot) return;
          slot.active = true;
          slot.age = 0;
          slot.duration = champagne ? 0.9 : 0.82;
          slot.startR = r * 0.96;
          slot.endR = r + 132 + extraEndR;
          slot.champagne = champagne;
          slot.strength = Math.min(1.25, Math.max(0.45, strength));
          slot.bandWidth = bandWidth;
        };

        const updateSize = () => {
          const rect = canvas.getBoundingClientRect();
          const nextW = Math.max(1, Math.round(rect.width));
          const nextH = Math.max(1, Math.round(rect.height));
          dpr = Math.min(window.devicePixelRatio || 1, 2);
          width = nextW;
          height = nextH;
          const targetW = Math.round(nextW * dpr);
          const targetH = Math.round(nextH * dpr);
          if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
          }
        };

        updateSize();
        const resizeObserver = new ResizeObserver(updateSize);
        resizeObserver.observe(canvas);

        /**
         * Draw one smooth, multi-stop feathered elliptical warm-gold liquid lobe.
         * Composed with standard source-over alpha on pure #FAFAFC white so the gold
         * looks warm, radiant, and liquid without any dark gray or muddy edges.
         */
        const drawLiquidGoldLobe = (
          x: number,
          y: number,
          radius: number,
          angle: number,
          scaleX: number,
          scaleY: number,
          rgb: [number, number, number],
          peakAlpha: number,
        ) => {
          if (peakAlpha <= 0.003 || radius <= 2) return;
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(angle);
          ctx.scale(scaleX, scaleY);
          const grad = ctx.createRadialGradient(0, 0, radius * 0.08, 0, 0, radius);
          grad.addColorStop(0, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${peakAlpha.toFixed(3)})`);
          grad.addColorStop(
            0.36,
            `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${(peakAlpha * 0.64).toFixed(3)})`,
          );
          grad.addColorStop(
            0.7,
            `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${(peakAlpha * 0.22).toFixed(3)})`,
          );
          grad.addColorStop(1, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(0, 0, radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        };

        let lastTime = performance.now();

        const tick = (now: number) => {
          if (disposed) return;

          const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
          lastTime = now;

          const targetStageAlpha = activeRef.current ? 1 : 0;
          audio.stageAlpha += (targetStageAlpha - audio.stageAlpha) * Math.min(1, dt * 8.5);

          // Sleep completely when Step 3 is inactive and fully faded out
          if (!activeRef.current && audio.stageAlpha < 0.005) {
            audio.stageAlpha = 0;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, width, height);
            loopRunning = false;
            return;
          }

          const targetListenMix = audio.listening ? 1 : 0;
          // Crisp attack on hold (8.8), smooth clean collapse back into coin on release (8.2)
          const listenRate = audio.listening ? 8.8 : 8.2;
          audio.listenMix += (targetListenMix - audio.listenMix) * Math.min(1, dt * listenRate);
          audio.celebrationFlash = Math.max(0, audio.celebrationFlash - dt * 1.55);

          const ampTarget = audio.listening ? audio.targetAmp : 0;
          const ampRate = ampTarget > audio.smoothAmp ? 15.5 : 9.2;
          audio.smoothAmp += (ampTarget - audio.smoothAmp) * Math.min(1, dt * ampRate);

          const level = audio.smoothAmp;
          const phaseSpeed = reducedMotion
            ? 0.2
            : level < 0.3
              ? 0.72 + level * 0.45
              : level < 0.55
                ? 0.9 + ((level - 0.3) / 0.25) * 0.85
                : 1.75 + ((level - 0.55) / 0.45) * 1.65;
          audio.phase += dt * phaseSpeed;

          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, width, height);
          ctx.globalCompositeOperation = 'source-over';

          const { cx, cy, r: coinR } = getCoinMetrics();
          const masterAlpha = audio.stageAlpha;
          const breath = reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(now * 0.0021);
          const holdMix = audio.listenMix;

          // ===== IDLE ON PURE #FAFAFC WHITE: Calm, Clean Soft Champagne-Gold Halo =====
          if (holdMix < 0.98) {
            const idleWeight = (1 - holdMix) * masterAlpha;
            const idleR = coinR + 18 + breath * 7 + audio.celebrationFlash * 36;
            const idleAlpha = (0.14 + breath * 0.05 + audio.celebrationFlash * 0.24) * idleWeight;
            drawLiquidGoldLobe(cx, cy, idleR, 0, 1.0, 1.0, [243, 217, 134], idleAlpha);
            drawLiquidGoldLobe(
              cx,
              cy,
              idleR * 0.86,
              0,
              1.0,
              1.0,
              [218, 175, 55],
              idleAlpha * 0.62,
            );
          }

          // ===== ACTIVE HOLD / LISTENING: Warm Coin-Gold & Soft Champagne Liquid Blur Pulse =====
          if (holdMix > 0.015 || audio.celebrationFlash > 0.01) {
            // Exact QUIET (<0.30) vs. MID (0.30..0.55) vs. LOUD (>=0.55) spread & opacity curve
            let spread: number;
            let opacity: number;
            let lobeDrift: number;
            let deformation: number;

            if (level < 0.3) {
              const q = level / 0.3;
              spread = 12 + q * 16; // coinR + 12px..28px soft tight warm-gold halo
              opacity = 0.22 + q * 0.12; // 0.22..0.34
              lobeDrift = 1.5 + q * 3.0;
              deformation = 0.035 + q * 0.045;
            } else if (level < 0.55) {
              const m = (level - 0.3) / 0.25;
              spread = 28 + m * 22; // coinR + 28px..50px
              opacity = 0.34 + m * 0.13; // 0.34..0.47
              lobeDrift = 4.5 + m * 10.5;
              deformation = 0.08 + m * 0.085;
            } else {
              const l = Math.min(1, (level - 0.55) / 0.45);
              spread = 50 + l * 80; // coinR + 50px..130px expansive liquid swell!
              opacity = 0.47 + l * 0.22; // 0.47..0.69 vibrant warm gold on pure white
              lobeDrift = 15 + l * 25;
              deformation = 0.165 + l * 0.175;
            }

            const pulseEnergy = Math.max(holdMix, audio.celebrationFlash * 0.85);
            const activeRadius =
              coinR + spread * holdMix + breath * 3.5 + audio.celebrationFlash * 42;
            const activeAlpha =
              Math.min(0.76, opacity + audio.celebrationFlash * 0.24) * pulseEnergy * masterAlpha;

            const t = audio.phase;
            const drift = lobeDrift * holdMix;
            const def = deformation * holdMix;

            // Lobe 1 — Outer Rich Brass-Gold Liquid Lobe (196, 149, 44)
            const ang1 = t * 0.82;
            drawLiquidGoldLobe(
              cx + Math.cos(ang1) * drift * 0.82,
              cy + Math.sin(ang1 * 1.14) * drift * 0.72,
              activeRadius * (1.05 + 0.065 * Math.sin(t * 1.48)),
              ang1 * 0.52,
              1 + def * 1.12 * Math.sin(t * 1.32),
              1 - def * 0.68 * Math.sin(t * 1.32),
              [196, 149, 44],
              activeAlpha * 0.46,
            );

            // Lobe 2 — Core Warm Coin-Gold Liquid Lobe (218, 175, 55)
            const ang2 = -t * 0.78 + 2.15;
            drawLiquidGoldLobe(
              cx + Math.cos(ang2) * drift * 0.72,
              cy + Math.sin(ang2 * 0.94) * drift * 0.66,
              activeRadius * (0.94 + 0.06 * Math.cos(t * 1.82 + 0.6)),
              ang2 * 0.68,
              1 + def * Math.cos(t * 1.62 + 0.8),
              1 - def * 0.62 * Math.cos(t * 1.62 + 0.8),
              [218, 175, 55],
              activeAlpha * 0.62,
            );

            // Lobe 3 — Inner Luminous Soft Champagne Liquid Lobe (243, 217, 134)
            const ang3 = t * 1.04 + 4.2;
            const champagneRadius = coinR + 10 + spread * 0.66 * holdMix + audio.celebrationFlash * 28;
            drawLiquidGoldLobe(
              cx + Math.cos(ang3) * drift * 0.48,
              cy + Math.sin(ang3 * 1.2) * drift * 0.45,
              champagneRadius,
              ang3 * 0.48,
              1 + def * 0.8 * Math.sin(t * 1.98 + 1.5),
              1 - def * 0.54 * Math.sin(t * 1.98 + 1.5),
              [243, 217, 134],
              activeAlpha * (0.68 + Math.min(0.22, level * 0.25)),
            );
          }

          // ===== Soft Expanding Golden Pressure Ripples on Voice Peaks & Celebrations =====
          for (let i = 0; i < ripples.length; i++) {
            const p = ripples[i];
            if (!p.active) continue;
            p.age += dt;
            const u = p.age / p.duration;
            if (u >= 1) {
              p.active = false;
              continue;
            }
            const radius = p.startR + easeOutCubic(u) * (p.endR - p.startR);
            const fade = Math.pow(1 - u, 1.55) * Math.min(1, u * 7);
            const peakAlpha = fade * (p.champagne ? 0.34 : 0.26) * p.strength * masterAlpha;
            if (peakAlpha <= 0.003) continue;

            const halfBand = p.bandWidth * (0.72 + u * 0.92);
            const innerR = Math.max(0, radius - halfBand);
            const outerR = radius + halfBand;
            if (outerR <= innerR + 1) continue;

            const bandGrad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
            const coreRgb = p.champagne ? '243, 217, 134' : '218, 175, 55';
            bandGrad.addColorStop(0, `rgba(${coreRgb}, 0)`);
            bandGrad.addColorStop(0.45, `rgba(${coreRgb}, ${peakAlpha.toFixed(3)})`);
            bandGrad.addColorStop(0.68, `rgba(196, 149, 44, ${(peakAlpha * 0.52).toFixed(3)})`);
            bandGrad.addColorStop(1, `rgba(196, 149, 44, 0)`);

            ctx.fillStyle = bandGrad;
            ctx.beginPath();
            ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
            ctx.fill();
          }

          rafId = requestAnimationFrame(tick);
        };

        const ensureLoop = () => {
          if (disposed || loopRunning) return;
          loopRunning = true;
          lastTime = performance.now();
          rafId = requestAnimationFrame(tick);
        };
        wakeLoopRef.current = ensureLoop;

        actionsRef.current = {
          pushAudioFrame: (frame) => {
            audio.targetAmp = frame.amplitude;
            audio.targetLow = frame.low;
            audio.targetMid = frame.mid;
            audio.targetHigh = frame.high;

            if (frame.isPeak && activeRef.current) {
              spawnPressureRipple(false, 0.78 + frame.amplitude * 0.42, 16, 30);
            }
            if (activeRef.current) ensureLoop();
          },
          setListening: (listening) => {
            audio.listening = listening;
            if (!listening) {
              audio.targetAmp = 0;
              audio.targetLow = 0;
              audio.targetMid = 0;
              audio.targetHigh = 0;
            } else if (activeRef.current) {
              ensureLoop();
            }
          },
          triggerTapRipple: () => {
            if (!activeRef.current) return;
            spawnPressureRipple(true, 0.72, -30, 24);
            ensureLoop();
          },
          triggerCelebrationBurst: () => {
            if (!activeRef.current) return;
            audio.celebrationFlash = 1.0;
            spawnPressureRipple(true, 1.15, 22, 34);
            window.setTimeout(() => {
              if (!disposed && activeRef.current) {
                spawnPressureRipple(false, 0.88, 6, 28);
              }
            }, 95);
            ensureLoop();
          },
          reset: () => {
            audio.listening = false;
            audio.targetAmp = 0;
            audio.targetLow = 0;
            audio.targetMid = 0;
            audio.targetHigh = 0;
            audio.smoothAmp = 0;
            audio.listenMix = 0;
            audio.celebrationFlash = 0;
            for (let i = 0; i < ripples.length; i++) ripples[i].active = false;
          },
        };

        if (activeRef.current) {
          ensureLoop();
        }

        return () => {
          disposed = true;
          cancelAnimationFrame(rafId);
          resizeObserver.disconnect();
          actionsRef.current = null;
          wakeLoopRef.current = null;
        };
      }, [coinAnchorRef]);

      return (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          data-testid="voice-wave-canvas"
          className="pointer-events-none absolute inset-0 z-[25] h-full w-full"
        />
      );
    },
  ),
);
