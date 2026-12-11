import { UzumStaticMaps } from './uzumCardTextures';
import { getProgressiveCardSpec, ProgressiveBankId } from './blankCardTextures';

// Exact 1024x646 (1.586:1 true ISO/IEC 7810 ID-1) static texture dimensions:
// 4x lighter VRAM & upload cost than 2048x1532 while still >2.5x sharper than the 402px iPhone 17 screen!
export const LITE_TEX_WIDTH = 1024;
export const LITE_TEX_HEIGHT = 646;

function createOffscreen(w = LITE_TEX_WIDTH, h = LITE_TEX_HEIGHT): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function createMicroGrainTile(seedOffset: number, alphaScale: number): HTMLCanvasElement {
  const size = 128;
  const tile = createOffscreen(size, size);
  const ctx = tile.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;
  let s = (133791 + seedOffset * 7919) >>> 0;
  for (let i = 0; i < d.length; i += 4) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const v = (s >>> 24) & 0xff;
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
    d[i + 3] = Math.round(alphaScale * 255);
  }
  ctx.putImageData(img, 0, 0);
  return tile;
}

let cachedLiteBlankMaps: UzumStaticMaps | null = null;

/**
 * Bakes the static 1024x646 Stage-0 Frosted Pearl-Titanium Blank Card ONCE:
 *  - Richer frosted pearl-titanium gradient calibrated for NoToneMapping so it pops clearly
 *    against the #FAFAFC iPhone 17 OLED screen.
 *  - Crisp subtle bright specular top-edge bevel highlight along the top lip.
 *  - Clean unbranded 1024x646 back face with white CVV box aligned identically to BACK_CVV_* constants.
 */
export function getOrBuildLiteBlankStaticMaps(): UzumStaticMaps {
  if (cachedLiteBlankMaps) return cachedLiteBlankMaps;

  const W = LITE_TEX_WIDTH;
  const H = LITE_TEX_HEIGHT;

  const frontColor = createOffscreen(W, H);
  const frontMetalness = createOffscreen(W, H);
  const frontRoughness = createOffscreen(W, H);
  const frontBump = createOffscreen(W, H);
  const backColor = createOffscreen(W, H);
  const backRoughness = createOffscreen(W, H);
  const backBump = createOffscreen(W, H);

  const grainTile = createMicroGrainTile(17, 0.048);

  // ===== FRONT DIFFUSE =====
  const fc = frontColor.getContext('2d')!;
  const baseGrad = fc.createLinearGradient(0, 0, W * 0.92, H);
  baseGrad.addColorStop(0.0, '#C7D1E3');
  baseGrad.addColorStop(0.46, '#B8C4D9');
  baseGrad.addColorStop(1.0, '#A5B3CC');
  fc.fillStyle = baseGrad;
  fc.fillRect(0, 0, W, H);

  const satinGlow = fc.createRadialGradient(
    W * 0.28,
    H * 0.18,
    W * 0.03,
    W * 0.34,
    H * 0.28,
    W * 0.78,
  );
  satinGlow.addColorStop(0.0, 'rgba(255, 255, 255, 0.16)');
  satinGlow.addColorStop(0.5, 'rgba(255, 255, 255, 0.04)');
  satinGlow.addColorStop(1.0, 'rgba(92, 106, 134, 0.12)');
  fc.fillStyle = satinGlow;
  fc.fillRect(0, 0, W, H);

  const grainPat = fc.createPattern(grainTile, 'repeat');
  if (grainPat) {
    fc.save();
    fc.globalCompositeOperation = 'overlay';
    fc.fillStyle = grainPat;
    fc.fillRect(0, 0, W, H);
    fc.restore();
  }

  const edgeVig = fc.createRadialGradient(W * 0.5, H * 0.5, W * 0.32, W * 0.5, H * 0.5, W * 0.68);
  edgeVig.addColorStop(0.0, 'rgba(255, 255, 255, 0)');
  edgeVig.addColorStop(1.0, 'rgba(72, 86, 114, 0.17)');
  fc.fillStyle = edgeVig;
  fc.fillRect(0, 0, W, H);

  // Crisp 1.5px-equivalent specular top-edge bevel highlight
  const topHighlight = fc.createLinearGradient(0, 0, 0, 14);
  topHighlight.addColorStop(0.0, 'rgba(255, 255, 255, 0.92)');
  topHighlight.addColorStop(0.32, 'rgba(255, 255, 255, 0.60)');
  topHighlight.addColorStop(0.6, 'rgba(255, 255, 255, 0.10)');
  topHighlight.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  fc.fillStyle = topHighlight;
  fc.fillRect(0, 0, W, 14);

  fc.fillStyle = 'rgba(84, 98, 126, 0.22)';
  fc.fillRect(0, 5, W, 1.5);

  // ===== FRONT METALNESS =====
  const fm = frontMetalness.getContext('2d')!;
  fm.fillStyle = 'rgb(28, 28, 28)';
  fm.fillRect(0, 0, W, H);
  fm.fillStyle = 'rgb(104, 104, 104)';
  fm.fillRect(0, 0, W, 7);

  // ===== FRONT ROUGHNESS =====
  const fr = frontRoughness.getContext('2d')!;
  fr.fillStyle = 'rgb(92, 92, 92)';
  fr.fillRect(0, 0, W, H);
  const roughGrain = createMicroGrainTile(41, 0.08);
  const rPat = fr.createPattern(roughGrain, 'repeat');
  if (rPat) {
    fr.save();
    fr.globalCompositeOperation = 'overlay';
    fr.fillStyle = rPat;
    fr.fillRect(0, 0, W, H);
    fr.restore();
  }
  fr.fillStyle = 'rgb(44, 44, 44)';
  fr.fillRect(0, 0, W, 7);

  // ===== FRONT BUMP =====
  const fb = frontBump.getContext('2d')!;
  fb.fillStyle = 'rgb(128, 128, 128)';
  fb.fillRect(0, 0, W, H);
  const bumpGrain = createMicroGrainTile(73, 0.12);
  const bPat = fb.createPattern(bumpGrain, 'repeat');
  if (bPat) {
    fb.save();
    fb.globalCompositeOperation = 'overlay';
    fb.fillStyle = bPat;
    fb.fillRect(0, 0, W, H);
    fb.restore();
  }

  // ===== BACK FACE (exact 1024x646 proportional match to BACK_CVV_* constants) =====
  const bc = backColor.getContext('2d')!;
  const backGrad = bc.createLinearGradient(0, 0, W, H);
  backGrad.addColorStop(0.0, '#CDD5E4');
  backGrad.addColorStop(0.55, '#C0C9DA');
  backGrad.addColorStop(1.0, '#B2BCD0');
  bc.fillStyle = backGrad;
  bc.fillRect(0, 0, W, H);

  if (grainPat) {
    bc.save();
    bc.globalCompositeOperation = 'overlay';
    bc.fillStyle = grainPat;
    bc.fillRect(0, 0, W, H);
    bc.restore();
  }

  const stripeY = Math.round(H * 0.112);
  const stripeH = Math.round(H * 0.165);
  const stripeGrad = bc.createLinearGradient(0, stripeY, 0, stripeY + stripeH);
  stripeGrad.addColorStop(0.0, '#343944');
  stripeGrad.addColorStop(0.5, '#3D4350');
  stripeGrad.addColorStop(1.0, '#333843');
  bc.fillStyle = stripeGrad;
  bc.fillRect(0, stripeY, W, stripeH);

  // Signature strip + white CVV box at exact normalized x=1160/2048..1408/2048, y=0.375..0.375+128/1292
  const sigY = Math.round(H * 0.375);
  const sigH = 64;
  const sigX = 70;
  const cvvX = 580;
  const cvvW = 124;
  const sigTotalW = cvvX - sigX + cvvW;

  bc.save();
  bc.fillStyle = '#ECEFF5';
  bc.fillRect(sigX, sigY, cvvX - sigX, sigH);
  bc.strokeStyle = 'rgba(148, 163, 184, 0.28)';
  bc.lineWidth = 1;
  for (let ly = sigY + 9; ly < sigY + sigH; ly += 9) {
    bc.beginPath();
    bc.moveTo(sigX + 6, ly);
    bc.lineTo(cvvX - 6, ly);
    bc.stroke();
  }

  bc.fillStyle = '#FFFFFF';
  bc.fillRect(cvvX, sigY, cvvW, sigH);
  bc.strokeStyle = 'rgba(100, 116, 139, 0.24)';
  bc.lineWidth = 1.25;
  bc.strokeRect(sigX, sigY, sigTotalW, sigH);

  bc.beginPath();
  bc.moveTo(cvvX, sigY);
  bc.lineTo(cvvX, sigY + sigH);
  bc.stroke();

  bc.fillStyle = 'rgba(58, 63, 75, 0.62)';
  bc.font = '600 13px "Space Grotesk", "Plus Jakarta Sans", sans-serif';
  bc.textAlign = 'center';
  bc.textBaseline = 'bottom';
  bc.fillText('CVV', cvvX + cvvW / 2, sigY - 6);
  bc.restore();

  const br = backRoughness.getContext('2d')!;
  br.fillStyle = 'rgb(98, 98, 98)';
  br.fillRect(0, 0, W, H);
  br.fillStyle = 'rgb(204, 204, 204)';
  br.fillRect(0, stripeY, W, stripeH);
  br.fillStyle = 'rgb(214, 214, 214)';
  br.fillRect(sigX, sigY, sigTotalW, sigH);

  const bb = backBump.getContext('2d')!;
  bb.fillStyle = 'rgb(128, 128, 128)';
  bb.fillRect(0, 0, W, H);
  if (bPat) {
    bb.save();
    bb.globalCompositeOperation = 'overlay';
    bb.fillStyle = bPat;
    bb.fillRect(0, 0, W, H);
    bb.restore();
  }
  bb.fillStyle = 'rgb(120, 120, 120)';
  bb.fillRect(sigX, sigY, sigTotalW, sigH);

  cachedLiteBlankMaps = {
    frontColor,
    frontMetalness,
    frontRoughness,
    frontBump,
    backColor,
    backRoughness,
    backBump,
  };
  return cachedLiteBlankMaps;
}

function downsampleHalf(src: HTMLCanvasElement): HTMLCanvasElement {
  const dst = createOffscreen(LITE_TEX_WIDTH, LITE_TEX_HEIGHT);
  const ctx = dst.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, LITE_TEX_WIDTH, LITE_TEX_HEIGHT);
  return dst;
}

const liteBankMapsCache = new Map<ProgressiveBankId, UzumStaticMaps>();

/**
 * Returns singleton-cached 1024x646 (exact 1.586:1 ISO ratio) PBR maps for any of the 7 banks.
 * Cuts GPU VRAM and upload cost by 75% while preserving 100% original logo proportions.
 */
export function getOrBuildLiteBankStaticMaps(bankId: ProgressiveBankId): UzumStaticMaps {
  const existing = liteBankMapsCache.get(bankId);
  if (existing) return existing;

  const full = getProgressiveCardSpec(bankId).getStaticMaps();
  const created: UzumStaticMaps = {
    frontColor: downsampleHalf(full.frontColor),
    frontMetalness: downsampleHalf(full.frontMetalness),
    frontRoughness: downsampleHalf(full.frontRoughness),
    frontBump: downsampleHalf(full.frontBump),
    backColor: downsampleHalf(full.backColor),
    backRoughness: downsampleHalf(full.backRoughness),
    backBump: downsampleHalf(full.backBump),
  };
  liteBankMapsCache.set(bankId, created);
  return created;
}
