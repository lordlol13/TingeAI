import { memo, MutableRefObject, useEffect, useRef } from 'react';
import type { HeroCoinScreenAnchor } from './VoiceWaveVisualizerCanvas';

export interface IrisApertureBackdropCanvasProps {
  active: boolean;
  coinAnchorRef: MutableRefObject<HeroCoinScreenAnchor>;
}

const BLADE_COUNT = 8;
const BLADE_STEP_RAD = (Math.PI * 2) / BLADE_COUNT;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Renders 8 precision matte-white / ultra-light-titanium interlocking camera-shutter blades
 * (#F4F4F6 with crisp 1px #D4D4D8 seam edges & subtle directional micro-bevel shadows)
 * that rotate and retract radially outward from the circular center to reveal the deep obsidian vault pit.
 */
function drawEightIrisBlades(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  openAmount: number,
): void {
  const open = clamp01(openAmount);
  if (open <= 0.002) return;

  // Fade blade seams smoothly from invisible on pure #FAFAFC white when closed -> crisp while opening/closing
  const seamAlpha = Math.min(1, open * 4.5);
  const twistRad = open * ((42 * Math.PI) / 180);

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
  ctx.clip();

  ctx.translate(cx, cy);
  ctx.rotate(twistRad);

  for (let i = 0; i < BLADE_COUNT; i++) {
    const a0 = i * BLADE_STEP_RAD;
    const a1 = a0 + BLADE_STEP_RAD * 1.48;
    // Slight directional studio shading across each titanium leaf
    const tone = 0.5 + 0.5 * Math.cos(a0 + twistRad + Math.PI * 0.7);
    const fillHex = tone > 0.5 ? '#F6F6F8' : '#F2F2F5';

    ctx.save();
    ctx.rotate(a0);

    // Tangent line from inner circular opening (innerR, 0) sweeping outward to outer bezel rim
    const tx0 = innerR;
    const ty0 = 0;
    const tx1 = innerR;
    const ty1 = outerR * 1.38;
    const ax1 = Math.cos(a1 - a0) * outerR * 1.35;
    const ay1 = Math.sin(a1 - a0) * outerR * 1.35;

    ctx.beginPath();
    ctx.moveTo(tx0, ty0);
    ctx.lineTo(tx1, ty1);
    ctx.lineTo(ax1, ay1);
    ctx.lineTo(innerR * Math.cos(BLADE_STEP_RAD * 0.9), innerR * Math.sin(BLADE_STEP_RAD * 0.9));
    ctx.closePath();

    // Subtle directional micro-bevel drop shadow cast onto the adjacent leaf underneath
    ctx.shadowColor = `rgba(17, 17, 20, ${(0.075 * seamAlpha).toFixed(3)})`;
    ctx.shadowBlur = 4;
    ctx.shadowOffsetX = -1.2;
    ctx.shadowOffsetY = 1.2;
    ctx.fillStyle = fillHex;
    ctx.fill();

    // Reset shadow for razor-sharp 1px #D4D4D8 machined blade seam edge
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;

    ctx.beginPath();
    ctx.moveTo(tx0, ty0);
    ctx.lineTo(tx1, ty1);
    ctx.strokeStyle = `rgba(212, 212, 216, ${(0.95 * seamAlpha).toFixed(3)})`;
    ctx.lineWidth = 1.05;
    ctx.stroke();

    // Crisp subtle top-edge light catch parallel to the seam
    ctx.beginPath();
    ctx.moveTo(tx0 + 1, ty0 + 1);
    ctx.lineTo(tx1 + 1, ty1);
    ctx.strokeStyle = `rgba(255, 255, 255, ${(0.72 * seamAlpha).toFixed(3)})`;
    ctx.lineWidth = 0.85;
    ctx.stroke();

    ctx.restore();
  }

  // Crisp subtle outer iris ring recess framing the 184px aperture housing
  ctx.beginPath();
  ctx.arc(0, 0, outerR - 0.75, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(212, 212, 216, ${(0.82 * seamAlpha).toFixed(3)})`;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  ctx.restore();
}

/**
 * Renders the foreground circular mechanical iris clip mask on z-[34] strictly during
 * the Beat-2 vault drop so the tumbling 3D coin passes cleanly beneath the retracted
 * titanium blades and never overlaps the surrounding #FAFAFC white stage or keypad.
 */
export function drawIrisForegroundClipMask(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  openAmount: number,
): void {
  const open = clamp01(openAmount);
  if (open <= 0.005 || innerR <= 1) return;

  const pad = outerR + 96;

  ctx.save();

  // 1. Strict even-odd floor mask in pure #FAFAFC outside the live inner iris radius
  ctx.beginPath();
  ctx.rect(cx - pad, cy - pad, pad * 2, pad * 2);
  ctx.arc(cx, cy, innerR, 0, Math.PI * 2, true);
  ctx.fillStyle = '#FAFAFC';
  ctx.fill('evenodd');

  // 2. Redraw the retracted 8 matte-white/titanium iris blades cleanly over the ring perimeter
  drawEightIrisBlades(ctx, cx, cy, outerR, innerR, open);

  // 3. Soft recessed inner rim shadow lip over the vault opening edge
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
  ctx.clip();

  const edgeShadow = ctx.createRadialGradient(
    cx,
    cy,
    Math.max(0, innerR - 12),
    cx,
    cy,
    innerR,
  );
  edgeShadow.addColorStop(0.0, 'rgba(9, 9, 11, 0.0)');
  edgeShadow.addColorStop(0.68, 'rgba(9, 9, 11, 0.22)');
  edgeShadow.addColorStop(1.0, 'rgba(9, 9, 11, 0.62)');
  ctx.fillStyle = edgeShadow;
  ctx.fillRect(cx - innerR - 2, cy - innerR - 2, innerR * 2 + 4, innerR * 2 + 4);
  ctx.restore();

  ctx.restore();
}

/**
 * HiDPI 2D Canvas directly behind the 3D 1 Tiyin coin (z-[26]) that renders the
 * precision 8-blade matte-white / titanium mechanical iris aperture and deep circular
 * obsidian vault pit (#09090B) during Beat 4A Stage-2 PIN mismatches.
 * Completely invisible on pure #FAFAFC white when idle.
 */
export const IrisApertureBackdropCanvas = memo(function IrisApertureBackdropCanvas({
  active,
  coinAnchorRef,
}: IrisApertureBackdropCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const wakeRafRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let running = false;
    let width = 0;
    let height = 0;
    let wasDrawnLastFrame = false;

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

    const renderFrame = () => {
      rafId = 0;
      const isStageActive = activeRef.current;
      const anchor = coinAnchorRef.current;
      const openAmount = isStageActive && anchor.valid && anchor.irisOpen ? anchor.irisOpen : 0;

      if (openAmount > 0.002 && anchor.irisCx !== undefined && anchor.irisCy !== undefined) {
        ctx.clearRect(0, 0, width, height);

        const cx = anchor.irisCx;
        const cy = anchor.irisCy;
        const outerR = anchor.irisOuterR ?? 92;
        const innerR = anchor.irisInnerR ?? 88 * openAmount;

        // 1. Deep circular obsidian vault pit (#09090B) with subtle recessed vertical depth falloff
        if (innerR > 0.5) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, Math.min(outerR, innerR + 1.5), 0, Math.PI * 2);
          ctx.clip();

          const pitGrad = ctx.createRadialGradient(
            cx,
            cy - innerR * 0.22,
            innerR * 0.08,
            cx,
            cy,
            Math.max(4, innerR),
          );
          pitGrad.addColorStop(0.0, '#121216');
          pitGrad.addColorStop(0.55, '#09090B');
          pitGrad.addColorStop(1.0, '#040406');
          ctx.fillStyle = pitGrad;
          ctx.fillRect(cx - outerR - 2, cy - outerR - 2, outerR * 2 + 4, outerR * 2 + 4);

          // Crisp subtle inner shadow lip catching the top rim of the circular vault shaft
          ctx.beginPath();
          ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
          ctx.lineWidth = 3.5;
          ctx.stroke();

          ctx.restore();
        }

        // 2. 8 interlocking matte-white / ultra-light-titanium shutter blades rotating radially outward
        drawEightIrisBlades(ctx, cx, cy, outerR, innerR, openAmount);

        wasDrawnLastFrame = true;
      } else if (wasDrawnLastFrame) {
        ctx.clearRect(0, 0, width, height);
        wasDrawnLastFrame = false;
      }

      if (isStageActive) {
        rafId = window.requestAnimationFrame(renderFrame);
      } else {
        running = false;
      }
    };

    const startLoop = () => {
      if (running) return;
      running = true;
      rafId = window.requestAnimationFrame(renderFrame);
    };

    wakeRafRef.current = startLoop;

    if (activeRef.current) {
      startLoop();
    }

    return () => {
      wakeRafRef.current = null;
      resizeObs.disconnect();
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [coinAnchorRef]);

  useEffect(() => {
    if (active) {
      wakeRafRef.current?.();
    }
  }, [active]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-testid="iris-aperture-canvas"
      className={`pointer-events-none absolute inset-0 z-[26] h-full w-full transition-opacity duration-[180ms] ease-out ${
        active ? 'opacity-100' : 'opacity-0'
      }`}
    />
  );
});
