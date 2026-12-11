import {
  UZUM_TEX_HEIGHT,
  UZUM_TEX_WIDTH,
  UzumStaticMaps,
} from './uzumCardTextures';
import { CardBrandId, CardBrandSpec, getCardSpec } from './cardCatalog';
import {
  HUMO_CLASSIC_SPEC,
  UZCARD_CLASSIC_SPEC,
} from './humoUzcardCardTextures';
import {
  drawCanonicalHumoAnchored,
  drawCanonicalMastercardLogo,
  drawCanonicalUzcardAnchored,
  drawCanonicalVisaLogo,
} from './networkLogoVectors';

export type PaymentNetworkId = 'visa' | 'mastercard' | 'uzcard' | 'humo';
export type ProgressiveBankId = CardBrandId | 'humo' | 'uzcard';

export function getProgressiveCardSpec(id: ProgressiveBankId): Omit<CardBrandSpec, 'id'> {
  if (id === 'humo') return HUMO_CLASSIC_SPEC;
  if (id === 'uzcard') return UZCARD_CLASSIC_SPEC;
  return getCardSpec(id);
}

export interface ProgressiveDetectionResult {
  stage: 0 | 1 | 2;
  network: PaymentNetworkId | null;
  networkLabel: string | null;
  bankId: ProgressiveBankId | null;
  bankLabel: string | null;
  statusText: string;
  accentColor: string;
}

export interface QuickTestBinPreset {
  id: string;
  label: string;
  binDisplay: string;
  fullNumber: string;
  dotColor: string;
  ringColor: string;
}

export const QUICK_TEST_BINS: readonly QuickTestBinPreset[] = [
  {
    id: 'uzum',
    label: 'Uzum',
    binDisplay: '4890 10',
    fullNumber: '4890105528419034',
    dotColor: '#681DF3',
    ringColor: '#58D900',
  },
  {
    id: 'monix',
    label: 'MONIX',
    binDisplay: '4278 20',
    fullNumber: '4278208419205518',
    dotColor: '#71DCBE',
    ringColor: '#113748',
  },
  {
    id: 'tez',
    label: 'Tez',
    binDisplay: '4062 30',
    fullNumber: '4062307194820165',
    dotColor: '#030506',
    ringColor: '#0B4A4F',
  },
  {
    id: 'avo',
    label: 'AVO',
    binDisplay: '5440 81',
    fullNumber: '5440816309482714',
    dotColor: '#FCF600',
    ringColor: '#3F4452',
  },
  {
    id: 'tbc',
    label: 'TBC',
    binDisplay: '9860 19',
    fullNumber: '9860190472816350',
    dotColor: '#EBE7DE',
    ringColor: '#14B7BC',
  },
  {
    id: 'humo',
    label: 'HUMO',
    binDisplay: '9860 01',
    fullNumber: '9860013847291560',
    dotColor: '#33434E',
    ringColor: '#D5B043',
  },
  {
    id: 'uzcard',
    label: 'UZCARD',
    binDisplay: '8600 12',
    fullNumber: '8600120491837265',
    dotColor: '#193B78',
    ringColor: '#EE7C11',
  },
] as const;

interface BankBinEntry {
  bankId: ProgressiveBankId;
  bankLabel: string;
  network: PaymentNetworkId;
  accentColor: string;
}

const KNOWN_UZBEK_BINS: Record<string, BankBinEntry> = {
  '489010': {
    bankId: 'uzum',
    bankLabel: 'Uzum Bank',
    network: 'visa',
    accentColor: '#681DF3',
  },
  '427820': {
    bankId: 'monix',
    bankLabel: 'MONIX',
    network: 'visa',
    accentColor: '#113748',
  },
  '406230': {
    bankId: 'tez',
    bankLabel: 'Tez',
    network: 'visa',
    accentColor: '#0B4A4F',
  },
  '544081': {
    bankId: 'avo',
    bankLabel: 'AVO Platinum',
    network: 'mastercard',
    accentColor: '#3F4452',
  },
  '986019': {
    bankId: 'tbc',
    bankLabel: 'TBC Bank',
    network: 'humo',
    accentColor: '#14B7BC',
  },
  '986001': {
    bankId: 'humo',
    bankLabel: 'HUMO Classic',
    network: 'humo',
    accentColor: '#C99D2B',
  },
  '860012': {
    bankId: 'uzcard',
    bankLabel: 'UZCARD Classic',
    network: 'uzcard',
    accentColor: '#193B78',
  },
};

const NETWORK_LABELS: Record<PaymentNetworkId, string> = {
  visa: 'VISA',
  mastercard: 'Mastercard',
  uzcard: 'UZCARD',
  humo: 'HUMO',
};

const NETWORK_ACCENTS: Record<PaymentNetworkId, string> = {
  visa: '#18181B',
  mastercard: '#EB001B',
  uzcard: '#193B78',
  humo: '#C99D2B',
};

/**
 * Pure 3-stage card prefix & 6-digit BIN detector:
 *  - Stage 0: empty / unmatched prefix -> Blank frosted titanium-silver card
 *  - Stage 1 (digits 1-4): VISA (4...), Mastercard (51-55 or 2221-2720), UZCARD (8600), HUMO (9860)
 *  - Stage 2 (6 digits): Known Uzbek bank BIN -> full GPU wave reveal into bank card design
 */
export function detectCardProgressiveState(rawCardNumber: string): ProgressiveDetectionResult {
  const digits = rawCardNumber.replace(/\D/g, '').slice(0, 16);

  if (digits.length === 0) {
    return {
      stage: 0,
      network: null,
      networkLabel: null,
      bankId: null,
      bankLabel: null,
      statusText: 'Пустая карта',
      accentColor: '#94A3B8',
    };
  }

  let network: PaymentNetworkId | null = null;
  if (digits.startsWith('4')) {
    network = 'visa';
  } else if (digits.length >= 2 && /^5[1-5]/.test(digits)) {
    network = 'mastercard';
  } else if (digits.length >= 4) {
    const first4 = Number(digits.slice(0, 4));
    if (first4 >= 2221 && first4 <= 2720) {
      network = 'mastercard';
    } else if (digits.startsWith('8600')) {
      network = 'uzcard';
    } else if (digits.startsWith('9860')) {
      network = 'humo';
    }
  }

  if (digits.length >= 6) {
    const bin6 = digits.slice(0, 6);
    const matchedBank = KNOWN_UZBEK_BINS[bin6];
    if (matchedBank) {
      const netLabel = NETWORK_LABELS[matchedBank.network];
      return {
        stage: 2,
        network: matchedBank.network,
        networkLabel: netLabel,
        bankId: matchedBank.bankId,
        bankLabel: matchedBank.bankLabel,
        statusText: `${matchedBank.bankLabel} · ${netLabel}`,
        accentColor: matchedBank.accentColor,
      };
    }

    if (network) {
      const netLabel = NETWORK_LABELS[network];
      return {
        stage: 1,
        network,
        networkLabel: netLabel,
        bankId: null,
        bankLabel: null,
        statusText: `${netLabel} · Банк не выбран`,
        accentColor: NETWORK_ACCENTS[network],
      };
    }
  }

  if (network) {
    const netLabel = NETWORK_LABELS[network];
    return {
      stage: 1,
      network,
      networkLabel: netLabel,
      bankId: null,
      bankLabel: null,
      statusText: `Обнаружено: ${netLabel}`,
      accentColor: NETWORK_ACCENTS[network],
    };
  }

  return {
    stage: 0,
    network: null,
    networkLabel: null,
    bankId: null,
    bankLabel: null,
    statusText: 'Пустая карта',
    accentColor: '#94A3B8',
  };
}

let cachedBlankStaticMaps: UzumStaticMaps | null = null;

function createOffscreen(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function createMicroGrainPattern(
  width: number,
  height: number,
  seedOffset: number,
  alphaScale: number,
): HTMLCanvasElement {
  const tile = createOffscreen(width, height);
  const ctx = tile.getContext('2d')!;
  const img = ctx.createImageData(width, height);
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

/**
 * Bakes the static 2048x1292 Blank Frosted Titanium-Silver PVC Card PBR Suite ONCE on mount:
 *  - NO EMV chip, NO logos, NO bank text on either face.
 *  - Front: Minimalist frosted light titanium-silver (#DCE0E8 -> #C5CCD9), fine micro-grain,
 *    soft satin finish (roughness 0.36, metalness 0.10).
 *  - Back: Matching frosted silver-gray back with subtle muted matte magnetic stripe (#3A3F4B)
 *    and crisp white CVV signature box aligned identically to BACK_CVV_* constants.
 */
export function getOrBuildBlankCardStaticMaps(): UzumStaticMaps {
  if (cachedBlankStaticMaps) return cachedBlankStaticMaps;

  const W = UZUM_TEX_WIDTH;
  const H = UZUM_TEX_HEIGHT;

  const frontColor = createOffscreen(W, H);
  const frontMetalness = createOffscreen(W, H);
  const frontRoughness = createOffscreen(W, H);
  const frontBump = createOffscreen(W, H);
  const backColor = createOffscreen(W, H);
  const backRoughness = createOffscreen(W, H);
  const backBump = createOffscreen(W, H);

  const grainTile = createMicroGrainPattern(256, 256, 17, 0.045);

  // ===== 1. FRONT DIFFUSE (Frosted Light Titanium-Silver PVC calibrated for NoToneMapping) =====
  const fc = frontColor.getContext('2d')!;
  const baseGrad = fc.createLinearGradient(0, 0, W, H);
  baseGrad.addColorStop(0.0, '#CDD4E0');
  baseGrad.addColorStop(0.5, '#C1C9D7');
  baseGrad.addColorStop(1.0, '#B2BCCB');
  fc.fillStyle = baseGrad;
  fc.fillRect(0, 0, W, H);

  // Subtle diagonal satin sheen without washing out the upper-left corner
  const satinGlow = fc.createRadialGradient(
    W * 0.28,
    H * 0.22,
    W * 0.04,
    W * 0.34,
    H * 0.3,
    W * 0.76,
  );
  satinGlow.addColorStop(0.0, 'rgba(255, 255, 255, 0.09)');
  satinGlow.addColorStop(0.5, 'rgba(255, 255, 255, 0.02)');
  satinGlow.addColorStop(1.0, 'rgba(138, 150, 170, 0.10)');
  fc.fillStyle = satinGlow;
  fc.fillRect(0, 0, W, H);

  // Fine frosted PVC micro-grain overlay
  const grainPat = fc.createPattern(grainTile, 'repeat');
  if (grainPat) {
    fc.save();
    fc.globalCompositeOperation = 'overlay';
    fc.fillStyle = grainPat;
    fc.fillRect(0, 0, W, H);
    fc.restore();
  }

  // Subtle inner rim vignette so edges feel authentically laminated against the light studio
  const edgeVig = fc.createRadialGradient(W * 0.5, H * 0.5, W * 0.34, W * 0.5, H * 0.5, W * 0.66);
  edgeVig.addColorStop(0.0, 'rgba(255, 255, 255, 0)');
  edgeVig.addColorStop(1.0, 'rgba(104, 116, 138, 0.16)');
  fc.fillStyle = edgeVig;
  fc.fillRect(0, 0, W, H);

  // ===== 2. FRONT METALNESS (Uniform subtle 0.10 frosted titanium sheen) =====
  const fm = frontMetalness.getContext('2d')!;
  fm.fillStyle = 'rgb(26, 26, 26)'; // 0.102
  fm.fillRect(0, 0, W, H);

  // ===== 3. FRONT ROUGHNESS (Soft satin 0.36 with micro-grain variation) =====
  const fr = frontRoughness.getContext('2d')!;
  fr.fillStyle = 'rgb(92, 92, 92)'; // 0.36
  fr.fillRect(0, 0, W, H);
  const roughGrain = createMicroGrainPattern(256, 256, 41, 0.08);
  const rPat = fr.createPattern(roughGrain, 'repeat');
  if (rPat) {
    fr.save();
    fr.globalCompositeOperation = 'overlay';
    fr.fillStyle = rPat;
    fr.fillRect(0, 0, W, H);
    fr.restore();
  }

  // ===== 4. FRONT BUMP (Subtle tactile frosted PVC micro-grain) =====
  const fb = frontBump.getContext('2d')!;
  fb.fillStyle = 'rgb(128, 128, 128)';
  fb.fillRect(0, 0, W, H);
  const bumpGrain = createMicroGrainPattern(256, 256, 73, 0.12);
  const bPat = fb.createPattern(bumpGrain, 'repeat');
  if (bPat) {
    fb.save();
    fb.globalCompositeOperation = 'overlay';
    fb.fillStyle = bPat;
    fb.fillRect(0, 0, W, H);
    fb.restore();
  }

  // ===== 5. BACK FACE (Clean Unbranded Frosted Silver-Gray + Muted Magstripe + White CVV Box) =====
  const bc = backColor.getContext('2d')!;
  const backGrad = bc.createLinearGradient(0, 0, W, H);
  backGrad.addColorStop(0.0, '#D6DBE4');
  backGrad.addColorStop(0.55, '#CCD2DE');
  backGrad.addColorStop(1.0, '#C1C8D5');
  bc.fillStyle = backGrad;
  bc.fillRect(0, 0, W, H);

  if (grainPat) {
    bc.save();
    bc.globalCompositeOperation = 'overlay';
    bc.fillStyle = grainPat;
    bc.fillRect(0, 0, W, H);
    bc.restore();
  }

  // Subtle muted matte magnetic stripe (#3A3F4B)
  const stripeY = Math.round(H * 0.112);
  const stripeH = Math.round(H * 0.165);
  const stripeGrad = bc.createLinearGradient(0, stripeY, 0, stripeY + stripeH);
  stripeGrad.addColorStop(0.0, '#363B46');
  stripeGrad.addColorStop(0.5, '#3E4451');
  stripeGrad.addColorStop(1.0, '#353A45');
  bc.fillStyle = stripeGrad;
  bc.fillRect(0, stripeY, W, stripeH);

  // Signature strip + crisp white CVV box aligned identically to BACK_CVV_* constants
  const sigY = Math.round(H * 0.375);
  const sigH = 128;
  const sigX = 140;
  const sigTotalW = 1160 - sigX + 248;

  // Soft muted left signature strip area
  bc.save();
  bc.fillStyle = '#E8ECF2';
  bc.fillRect(sigX, sigY, 1160 - sigX, sigH);
  bc.strokeStyle = 'rgba(148, 163, 184, 0.28)';
  bc.lineWidth = 2;
  for (let ly = sigY + 18; ly < sigY + sigH; ly += 18) {
    bc.beginPath();
    bc.moveTo(sigX + 12, ly);
    bc.lineTo(1148, ly);
    bc.stroke();
  }

  // Crisp pure white CVV box at exact x=1160..1408, y=sigY..sigY+128
  bc.fillStyle = '#FFFFFF';
  bc.fillRect(1160, sigY, 248, sigH);
  bc.strokeStyle = 'rgba(100, 116, 139, 0.22)';
  bc.lineWidth = 2.5;
  bc.strokeRect(sigX, sigY, sigTotalW, sigH);

  // Subtle geometric divider between signature strip and CVV box
  bc.beginPath();
  bc.moveTo(1160, sigY);
  bc.lineTo(1160, sigY + sigH);
  bc.stroke();

  // Tiny neutral CVV label above box
  bc.fillStyle = 'rgba(58, 63, 75, 0.55)';
  bc.font = '600 24px "Space Grotesk", "Plus Jakarta Sans", sans-serif';
  bc.textAlign = 'center';
  bc.textBaseline = 'bottom';
  bc.fillText('CVV', 1160 + 124, sigY - 12);
  bc.restore();

  // Back Roughness (satin PVC 0.38, matte magstripe 0.80, matte paper CVV box 0.84)
  const br = backRoughness.getContext('2d')!;
  br.fillStyle = 'rgb(98, 98, 98)';
  br.fillRect(0, 0, W, H);
  br.fillStyle = 'rgb(204, 204, 204)';
  br.fillRect(0, stripeY, W, stripeH);
  br.fillStyle = 'rgb(214, 214, 214)';
  br.fillRect(sigX, sigY, sigTotalW, sigH);

  // Back Bump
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

  cachedBlankStaticMaps = {
    frontColor,
    frontMetalness,
    frontRoughness,
    frontBump,
    backColor,
    backRoughness,
    backBump,
  };
  return cachedBlankStaticMaps;
}

/**
 * Full material & layout spec for Stage-0 Blank Frosted Titanium-Silver Card.
 */
export const BLANK_CARD_SPEC: Omit<CardBrandSpec, 'id'> = {
  name: 'Пустая карта',
  swatchBg: '#DCE0E8',
  swatchRing: '#94A3B8',
  // Slim brushed silver-gray 3D PVC edge core (#B8BFC9)
  edgeColor: '#B8BFC9',
  edgeEmissive: '#333A46',
  edgeEmissiveIntensity: 0.04,
  edgeRoughness: 0.34,
  edgeMetalness: 0.22,
  edgeClearcoat: 0.3,
  edgeClearcoatRoughness: 0.28,
  edgeEnvMapIntensity: 0.62,
  // Soft satin frosted titanium-silver finish (roughnessMap = 0.36, metalnessMap = 0.10)
  frontClearcoat: 0.08,
  frontClearcoatRoughness: 0.38,
  frontEnvMapIntensity: 0.42,
  frontBumpScale: 0.012,
  frontSpecularIntensity: 0.28,
  backClearcoat: 0.08,
  backClearcoatRoughness: 0.4,
  backEnvMapIntensity: 0.5,
  backSpecularIntensity: 0.36,
  // Crisp dark charcoal (#18181B) digits readable immediately on light silver surface
  digitTheme: 'dark-charcoal',
  underlineColor: 0x111114,
  frontNumStartXNorm: 0.088,
  frontNumStepScale: 1.0,
  frontNumYNorm: 0.66,
  frontValidThruYNorm: 0.79,
  frontExpYNorm: 0.858,
  frontLegibilityStrip: 'none',
  getStaticMaps: getOrBuildBlankCardStaticMaps,
};

export type NetworkLogoCanvases = Record<PaymentNetworkId, HTMLCanvasElement>;
let cachedNetworkLogos: NetworkLogoCanvases | null = null;

// Full-face proportional 1024x646 overlay canvases (exact 1.586:1 ratio matching 2048x1292 front maps)
// so every Stage-1 vector logo registers with 100% pixel-exact precision against Stage-2 bank cards!
const OVERLAY_W = 1024;
const OVERLAY_H = 646;

function bakeFullFaceNetworkOverlay(drawFn: (ctx: CanvasRenderingContext2D, w: number, h: number) => void): HTMLCanvasElement {
  const c = createOffscreen(OVERLAY_W, OVERLAY_H);
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, OVERLAY_W, OVERLAY_H);
  drawFn(ctx, OVERLAY_W, OVERLAY_H);
  return c;
}

/**
 * Bakes all 4 Stage-1 full-face pixel-locked vector payment network overlays ONCE on mount.
 *  - VISA: dark charcoal (#18181B) locked 1:1 to Uzum/MONIX/Tez bottom-right box (x: 72.2%..95.0%, y: 79.9%..91.8%)
 *  - Mastercard: official #EB001B/#F79E1B/#FF5F00 circles locked 1:1 to AVO bottom-right box
 *  - UZCARD: official navy (#193B78) + tangerine-orange (#EE7C11) vertical lockup locked 1:1 to Classic UZCARD (x: 77%..93%, y: 67%..92%)
 *  - HUMO: authentic feathered metallic gold HUMO wordmark (x: 70%..94%, y: 77%..90%)
 */
export function getOrBuildNetworkLogoCanvases(): NetworkLogoCanvases {
  if (cachedNetworkLogos) return cachedNetworkLogos;
  cachedNetworkLogos = {
    visa: bakeFullFaceNetworkOverlay((ctx, w, h) => drawCanonicalVisaLogo(ctx, '#18181B', w, h)),
    mastercard: bakeFullFaceNetworkOverlay((ctx, w, h) => drawCanonicalMastercardLogo(ctx, w, h)),
    uzcard: bakeFullFaceNetworkOverlay((ctx, w, h) =>
      drawCanonicalUzcardAnchored(ctx, '#193B78', '#EE7C11', w, h),
    ),
    humo: bakeFullFaceNetworkOverlay((ctx, w, h) => drawCanonicalHumoAnchored(ctx, w, h)),
  };
  return cachedNetworkLogos;
}
