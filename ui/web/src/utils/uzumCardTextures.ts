import { drawCanonicalVisaLogo } from './networkLogoVectors';

export const UZUM_TEX_WIDTH = 2048;
export const UZUM_TEX_HEIGHT = 1292;

export const ATLAS_WIDTH = 2048;
export const ATLAS_HEIGHT = 512;
export const ATLAS_ROWS = 2;
export const ATLAS_COLS = 7;

// 14 cells in a 2-row x 7-column static grid (~292.57 x 256 px per glyph) for front number & MM/YY
export const FRONT_ATLAS_CELLS = [
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '/',
  'M',
  'Y',
  '•',
] as const;
export const FRONT_ATLAS_COLS = ATLAS_COLS; // 7
export const FRONT_ATLAS_ROWS = ATLAS_ROWS; // 2
export const FRONT_CELL_SLASH = 10;
export const FRONT_CELL_M = 11;
export const FRONT_CELL_Y = 12;
export const FRONT_CELL_DOT = 13;

// 11 cells in the same 2-row x 7-column static grid for back matte obsidian CVV
export const BACK_ATLAS_CELLS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '•'] as const;
export const BACK_ATLAS_COLS = ATLAS_COLS; // 7
export const BACK_ATLAS_ROWS = ATLAS_ROWS; // 2
export const BACK_CELL_DOT = 10;

export const VALID_THRU_WIDTH = 512;
export const VALID_THRU_HEIGHT = 96;

// Exact card-space bounds for the back CVV white box
export const BACK_CVV_X_MIN = 1160 / UZUM_TEX_WIDTH;
export const BACK_CVV_X_MAX = (1160 + 248) / UZUM_TEX_WIDTH;
export const BACK_CVV_Y_MIN = Math.round(UZUM_TEX_HEIGHT * 0.375) / UZUM_TEX_HEIGHT;
export const BACK_CVV_Y_MAX = (Math.round(UZUM_TEX_HEIGHT * 0.375) + 128) / UZUM_TEX_HEIGHT;

export type ActiveUzumField = 'number' | 'expiry' | 'cvv' | null;

export interface StaticGlyphAtlases {
  frontAtlas: HTMLCanvasElement;
  backAtlas: HTMLCanvasElement;
  validThruLabel: HTMLCanvasElement;
}

export interface UzumStaticMaps {
  frontColor: HTMLCanvasElement;
  frontMetalness: HTMLCanvasElement;
  frontRoughness: HTMLCanvasElement;
  frontBump: HTMLCanvasElement;
  backColor: HTMLCanvasElement;
  backRoughness: HTMLCanvasElement;
  backBump: HTMLCanvasElement;
}

let cachedStaticMaps: UzumStaticMaps | null = null;

function createOffscreen(w = UZUM_TEX_WIDTH, h = UZUM_TEX_HEIGHT): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - (1 - c) ** 3;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Deterministic fine micro-grain pattern simulating molded satin PVC plastic.
 */
function createMicroGrainCanvas(): HTMLCanvasElement {
  const size = 256;
  const c = createOffscreen(size, size);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  let seed = 0x5f3759df;
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = (seed >>> 24) & 0xff;
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/**
 * Traces the giant edge-to-edge cropped "UZUm" geometric wordmark (top 0%..32.5%, width 0%..100%)
 * matching the attached reference card letter-for-letter.
 */
function traceUzumWordmarkPaths(ctx: CanvasRenderingContext2D) {
  const sw = 114; // Consistent geometric stroke thickness across U, Z, U, m
  const baselineY = 408; // 31.58% of 1292
  const uBottomY = 423; // 32.74% of 1292 (optical overshoot on circular U bowls)

  // Helper: Geometric rounded U clipped cleanly at y = 0
  const traceU = (leftX: number, outerWidth: number) => {
    const rOut = outerWidth / 2;
    const rIn = rOut - sw;
    const cx = leftX + rOut;
    const cy = uBottomY - rOut;

    ctx.beginPath();
    ctx.moveTo(leftX, -48);
    ctx.lineTo(leftX, cy);
    ctx.arc(cx, cy, rOut, Math.PI, 0, true);
    ctx.lineTo(leftX + outerWidth, -48);
    ctx.lineTo(leftX + outerWidth - sw, -48);
    ctx.lineTo(leftX + outerWidth - sw, cy);
    ctx.arc(cx, cy, rIn, 0, Math.PI, false);
    ctx.lineTo(leftX + sw, -48);
    ctx.closePath();
  };

  // Helper: Bold geometric Z clipped at top bar y = 0
  const traceZ = () => {
    const xL = 468; // 22.85%
    const xR = 868; // 42.38%
    const topBarBottom = 94; // 7.28%
    const botBarTop = 307; // 23.76%
    const diagRightAtBot = 626;
    const diagLeftAtTop = 708;

    ctx.beginPath();
    ctx.moveTo(xL + 8, -48);
    ctx.lineTo(xR - 8, -48);
    ctx.lineTo(xR - 8, topBarBottom);
    ctx.lineTo(diagRightAtBot, botBarTop);
    ctx.lineTo(xR, botBarTop);
    ctx.lineTo(xR, baselineY);
    ctx.lineTo(xL, baselineY);
    ctx.lineTo(xL, botBarTop);
    ctx.lineTo(diagLeftAtTop, topBarBottom);
    ctx.lineTo(xL + 8, topBarBottom);
    ctx.closePath();
  };

  // Helper: Bold lowercase geometric two-arch "m" flush with right edge x = 2048
  const traceLowercaseM = () => {
    const leftX = 1362; // 66.50%
    const stemW = 114;
    const innerGap = 175;
    const rIn = innerGap / 2; // 87.5
    const rOut = rIn + stemW; // 201.5

    const cx1 = leftX + stemW + rIn; // 1563.5
    const midX = cx1 + rIn + stemW / 2; // 1708.0
    const cx2 = midX + stemW / 2 + rIn; // 1852.5
    const rightX = cx2 + rIn + stemW; // 2054.0 (flush with 2048)

    const ySpring = 188; // Inner arch top = 100.5 (7.8%), outer arch top = -13.5 (kissing/clipped y = 0)
    const dx = midX - cx1; // 144.5
    const valleyDy = Math.sqrt(Math.max(1, rOut * rOut - dx * dx)); // ~140.4
    const valleyAngleLeft = Math.atan2(-valleyDy, dx); // negative angle in top-right quadrant of arch 1
    const valleyAngleRight = Math.atan2(-valleyDy, -dx); // angle in top-left quadrant of arch 2

    ctx.beginPath();
    // Outer silhouette clockwise from bottom-left
    ctx.moveTo(leftX, baselineY);
    ctx.lineTo(leftX, ySpring);
    ctx.arc(cx1, ySpring, rOut, Math.PI, valleyAngleLeft, false);
    ctx.arc(cx2, ySpring, rOut, valleyAngleRight, 0, false);
    ctx.lineTo(rightX, baselineY);

    // Right leg bottom -> inner arch 2 counter-clockwise
    ctx.lineTo(rightX - stemW, baselineY);
    ctx.lineTo(rightX - stemW, ySpring);
    ctx.arc(cx2, ySpring, rIn, 0, Math.PI, true);
    ctx.lineTo(cx2 - rIn, baselineY);

    // Center leg bottom -> inner arch 1 counter-clockwise
    ctx.lineTo(cx1 + rIn, baselineY);
    ctx.lineTo(cx1 + rIn, ySpring);
    ctx.arc(cx1, ySpring, rIn, 0, Math.PI, true);
    ctx.lineTo(leftX + stemW, baselineY);
    ctx.closePath();
  };

  return { traceU, traceZ, traceLowercaseM };
}

function fillAndStrokeUzumWordmark(
  colorCtx: CanvasRenderingContext2D,
  roughCtx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
) {
  const { traceU, traceZ, traceLowercaseM } = traceUzumWordmarkPaths(colorCtx);

  const drawAll = (
    target: CanvasRenderingContext2D,
    mode: 'fill' | 'stroke',
  ) => {
    // 1. First U flush with left card edge (x: 0%..21.2%)
    traceU(-4, 434);
    if (mode === 'fill') target.fill();
    else target.stroke();

    // 2. Z (x: 22.85%..42.38%)
    traceZ();
    if (mode === 'fill') target.fill();
    else target.stroke();

    // 3. Second U (x: 44.3%..64.9%)
    traceU(906, 422);
    if (mode === 'fill') target.fill();
    else target.stroke();

    // 4. Lowercase geometric m flush with right edge (x: 66.5%..100%)
    traceLowercaseM();
    if (mode === 'fill') target.fill();
    else target.stroke();
  };

  // Exact horizontal lavender gradient across UZUm (luminous icy-lavender right without white blowout)
  colorCtx.save();
  const wordGrad = colorCtx.createLinearGradient(0, 0, UZUM_TEX_WIDTH, 0);
  wordGrad.addColorStop(0.0, '#8A44FC');
  wordGrad.addColorStop(0.28, '#9D62FF');
  wordGrad.addColorStop(0.55, '#B382FF');
  wordGrad.addColorStop(0.82, '#C9A8FF');
  wordGrad.addColorStop(1.0, '#D9C4FF');
  colorCtx.fillStyle = wordGrad;
  drawAll(colorCtx, 'fill');
  colorCtx.restore();

  // Spot-UV gloss finish on UZUm letters (roughness ~0.16 vs 0.34 base satin PVC)
  roughCtx.save();
  roughCtx.fillStyle = 'rgb(41, 41, 41)';
  drawAll(roughCtx, 'fill');
  roughCtx.restore();

  // Subtle 1px spot-UV micro-relief in bumpMap
  bumpCtx.save();
  bumpCtx.fillStyle = 'rgb(136, 136, 136)';
  drawAll(bumpCtx, 'fill');
  bumpCtx.strokeStyle = 'rgb(154, 154, 154)';
  bumpCtx.lineWidth = 2.5;
  drawAll(bumpCtx, 'stroke');
  bumpCtx.restore();
}



function drawUzumVisaLogo(
  colorCtx: CanvasRenderingContext2D,
  roughCtx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
) {
  drawCanonicalVisaLogo(colorCtx, '#FFFFFF', UZUM_TEX_WIDTH, UZUM_TEX_HEIGHT);
  // Glossy white ink (roughness ~0.14)
  drawCanonicalVisaLogo(roughCtx, 'rgb(36, 36, 36)', UZUM_TEX_WIDTH, UZUM_TEX_HEIGHT);
  // Tiny raised silkscreen ink relief in bumpMap
  drawCanonicalVisaLogo(bumpCtx, 'rgb(148, 148, 148)', UZUM_TEX_WIDTH, UZUM_TEX_HEIGHT);
}

/**
 * Clean matching deep-purple Uzum Bank back face (2048x1292).
 */
function buildUzumBackStatic(
  backColor: HTMLCanvasElement,
  backRoughness: HTMLCanvasElement,
  backBump: HTMLCanvasElement,
) {
  const ctx = backColor.getContext('2d')!;
  const rCtx = backRoughness.getContext('2d')!;
  const bCtx = backBump.getContext('2d')!;
  const W = UZUM_TEX_WIDTH;
  const H = UZUM_TEX_HEIGHT;

  // Satin PVC base roughness (0.34 -> rgb(87,87,87))
  rCtx.fillStyle = 'rgb(87, 87, 87)';
  rCtx.fillRect(0, 0, W, H);

  bCtx.fillStyle = 'rgb(128, 128, 128)';
  bCtx.fillRect(0, 0, W, H);

  // Matching deep Uzum purple diagonal gradient
  const bg = ctx.createLinearGradient(0, H, W, 0);
  bg.addColorStop(0.0, '#4C06DE');
  bg.addColorStop(0.55, '#681DF3');
  bg.addColorStop(1.0, '#8542FF');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle PVC micro-grain
  const grain = createMicroGrainCanvas();
  ctx.save();
  ctx.globalAlpha = 0.015;
  const pat = ctx.createPattern(grain, 'repeat');
  if (pat) {
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.restore();

  // Subtle top disclaimer / support header
  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.58)';
  ctx.font = '600 22px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('Служба поддержки 24/7  ·  +998 78 777 07 99  ·  uzumbank.uz', 88, 92);
  ctx.restore();

  // Sleek matte charcoal-black magnetic stripe (y: 11%..25%)
  const stripeY = Math.round(H * 0.11);
  const stripeH = Math.round(H * 0.14);
  const stripeGrad = ctx.createLinearGradient(0, stripeY, W, stripeY + stripeH);
  stripeGrad.addColorStop(0.0, '#0E0E12');
  stripeGrad.addColorStop(0.45, '#17171D');
  stripeGrad.addColorStop(0.75, '#111116');
  stripeGrad.addColorStop(1.0, '#16161B');
  ctx.fillStyle = stripeGrad;
  ctx.fillRect(0, stripeY, W, stripeH);

  // Subtle horizontal magnetic sheen line
  ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
  ctx.fillRect(0, stripeY + stripeH * 0.36, W, 3);
  // Matte roughness on magnetic stripe so it stays deep charcoal-black
  rCtx.fillStyle = 'rgb(198, 198, 198)';
  rCtx.fillRect(0, stripeY, W, stripeH);
  bCtx.fillStyle = 'rgb(112, 112, 112)';
  bCtx.fillRect(0, stripeY, W, stripeH);

  // Contactless NFC waves icon (white, right side below stripe)
  const nfcX = W - 154;
  const nfcY = Math.round(H * 0.435);
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.lineWidth = 6.5;
  ctx.lineCap = 'round';
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.arc(nfcX - 18, nfcY, 16 + i * 16, -0.62, 0.62);
    ctx.stroke();
  }
  ctx.restore();

  // Signature strip + CVV box
  const sigX = 88;
  const sigY = Math.round(H * 0.375);
  const sigW = 1040;
  const sigH = 128;

  ctx.save();
  drawRoundedRectPath(ctx, sigX, sigY, sigW, sigH, 16);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.90)';
  ctx.fill();
  ctx.clip();
  ctx.strokeStyle = 'rgba(104, 29, 243, 0.10)';
  ctx.lineWidth = 2;
  for (let y = sigY + 12; y < sigY + sigH; y += 14) {
    ctx.beginPath();
    ctx.moveTo(sigX, y);
    ctx.lineTo(sigX + sigW, y);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(24, 24, 27, 0.34)';
  ctx.font = '600 22px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('ПОДПИСЬ ДЕРЖАТЕЛЯ / AUTHORIZED SIGNATURE', sigX + 28, sigY + 72);
  ctx.restore();

  // CVV white panel
  const cvvX = sigX + sigW + 32;
  const cvvY = sigY;
  const cvvW = 248;
  const cvvH = sigH;

  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.font = '700 22px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('CVV', cvvX + 10, cvvY - 18);
  drawRoundedRectPath(ctx, cvvX, cvvY, cvvW, cvvH, 16);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  // Recessed signature/CVV panel in bumpMap
  bCtx.fillStyle = 'rgb(118, 118, 118)';
  drawRoundedRectPath(bCtx, sigX, sigY, sigW, sigH, 16);
  bCtx.fill();
  drawRoundedRectPath(bCtx, cvvX, cvvY, cvvW, cvvH, 16);
  bCtx.fill();

  // Clean legal micro-disclaimer
  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.56)';
  ctx.font = '500 21px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(
    'Данная карта является собственностью АО «Uzum Bank». Использование карты регулируется договором.',
    88,
    Math.round(H * 0.64),
  );
  ctx.fillText(
    'Не передавайте карту и код CVV третьим лицам. При утере немедленно заблокируйте карту в приложении.',
    88,
    Math.round(H * 0.678),
  );
  ctx.restore();

  // Bottom bar: minimalist white "uzum bank" wordmark left + VISA small right
  ctx.save();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 54px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('uzum', 88, H - 96);
  const uzumW = ctx.measureText('uzum').width;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
  ctx.font = '500 50px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(' bank', 88 + uzumW + 4, H - 96);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.font = '600 24px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText('uzumbank.uz', W - 88, H - 98);
  ctx.restore();
}

export function getOrBuildUzumStaticMaps(): UzumStaticMaps {
  if (cachedStaticMaps) return cachedStaticMaps;

  const frontColor = createOffscreen();
  const frontMetalness = createOffscreen();
  const frontRoughness = createOffscreen();
  const frontBump = createOffscreen();
  const backColor = createOffscreen();
  const backRoughness = createOffscreen();
  const backBump = createOffscreen();

  const cCtx = frontColor.getContext('2d')!;
  const mCtx = frontMetalness.getContext('2d')!;
  const rCtx = frontRoughness.getContext('2d')!;
  const bCtx = frontBump.getContext('2d')!;

  const W = UZUM_TEX_WIDTH;
  const H = UZUM_TEX_HEIGHT;

  // 1. Base Satin PVC PBR values
  // Metalness base = 0.06 -> rgb(15, 15, 15)
  mCtx.fillStyle = 'rgb(15, 15, 15)';
  mCtx.fillRect(0, 0, W, H);

  // Roughness base = 0.34 -> rgb(87, 87, 87)
  rCtx.fillStyle = 'rgb(87, 87, 87)';
  rCtx.fillRect(0, 0, W, H);

  // Bump base = neutral 0.5 -> rgb(128, 128, 128)
  bCtx.fillStyle = 'rgb(128, 128, 128)';
  bCtx.fillRect(0, 0, W, H);

  // 2. Exact Diagonal Purple Gradient (#4C06DE bottom-left -> #681DF3 mid -> #8C49FF top-right)
  const bgGrad = cCtx.createLinearGradient(0, H, W, 0);
  bgGrad.addColorStop(0.0, '#4A04DC');
  bgGrad.addColorStop(0.5, '#661BF0');
  bgGrad.addColorStop(1.0, '#8A45FE');
  cCtx.fillStyle = bgGrad;
  cCtx.fillRect(0, 0, W, H);

  // Subtle 1.5% PVC micro-grain noise on color & roughness
  const grain = createMicroGrainCanvas();
  const grainPattern = cCtx.createPattern(grain, 'repeat');
  if (grainPattern) {
    cCtx.save();
    cCtx.globalAlpha = 0.015;
    cCtx.fillStyle = grainPattern;
    cCtx.fillRect(0, 0, W, H);
    cCtx.restore();

    rCtx.save();
    rCtx.globalAlpha = 0.03;
    rCtx.fillStyle = grainPattern;
    rCtx.fillRect(0, 0, W, H);
    rCtx.restore();

    bCtx.save();
    bCtx.globalAlpha = 0.02;
    bCtx.fillStyle = grainPattern;
    bCtx.fillRect(0, 0, W, H);
    bCtx.restore();
  }

  // 3. Giant cropped edge-to-edge UZUm wordmark + spot-UV gloss
  fillAndStrokeUzumWordmark(cCtx, rCtx, bCtx);

  // 4. Official pure white italic VISA SVG logo
  drawUzumVisaLogo(cCtx, rCtx, bCtx);

  // 6. Clean matching back face
  buildUzumBackStatic(backColor, backRoughness, backBump);

  cachedStaticMaps = {
    frontColor,
    frontMetalness,
    frontRoughness,
    frontBump,
    backColor,
    backRoughness,
    backBump,
  };
  return cachedStaticMaps;
}

/**
 * Bakes the static 2048x512 (2-row x 7-col) Retina front glyph atlas ONCE on mount:
 * 0 1 2 3 4 5 6 / 7 8 9 / M Y • (~292.57 x 256 px per cell).
 * Pure crisp #FFFFFF ink with a tight 1-pass dark contact edge (no mushy blur).
 */
export function bakeFrontGlyphAtlas(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, ATLAS_WIDTH, ATLAS_HEIGHT);

  const cellW = ATLAS_WIDTH / FRONT_ATLAS_COLS;
  const cellH = ATLAS_HEIGHT / FRONT_ATLAS_ROWS;
  const font = '700 184px "JetBrains Mono", "SF Mono", "Roboto Mono", monospace';

  for (let i = 0; i < FRONT_ATLAS_CELLS.length; i++) {
    const ch = FRONT_ATLAS_CELLS[i];
    const col = i % FRONT_ATLAS_COLS;
    const row = Math.floor(i / FRONT_ATLAS_COLS);
    const x0 = col * cellW;
    const y0 = row * cellH;
    const cx = x0 + cellW * 0.5;
    const cy = y0 + cellH * 0.51;

    ctx.save();
    // Generous safety inset so trilinear mipmapping + negative LOD bias never bleeds across cells
    ctx.beginPath();
    ctx.rect(x0 + 8, y0 + 6, cellW - 16, cellH - 12);
    ctx.clip();

    if (ch === '•') {
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(cx, cy, 16, 0, Math.PI * 2);
      ctx.fill();
    } else if (ch === 'M' || ch === 'Y') {
      ctx.font = font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(ch, cx, cy);
    } else {
      ctx.font = font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
      ctx.shadowBlur = 1.5;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 3;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(ch, cx, cy);
    }

    ctx.restore();
  }
}

/**
 * Bakes the static 2048x512 (2-row x 7-col) back CVV glyph atlas ONCE on mount
 * (0 1 2 3 4 5 6 / 7 8 9 •) in razor-sharp obsidian (#0F1115), zero blur/glow.
 */
export function bakeBackGlyphAtlas(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, ATLAS_WIDTH, ATLAS_HEIGHT);

  const cellW = ATLAS_WIDTH / BACK_ATLAS_COLS;
  const cellH = ATLAS_HEIGHT / BACK_ATLAS_ROWS;
  const font = 'italic 700 188px "JetBrains Mono", "SF Mono", "Roboto Mono", monospace';

  for (let i = 0; i < BACK_ATLAS_CELLS.length; i++) {
    const ch = BACK_ATLAS_CELLS[i];
    const col = i % BACK_ATLAS_COLS;
    const row = Math.floor(i / BACK_ATLAS_COLS);
    const x0 = col * cellW;
    const y0 = row * cellH;
    const cx = x0 + cellW * 0.5;
    const cy = y0 + cellH * 0.51;

    ctx.save();
    ctx.beginPath();
    ctx.rect(x0 + 8, y0 + 6, cellW - 16, cellH - 12);
    ctx.clip();

    if (ch === '•') {
      ctx.fillStyle = '#0F1115';
      ctx.beginPath();
      ctx.arc(cx, cy, 18, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.font = font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#0F1115';
      ctx.fillText(ch, cx, cy);
    }

    ctx.restore();
  }
}

/**
 * Bakes the crisp Retina static VALID THRU label ONCE on mount for dark/vivid cards.
 */
export function bakeValidThruLabel(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, VALID_THRU_WIDTH, VALID_THRU_HEIGHT);
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.68)';
  ctx.shadowBlur = 1.2;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '600 60px "JetBrains Mono", "SF Mono", "Roboto Mono", monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('VALID THRU', 6, VALID_THRU_HEIGHT * 0.52);
  ctx.restore();
}

export function buildStaticGlyphAtlases(): StaticGlyphAtlases {
  const frontAtlas = createOffscreen(ATLAS_WIDTH, ATLAS_HEIGHT);
  const backAtlas = createOffscreen(ATLAS_WIDTH, ATLAS_HEIGHT);
  const validThruLabel = createOffscreen(VALID_THRU_WIDTH, VALID_THRU_HEIGHT);

  bakeFrontGlyphAtlas(frontAtlas);
  bakeBackGlyphAtlas(backAtlas);
  bakeValidThruLabel(validThruLabel);

  return { frontAtlas, backAtlas, validThruLabel };
}

export { easeOutCubic };
