import * as THREE from 'three';
import { getOrBuildLeatherWalletMaps } from './leatherWalletTextures';

// Exact united vertical portrait leather wallet dimensions (1:1 match with LeatherWallet3D.tsx)
export const WALLET_OUTER_W = 2.46; // x in [-1.23, +1.23]
export const WALLET_OUTER_H = 3.62; // y in [-1.81, +1.81]
export const WALLET_HALF_W = WALLET_OUTER_W / 2; // 1.23
export const WALLET_TOP_Y = WALLET_OUTER_H / 2; // +1.81
export const WALLET_BOT_Y = -WALLET_OUTER_H / 2; // -1.81

const BOTTOM_CORNER_R = 0.34;
const TOP_CORNER_R = 0.07;

const EDGE_HALF_T = 0.06;
const BODY_HALF_T = 0.146;
const BODY_PILLOW = 0.006;
const SKIVE_WIDTH = 0.19;

export const WALLET_SLOT_HALF_W = 1.12; // 2.24 open slot width (fits 2.16 card short edge cleanly)
export const WALLET_SLOT_HALF_Z = 0.1; // 0.20 open slot Z-depth
const SLOT_END_R = 0.055;
const LIP_BEVEL_R = 0.015;
export const WALLET_CAVITY_FLOOR_Y = -1.55;

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function mapPointToSilhouette(xRaw: number, yRaw: number): { x: number; y: number } {
  const ax = Math.abs(xRaw);
  const sx = xRaw < 0 ? -1 : 1;

  if (ax > WALLET_HALF_W - BOTTOM_CORNER_R && yRaw < WALLET_BOT_Y + BOTTOM_CORNER_R) {
    const cx = WALLET_HALF_W - BOTTOM_CORNER_R;
    const cy = WALLET_BOT_Y + BOTTOM_CORNER_R;
    const dx = ax - cx;
    const dy = cy - yRaw;
    const hyp = Math.hypot(dx, dy);
    if (hyp > 1e-6) {
      const s = Math.max(dx, dy) / hyp;
      return { x: sx * (cx + dx * s), y: cy - dy * s };
    }
  }

  if (ax > WALLET_HALF_W - TOP_CORNER_R && yRaw > WALLET_TOP_Y - TOP_CORNER_R) {
    const cx = WALLET_HALF_W - TOP_CORNER_R;
    const cy = WALLET_TOP_Y - TOP_CORNER_R;
    const dx = ax - cx;
    const dy = yRaw - cy;
    const hyp = Math.hypot(dx, dy);
    if (hyp > 1e-6) {
      const s = Math.max(dx, dy) / hyp;
      return { x: sx * (cx + dx * s), y: cy + dy * s };
    }
  }

  return { x: xRaw, y: yRaw };
}

function distFromSealedPerimeter(x: number, y: number): number {
  const ax = Math.abs(x);
  if (ax > WALLET_HALF_W - BOTTOM_CORNER_R && y < WALLET_BOT_Y + BOTTOM_CORNER_R) {
    const dx = ax - (WALLET_HALF_W - BOTTOM_CORNER_R);
    const dy = WALLET_BOT_Y + BOTTOM_CORNER_R - y;
    return Math.max(0, BOTTOM_CORNER_R - Math.hypot(dx, dy));
  }
  return Math.max(0, Math.min(WALLET_HALF_W - ax, y - WALLET_BOT_Y));
}

function evalOuterHalfZ(x: number, y: number): number {
  const dSealed = distFromSealedPerimeter(x, y);
  const u = Math.max(0, Math.min(1, dSealed / SKIVE_WIDTH));
  const cushion = Math.pow(smoothstep(u), 0.85);

  const dTop = Math.max(0, WALLET_TOP_Y - y);
  const topTaper = smoothstep(Math.min(1, dTop / 0.55));
  const nx = Math.max(-1, Math.min(1, x / WALLET_HALF_W));
  const ny = Math.max(0, Math.min(1, (y - WALLET_BOT_Y) / WALLET_OUTER_H));
  const centerDome = Math.cos(nx * Math.PI * 0.5) * Math.sin(ny * Math.PI);

  return (
    EDGE_HALF_T +
    (BODY_HALF_T - EDGE_HALF_T) * cushion +
    BODY_PILLOW * cushion * topTaper * centerDome
  );
}

function evalInsetSlotHalfZ(x: number): number {
  const ax = Math.abs(x);
  if (ax >= WALLET_SLOT_HALF_W) return 0;
  const flatEnd = WALLET_SLOT_HALF_W - SLOT_END_R;
  if (ax <= flatEnd) return WALLET_SLOT_HALF_Z;
  const t = (ax - flatEnd) / SLOT_END_R;
  return WALLET_SLOT_HALF_Z * Math.sqrt(Math.max(0, 1 - t * t));
}

function buildHorizontalSamples(): number[] {
  const pts = new Set<number>();
  const addRange = (a: number, b: number, steps: number) => {
    for (let i = 0; i <= steps; i++) {
      pts.add(Number((a + (b - a) * (i / steps)).toFixed(6)));
    }
  };

  const xToU = (x: number) => (x + WALLET_HALF_W) / WALLET_OUTER_W;
  const uSlotLeft = xToU(-WALLET_SLOT_HALF_W);
  const uSlotFlatL = xToU(-(WALLET_SLOT_HALF_W - SLOT_END_R));
  const uBotArcL = xToU(-(WALLET_HALF_W - BOTTOM_CORNER_R));
  const uBotArcR = xToU(WALLET_HALF_W - BOTTOM_CORNER_R);
  const uSlotFlatR = xToU(WALLET_SLOT_HALF_W - SLOT_END_R);
  const uSlotRight = xToU(WALLET_SLOT_HALF_W);

  addRange(0, uSlotLeft, 6);
  addRange(uSlotLeft, uSlotFlatL, 8);
  addRange(uSlotFlatL, uBotArcL, 8);
  addRange(uBotArcL, uBotArcR, 30);
  addRange(uBotArcR, uSlotFlatR, 8);
  addRange(uSlotFlatR, uSlotRight, 8);
  addRange(uSlotRight, 1, 6);

  return Array.from(pts).sort((a, b) => a - b);
}

function buildVerticalSamples(): number[] {
  const pts: number[] = [];
  const botFrac = BOTTOM_CORNER_R / WALLET_OUTER_H;
  const topFrac = (TOP_CORNER_R + 0.04) / WALLET_OUTER_H;
  const lowSteps = 16;
  const midSteps = 44;
  const highSteps = 10;

  for (let i = 0; i < lowSteps; i++) pts.push(botFrac * (i / lowSteps));
  const midSpan = 1 - botFrac - topFrac;
  for (let i = 0; i <= midSteps; i++) pts.push(botFrac + midSpan * (i / midSteps));
  for (let i = 1; i <= highSteps; i++) pts.push(1 - topFrac + topFrac * (i / highSteps));
  return pts;
}

function createUnitedLeatherPanelGeo(
  side: 'front' | 'back',
  uSamples: number[],
  vSamples: number[],
): THREE.BufferGeometry {
  const signZ = side === 'front' ? 1 : -1;
  const nU = uSamples.length;
  const nV = vSamples.length;

  const positions = new Float32Array(nU * nV * 3);
  const uvs = new Float32Array(nU * nV * 2);

  for (let iv = 0; iv < nV; iv++) {
    const yRaw = WALLET_BOT_Y + vSamples[iv] * WALLET_OUTER_H;
    for (let iu = 0; iu < nU; iu++) {
      const xRaw = -WALLET_HALF_W + uSamples[iu] * WALLET_OUTER_W;
      const { x, y } = mapPointToSilhouette(xRaw, yRaw);
      const z = signZ * evalOuterHalfZ(x, y);

      const idx = iv * nU + iu;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = z;

      const uvX = Math.max(0.001, Math.min(0.999, (x + WALLET_HALF_W) / WALLET_OUTER_W));
      const uvY = Math.max(0.001, Math.min(0.999, (y - WALLET_BOT_Y) / WALLET_OUTER_H));
      uvs[idx * 2] = side === 'front' ? uvX : 1 - uvX;
      uvs[idx * 2 + 1] = uvY;
    }
  }

  const indices: number[] = [];
  for (let iv = 0; iv < nV - 1; iv++) {
    for (let iu = 0; iu < nU - 1; iu++) {
      const a = iv * nU + iu;
      const b = a + 1;
      const c = a + nU;
      const d = c + 1;
      if (side === 'front') {
        indices.push(a, b, d, a, d, c);
      } else {
        indices.push(a, d, b, a, c, d);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function createSealedEdgePaintRimGeo(uSamples: number[], vSamples: number[]): THREE.BufferGeometry {
  const nU = uSamples.length;
  const nV = vSamples.length;

  const boundary: Array<{ x: number; y: number; zHalf: number }> = [];
  const pushGridPt = (iu: number, iv: number) => {
    const xRaw = -WALLET_HALF_W + uSamples[iu] * WALLET_OUTER_W;
    const yRaw = WALLET_BOT_Y + vSamples[iv] * WALLET_OUTER_H;
    const { x, y } = mapPointToSilhouette(xRaw, yRaw);
    const prev = boundary[boundary.length - 1];
    if (prev && Math.hypot(prev.x - x, prev.y - y) < 1e-5) return;
    boundary.push({ x, y, zHalf: evalOuterHalfZ(x, y) });
  };

  for (let iv = nV - 1; iv >= 0; iv--) pushGridPt(0, iv);
  for (let iu = 1; iu < nU; iu++) pushGridPt(iu, 0);
  for (let iv = 1; iv < nV; iv++) pushGridPt(nU - 1, iv);

  const crossSegs = 10;
  const nP = boundary.length;
  const nC = crossSegs + 1;
  const positions = new Float32Array(nP * nC * 3);
  const uvs = new Float32Array(nP * nC * 2);

  for (let ip = 0; ip < nP; ip++) {
    const p = boundary[ip];
    const pPrev = boundary[Math.max(0, ip - 1)];
    const pNext = boundary[Math.min(nP - 1, ip + 1)];

    const tx = pNext.x - pPrev.x;
    const ty = pNext.y - pPrev.y;
    const tLen = Math.hypot(tx, ty) || 1;
    const nx = ty / tLen;
    const ny = -tx / tLen;
    const edgeBevel = 0.014;

    for (let ic = 0; ic < nC; ic++) {
      const frac = ic / crossSegs;
      const phi = frac * Math.PI;
      const bulge = Math.sin(phi) * edgeBevel;
      const z = Math.cos(phi) * p.zHalf;

      const idx = ip * nC + ic;
      positions[idx * 3] = p.x + nx * bulge;
      positions[idx * 3 + 1] = p.y + ny * bulge;
      positions[idx * 3 + 2] = z;

      uvs[idx * 2] = ip / Math.max(1, nP - 1);
      uvs[idx * 2 + 1] = frac;
    }
  }

  const indices: number[] = [];
  for (let ip = 0; ip < nP - 1; ip++) {
    for (let ic = 0; ic < nC - 1; ic++) {
      const a = ip * nC + ic;
      const b = a + 1;
      const c = a + nC;
      const d = c + 1;
      indices.push(a, d, c, a, b, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createInsetTopLipRimGeo(uSamples: number[]): THREE.BufferGeometry {
  const nU = uSamples.length;
  const topPts: Array<{ x: number; y: number }> = [];
  for (let iu = 0; iu < nU; iu++) {
    const xRaw = -WALLET_HALF_W + uSamples[iu] * WALLET_OUTER_W;
    topPts.push(mapPointToSilhouette(xRaw, WALLET_TOP_Y));
  }

  const crossSegs = 6;
  const nC = crossSegs + 1;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const appendTopLipHalf = (signZ: 1 | -1) => {
    const base = positions.length / 3;
    for (let iu = 0; iu < nU; iu++) {
      const { x, y } = topPts[iu];
      const zOut = evalOuterHalfZ(x, y);
      const zIn = evalInsetSlotHalfZ(x);
      const wallSpan = zOut - zIn;
      const isOpenSlot = zIn > 1e-4;

      const crestH = isOpenSlot ? LIP_BEVEL_R : LIP_BEVEL_R * 0.72;
      const innerTurnDrop = isOpenSlot ? LIP_BEVEL_R * 0.65 : 0;

      for (let ic = 0; ic < nC; ic++) {
        const frac = ic / crossSegs;
        let zMag: number;
        let yPos: number;

        if (ic < crossSegs) {
          const t = ic / (crossSegs - 1);
          const angle = t * Math.PI;
          zMag = zOut - (0.5 - 0.5 * Math.cos(angle)) * wallSpan;
          yPos = y + Math.sin(angle) * crestH;
        } else {
          zMag = zIn;
          yPos = y - innerTurnDrop;
        }

        positions.push(x, yPos, signZ * zMag);
        uvs.push(iu / Math.max(1, nU - 1), frac);
      }
    }

    for (let iu = 0; iu < nU - 1; iu++) {
      for (let ic = 0; ic < nC - 1; ic++) {
        const a = base + iu * nC + ic;
        const b = a + 1;
        const c = a + nC;
        const d = c + 1;
        if (signZ === 1) {
          indices.push(a, c, d, a, d, b);
        } else {
          indices.push(a, d, c, a, b, d);
        }
      }
    }
  };

  appendTopLipHalf(1);
  appendTopLipHalf(-1);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createEnclosedPocketCavityGeo(uSamples: number[]): THREE.BufferGeometry {
  const xs: number[] = [];
  for (let iu = 0; iu < uSamples.length; iu++) {
    const xRaw = -WALLET_HALF_W + uSamples[iu] * WALLET_OUTER_W;
    if (xRaw >= -WALLET_SLOT_HALF_W - 1e-4 && xRaw <= WALLET_SLOT_HALF_W + 1e-4) {
      xs.push(Math.max(-WALLET_SLOT_HALF_W, Math.min(WALLET_SLOT_HALF_W, xRaw)));
    }
  }
  const nX = xs.length;
  const cavityTopY = WALLET_TOP_Y - LIP_BEVEL_R * 0.6;
  const verticalRings = 10;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const appendCavityWall = (signZ: 1 | -1) => {
    const base = positions.length / 3;
    for (let iv = 0; iv <= verticalRings; iv++) {
      const vTex = 1 - iv / verticalRings;
      const y = WALLET_CAVITY_FLOOR_Y + (cavityTopY - WALLET_CAVITY_FLOOR_Y) * vTex;

      for (let ix = 0; ix < nX; ix++) {
        const x = xs[ix];
        const zMag = evalInsetSlotHalfZ(x);
        positions.push(x, y, signZ * zMag);
        uvs.push(ix / Math.max(1, nX - 1), vTex);
      }
    }

    for (let iv = 0; iv < verticalRings; iv++) {
      for (let ix = 0; ix < nX - 1; ix++) {
        const a = base + iv * nX + ix;
        const b = a + nX;
        const c = a + 1;
        const d = b + 1;
        if (signZ === 1) {
          indices.push(a, c, d, a, d, b);
        } else {
          indices.push(a, b, d, a, d, c);
        }
      }
    }
  };

  appendCavityWall(1);
  appendCavityWall(-1);

  const floorBase = positions.length / 3;
  for (let ix = 0; ix < nX; ix++) {
    const x = xs[ix];
    const zMag = evalInsetSlotHalfZ(x);
    positions.push(x, WALLET_CAVITY_FLOOR_Y, zMag);
    uvs.push(ix / Math.max(1, nX - 1), 0);
    positions.push(x, WALLET_CAVITY_FLOOR_Y, -zMag);
    uvs.push(ix / Math.max(1, nX - 1), 0);
  }
  for (let ix = 0; ix < nX - 1; ix++) {
    const a = floorBase + ix * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, d, a, d, b);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createPocketDepthGradientTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 16;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.0, '#23262E');
  grad.addColorStop(0.06, '#1E2026');
  grad.addColorStop(0.14, '#111216');
  grad.addColorStop(0.28, '#07070A');
  grad.addColorStop(0.5, '#040406');
  grad.addColorStop(1.0, '#040406');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 16, 256);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

export interface WalletAssembly {
  group: THREE.Group;
  cardsContainer: THREE.Group;
  dispose: () => void;
}

/**
 * Builds the exact united watertight vertical pebbled leather cardholder (2.46 x 3.62,
 * symmetrically rounded bottom corners R = 0.34, hollow 2.24 x 0.20 top slot) calibrated
 * to look deep jet-black inside the shared NoToneMapping studio scene alongside the 3D bank cards.
 */
export function buildUnitedLeatherWalletAssembly(
  renderer: THREE.WebGLRenderer,
  isSoftwareGl: boolean,
): WalletAssembly {
  const maps = getOrBuildLeatherWalletMaps();
  const maxAniso = isSoftwareGl ? 1 : Math.min(8, renderer.capabilities.getMaxAnisotropy());

  const makeTex = (canvas: HTMLCanvasElement, isColor: boolean) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.anisotropy = maxAniso;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    renderer.initTexture(tex);
    return tex;
  };

  const frontColorTex = makeTex(maps.frontColor, true);
  const frontBumpTex = makeTex(maps.frontBump, false);
  const frontRoughTex = makeTex(maps.frontRoughness, false);

  const backColorTex = makeTex(maps.backColor, true);
  const backBumpTex = makeTex(maps.backBump, false);
  const backRoughTex = makeTex(maps.backRoughness, false);

  const pocketDepthTex = createPocketDepthGradientTexture();
  renderer.initTexture(pocketDepthTex);

  // Calibrated for dedicated black-calfskin studio lighting so leather stays rich jet-black
  // while catching crisp grazing highlights across full-grain pebbles and perimeter saddle stitching
  const frontLeatherMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: frontColorTex,
    bumpMap: frontBumpTex,
    bumpScale: 0.036,
    roughnessMap: frontRoughTex,
    roughness: 1.0,
    metalness: 0.03,
    clearcoat: 0.24,
    clearcoatRoughness: 0.34,
    envMapIntensity: 0.72,
    specularIntensity: 0.96,
  });

  const backLeatherMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: backColorTex,
    bumpMap: backBumpTex,
    bumpScale: 0.036,
    roughnessMap: backRoughTex,
    roughness: 1.0,
    metalness: 0.03,
    clearcoat: 0.24,
    clearcoatRoughness: 0.34,
    envMapIntensity: 0.72,
    specularIntensity: 0.96,
  });

  const waxedEdgeMat = new THREE.MeshPhysicalMaterial({
    color: 0x0d0f13,
    roughness: 0.34,
    metalness: 0.03,
    clearcoat: 0.28,
    clearcoatRoughness: 0.3,
    envMapIntensity: 0.62,
    specularIntensity: 0.85,
  });

  const topLipMat = new THREE.MeshPhysicalMaterial({
    color: 0x151820,
    roughness: 0.26,
    metalness: 0.04,
    clearcoat: 0.34,
    clearcoatRoughness: 0.26,
    envMapIntensity: 0.82,
    specularIntensity: 0.95,
  });

  const pocketCavityMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: pocketDepthTex,
    roughness: 0.94,
    metalness: 0.0,
    envMapIntensity: 0.1,
  });

  const group = new THREE.Group();
  const uSamples = buildHorizontalSamples();
  const vSamples = buildVerticalSamples();

  const frontGeo = createUnitedLeatherPanelGeo('front', uSamples, vSamples);
  const frontMesh = new THREE.Mesh(frontGeo, frontLeatherMat);
  group.add(frontMesh);

  const backGeo = createUnitedLeatherPanelGeo('back', uSamples, vSamples);
  const backMesh = new THREE.Mesh(backGeo, backLeatherMat);
  group.add(backMesh);

  const edgeRimGeo = createSealedEdgePaintRimGeo(uSamples, vSamples);
  const edgeRimMesh = new THREE.Mesh(edgeRimGeo, waxedEdgeMat);
  group.add(edgeRimMesh);

  const topLipGeo = createInsetTopLipRimGeo(uSamples);
  const topLipMesh = new THREE.Mesh(topLipGeo, topLipMat);
  group.add(topLipMesh);

  const cavityGeo = createEnclosedPocketCavityGeo(uSamples);
  const cavityMesh = new THREE.Mesh(cavityGeo, pocketCavityMat);
  group.add(cavityMesh);

  // Dedicated container for inserted bank cards (reparented inside wallet local coordinates)
  const cardsContainer = new THREE.Group();
  group.add(cardsContainer);

  const dispose = () => {
    frontGeo.dispose();
    backGeo.dispose();
    edgeRimGeo.dispose();
    topLipGeo.dispose();
    cavityGeo.dispose();
    frontLeatherMat.dispose();
    backLeatherMat.dispose();
    waxedEdgeMat.dispose();
    topLipMat.dispose();
    pocketCavityMat.dispose();
    frontColorTex.dispose();
    frontBumpTex.dispose();
    frontRoughTex.dispose();
    backColorTex.dispose();
    backBumpTex.dispose();
    backRoughTex.dispose();
    pocketDepthTex.dispose();
  };

  return { group, cardsContainer, dispose };
}
