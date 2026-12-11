import { UZUM_TEX_HEIGHT, UZUM_TEX_WIDTH, UzumStaticMaps } from './uzumCardTextures';
import { drawCanonicalVisaLogo } from './networkLogoVectors';

let cachedMonixMaps: UzumStaticMaps | null = null;
let cachedMonixGrain: HTMLCanvasElement | null = null;

function createOffscreen(w = UZUM_TEX_WIDTH, h = UZUM_TEX_HEIGHT): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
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
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function createMonixMicroGrain(): HTMLCanvasElement {
  if (cachedMonixGrain) return cachedMonixGrain;
  const size = 256;
  const c = createOffscreen(size, size);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  let seed = 42918371;
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = 118 + ((seed >>> 24) % 20);
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  cachedMonixGrain = c;
  return c;
}

/**
 * Draws the custom vector "MONIX" wordmark in exact geometric proportions matching the reference photo:
 * - Flared-leg bold geometric M
 * - Thick circular geometric O (slight top/bottom optical overshoot)
 * - Bold geometric N, I, and wide X
 * Local coordinate space spans x: 0..1424, y: 0..274 (with O overshooting -10..+284).
 */
function drawMonixWordmark(
  colorCtx: CanvasRenderingContext2D,
  roughCtx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
  originX: number,
  originY: number,
  scale: number,
) {
  const paint = (ctx: CanvasRenderingContext2D, fill: string) => {
    ctx.save();
    ctx.translate(originX, originY);
    ctx.scale(scale, scale);
    ctx.fillStyle = fill;

    // --- 1. "M" (x: 0..370, y: 0..274) with subtle outward-flared outer legs ---
    ctx.beginPath();
    ctx.moveTo(0, 274);
    ctx.lineTo(42, 0);
    ctx.lineTo(116, 0);
    ctx.lineTo(185, 158);
    ctx.lineTo(254, 0);
    ctx.lineTo(328, 0);
    ctx.lineTo(370, 274);
    ctx.lineTo(290, 274);
    ctx.lineTo(268, 124);
    ctx.lineTo(206, 238);
    ctx.lineTo(164, 238);
    ctx.lineTo(102, 124);
    ctx.lineTo(80, 274);
    ctx.closePath();
    ctx.fill();

    // --- 2. "O" (perfect thick geometric ring, center x=534, y=137, outer R=147, inner R=72) ---
    ctx.beginPath();
    ctx.arc(534, 137, 147, 0, Math.PI * 2);
    ctx.moveTo(534 + 72, 137);
    ctx.arc(534, 137, 72, 0, Math.PI * 2, true);
    ctx.fill('evenodd');

    // --- 3. "N" (x: 716..994, y: 0..274) ---
    ctx.beginPath();
    ctx.moveTo(716, 274);
    ctx.lineTo(716, 0);
    ctx.lineTo(790, 0);
    ctx.lineTo(918, 156);
    ctx.lineTo(918, 0);
    ctx.lineTo(994, 0);
    ctx.lineTo(994, 274);
    ctx.lineTo(924, 274);
    ctx.lineTo(792, 114);
    ctx.lineTo(792, 274);
    ctx.closePath();
    ctx.fill();

    // --- 4. "I" (x: 1028..1108, y: 0..274) ---
    ctx.fillRect(1028, 0, 80, 274);

    // --- 5. "X" (x: 1138..1426, y: 0..274) ---
    // Top-left to bottom-right diagonal bar
    ctx.beginPath();
    ctx.moveTo(1140, 0);
    ctx.lineTo(1230, 0);
    ctx.lineTo(1426, 274);
    ctx.lineTo(1336, 274);
    ctx.closePath();
    ctx.fill();

    // Top-right to bottom-left diagonal bar
    ctx.beginPath();
    ctx.moveTo(1336, 0);
    ctx.lineTo(1426, 0);
    ctx.lineTo(1230, 274);
    ctx.lineTo(1140, 274);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  };

  // Deep navy-petrol brand ink calibrated so studio lighting lands exact #113748
  paint(colorCtx, '#0B2936');
  // Subtle satin spot-UV sheen on wordmark against smooth matte mint body
  paint(roughCtx, 'rgb(82, 82, 82)');
  // Gentle raised silkscreen relief
  paint(bumpCtx, 'rgb(148, 148, 148)');
}



function drawMonixVisaLogo(
  colorCtx: CanvasRenderingContext2D,
  roughCtx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
) {
  drawCanonicalVisaLogo(colorCtx, '#FFFFFF', UZUM_TEX_WIDTH, UZUM_TEX_HEIGHT);
  drawCanonicalVisaLogo(roughCtx, 'rgb(36, 36, 36)', UZUM_TEX_WIDTH, UZUM_TEX_HEIGHT);
  drawCanonicalVisaLogo(bumpCtx, 'rgb(148, 148, 148)', UZUM_TEX_WIDTH, UZUM_TEX_HEIGHT);
}

function buildMonixBackStatic(
  backColor: HTMLCanvasElement,
  backRoughness: HTMLCanvasElement,
  backBump: HTMLCanvasElement,
) {
  const ctx = backColor.getContext('2d')!;
  const rCtx = backRoughness.getContext('2d')!;
  const bCtx = backBump.getContext('2d')!;
  const W = UZUM_TEX_WIDTH;
  const H = UZUM_TEX_HEIGHT;

  // Smooth matte mint PVC roughness (~0.62 -> rgb(158, 158, 158))
  rCtx.fillStyle = 'rgb(158, 158, 158)';
  rCtx.fillRect(0, 0, W, H);
  bCtx.fillStyle = 'rgb(128, 128, 128)';
  bCtx.fillRect(0, 0, W, H);

  // Matching soft matte seafoam-mint body (calibrated for studio light response)
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0.0, '#68CEB0');
  bg.addColorStop(0.55, '#61C7A9');
  bg.addColorStop(1.0, '#5AC0A2');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const grain = createMonixMicroGrain();
  const pat = ctx.createPattern(grain, 'repeat');
  if (pat) {
    ctx.save();
    ctx.globalAlpha = 0.014;
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();

    bCtx.save();
    bCtx.globalAlpha = 0.035;
    bCtx.fillStyle = pat;
    bCtx.fillRect(0, 0, W, H);
    bCtx.restore();
  }

  // Top support header in deep navy-petrol
  ctx.save();
  ctx.fillStyle = 'rgba(17, 55, 72, 0.72)';
  ctx.font = '600 22px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('Служба поддержки 24/7  ·  +998 71 200 11 10  ·  monix.uz', 88, 92);
  ctx.restore();

  // Matte deep navy-petrol magnetic stripe
  const stripeY = Math.round(H * 0.11);
  const stripeH = Math.round(H * 0.14);
  const stripeGrad = ctx.createLinearGradient(0, stripeY, W, stripeY + stripeH);
  stripeGrad.addColorStop(0.0, '#0E2D3B');
  stripeGrad.addColorStop(0.5, '#133849');
  stripeGrad.addColorStop(1.0, '#0F303F');
  ctx.fillStyle = stripeGrad;
  ctx.fillRect(0, stripeY, W, stripeH);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.035)';
  ctx.fillRect(0, stripeY + stripeH * 0.36, W, 3);

  rCtx.fillStyle = 'rgb(196, 196, 196)';
  rCtx.fillRect(0, stripeY, W, stripeH);
  bCtx.fillStyle = 'rgb(112, 112, 112)';
  bCtx.fillRect(0, stripeY, W, stripeH);

  // Contactless NFC waves icon (deep navy-petrol)
  const nfcX = W - 154;
  const nfcY = Math.round(H * 0.435);
  ctx.save();
  ctx.strokeStyle = 'rgba(17, 55, 72, 0.78)';
  ctx.lineWidth = 6.5;
  ctx.lineCap = 'round';
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.arc(nfcX - 18, nfcY, 16 + i * 16, -0.62, 0.62);
    ctx.stroke();
  }
  ctx.restore();

  // Signature strip + crisp white CVV box (exact shared normalized coordinates)
  const sigX = 88;
  const sigY = Math.round(H * 0.375);
  const sigW = 1044;
  const sigH = 128;

  ctx.save();
  drawRoundedRectPath(ctx, sigX, sigY, sigW, sigH, 16);
  ctx.fillStyle = '#F7FCF9';
  ctx.fill();
  ctx.clip();
  ctx.strokeStyle = 'rgba(17, 55, 72, 0.13)';
  ctx.lineWidth = 1.6;
  for (let gy = sigY + 12; gy < sigY + sigH; gy += 12) {
    ctx.beginPath();
    ctx.moveTo(sigX, gy);
    ctx.lineTo(sigX + sigW, gy);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(17, 55, 72, 0.44)';
  ctx.font = '600 19px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('ПОДПИСЬ ДЕРЖАТЕЛЯ / AUTHORIZED SIGNATURE', sigX + 26, sigY + sigH / 2 + 7);
  ctx.restore();

  rCtx.fillStyle = 'rgb(214, 214, 214)';
  rCtx.fillRect(sigX, sigY, sigW, sigH);

  const cvvX = 1160;
  const cvvY = sigY;
  const cvvW = 248;
  const cvvH = sigH;

  ctx.save();
  drawRoundedRectPath(ctx, cvvX, cvvY, cvvW, cvvH, 16);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  rCtx.fillStyle = 'rgb(210, 210, 210)';
  rCtx.fillRect(cvvX, cvvY, cvvW, cvvH);

  // Crisp "CVV" label above box in deep navy-petrol
  ctx.save();
  ctx.fillStyle = 'rgba(17, 55, 72, 0.78)';
  ctx.font = '700 22px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('CVV', cvvX + 10, cvvY - 18);
  ctx.restore();

  // Minimal Russian regulatory copy
  ctx.save();
  ctx.fillStyle = 'rgba(17, 55, 72, 0.62)';
  ctx.font = '500 20px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(
    'Данная карта является собственностью MONIX. Использование карты регулируется договором.',
    88,
    H * 0.67,
  );
  ctx.fillText(
    'Не передавайте карту и код CVV третьим лицам. При утере немедленно заблокируйте карту в приложении.',
    88,
    H * 0.72,
  );
  ctx.restore();

  // Bottom-left mini MONIX vector wordmark + bottom-right domain
  drawMonixWordmark(ctx, rCtx, bCtx, 88, H - 144, 0.21);

  ctx.save();
  ctx.fillStyle = 'rgba(17, 55, 72, 0.80)';
  ctx.font = '600 27px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText('monix.uz', W - 88, H - 94);
  ctx.restore();
}

/**
 * Builds and caches all 7 static 2048x1292 PBR maps for the smooth matte mint
 * MONIX Visa card ONCE. Never re-rendered on typing.
 */
export function getOrBuildMonixStaticMaps(): UzumStaticMaps {
  if (cachedMonixMaps) return cachedMonixMaps;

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

  // Base PBR defaults for smooth matte mint PVC:
  // metalness = 0.0 (only champagne-gold EMV chip is metallic)
  mCtx.fillStyle = 'rgb(0, 0, 0)';
  mCtx.fillRect(0, 0, W, H);
  // smooth matte PVC roughness (~0.62 -> rgb(158, 158, 158))
  rCtx.fillStyle = 'rgb(158, 158, 158)';
  rCtx.fillRect(0, 0, W, H);
  bCtx.fillStyle = 'rgb(128, 128, 128)';
  bCtx.fillRect(0, 0, W, H);

  // 1. Soft matte seafoam-mint base calibrated to land exact reference tone under studio lighting
  const bg = cCtx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0.0, '#68CEB0');
  bg.addColorStop(0.55, '#61C7A9');
  bg.addColorStop(1.0, '#5AC0A2');
  cCtx.fillStyle = bg;
  cCtx.fillRect(0, 0, W, H);

  // 2. Ultra-fine matte PVC micro-grain
  const grain = createMonixMicroGrain();
  const pat = cCtx.createPattern(grain, 'repeat');
  if (pat) {
    cCtx.save();
    cCtx.globalAlpha = 0.014;
    cCtx.fillStyle = pat;
    cCtx.fillRect(0, 0, W, H);
    cCtx.restore();

    rCtx.save();
    rCtx.globalAlpha = 0.04;
    rCtx.fillStyle = pat;
    rCtx.fillRect(0, 0, W, H);
    rCtx.restore();

    bCtx.save();
    bCtx.globalAlpha = 0.035;
    bCtx.fillStyle = pat;
    bCtx.fillRect(0, 0, W, H);
    bCtx.restore();
  }

  // 3. Giant bold geometric MONIX vector wordmark (top-left, deep navy-petrol)
  drawMonixWordmark(cCtx, rCtx, bCtx, 62, 94, 1.02);

  // 4. Official pure white italic VISA vector logo (bottom-right)
  drawMonixVisaLogo(cCtx, rCtx, bCtx);

  // 6. Clean matching matte-mint back face
  buildMonixBackStatic(backColor, backRoughness, backBump);

  cachedMonixMaps = {
    frontColor,
    frontMetalness,
    frontRoughness,
    frontBump,
    backColor,
    backRoughness,
    backBump,
  };
  return cachedMonixMaps;
}
