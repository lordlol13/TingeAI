export const CARD_CANVAS_W = 2048;
export const CARD_CANVAS_H = 1292;

export type PaymentNetworkLogoId = 'visa' | 'mastercard' | 'uzcard' | 'humo';

/**
 * Single shared canonical 2048x1292 layout specification for all payment network logos.
 * Reused 1:1 by BOTH Stage-1 blank-card full-face overlays AND Stage-2 full bank cards
 * so Stage 1 -> Stage 2 diagonal wave reveals have ZERO position shift and ZERO scaling jump.
 */
export const NETWORK_LOGO_LAYOUT = {
  visa: {
    xNorm: 0.722,
    yNorm: 0.799,
    wNorm: 0.228, // x: 72.2%..95.0%, y: 80.2%..91.8%
    pivotXNorm: 0.836,
    pivotYNorm: 0.858,
  },
  mastercard: {
    cxLeftNorm: 0.804,
    cxRightNorm: 0.884,
    cyNorm: 0.822,
    rNorm: 126 / CARD_CANVAS_W, // exact lock with AVO Mastercard circles
    pivotXNorm: 0.844,
    pivotYNorm: 0.822,
  },
  uzcard: {
    // Exact bottom-right vertical lockup anchor: x: 77%..93%, y: 67%..92%
    xNorm: 0.77,
    yNorm: 0.67,
    wNorm: 0.16,
    hNorm: 0.25,
    pivotXNorm: 0.85,
    pivotYNorm: 0.795,
  },
  humo: {
    // Exact bottom-right anchor for Stage-1 HUMO: x: 70%..94%, y: 77%..90%
    xNorm: 0.70,
    yNorm: 0.77,
    wNorm: 0.24,
    hNorm: 0.13,
    pivotXNorm: 0.82,
    pivotYNorm: 0.835,
  },
} as const;

/**
 * Canonical official italic VISA vector paths (viewBox width 794.6, height 260.4).
 */
const CANONICAL_VISA_PATHS = [
  // Swept horizontal wing + V
  'M294.7 13.7L191.2 260.4L123.5 260.4L72.6 63.3C69.5 51.2 66.8 46.8 57.4 41.7C42.1 33.4 16.9 25.6 0 21.9L1.6 13.7L110.2 13.7C124.0 13.7 136.5 22.9 139.6 38.9L166.4 181.6L232.9 13.7L294.7 13.7Z',
  // Italic I
  'M351.2 260.4L289.9 260.4L328.3 13.7L389.6 13.7L351.2 260.4Z',
  // Bold curved italic S
  'M584.0 21.1C571.8 16.3 552.7 11.1 528.8 11.1C468.0 11.1 425.2 43.4 424.9 89.6C424.5 123.7 455.4 142.8 478.7 154.2C502.6 165.8 510.6 173.3 510.5 183.7C510.3 199.6 491.3 206.9 473.6 206.9C448.9 206.9 435.8 203.3 415.6 194.4L407.6 190.6L399.0 243.9C413.4 250.5 440.1 256.3 467.8 256.6C532.5 256.6 574.6 224.7 575.1 175.3C575.3 148.2 558.9 127.6 523.4 110.6C501.9 99.6 488.7 92.3 488.8 81.1C488.8 71.2 499.9 60.6 523.9 60.6C543.9 60.3 558.4 64.9 569.7 69.7L575.2 72.4L584.0 21.1Z',
  // Sharp italic A with crisp counter cutout
  'M744.2 13.7L696.9 13.7C682.2 13.7 671.3 17.9 664.9 33.3L574.0 260.4L638.5 260.4C638.5 260.4 649.1 231.1 651.5 224.6C658.5 224.6 721.2 224.7 730.2 224.7C732.0 233.0 737.6 260.4 737.6 260.4L794.6 260.4L744.2 13.7ZM669.0 175.8C674.1 162.1 693.6 109.1 693.6 109.1C693.2 109.7 698.6 95.3 701.8 86.3L705.9 107.0C705.9 107.0 717.7 164.0 720.2 175.8L669.0 175.8Z',
];

let cachedVisaPath2Ds: Path2D[] | null = null;
function getVisaPath2Ds(): Path2D[] {
  if (!cachedVisaPath2Ds) {
    cachedVisaPath2Ds = CANONICAL_VISA_PATHS.map((d) => new Path2D(d));
  }
  return cachedVisaPath2Ds;
}

/**
 * Draws the exact pixel-locked official italic VISA logo onto any 2048x1292 (or proportional) canvas.
 */
export function drawCanonicalVisaLogo(
  ctx: CanvasRenderingContext2D,
  fillStyle: string,
  W = CARD_CANVAS_W,
  H = CARD_CANVAS_H,
) {
  const { xNorm, yNorm, wNorm } = NETWORK_LOGO_LAYOUT.visa;
  const targetX = W * xNorm;
  const targetY = H * yNorm;
  const targetW = W * wNorm;
  const scale = targetW / 794.6;
  const paths = getVisaPath2Ds();

  ctx.save();
  ctx.translate(targetX, targetY);
  ctx.scale(scale, scale);
  ctx.fillStyle = fillStyle;
  for (const p of paths) {
    ctx.fill(p, 'evenodd');
  }
  ctx.restore();
}

/**
 * Draws the exact pixel-locked official interlocking Mastercard circles (#EB001B, #F79E1B, #FF5F00).
 */
export function drawCanonicalMastercardLogo(
  ctx: CanvasRenderingContext2D,
  W = CARD_CANVAS_W,
  H = CARD_CANVAS_H,
) {
  const { cxLeftNorm, cxRightNorm, cyNorm, rNorm } = NETWORK_LOGO_LAYOUT.mastercard;
  const r = W * rNorm;
  const cy = H * cyNorm;
  const cxLeft = W * cxLeftNorm;
  const cxRight = W * cxRightNorm;

  ctx.save();
  ctx.beginPath();
  ctx.arc(cxLeft, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = '#EB001B';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cxRight, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = '#F79E1B';
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.arc(cxLeft, cy, r, 0, Math.PI * 2);
  ctx.clip();
  ctx.beginPath();
  ctx.arc(cxRight, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = '#FF5F00';
  ctx.fill();
  ctx.restore();
  ctx.restore();
}

/**
 * Draws the exact pixel-locked Mastercard solid silhouette mask for roughnessMap / bumpMap.
 */
export function drawCanonicalMastercardMask(
  ctx: CanvasRenderingContext2D,
  fillStyle: string,
  W = CARD_CANVAS_W,
  H = CARD_CANVAS_H,
) {
  const { cxLeftNorm, cxRightNorm, cyNorm, rNorm } = NETWORK_LOGO_LAYOUT.mastercard;
  const r = W * rNorm;
  const cy = H * cyNorm;
  const cxLeft = W * cxLeftNorm;
  const cxRight = W * cxRightNorm;

  ctx.save();
  ctx.fillStyle = fillStyle;
  ctx.beginPath();
  ctx.arc(cxLeft, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cxRight, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Draws ONLY the signature UZCARD geometric `U` icon with:
 *  - Bold rounded geometric `U` in `primaryColor`
 *  - Clean horizontal transparent slit slicing the right vertical stem mid-way
 *  - Curved concave quarter-circle cutout at top-right filled with vibrant tangerine-orange (`accentColor`) wedge
 *
 * Designed in local normalized coordinates [0..100] x [0..106] and mapped cleanly into (x, y, size).
 * Uses an offscreen mini-canvas when `transparentCutouts` is needed so the cutouts reveal the card
 * background underneath cleanly without erasing existing card layers.
 */
export function drawUzcardUConduitPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  primaryColor: string,
  accentColor: string,
) {
  // Coordinate system: 100w x 104h matching uzcard_64f74f0f.webp proportions 1:1
  const scaleX = w / 100;
  const scaleY = h / 104;

  // Render the U shape onto a tiny temporary canvas so destination-out cutouts stay strictly isolated
  const pad = 4;
  const tmpW = Math.max(8, Math.ceil(w + pad * 2));
  const tmpH = Math.max(8, Math.ceil(h + pad * 2));
  const tmp = document.createElement('canvas');
  tmp.width = tmpW;
  tmp.height = tmpH;
  const t = tmp.getContext('2d')!;

  t.save();
  t.translate(pad, pad);
  t.scale(scaleX, scaleY);

  const cr = 3.2; // crisp subtly rounded stem top corners
  const outerR = 50; // full semi-circular outer bottom curve (center at x=50, y=54)
  const innerR = 16.5; // inner U-bowl semicircle radius
  const bowlCenterY = 54;
  const stemInnerLeft = 33.5;
  const stemInnerRight = 66.5;

  // 1. Solid outer U silhouette
  t.beginPath();
  // Top-left corner of left stem
  t.moveTo(cr, 0);
  t.lineTo(stemInnerLeft - cr, 0);
  t.quadraticCurveTo(stemInnerLeft, 0, stemInnerLeft, cr);
  // Down left inner wall to bowl
  t.lineTo(stemInnerLeft, bowlCenterY);
  // Inner semicircular bowl (counter-clockwise from PI to 0)
  t.arc(50, bowlCenterY, innerR, Math.PI, 0, true);
  // Up right inner wall to top of right stem
  t.lineTo(stemInnerRight, cr);
  t.quadraticCurveTo(stemInnerRight, 0, stemInnerRight + cr, 0);
  // Top of right stem to top-right outer corner
  t.lineTo(100 - cr, 0);
  t.quadraticCurveTo(100, 0, 100, cr);
  // Down right outer wall to bottom bowl
  t.lineTo(100, bowlCenterY);
  // Outer semicircular bowl (clockwise from 0 to PI)
  t.arc(50, bowlCenterY, outerR, 0, Math.PI, false);
  // Up left outer wall back to top-left
  t.lineTo(0, cr);
  t.quadraticCurveTo(0, 0, cr, 0);
  t.closePath();
  t.fillStyle = primaryColor;
  t.fill();

  // 2. Signature clean cutouts on the right vertical stem via destination-out
  t.globalCompositeOperation = 'destination-out';

  // 2a. Horizontal slit slicing the right stem cleanly mid-way (y: 41.2..47.4)
  t.fillStyle = '#000000';
  t.fillRect(stemInnerRight - 2, 41.2, 100 - stemInnerRight + 4, 6.2);

  // 2b. Concave quarter-circle channel at top-right corner centered at (100, 0)
  t.beginPath();
  t.moveTo(100, 0);
  t.arc(100, 0, 26.8, Math.PI * 0.5, Math.PI, false);
  t.closePath();
  t.fill();

  // 3. Vibrant tangerine-orange (#EE7C11) curved quarter-circle wedge nested in top-right corner
  t.globalCompositeOperation = 'source-over';
  t.beginPath();
  // Subtly rounded outer top-right corner matching the U's outer silhouette
  t.moveTo(100 - 20.6, 0);
  t.lineTo(100 - cr, 0);
  t.quadraticCurveTo(100, 0, 100, cr);
  t.lineTo(100, 20.6);
  // Concave inner arc sweeping from bottom-right (100, 20.6) to top (79.4, 0)
  t.arc(100, 0, 20.6, Math.PI * 0.5, Math.PI, false);
  t.closePath();
  t.fillStyle = accentColor;
  t.fill();

  t.restore();

  ctx.drawImage(tmp, x - pad, y - pad);
}

/**
 * Draws custom vector geometric `U Z C A R D` wordmark matching uzcard_64f74f0f.webp 1:1:
 *  - Clean wide-tracked geometric uppercase letters
 *  - Extended diagonal leg on `R` reaching subtly below baseline
 *  - Superscript teardrop / leaf dot right after the top-right of `D`
 */
function drawUzcardWordmarkVector(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
) {
  // Normalized design box: 112w x 20h (letters span 0..104, teardrop dot at 107..112)
  const sx = w / 112;
  const sy = h / 20;

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(sx, sy);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 2.65;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  // U (x: 1.5..12.5)
  ctx.beginPath();
  ctx.moveTo(2.0, 1.5);
  ctx.lineTo(2.0, 12.2);
  ctx.arc(7.0, 12.2, 5.0, Math.PI, 0, true);
  ctx.lineTo(12.0, 1.5);
  ctx.stroke();

  // Z (x: 19.5..30.0)
  ctx.beginPath();
  ctx.moveTo(19.5, 2.8);
  ctx.lineTo(29.2, 2.8);
  ctx.lineTo(20.1, 16.0);
  ctx.lineTo(29.8, 16.0);
  ctx.stroke();

  // C (x: 37.5..48.5)
  ctx.beginPath();
  ctx.arc(44.2, 9.4, 6.7, -Math.PI * 0.28, Math.PI * 0.28, true);
  ctx.stroke();

  // A (x: 54.5..66.5)
  ctx.beginPath();
  ctx.moveTo(55.4, 17.2);
  ctx.lineTo(60.6, 2.4);
  ctx.lineTo(65.8, 17.2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(57.2, 12.8);
  ctx.lineTo(64.0, 12.8);
  ctx.stroke();

  // R (x: 73.5..85.5) with signature slightly extended diagonal leg below baseline
  ctx.beginPath();
  ctx.moveTo(74.4, 17.2);
  ctx.lineTo(74.4, 2.8);
  ctx.lineTo(80.2, 2.8);
  ctx.arc(80.2, 6.6, 3.8, -Math.PI * 0.5, Math.PI * 0.5, false);
  ctx.lineTo(74.4, 10.4);
  ctx.stroke();
  // Extended diagonal leg of R
  ctx.beginPath();
  ctx.moveTo(79.4, 10.4);
  ctx.lineTo(84.4, 19.4);
  ctx.stroke();

  // D (x: 91.5..103.5)
  ctx.beginPath();
  ctx.moveTo(92.4, 16.0);
  ctx.lineTo(92.4, 2.8);
  ctx.lineTo(96.8, 2.8);
  ctx.arc(96.8, 9.4, 6.6, -Math.PI * 0.5, Math.PI * 0.5, false);
  ctx.closePath();
  ctx.stroke();

  // Signature tiny teardrop / leaf superscript dot after D (x: 106.2..111.4, y: -1.6..3.6)
  ctx.beginPath();
  ctx.moveTo(111.2, -1.2);
  ctx.lineTo(108.5, -1.2);
  ctx.arc(108.5, 1.5, 2.7, -Math.PI * 0.5, Math.PI, true);
  ctx.arc(108.5, 1.5, 2.7, Math.PI, 0, true);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
}

/**
 * Draws the exact official vertical UZCARD lockup inside (x, y, w, h), matching uzcard_64f74f0f.webp.
 */
export function drawCanonicalUzcardLogo(
  ctx: CanvasRenderingContext2D,
  options: {
    primaryColor: string;
    accentColor: string;
    x: number;
    y: number;
    w: number;
    h: number;
  },
) {
  const { primaryColor, accentColor, x, y, w, h } = options;
  // Match uzcard_64f74f0f.webp exact vertical balance: sleek ~0.88:1 U icon above wide-tracked UZCARD
  const uH = h * 0.75;
  const uW = Math.min(w * 0.82, uH * 0.88);
  const uX = x + (w - uW) * 0.46;
  const uY = y;

  drawUzcardUConduitPath(ctx, uX, uY, uW, uH, primaryColor, accentColor);

  const wordH = h * 0.155;
  const wordY = y + h - wordH;
  drawUzcardWordmarkVector(ctx, x, wordY, w, wordH, primaryColor);
}

/**
 * Draws the pixel-locked official vertical UZCARD logo in the canonical bottom-right anchor
 * (`x: 77%..93%`, `y: 67%..92%`) on any 2048x1292 (or proportional) card canvas.
 */
export function drawCanonicalUzcardAnchored(
  ctx: CanvasRenderingContext2D,
  primaryColor = '#193B78',
  accentColor = '#EE7C11',
  W = CARD_CANVAS_W,
  H = CARD_CANVAS_H,
) {
  const { xNorm, yNorm, wNorm, hNorm } = NETWORK_LOGO_LAYOUT.uzcard;
  drawCanonicalUzcardLogo(ctx, {
    primaryColor,
    accentColor,
    x: W * xNorm,
    y: H * yNorm,
    w: W * wNorm,
    h: H * hNorm,
  });
}

/**
 * Creates the exact brushed metallic gold gradient matching humo_af55c6d4.png.
 */
export function createHumoGoldGradient(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): CanvasGradient {
  const grad = ctx.createLinearGradient(x, y + h * 0.12, x + w, y + h * 0.88);
  grad.addColorStop(0.0, '#B48A22');
  grad.addColorStop(0.18, '#D7B54D');
  grad.addColorStop(0.36, '#F4DF83');
  grad.addColorStop(0.52, '#C79B29');
  grad.addColorStop(0.72, '#F0DA78');
  grad.addColorStop(0.88, '#C99D2B');
  grad.addColorStop(1.0, '#AD831E');
  return grad;
}

/**
 * Draws the exact authentic feathered `HUMO` wordmark from humo_af55c6d4.png
 * inside any target bounding box (x, y, w, h):
 *  - Left stem of `H` formed by 3 sweeping curved golden bird-wing feathers curving down-left
 *  - Horizontal crossbar + bold right stem of `H` with signature curved-top inward flare
 *  - Bold rounded geometric `U`, `M`, `O`
 */
export function drawCanonicalHumoWordmark(
  ctx: CanvasRenderingContext2D,
  options: {
    x: number;
    y: number;
    w: number;
    h: number;
    fillStyle?: string | CanvasGradient;
  },
) {
  const { x, y, w, h } = options;
  const fill = options.fillStyle ?? createHumoGoldGradient(ctx, x, y, w, h);

  // Normalized design box: 564w x 154h (exact aspect ratio ~3.66:1 matching humo_af55c6d4.png)
  const scale = Math.min(w / 564, h / 154);
  const offsetX = x + (w - 564 * scale) / 2;
  const offsetY = y + (h - 154 * scale) / 2;

  ctx.save();
  ctx.translate(offsetX, offsetY);
  ctx.scale(scale, scale);
  ctx.fillStyle = fill;

  // ===== 1. `H` — 3 Sweeping Curved Bird-Wing Feathers (Left Stem) + Crossbar + Right Stem =====
  // Innermost/tallest wing feather + integrated horizontal crossbar + curved-top right stem
  ctx.beginPath();
  // Top-left pointed tip of main feather
  ctx.moveTo(57, 10);
  // Outer left convex curve of main feather sweeping down toward bottom-right tip
  ctx.bezierCurveTo(32, 22, 23, 62, 34, 96);
  ctx.bezierCurveTo(40, 114, 51, 129, 63, 138);
  // Inner curve rising back up to bottom of crossbar
  ctx.bezierCurveTo(55, 118, 52, 98, 53, 81);
  // Horizontal crossbar bottom edge -> right stem inner wall
  ctx.lineTo(100, 81);
  // Right stem inner wall down to rounded bottom
  ctx.lineTo(100, 126);
  ctx.bezierCurveTo(100, 136, 105, 139, 114, 139);
  ctx.bezierCurveTo(123, 139, 128, 135, 128, 125);
  // Right stem outer wall up to rounded curved top
  ctx.lineTo(128, 28);
  ctx.bezierCurveTo(128, 13, 118, 8, 104, 8);
  // Subtle inward-curved top-left serif beak matching humo_af55c6d4.png
  ctx.bezierCurveTo(99, 8, 95, 10, 97, 14);
  ctx.bezierCurveTo(100, 19, 100, 24, 100, 31);
  ctx.lineTo(100, 58);
  // Crossbar top edge back to main feather inner wall
  ctx.lineTo(54, 58);
  ctx.bezierCurveTo(54, 41, 56, 25, 62, 13);
  ctx.quadraticCurveTo(60, 10, 57, 10);
  ctx.closePath();
  ctx.fill();

  // Middle sweeping wing feather (hugs left of main feather, sweeps down-left & under)
  ctx.beginPath();
  ctx.moveTo(29, 32);
  ctx.bezierCurveTo(13, 50, 11, 84, 24, 110);
  ctx.bezierCurveTo(33, 128, 48, 139, 63, 145);
  ctx.bezierCurveTo(49, 133, 39, 119, 33, 102);
  ctx.bezierCurveTo(23, 76, 24, 51, 32, 34);
  ctx.closePath();
  ctx.fill();

  // Outermost lower wing feather (tucks tightly along bottom-left arc)
  ctx.beginPath();
  ctx.moveTo(10, 84);
  ctx.bezierCurveTo(2, 106, 12, 130, 33, 142);
  ctx.bezierCurveTo(44, 148, 54, 150, 62, 148);
  ctx.bezierCurveTo(47, 143, 34, 134, 25, 120);
  ctx.bezierCurveTo(16, 108, 13, 96, 12, 85);
  ctx.closePath();
  ctx.fill();

  // ===== 2. `U` — Bold Rounded Geometric U =====
  ctx.beginPath();
  ctx.moveTo(154, 22);
  ctx.bezierCurveTo(154, 12, 160, 8, 168, 8);
  ctx.bezierCurveTo(177, 8, 182, 12, 182, 22);
  ctx.lineTo(182, 86);
  ctx.bezierCurveTo(182, 106, 193, 117, 210, 117);
  ctx.bezierCurveTo(227, 117, 238, 106, 238, 86);
  ctx.lineTo(238, 22);
  ctx.bezierCurveTo(238, 12, 243, 8, 252, 8);
  ctx.bezierCurveTo(260, 8, 266, 12, 266, 22);
  ctx.lineTo(266, 86);
  ctx.bezierCurveTo(266, 122, 243, 143, 210, 143);
  ctx.bezierCurveTo(177, 143, 154, 122, 154, 86);
  ctx.closePath();
  ctx.fill();

  // ===== 3. `M` — Bold Rounded Geometric M with Smooth Center V-Apex =====
  ctx.beginPath();
  ctx.moveTo(294, 126);
  ctx.lineTo(294, 27);
  ctx.bezierCurveTo(294, 13, 302, 8, 313, 8);
  ctx.bezierCurveTo(322, 8, 328, 13, 334, 24);
  ctx.lineTo(362, 79);
  ctx.lineTo(390, 24);
  ctx.bezierCurveTo(396, 13, 402, 8, 411, 8);
  ctx.bezierCurveTo(422, 8, 430, 13, 430, 27);
  ctx.lineTo(430, 126);
  ctx.bezierCurveTo(430, 136, 424, 140, 416, 140);
  ctx.bezierCurveTo(407, 140, 402, 136, 402, 126);
  ctx.lineTo(402, 57);
  ctx.lineTo(374, 108);
  ctx.bezierCurveTo(370, 115, 366, 118, 362, 118);
  ctx.bezierCurveTo(358, 118, 354, 115, 350, 108);
  ctx.lineTo(322, 57);
  ctx.lineTo(322, 126);
  ctx.bezierCurveTo(322, 136, 317, 140, 308, 140);
  ctx.bezierCurveTo(300, 140, 294, 136, 294, 126);
  ctx.closePath();
  ctx.fill();

  // ===== 4. `O` — Bold Clean Geometric Oval O (even-odd counter) =====
  ctx.beginPath();
  ctx.ellipse(500, 74.5, 62, 68, 0, 0, Math.PI * 2);
  ctx.ellipse(500, 74.5, 34, 42, 0, 0, Math.PI * 2);
  ctx.fill('evenodd');

  ctx.restore();
}

/**
 * Draws the authentic feathered metallic gold HUMO wordmark in the canonical bottom-right anchor
 * (`x: 70%..94%`, `y: 77%..90%`) for Stage-1 Blank Card reveal.
 */
export function drawCanonicalHumoAnchored(
  ctx: CanvasRenderingContext2D,
  W = CARD_CANVAS_W,
  H = CARD_CANVAS_H,
) {
  const { xNorm, yNorm, wNorm, hNorm } = NETWORK_LOGO_LAYOUT.humo;
  drawCanonicalHumoWordmark(ctx, {
    x: W * xNorm,
    y: H * yNorm,
    w: W * wNorm,
    h: H * hNorm,
  });
}
