import { UZUM_TEX_HEIGHT, UZUM_TEX_WIDTH, UzumStaticMaps } from './uzumCardTextures';

let cachedTbcStripesMaps: UzumStaticMaps | null = null;
let cachedTbcGrain: HTMLCanvasElement | null = null;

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

function createTbcMicroGrain(): HTMLCanvasElement {
  if (cachedTbcGrain) return cachedTbcGrain;
  const size = 256;
  const c = createOffscreen(size, size);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  let seed = 88421739;
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = 120 + ((seed >>> 24) % 18);
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  cachedTbcGrain = c;
  return c;
}

/**
 * Exact 12-stripe vertical color sequence from the TBC Stripes reference photo,
 * leaving the signature 6.6% warm cream left edge and 47.2% warm cream right field.
 * Colors are calibrated for studio lighting under NoToneMapping so every stripe lands
 * true-to-photo with zero washout.
 */
const TBC_VERTICAL_STRIPES: ReadonlyArray<{ x0: number; x1: number; color: string }> = [
  { x0: 0.066, x1: 0.142, color: '#2DB486' }, // 1. Emerald-mint green
  { x0: 0.142, x1: 0.153, color: '#86BE3C' }, // 2. Thin lime-chartreuse
  { x0: 0.153, x1: 0.228, color: '#0A4450' }, // 3. Deep forest-petrol teal
  { x0: 0.228, x1: 0.241, color: '#2CA7BC' }, // 4. Thin sky-cyan
  { x0: 0.241, x1: 0.266, color: '#2B2D6A' }, // 5. Deep indigo-violet
  { x0: 0.266, x1: 0.278, color: '#78BA37' }, // 6. Thin bright lime-green
  { x0: 0.278, x1: 0.353, color: '#0E7B84' }, // 7. Medium ocean teal
  { x0: 0.353, x1: 0.366, color: '#4B3C17' }, // 8. Thin dark olive-brown
  { x0: 0.366, x1: 0.389, color: '#D12B7E' }, // 9. Vivid magenta-pink
  { x0: 0.389, x1: 0.490, color: '#14B7BC' }, // 10. Wide bright aqua-turquoise
  { x0: 0.490, x1: 0.503, color: '#4B3C17' }, // 11. Thin dark olive-brown
  { x0: 0.503, x1: 0.528, color: '#7DB833' }, // 12. Fresh grass-lime green
];

function drawTbcStripesBand(
  colorCtx: CanvasRenderingContext2D,
  roughCtx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
) {
  const W = UZUM_TEX_WIDTH;
  const H = UZUM_TEX_HEIGHT;

  for (const s of TBC_VERTICAL_STRIPES) {
    const x = Math.round(s.x0 * W);
    const nextX = Math.round(s.x1 * W);
    const w = Math.max(1, nextX - x);
    colorCtx.fillStyle = s.color;
    colorCtx.fillRect(x, 0, w, H);
  }

  // Subtle satin print sheen contrast on the inked stripe band vs raw cream PVC
  const bandX = Math.round(TBC_VERTICAL_STRIPES[0].x0 * W);
  const bandEndX = Math.round(TBC_VERTICAL_STRIPES[TBC_VERTICAL_STRIPES.length - 1].x1 * W);
  roughCtx.fillStyle = 'rgb(122, 122, 122)';
  roughCtx.fillRect(bandX, 0, bandEndX - bandX, H);

  // Subtle flat-printed ink edge micro-step in bumpMap
  bumpCtx.fillStyle = 'rgb(132, 132, 132)';
  bumpCtx.fillRect(bandX, 0, bandEndX - bandX, H);
}



/**
 * Draws the official TBC Bank rounded triangular 3-ribbon silver emblem + geometric
 * "TBC" wordmark in the exact bottom-right position shown in the reference photo.
 */
function drawTbcEmblemAndWordmark(
  colorCtx: CanvasRenderingContext2D,
  metalCtx: CanvasRenderingContext2D | null,
  roughCtx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
  originX: number,
  originY: number,
  scale: number,
  darkMode = false,
) {
  // Local triangle emblem sits in x: 0..192, y: 0..170; "TBC" sits in x: 214..382, y: 74..152
  const paintEmblem = (
    ctx: CanvasRenderingContext2D,
    topLeftFill: string | CanvasGradient,
    topRightFill: string | CanvasGradient,
    bottomFill: string | CanvasGradient,
    textFill: string,
  ) => {
    ctx.save();
    ctx.translate(originX, originY);
    ctx.scale(scale, scale);

    // 1. Left curved facet of TBC rounded triangle
    ctx.beginPath();
    ctx.moveTo(92, 6);
    ctx.quadraticCurveTo(84, 4, 78, 14);
    ctx.lineTo(8, 134);
    ctx.quadraticCurveTo(0, 148, 10, 158);
    ctx.quadraticCurveTo(38, 136, 78, 108);
    ctx.quadraticCurveTo(94, 96, 94, 74);
    ctx.lineTo(94, 14);
    ctx.quadraticCurveTo(94, 8, 92, 6);
    ctx.closePath();
    ctx.fillStyle = topLeftFill;
    ctx.fill();

    // 2. Right curved facet of TBC rounded triangle
    ctx.beginPath();
    ctx.moveTo(100, 6);
    ctx.quadraticCurveTo(108, 4, 114, 14);
    ctx.lineTo(184, 134);
    ctx.quadraticCurveTo(192, 148, 182, 158);
    ctx.quadraticCurveTo(154, 136, 114, 108);
    ctx.quadraticCurveTo(98, 96, 98, 74);
    ctx.lineTo(98, 14);
    ctx.quadraticCurveTo(98, 8, 100, 6);
    ctx.closePath();
    ctx.fillStyle = topRightFill;
    ctx.fill();

    // 3. Bottom horizontal-curved facet of TBC rounded triangle
    ctx.beginPath();
    ctx.moveTo(18, 163);
    ctx.quadraticCurveTo(96, 174, 174, 163);
    ctx.quadraticCurveTo(182, 161, 176, 154);
    ctx.quadraticCurveTo(136, 130, 104, 114);
    ctx.quadraticCurveTo(96, 110, 88, 114);
    ctx.quadraticCurveTo(56, 130, 16, 154);
    ctx.quadraticCurveTo(10, 161, 18, 163);
    ctx.closePath();
    ctx.fillStyle = bottomFill;
    ctx.fill();

    // 4. Crisp custom geometric vector "TBC" wordmark (x: 214..382, y: 74..148)
    ctx.fillStyle = textFill;

    // "T"
    ctx.fillRect(214, 74, 52, 13);
    ctx.fillRect(233, 86, 14, 62);

    // "B" (clean geometric bowls with crisp inner cutouts)
    ctx.beginPath();
    ctx.moveTo(276, 74);
    ctx.lineTo(308, 74);
    ctx.bezierCurveTo(324, 74, 330, 82, 330, 93);
    ctx.bezierCurveTo(330, 101, 325, 107, 317, 109);
    ctx.bezierCurveTo(327, 111, 333, 118, 333, 128);
    ctx.bezierCurveTo(333, 141, 324, 148, 309, 148);
    ctx.lineTo(276, 148);
    ctx.closePath();
    // Upper counter cutout
    ctx.moveTo(290, 86);
    ctx.lineTo(290, 104);
    ctx.lineTo(306, 104);
    ctx.bezierCurveTo(313, 104, 316, 100, 316, 95);
    ctx.bezierCurveTo(316, 90, 313, 86, 306, 86);
    ctx.closePath();
    // Lower counter cutout
    ctx.moveTo(290, 116);
    ctx.lineTo(290, 136);
    ctx.lineTo(307, 136);
    ctx.bezierCurveTo(315, 136, 319, 132, 319, 126);
    ctx.bezierCurveTo(319, 120, 315, 116, 307, 116);
    ctx.closePath();
    ctx.fill('evenodd');

    // "C" (bold geometric arc)
    ctx.beginPath();
    ctx.arc(372, 111, 37, 0.56, Math.PI * 2 - 0.56, false);
    ctx.lineTo(395, 93);
    ctx.arc(372, 111, 23.5, Math.PI * 2 - 0.62, 0.62, true);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  };

  if (darkMode) {
    paintEmblem(colorCtx, '#23323B', '#324652', '#19252C', '#1F2C34');
  } else {
    // Embossed satin metallic silver facets matching the TBC cream card photo
    const gLeft = colorCtx.createLinearGradient(0, 0, 100, 160);
    gLeft.addColorStop(0.0, '#CDD0D5');
    gLeft.addColorStop(0.55, '#B4B8BF');
    gLeft.addColorStop(1.0, '#9DA2AA');

    const gRight = colorCtx.createLinearGradient(96, 0, 190, 160);
    gRight.addColorStop(0.0, '#D6D9DE');
    gRight.addColorStop(0.6, '#BEC2C9');
    gRight.addColorStop(1.0, '#A5AAB2');

    const gBottom = colorCtx.createLinearGradient(16, 110, 176, 170);
    gBottom.addColorStop(0.0, '#9FA4AC');
    gBottom.addColorStop(0.5, '#B4B8BF');
    gBottom.addColorStop(1.0, '#999EA6');

    paintEmblem(colorCtx, gLeft, gRight, gBottom, '#A9AEB6');
  }

  if (metalCtx) {
    // Subtle satin metallic silver foil sheen on TBC emblem & wordmark
    paintEmblem(
      metalCtx,
      'rgb(140, 140, 140)',
      'rgb(156, 156, 156)',
      'rgb(124, 124, 124)',
      'rgb(132, 132, 132)',
    );
  }
  paintEmblem(
    roughCtx,
    'rgb(72, 72, 72)',
    'rgb(66, 66, 66)',
    'rgb(80, 80, 80)',
    'rgb(78, 78, 78)',
  );
  paintEmblem(
    bumpCtx,
    'rgb(162, 162, 162)',
    'rgb(168, 168, 168)',
    'rgb(156, 156, 156)',
    'rgb(158, 158, 158)',
  );
}

function buildTbcStripesBackStatic(
  backColor: HTMLCanvasElement,
  backRoughness: HTMLCanvasElement,
  backBump: HTMLCanvasElement,
) {
  const ctx = backColor.getContext('2d')!;
  const rCtx = backRoughness.getContext('2d')!;
  const bCtx = backBump.getContext('2d')!;
  const W = UZUM_TEX_WIDTH;
  const H = UZUM_TEX_HEIGHT;

  // Warm cream satin PVC roughness (~0.60 -> rgb(154, 154, 154))
  rCtx.fillStyle = 'rgb(154, 154, 154)';
  rCtx.fillRect(0, 0, W, H);
  bCtx.fillStyle = 'rgb(128, 128, 128)';
  bCtx.fillRect(0, 0, W, H);

  // Clean matching warm cream ivory body (zero front stripe bleed)
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0.0, '#DDD9CE');
  bg.addColorStop(0.55, '#D7D2C6');
  bg.addColorStop(1.0, '#D1CCC0');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const grain = createTbcMicroGrain();
  const pat = ctx.createPattern(grain, 'repeat');
  if (pat) {
    ctx.save();
    ctx.globalAlpha = 0.014;
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();

    bCtx.save();
    bCtx.globalAlpha = 0.032;
    bCtx.fillStyle = pat;
    bCtx.fillRect(0, 0, W, H);
    bCtx.restore();
  }

  // Top support header in warm dark charcoal
  ctx.save();
  ctx.fillStyle = 'rgba(28, 30, 34, 0.68)';
  ctx.font = '600 22px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('Служба поддержки 24/7  ·  1150  ·  tbcbank.uz', 88, 92);
  ctx.restore();

  // Matte deep charcoal-slate magnetic stripe
  const stripeY = Math.round(H * 0.11);
  const stripeH = Math.round(H * 0.14);
  const stripeGrad = ctx.createLinearGradient(0, stripeY, W, stripeY + stripeH);
  stripeGrad.addColorStop(0.0, '#1B1D20');
  stripeGrad.addColorStop(0.5, '#22252A');
  stripeGrad.addColorStop(1.0, '#1A1C1F');
  ctx.fillStyle = stripeGrad;
  ctx.fillRect(0, stripeY, W, stripeH);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.035)';
  ctx.fillRect(0, stripeY + stripeH * 0.36, W, 3);

  rCtx.fillStyle = 'rgb(198, 198, 198)';
  rCtx.fillRect(0, stripeY, W, stripeH);
  bCtx.fillStyle = 'rgb(112, 112, 112)';
  bCtx.fillRect(0, stripeY, W, stripeH);

  // Contactless NFC waves icon (deep charcoal)
  const nfcX = W - 154;
  const nfcY = Math.round(H * 0.435);
  ctx.save();
  ctx.strokeStyle = 'rgba(28, 30, 34, 0.72)';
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
  ctx.fillStyle = '#F7F5F0';
  ctx.fill();
  ctx.clip();
  ctx.strokeStyle = 'rgba(28, 30, 34, 0.12)';
  ctx.lineWidth = 1.6;
  for (let gy = sigY + 12; gy < sigY + sigH; gy += 12) {
    ctx.beginPath();
    ctx.moveTo(sigX, gy);
    ctx.lineTo(sigX + sigW, gy);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(28, 30, 34, 0.45)';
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
  ctx.strokeStyle = 'rgba(28, 30, 34, 0.10)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();

  rCtx.fillStyle = 'rgb(210, 210, 210)';
  rCtx.fillRect(cvvX, cvvY, cvvW, cvvH);

  // Crisp "CVV" label above box
  ctx.save();
  ctx.fillStyle = 'rgba(28, 30, 34, 0.76)';
  ctx.font = '700 22px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('CVV', cvvX + 10, cvvY - 18);
  ctx.restore();

  // Minimal Russian regulatory copy
  ctx.save();
  ctx.fillStyle = 'rgba(28, 30, 34, 0.58)';
  ctx.font = '500 20px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(
    'Данная карта является собственностью АО «TBC Bank». Использование карты регулируется договором.',
    88,
    H * 0.67,
  );
  ctx.fillText(
    'Не передавайте карту и код CVV третьим лицам. При утере немедленно заблокируйте карту в приложении.',
    88,
    H * 0.72,
  );
  ctx.restore();

  // Bottom-left subtle dark TBC emblem + wordmark, bottom-right domain
  drawTbcEmblemAndWordmark(ctx, null, rCtx, bCtx, 88, H - 156, 0.5, true);

  ctx.save();
  ctx.fillStyle = 'rgba(28, 30, 34, 0.76)';
  ctx.font = '600 27px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText('tbcbank.uz', W - 88, H - 94);
  ctx.restore();
}

/**
 * Builds and caches all 7 static 2048x1292 PBR maps for the warm cream satin PVC
 * TBC Stripes card ONCE. Never re-rendered on typing.
 */
export function getOrBuildTbcStripesStaticMaps(): UzumStaticMaps {
  if (cachedTbcStripesMaps) return cachedTbcStripesMaps;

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

  // Base PBR defaults for warm cream satin PVC:
  mCtx.fillStyle = 'rgb(0, 0, 0)';
  mCtx.fillRect(0, 0, W, H);
  // Soft satin-matte PVC roughness (~0.58 -> rgb(148, 148, 148))
  rCtx.fillStyle = 'rgb(148, 148, 148)';
  rCtx.fillRect(0, 0, W, H);
  bCtx.fillStyle = 'rgb(128, 128, 128)';
  bCtx.fillRect(0, 0, W, H);

  // 1. Warm ivory/cream base calibrated under studio lighting so it renders warm cream (never blown-out white)
  const bg = cCtx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0.0, '#DEDAD0');
  bg.addColorStop(0.55, '#D8D3C8');
  bg.addColorStop(1.0, '#D2CDC1');
  cCtx.fillStyle = bg;
  cCtx.fillRect(0, 0, W, H);

  // 2. Signature 12-stripe vertical color composition on left half (6.6%..52.8%)
  drawTbcStripesBand(cCtx, rCtx, bCtx);

  // 3. Ultra-fine satin PVC micro-grain across entire card
  const grain = createTbcMicroGrain();
  const pat = cCtx.createPattern(grain, 'repeat');
  if (pat) {
    cCtx.save();
    cCtx.globalAlpha = 0.014;
    cCtx.fillStyle = pat;
    cCtx.fillRect(0, 0, W, H);
    cCtx.restore();

    rCtx.save();
    rCtx.globalAlpha = 0.038;
    rCtx.fillStyle = pat;
    rCtx.fillRect(0, 0, W, H);
    rCtx.restore();

    bCtx.save();
    bCtx.globalAlpha = 0.032;
    bCtx.fillStyle = pat;
    bCtx.fillRect(0, 0, W, H);
    bCtx.restore();
  }

  // 4. Bottom-right metallic silver TBC triangular emblem + "TBC" wordmark
  drawTbcEmblemAndWordmark(cCtx, mCtx, rCtx, bCtx, 1572, 1028, 0.94, false);

  // 6. Clean matching warm cream satin back face
  buildTbcStripesBackStatic(backColor, backRoughness, backBump);

  cachedTbcStripesMaps = {
    frontColor,
    frontMetalness,
    frontRoughness,
    frontBump,
    backColor,
    backRoughness,
    backBump,
  };
  return cachedTbcStripesMaps;
}
