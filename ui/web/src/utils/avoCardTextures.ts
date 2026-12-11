import { UZUM_TEX_HEIGHT, UZUM_TEX_WIDTH, UzumStaticMaps } from './uzumCardTextures';
import {
  drawCanonicalMastercardLogo,
  drawCanonicalMastercardMask,
} from './networkLogoVectors';

let cachedAvoMaps: UzumStaticMaps | null = null;
let cachedAvoGrain: HTMLCanvasElement | null = null;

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

function createAvoMicroGrain(): HTMLCanvasElement {
  if (cachedAvoGrain) return cachedAvoGrain;
  const size = 256;
  const c = createOffscreen(size, size);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  let seed = 61394271;
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = 116 + ((seed >>> 24) % 24);
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  cachedAvoGrain = c;
  return c;
}

/**
 * Custom vector Path2D builders for the signature AVO rounded-geometric letterforms
 * in a centered normalized coordinate box (width ~100, height ~100, centered at 0,0).
 * Used both filled (for the top-right royal-indigo AVO wordmark) and hollow-stroked
 * (for the 3 concentric radial rings on the brushed gunmetal left half).
 */
function createAvoLetterPath(letter: 'A' | 'V' | 'O'): Path2D {
  const p = new Path2D();

  if (letter === 'A') {
    // Signature AVO stylized A: smooth rounded pill-like apex, sweeping curved left leg,
    // and distinctive curved upward-sweeping diagonal crossbar (not a sharp standard triangle).
    p.moveTo(-47, 36);
    p.bezierCurveTo(-36, 10, -24, -18, -15, -38);
    p.bezierCurveTo(-9, -51, 9, -51, 15, -38);
    p.bezierCurveTo(26, -15, 38, 12, 48, 37);
    p.quadraticCurveTo(51, 45, 43, 47);
    p.lineTo(31, 47);
    p.quadraticCurveTo(24, 47, 21, 39);
    p.lineTo(15, 25);
    // Curved upward-arcing crossbar sweeping smoothly from right leg down-left into rounded foot
    p.quadraticCurveTo(-5, 31, -30, 45);
    p.quadraticCurveTo(-39, 49, -45, 45);
    p.quadraticCurveTo(-49, 41, -47, 36);
    p.closePath();

    // Soft curved inner counter cutout echoing the rounded apex and curved crossbar
    p.moveTo(-17, 19);
    p.quadraticCurveTo(-4, 12, 8, 9);
    p.quadraticCurveTo(4, -5, 0, -17);
    p.quadraticCurveTo(-9, 1, -17, 19);
    p.closePath();
  } else if (letter === 'V') {
    // Bold rounded-bottom AVO V
    p.moveTo(-48, -39);
    p.quadraticCurveTo(-51, -47, -43, -48);
    p.lineTo(-29, -48);
    p.quadraticCurveTo(-23, -48, -20, -40);
    p.lineTo(0, 15);
    p.lineTo(20, -40);
    p.quadraticCurveTo(23, -48, 29, -48);
    p.lineTo(43, -48);
    p.quadraticCurveTo(51, -47, 48, -39);
    p.lineTo(14, 39);
    p.bezierCurveTo(9, 51, -9, 51, -14, 39);
    p.closePath();
  } else {
    // Bold rounded circular-oval AVO O (outer + counter ring)
    p.ellipse(0, 0, 48, 49, 0, 0, Math.PI * 2);
    p.moveTo(24, 0);
    p.ellipse(0, 0, 24, 25, 0, 0, Math.PI * 2, true);
    p.closePath();
  }

  return p;
}

interface AvoRingSpec {
  path: Path2D;
  lineWidth: number;
}

/**
 * Builds 3 concentric card-space Path2D rings of hollow-outlined "AVO" letters
 * centered around (19.2%, 41.5%) with proportional stroke weights so the inner ring
 * stays delicate and the giant outer ring stays bold right up to the diagonal split.
 */
function buildConcentricAvoRings(W: number, H: number): AvoRingSpec[] {
  const pathA = createAvoLetterPath('A');
  const pathV = createAvoLetterPath('V');
  const pathO = createAvoLetterPath('O');
  const glyphMap = { A: pathA, V: pathV, O: pathO } as const;
  const sequence: Array<'A' | 'V' | 'O'> = ['A', 'V', 'O'];

  const pivotX = W * 0.2;
  const pivotY = H * 0.44;

  // 3 tightly packed progressive concentric rings bleeding organically off top, left, and bottom edges
  const rings: ReadonlyArray<{
    radius: number;
    count: number;
    scale: number;
    angleOffset: number;
    lineWidth: number;
  }> = [
    { radius: 170, count: 12, scale: 0.78, angleOffset: -Math.PI * 0.44, lineWidth: 3.6 },
    { radius: 318, count: 12, scale: 1.48, angleOffset: -Math.PI * 0.56, lineWidth: 5.2 },
    { radius: 572, count: 12, scale: 2.68, angleOffset: -Math.PI * 0.46, lineWidth: 7.4 },
  ];

  return rings.map((ring) => {
    const ringPath = new Path2D();
    for (let i = 0; i < ring.count; i++) {
      const ch = sequence[i % 3];
      const theta = ring.angleOffset + (i / ring.count) * Math.PI * 2;
      const gx = pivotX + Math.cos(theta) * ring.radius;
      const gy = pivotY + Math.sin(theta) * ring.radius;
      const rotDeg = ((theta + Math.PI / 2) * 180) / Math.PI;

      const m = new DOMMatrix()
        .translate(gx, gy)
        .rotate(rotDeg)
        .scale(ring.scale, ring.scale);

      ringPath.addPath(glyphMap[ch], m);
    }
    return { path: ringPath, lineWidth: ring.lineWidth };
  });
}

/**
 * Draws the clipped brushed metallic gunmetal left half (0..52% top -> 0..68% bottom)
 * with authentic horizontal brushed-metal micro-streaks and 3 concentric AVO outline rings.
 */
function drawAvoBrushedLeftHalf(
  colorCtx: CanvasRenderingContext2D,
  metalCtx: CanvasRenderingContext2D,
  roughCtx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
) {
  const W = UZUM_TEX_WIDTH;
  const H = UZUM_TEX_HEIGHT;
  const xTop = Math.round(W * 0.52);
  const xBot = Math.round(W * 0.68);

  const clipLeft = (ctx: CanvasRenderingContext2D) => {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(xTop, 0);
    ctx.lineTo(xBot, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.clip();
  };

  // --- 1. Diffuse Color Map (Metallic Gunmetal-Silver Base + Horizontal Brushed Streaks) ---
  colorCtx.save();
  clipLeft(colorCtx);

  // Naturally darker gunmetal toward bottom-left (#3C414F -> #8990A2 mid-top) so bare white digits pop with zero box
  const metalGrad = colorCtx.createLinearGradient(W * 0.08, H * 0.94, xBot * 0.88, H * 0.04);
  metalGrad.addColorStop(0.0, '#3C414F');
  metalGrad.addColorStop(0.36, '#484E5E');
  metalGrad.addColorStop(0.64, '#6F7688');
  metalGrad.addColorStop(0.85, '#8B92A4');
  metalGrad.addColorStop(1.0, '#81889A');
  colorCtx.fillStyle = metalGrad;
  colorCtx.fillRect(0, 0, xBot + 4, H);

  // Subtle vertical specular studio sheen + natural bottom-left darkening for crisp bare white digits
  const studioSheen = colorCtx.createLinearGradient(0, 0, xBot, H * 0.8);
  studioSheen.addColorStop(0.0, 'rgba(255, 255, 255, 0.06)');
  studioSheen.addColorStop(0.36, 'rgba(255, 255, 255, 0.11)');
  studioSheen.addColorStop(0.62, 'rgba(28, 32, 44, 0.16)');
  studioSheen.addColorStop(1.0, 'rgba(16, 20, 30, 0.28)');
  colorCtx.fillStyle = studioSheen;
  colorCtx.fillRect(0, 0, xBot + 4, H);

  // Soft natural radial darkening across lower-left digit & MM/YY zone (x: 0..63%, y: 50..88%, zero box)
  const digitZoneShade = colorCtx.createRadialGradient(
    W * 0.3,
    H * 0.7,
    H * 0.08,
    W * 0.3,
    H * 0.7,
    W * 0.4,
  );
  digitZoneShade.addColorStop(0.0, 'rgba(20, 24, 34, 0.36)');
  digitZoneShade.addColorStop(0.58, 'rgba(24, 28, 40, 0.20)');
  digitZoneShade.addColorStop(1.0, 'rgba(24, 28, 40, 0.0)');
  colorCtx.fillStyle = digitZoneShade;
  colorCtx.fillRect(0, 0, xBot + 4, H);

  // Hundreds of fine horizontal brushed-metal micro-streaks across the entire left half
  let seed = 19482713;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed >>> 8) / 0xffffff;
  };

  for (let y = 0; y < H; y += 2) {
    const r = nextRand();
    const bright = r > 0.52;
    const alpha = 0.03 + nextRand() * 0.09;
    colorCtx.fillStyle = bright
      ? `rgba(240, 245, 255, ${alpha.toFixed(3)})`
      : `rgba(28, 32, 42, ${(alpha * 1.15).toFixed(3)})`;
    colorCtx.fillRect(0, y, xBot + 4, 1 + (r > 0.82 ? 1 : 0));
  }

  // Longer subtle horizontal brush bands for realistic machined aluminum grain
  for (let i = 0; i < 180; i++) {
    const y = Math.floor(nextRand() * H);
    const x0 = Math.floor(nextRand() * xBot * 0.65);
    const len = 240 + Math.floor(nextRand() * 720);
    const bright = nextRand() > 0.48;
    colorCtx.fillStyle = bright ? 'rgba(255, 255, 255, 0.08)' : 'rgba(20, 24, 34, 0.09)';
    colorCtx.fillRect(x0, y, len, 1.5);
  }

  // --- 2. PBR Metalness (0.82 brushed metal), Roughness (0.26..0.38 horizontal streaks), Bump ---
  metalCtx.save();
  clipLeft(metalCtx);
  metalCtx.fillStyle = 'rgb(209, 209, 209)'; // metalness ~ 0.82
  metalCtx.fillRect(0, 0, xBot + 4, H);
  metalCtx.restore();

  roughCtx.save();
  clipLeft(roughCtx);
  roughCtx.fillStyle = 'rgb(80, 80, 80)'; // base brushed metal roughness ~0.31
  roughCtx.fillRect(0, 0, xBot + 4, H);

  let rSeed = 51829311;
  const nextRRand = () => {
    rSeed = (rSeed * 1664525 + 1013904223) >>> 0;
    return (rSeed >>> 8) / 0xffffff;
  };
  for (let y = 0; y < H; y += 2) {
    const v = 66 + Math.floor(nextRRand() * 32); // 0.26 .. 0.38 horizontal brushed roughness variation
    roughCtx.fillStyle = `rgb(${v}, ${v}, ${v})`;
    roughCtx.fillRect(0, y, xBot + 4, 2);
  }
  roughCtx.restore();

  bumpCtx.save();
  clipLeft(bumpCtx);
  bumpCtx.fillStyle = 'rgb(128, 128, 128)';
  bumpCtx.fillRect(0, 0, xBot + 4, H);
  for (let y = 0; y < H; y += 2) {
    const v = 120 + Math.floor(nextRRand() * 17);
    bumpCtx.fillStyle = `rgb(${v}, ${v}, ${v})`;
    bumpCtx.fillRect(0, y, xBot + 4, 1.5);
  }
  bumpCtx.restore();

  // --- 3. Concentric Hollow-Outlined "AVO" Rings ---
  // Vivid neon yellow (#FAF500) across upper/center/right arcs, smoothly fading into
  // whisper-subtle silver rgba(210, 216, 228, 0.16) across lower-left digit zone (x: 0..63%, y: 50..88%)
  const rings = buildConcentricAvoRings(W, H);

  // Base subtle silver layer across the entire left half (remains whisper-subtle behind lower-left digits)
  for (const ring of rings) {
    colorCtx.strokeStyle = 'rgba(210, 216, 228, 0.16)';
    colorCtx.lineWidth = ring.lineWidth;
    colorCtx.lineJoin = 'round';
    colorCtx.lineCap = 'round';
    colorCtx.stroke(ring.path);
  }

  // Vivid neon-yellow layer + etched depth shadow on an offscreen canvas, softly masked out over lower-left digit zone
  const yellowLayer = createOffscreen(W, H);
  const yCtx = yellowLayer.getContext('2d')!;
  for (const ring of rings) {
    yCtx.save();
    yCtx.translate(1.8, 2.2);
    yCtx.strokeStyle = 'rgba(20, 24, 34, 0.34)';
    yCtx.lineWidth = ring.lineWidth + 1.0;
    yCtx.lineJoin = 'round';
    yCtx.lineCap = 'round';
    yCtx.stroke(ring.path);
    yCtx.restore();

    yCtx.strokeStyle = '#FAF500';
    yCtx.lineWidth = ring.lineWidth;
    yCtx.lineJoin = 'round';
    yCtx.lineCap = 'round';
    yCtx.stroke(ring.path);
  }

  // Smoothly punch out neon yellow across lower-left digit & MM/YY zone (x: 0..63%, y: 50..88%)
  yCtx.save();
  yCtx.globalCompositeOperation = 'destination-out';
  const fadeMask = yCtx.createRadialGradient(
    W * 0.3,
    H * 0.74,
    H * 0.14,
    W * 0.3,
    H * 0.72,
    W * 0.36,
  );
  fadeMask.addColorStop(0.0, 'rgba(0, 0, 0, 1.0)');
  fadeMask.addColorStop(0.58, 'rgba(0, 0, 0, 0.96)');
  fadeMask.addColorStop(0.84, 'rgba(0, 0, 0, 0.48)');
  fadeMask.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  yCtx.fillStyle = fadeMask;
  yCtx.fillRect(0, 0, W, H);
  yCtx.restore();

  colorCtx.drawImage(yellowLayer, 0, 0);
  colorCtx.restore();

  // Crisp satin sheen + subtle raised micro-relief on the AVO outline strokes
  metalCtx.save();
  clipLeft(metalCtx);
  metalCtx.strokeStyle = 'rgb(74, 74, 74)'; // painted neon outline less metallic than raw gunmetal
  metalCtx.lineJoin = 'round';
  for (const ring of rings) {
    metalCtx.lineWidth = ring.lineWidth;
    metalCtx.stroke(ring.path);
  }
  metalCtx.restore();

  roughCtx.save();
  clipLeft(roughCtx);
  roughCtx.strokeStyle = 'rgb(52, 52, 52)';
  roughCtx.lineJoin = 'round';
  for (const ring of rings) {
    roughCtx.lineWidth = ring.lineWidth;
    roughCtx.stroke(ring.path);
  }
  roughCtx.restore();

  bumpCtx.save();
  clipLeft(bumpCtx);
  bumpCtx.strokeStyle = 'rgb(162, 162, 162)';
  bumpCtx.lineJoin = 'round';
  for (const ring of rings) {
    bumpCtx.lineWidth = ring.lineWidth + 0.4;
    bumpCtx.stroke(ring.path);
  }
  bumpCtx.restore();
}

/**
 * Draws the vivid electric neon lemon-yellow satin right half (52% top -> 68% bottom to 100%).
 */
function drawAvoYellowRightHalf(
  colorCtx: CanvasRenderingContext2D,
  metalCtx: CanvasRenderingContext2D,
  roughCtx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
) {
  const W = UZUM_TEX_WIDTH;
  const H = UZUM_TEX_HEIGHT;
  const xTop = Math.round(W * 0.52);
  const xBot = Math.round(W * 0.68);

  const traceRight = (ctx: CanvasRenderingContext2D) => {
    ctx.beginPath();
    ctx.moveTo(xTop, 0);
    ctx.lineTo(W, 0);
    ctx.lineTo(W, H);
    ctx.lineTo(xBot, H);
    ctx.closePath();
  };

  // Vivid electric neon lemon-yellow (#FCF600 -> #F3EC00) calibrated for studio lights
  colorCtx.save();
  traceRight(colorCtx);
  const yGrad = colorCtx.createLinearGradient(xTop, 0, W, H);
  yGrad.addColorStop(0.0, '#F5EF00');
  yGrad.addColorStop(0.55, '#EFE900');
  yGrad.addColorStop(1.0, '#E8E000');
  colorCtx.fillStyle = yGrad;
  colorCtx.fill();
  colorCtx.clip();

  // Ultra-fine satin PVC grain on yellow right half
  const grain = createAvoMicroGrain();
  const pat = colorCtx.createPattern(grain, 'repeat');
  if (pat) {
    colorCtx.globalAlpha = 0.012;
    colorCtx.fillStyle = pat;
    colorCtx.fillRect(xTop - 4, 0, W - xTop + 4, H);
  }
  colorCtx.restore();

  // Low-metalness satin PVC (0.05 -> rgb(13)) vs metallic left half (0.82)
  metalCtx.save();
  traceRight(metalCtx);
  metalCtx.fillStyle = 'rgb(13, 13, 13)';
  metalCtx.fill();
  metalCtx.restore();

  // Smooth satin roughness (0.30 -> rgb(76))
  roughCtx.save();
  traceRight(roughCtx);
  roughCtx.fillStyle = 'rgb(76, 76, 76)';
  roughCtx.fill();
  roughCtx.restore();

  // Crisp subtle seam along the slanted split edge in bumpMap
  bumpCtx.save();
  bumpCtx.beginPath();
  bumpCtx.moveTo(xTop, 0);
  bumpCtx.lineTo(xBot, H);
  bumpCtx.strokeStyle = 'rgb(108, 108, 108)';
  bumpCtx.lineWidth = 3;
  bumpCtx.stroke();
  bumpCtx.restore();
}

/**
 * Draws the custom vector royal-indigo "AVO" + "platinum" lockup in the top-right corner
 * (x: 59%..89%, y: 9%..35%).
 */
function drawAvoWordmarkLockup(
  colorCtx: CanvasRenderingContext2D,
  roughCtx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
  originX: number,
  originY: number,
  scale: number,
  color: string,
  includePlatinum: boolean,
) {
  const pathA = createAvoLetterPath('A');
  const pathV = createAvoLetterPath('V');
  const pathO = createAvoLetterPath('O');

  const paint = (ctx: CanvasRenderingContext2D, fill: string) => {
    ctx.save();
    ctx.translate(originX, originY);
    ctx.scale(scale, scale);
    ctx.fillStyle = fill;

    // Slight forward kinetic italic slant matching the reference AVO brand mark
    ctx.save();
    ctx.transform(1, 0, -0.075, 1, 0, 0);

    // "A" centered at (50, 50)
    ctx.save();
    ctx.translate(50, 50);
    ctx.fill(pathA, 'evenodd');
    ctx.restore();

    // "V" centered at (147, 50)
    ctx.save();
    ctx.translate(147, 50);
    ctx.fill(pathV);
    ctx.restore();

    // "O" centered at (243, 50)
    ctx.save();
    ctx.translate(243, 50);
    ctx.fill(pathO, 'evenodd');
    ctx.restore();

    ctx.restore();

    if (includePlatinum) {
      // Clean rounded geometric lowercase "platinum" right-aligned directly under "VO" flush with right margin
      ctx.font = '700 41px "Plus Jakarta Sans", "Space Grotesk", sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText('platinum', 302, 114);
    }

    ctx.restore();
  };

  paint(colorCtx, color);
  paint(roughCtx, 'rgb(44, 44, 44)');
  paint(bumpCtx, 'rgb(154, 154, 154)');
}

/**
 * Crisp black 4-arc contactless NFC icon aligned tight to the right safe margin.
 */
function drawAvoContactlessIcon(
  colorCtx: CanvasRenderingContext2D,
  roughCtx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
) {
  const W = UZUM_TEX_WIDTH;
  const H = UZUM_TEX_HEIGHT;
  const cx = W * 0.892;
  const cy = H * 0.505;

  const paint = (ctx: CanvasRenderingContext2D, stroke: string) => {
    ctx.save();
    ctx.strokeStyle = stroke;
    ctx.lineCap = 'round';
    const radii = [26, 52, 78, 104];
    const widths = [10, 11, 12, 13];
    for (let i = 0; i < radii.length; i++) {
      ctx.lineWidth = widths[i];
      ctx.beginPath();
      ctx.arc(cx, cy, radii[i], -0.64, 0.64);
      ctx.stroke();
    }
    ctx.restore();
  };

  paint(colorCtx, '#0D0E12');
  paint(roughCtx, 'rgb(48, 48, 48)');
  paint(bumpCtx, 'rgb(150, 150, 150)');
}

/**
 * Official interlocking Mastercard red (#EB001B) + golden-orange (#F79E1B) circles
 * with exact bright orange-red intersection lens (#FF5F00) anchored tight in the bottom-right corner.
 */
function drawAvoMastercardLogo(
  colorCtx: CanvasRenderingContext2D,
  roughCtx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
) {
  drawCanonicalMastercardLogo(colorCtx, UZUM_TEX_WIDTH, UZUM_TEX_HEIGHT);
  drawCanonicalMastercardMask(roughCtx, 'rgb(42, 42, 42)', UZUM_TEX_WIDTH, UZUM_TEX_HEIGHT);
  drawCanonicalMastercardMask(bumpCtx, 'rgb(146, 146, 146)', UZUM_TEX_WIDTH, UZUM_TEX_HEIGHT);
}

/**
 * Clean deep royal indigo-purple AVO back face (#220B4F -> #2E126B)
 * with matte charcoal magnetic stripe, neon-yellow AVO mark, and crisp white CVV box.
 */
function buildAvoBackStatic(
  backColor: HTMLCanvasElement,
  backRoughness: HTMLCanvasElement,
  backBump: HTMLCanvasElement,
) {
  const ctx = backColor.getContext('2d')!;
  const rCtx = backRoughness.getContext('2d')!;
  const bCtx = backBump.getContext('2d')!;
  const W = UZUM_TEX_WIDTH;
  const H = UZUM_TEX_HEIGHT;

  // Satin PVC base roughness (~0.36 -> rgb(92))
  rCtx.fillStyle = 'rgb(92, 92, 92)';
  rCtx.fillRect(0, 0, W, H);
  bCtx.fillStyle = 'rgb(128, 128, 128)';
  bCtx.fillRect(0, 0, W, H);

  // Deep AVO royal indigo-purple gradient
  const bg = ctx.createLinearGradient(0, H, W, 0);
  bg.addColorStop(0.0, '#1D0845');
  bg.addColorStop(0.55, '#270D5C');
  bg.addColorStop(1.0, '#321472');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const grain = createAvoMicroGrain();
  const pat = ctx.createPattern(grain, 'repeat');
  if (pat) {
    ctx.save();
    ctx.globalAlpha = 0.014;
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();

    bCtx.save();
    bCtx.globalAlpha = 0.03;
    bCtx.fillStyle = pat;
    bCtx.fillRect(0, 0, W, H);
    bCtx.restore();
  }

  // Top support header
  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.64)';
  ctx.font = '600 22px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('Служба поддержки 24/7  ·  +998 78 888 78 88  ·  avo.uz', 88, 92);
  ctx.restore();

  // Matte charcoal magnetic stripe
  const stripeY = Math.round(H * 0.11);
  const stripeH = Math.round(H * 0.14);
  const stripeGrad = ctx.createLinearGradient(0, stripeY, W, stripeY + stripeH);
  stripeGrad.addColorStop(0.0, '#111116');
  stripeGrad.addColorStop(0.5, '#17171D');
  stripeGrad.addColorStop(1.0, '#121217');
  ctx.fillStyle = stripeGrad;
  ctx.fillRect(0, stripeY, W, stripeH);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
  ctx.fillRect(0, stripeY + stripeH * 0.36, W, 3);

  rCtx.fillStyle = 'rgb(200, 200, 200)';
  rCtx.fillRect(0, stripeY, W, stripeH);
  bCtx.fillStyle = 'rgb(112, 112, 112)';
  bCtx.fillRect(0, stripeY, W, stripeH);

  // Subtle neon-yellow accent hairline below stripe
  ctx.fillStyle = 'rgba(246, 242, 0, 0.72)';
  ctx.fillRect(0, stripeY + stripeH, W, 4);

  // Contactless NFC waves (white)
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

  // Signature strip + crisp white CVV box (exact shared normalized coordinates)
  const sigX = 88;
  const sigY = Math.round(H * 0.375);
  const sigW = 1044;
  const sigH = 128;

  ctx.save();
  drawRoundedRectPath(ctx, sigX, sigY, sigW, sigH, 16);
  ctx.fillStyle = '#F5F4F8';
  ctx.fill();
  ctx.clip();
  ctx.strokeStyle = 'rgba(45, 16, 107, 0.14)';
  ctx.lineWidth = 1.6;
  for (let gy = sigY + 12; gy < sigY + sigH; gy += 12) {
    ctx.beginPath();
    ctx.moveTo(sigX, gy);
    ctx.lineTo(sigX + sigW, gy);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(45, 16, 107, 0.45)';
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

  // Crisp "CVV" label above box
  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.font = '700 22px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('CVV', cvvX + 10, cvvY - 18);
  ctx.restore();

  // Minimal Russian regulatory copy
  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.56)';
  ctx.font = '500 20px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(
    'Данная карта является собственностью АО «AVO Bank». Использование карты регулируется договором.',
    88,
    H * 0.67,
  );
  ctx.fillText(
    'Не передавайте карту и код CVV третьим лицам. При утере немедленно заблокируйте карту в приложении.',
    88,
    H * 0.72,
  );
  ctx.restore();

  // Bottom-left neon-yellow AVO accent mark + bottom-right domain
  drawAvoWordmarkLockup(ctx, rCtx, bCtx, 88, H - 154, 0.62, '#F6F200', false);

  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.font = '600 27px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText('avo.uz', W - 88, H - 94);
  ctx.restore();
}

/**
 * Builds and caches all 7 static 2048x1292 dual-material PBR maps for the
 * AVO platinum card ONCE. Zero EMV chip, never re-rendered on typing.
 */
export function getOrBuildAvoStaticMaps(): UzumStaticMaps {
  if (cachedAvoMaps) return cachedAvoMaps;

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

  // Base neutral defaults
  mCtx.fillStyle = 'rgb(0, 0, 0)';
  mCtx.fillRect(0, 0, W, H);
  rCtx.fillStyle = 'rgb(80, 80, 80)';
  rCtx.fillRect(0, 0, W, H);
  bCtx.fillStyle = 'rgb(128, 128, 128)';
  bCtx.fillRect(0, 0, W, H);

  // 1. Left half: brushed metallic gunmetal-silver + 3 concentric outlined AVO rings
  drawAvoBrushedLeftHalf(cCtx, mCtx, rCtx, bCtx);

  // 2. Right half: electric neon lemon-yellow satin PVC
  drawAvoYellowRightHalf(cCtx, mCtx, rCtx, bCtx);

  // 3. Top-right custom vector royal-indigo "AVO" + "platinum" lockup anchored cleanly to top-right safe margin
  drawAvoWordmarkLockup(cCtx, rCtx, bCtx, W * 0.618, H * 0.08, 2.24, '#2D106B', true);

  // 4. Right-side crisp black 4-arc contactless NFC waves
  drawAvoContactlessIcon(cCtx, rCtx, bCtx);

  // 5. Bottom-right official interlocking Mastercard circles
  drawAvoMastercardLogo(cCtx, rCtx, bCtx);

  // 6. Clean matching deep royal indigo-purple back face
  buildAvoBackStatic(backColor, backRoughness, backBump);

  cachedAvoMaps = {
    frontColor,
    frontMetalness,
    frontRoughness,
    frontBump,
    backColor,
    backRoughness,
    backBump,
  };
  return cachedAvoMaps;
}
