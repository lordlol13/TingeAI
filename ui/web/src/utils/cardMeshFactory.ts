import * as THREE from 'three';
import {
  ActiveUzumField,
  ATLAS_HEIGHT,
  ATLAS_WIDTH,
  BACK_ATLAS_COLS,
  BACK_ATLAS_ROWS,
  BACK_CELL_DOT,
  BACK_CVV_X_MAX,
  BACK_CVV_X_MIN,
  BACK_CVV_Y_MAX,
  BACK_CVV_Y_MIN,
  bakeBackGlyphAtlas,
  bakeFrontGlyphAtlas,
  bakeValidThruLabel,
  buildStaticGlyphAtlases,
  easeOutCubic,
  FRONT_ATLAS_COLS,
  FRONT_ATLAS_ROWS,
  FRONT_CELL_DOT,
  FRONT_CELL_M,
  FRONT_CELL_SLASH,
  FRONT_CELL_Y,
  VALID_THRU_HEIGHT,
  VALID_THRU_WIDTH,
} from './uzumCardTextures';
import {
  bakeDarkCharcoalFrontAtlas,
  bakeDarkCharcoalValidThruLabel,
  bakeDarkGlassLegibilityStrip,
  bakeDarkPetrolFrontAtlas,
  bakeDarkValidThruLabel,
  bakeFrostedExpiryPill,
  bakeFrostedLegibilityStrip,
  bakeNeutralSilverFrontAtlas,
  CardBrandSpec,
} from './cardCatalog';
import {
  BLANK_CARD_SPEC,
  detectCardProgressiveState,
  getOrBuildBlankCardStaticMaps,
  getOrBuildNetworkLogoCanvases,
  getProgressiveCardSpec,
  PaymentNetworkId,
  ProgressiveBankId,
} from './blankCardTextures';
import { NETWORK_LOGO_LAYOUT } from './networkLogoVectors';
import {
  getOrBuildLiteBankStaticMaps,
  getOrBuildLiteBlankStaticMaps,
} from './dockedCardTextures';

// True ISO/IEC 7810 ID-1 proportions (1.586:1 ratio) matching UzumCard3D.tsx
export const CARD_W = 3.424;
export const CARD_H = 2.16;
export const CARD_T = 0.032;
export const CARD_R = 0.155;
const BEVEL_SIZE = 0.005;
const BEVEL_THICKNESS = 0.004;

export const CARD_INNER_W = CARD_W - BEVEL_SIZE * 2;
export const CARD_INNER_H = CARD_H - BEVEL_SIZE * 2;
const CORE_DEPTH = CARD_T - BEVEL_THICKNESS * 2;
const HALF_T = CARD_T / 2;

const ENTER_DURATION_MS = 90;
const ENTER_START_PROGRESS = 0.28;
const EXIT_DURATION_MS = 70;

const BASE_NUM_STEP_X = 0.128;
const BASE_NUM_GROUP_GAP = 0.105;
const EXP_STEP_X = 0.084;
const VALID_THRU_WORLD_W = 0.36;
const VALID_THRU_WORLD_H = VALID_THRU_WORLD_W * (48 / 256);
const SLOT_Z = 0.0028;

const EXP_DIGIT_INDICES = [0, 1, 3, 4] as const;

export type CardSurfaceSpec = Omit<CardBrandSpec, 'id'>;

export interface CardGpuTextures {
  frontColor: THREE.CanvasTexture;
  frontMetal: THREE.CanvasTexture;
  frontRough: THREE.CanvasTexture;
  frontBump: THREE.CanvasTexture;
  backColor: THREE.CanvasTexture;
  backRough: THREE.CanvasTexture;
  backBump: THREE.CanvasTexture;
}

const BANK_WAVE_GLOW_HEX: Record<ProgressiveBankId, number> = {
  uzum: 0xd9c2ff,
  monix: 0xc2fff0,
  tez: 0xaef4fa,
  avo: 0xfff8a6,
  tbc: 0xfffdf5,
  humo: 0xf4df83,
  uzcard: 0xffa64d,
};

const SLOT_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SLOT_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uAtlas;
  uniform float uCols;
  uniform float uRows;
  uniform float uCellIndex;
  uniform float uProgress;
  uniform float uIsPlaceholder;
  uniform float uOpacity;
  uniform float uEnableEdgeSheen;
  uniform float uTiltSheen;
  varying vec2 vUv;

  void main() {
    float row = floor((uCellIndex + 0.5) / uCols);
    float col = floor(uCellIndex - row * uCols + 0.5);
    // Inset cell UVs cleanly so trilinear mipmapping + negative LOD bias never bleeds across neighbors
    float cellU = clamp(vUv.x, 0.02, 0.98);
    float cellV = clamp(vUv.y, 0.02, 0.98);
    vec2 cellUv = vec2(
      (col + cellU) / uCols,
      ((uRows - 1.0 - row) + cellV) / uRows
    );
    vec4 texel = texture2D(uAtlas, cellUv, -0.65);

    float sweep = clamp((1.0 - vUv.y) * 0.84 + vUv.x * 0.16, 0.0, 1.0);
    float frontPos = mix(-0.08, 1.12, uProgress);
    float reveal = (uIsPlaceholder > 0.5 || uProgress >= 0.999)
      ? 1.0
      : (1.0 - smoothstep(frontPos - 0.085, frontPos, sweep));

    float baseAlpha = mix(1.0, 0.34, uIsPlaceholder);
    float finalAlpha = texel.a * baseAlpha * uOpacity * reveal;
    if (finalAlpha < 0.004) discard;

    vec3 color = texel.rgb;
    if (uEnableEdgeSheen > 0.5 && uIsPlaceholder < 0.5) {
      float edgeBand = smoothstep(0.055, 0.0, abs(sweep - frontPos))
        * (1.0 - smoothstep(0.84, 1.0, uProgress));
      float tiltGlint = uTiltSheen * 0.13 * (0.35 + 0.65 * vUv.y);
      color = min(vec3(1.0), color + vec3(edgeBand * 0.62 + tiltGlint));
    }

    gl_FragColor = vec4(color, finalAlpha);
    #include <colorspace_fragment>
  }
`;

const NETWORK_OVERLAY_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uOpacity;
  uniform float uBankReveal;
  varying vec2 vUv;

  void main() {
    vec4 tex = texture2D(uMap, vUv);
    if (tex.a < 0.004) discard;

    float revealDiag = clamp(vUv.x * 0.62 + (1.0 - vUv.y) * 0.38, 0.0, 1.0);
    float revealFront = mix(-0.16, 1.18, uBankReveal);
    float bankMask = 1.0 - smoothstep(revealFront - 0.14, revealFront, revealDiag);
    float keepStage1 = 1.0 - bankMask;

    float alpha = tex.a * uOpacity * keepStage1;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(tex.rgb, alpha);
    #include <colorspace_fragment>
  }
`;

interface BankWaveUniforms {
  uBankReveal: THREE.IUniform<number>;
  uRevealEdgeColor: THREE.IUniform<THREE.Color>;
}

function attachBankWaveRevealShader(
  mat: THREE.MeshStandardMaterial,
  uniforms: BankWaveUniforms,
  cacheKey: string,
) {
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uBankReveal = uniforms.uBankReveal;
    shader.uniforms.uRevealEdgeColor = uniforms.uRevealEdgeColor;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec2 vBankRevealUv;`,
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
vBankRevealUv = uv;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uBankReveal;
uniform vec3 uRevealEdgeColor;
varying vec2 vBankRevealUv;`,
      )
      .replace(
        '#include <dithering_fragment>',
        `float revealDiag = clamp(vBankRevealUv.x * 0.62 + (1.0 - vBankRevealUv.y) * 0.38, 0.0, 1.0);
float revealFront = mix(-0.16, 1.18, uBankReveal);
float revealMask = 1.0 - smoothstep(revealFront - 0.14, revealFront, revealDiag);
if (revealMask < 0.003) discard;
float revealEdgeGlow = smoothstep(0.11, 0.0, abs(revealDiag - revealFront))
  * smoothstep(0.0, 0.10, uBankReveal)
  * (1.0 - smoothstep(0.88, 1.0, uBankReveal));
gl_FragColor.rgb += uRevealEdgeColor * (revealEdgeGlow * 0.42);
gl_FragColor.a *= revealMask;
#include <dithering_fragment>`,
      );
  };
}

function createRoundedRectShape(
  w: number,
  h: number,
  topR: number,
  bottomR: number = topR,
): THREE.Shape {
  const hw = w / 2;
  const hh = h / 2;
  const rTop = Math.min(topR, hw, hh);
  const rBottom = Math.min(bottomR, hw, hh);
  const shape = new THREE.Shape();
  shape.moveTo(-hw + rBottom, -hh);
  shape.lineTo(hw - rBottom, -hh);
  shape.absarc(hw - rBottom, -hh + rBottom, rBottom, -Math.PI / 2, 0, false);
  shape.lineTo(hw, hh - rTop);
  shape.absarc(hw - rTop, hh - rTop, rTop, 0, Math.PI / 2, false);
  shape.lineTo(-hw + rTop, hh);
  shape.absarc(-hw + rTop, hh - rTop, rTop, Math.PI / 2, Math.PI, false);
  shape.lineTo(-hw, -hh + rBottom);
  shape.absarc(-hw + rBottom, -hh + rBottom, rBottom, Math.PI, Math.PI * 1.5, false);
  return shape;
}

function createNormalizedFaceGeometry(
  w: number,
  h: number,
  topR: number,
  bottomR: number = topR,
): THREE.ShapeGeometry {
  const shape = createRoundedRectShape(w, h, topR, bottomR);
  const geo = new THREE.ShapeGeometry(shape, 36);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    uv.setXY(i, (x + w / 2) / w, (y + h / 2) / h);
  }
  uv.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

const MORPH_ARC_SEGS = 16;
const MORPH_PERIM_COUNT = 4 * (MORPH_ARC_SEGS + 1); // 68 perimeter vertices

interface EdgeProfileRing {
  inset: number;
  z: number;
  nxy: number;
  nz: number;
}

const EDGE_PROFILE_RINGS: readonly EdgeProfileRing[] = [
  { inset: BEVEL_SIZE, z: HALF_T, nxy: 0.0, nz: 1.0 },
  {
    inset: BEVEL_SIZE * 0.293,
    z: CORE_DEPTH / 2 + BEVEL_THICKNESS * 0.707,
    nxy: 0.707,
    nz: 0.707,
  },
  { inset: 0, z: CORE_DEPTH / 2, nxy: 1.0, nz: 0.0 },
  { inset: 0, z: -CORE_DEPTH / 2, nxy: 1.0, nz: 0.0 },
  {
    inset: BEVEL_SIZE * 0.293,
    z: -CORE_DEPTH / 2 - BEVEL_THICKNESS * 0.707,
    nxy: 0.707,
    nz: -0.707,
  },
  { inset: BEVEL_SIZE, z: -HALF_T, nxy: 0.0, nz: -1.0 },
];

/**
 * Creates fixed-topology parametric card face & beveled edge BufferGeometries whose
 * top/bottom corner radii can be morphed smoothly at 60 FPS in-place with ZERO allocations
 * and 100% undistorted UVs.
 */
function createMorphableCardGeometries(
  outerW: number,
  outerH: number,
  initialTopR: number,
  initialBottomR: number,
): {
  faceGeo: THREE.BufferGeometry;
  edgeGeo: THREE.BufferGeometry;
  updateRadii: (topR: number, bottomR: number) => void;
} {
  const N = MORPH_PERIM_COUNT;
  const innerW = outerW - BEVEL_SIZE * 2;
  const innerH = outerH - BEVEL_SIZE * 2;

  // Reusable scratch arrays for perimeter points & outward unit normals
  const px = new Float32Array(N);
  const py = new Float32Array(N);
  const nx = new Float32Array(N);
  const ny = new Float32Array(N);

  // 1. Radial fan face geometry (1 center + N perimeter vertices)
  const faceGeo = new THREE.BufferGeometry();
  const facePos = new Float32Array((1 + N) * 3);
  const faceNorm = new Float32Array((1 + N) * 3);
  const faceUv = new Float32Array((1 + N) * 2);
  const faceIdx = new Uint16Array(N * 3);

  facePos[0] = 0;
  facePos[1] = 0;
  facePos[2] = 0;
  faceUv[0] = 0.5;
  faceUv[1] = 0.5;
  for (let i = 0; i <= N; i++) {
    faceNorm[i * 3] = 0;
    faceNorm[i * 3 + 1] = 0;
    faceNorm[i * 3 + 2] = 1;
  }
  for (let i = 0; i < N; i++) {
    const next = (i + 1) % N;
    faceIdx[i * 3] = 0;
    faceIdx[i * 3 + 1] = 1 + i;
    faceIdx[i * 3 + 2] = 1 + next;
  }
  const facePosAttr = new THREE.BufferAttribute(facePos, 3);
  const faceUvAttr = new THREE.BufferAttribute(faceUv, 2);
  faceGeo.setAttribute('position', facePosAttr);
  faceGeo.setAttribute('normal', new THREE.BufferAttribute(faceNorm, 3));
  faceGeo.setAttribute('uv', faceUvAttr);
  faceGeo.setIndex(new THREE.BufferAttribute(faceIdx, 1));

  // 2. Beveled perimeter edge geometry (6 rings x N perimeter vertices)
  const R = EDGE_PROFILE_RINGS.length;
  const edgeGeo = new THREE.BufferGeometry();
  const edgePos = new Float32Array(R * N * 3);
  const edgeNorm = new Float32Array(R * N * 3);
  const edgeIdx = new Uint16Array((R - 1) * N * 6);
  let ptr = 0;
  for (let r = 0; r < R - 1; r++) {
    const row0 = r * N;
    const row1 = (r + 1) * N;
    for (let i = 0; i < N; i++) {
      const next = (i + 1) % N;
      const v00 = row0 + i;
      const v01 = row0 + next;
      const v10 = row1 + i;
      const v11 = row1 + next;
      edgeIdx[ptr++] = v00;
      edgeIdx[ptr++] = v10;
      edgeIdx[ptr++] = v01;
      edgeIdx[ptr++] = v01;
      edgeIdx[ptr++] = v10;
      edgeIdx[ptr++] = v11;
    }
  }
  const edgePosAttr = new THREE.BufferAttribute(edgePos, 3);
  const edgeNormAttr = new THREE.BufferAttribute(edgeNorm, 3);
  edgeGeo.setAttribute('position', edgePosAttr);
  edgeGeo.setAttribute('normal', edgeNormAttr);
  edgeGeo.setIndex(new THREE.BufferAttribute(edgeIdx, 1));

  let lastTopR = -1;
  let lastBottomR = -1;

  const updateRadii = (topR: number, bottomR: number) => {
    const hw = outerW / 2;
    const hh = outerH / 2;
    const rT = Math.max(BEVEL_SIZE + 0.02, Math.min(topR, hw - 0.02, hh - 0.02));
    const rB = Math.max(BEVEL_SIZE + 0.02, Math.min(bottomR, hw - 0.02, hh - 0.02));
    if (Math.abs(rT - lastTopR) < 0.0004 && Math.abs(rB - lastBottomR) < 0.0004) {
      return;
    }
    lastTopR = rT;
    lastBottomR = rB;

    const corners = [
      { cx: hw - rB, cy: -hh + rB, r: rB, a0: -Math.PI / 2, a1: 0 },
      { cx: hw - rT, cy: hh - rT, r: rT, a0: 0, a1: Math.PI / 2 },
      { cx: -hw + rT, cy: hh - rT, r: rT, a0: Math.PI / 2, a1: Math.PI },
      { cx: -hw + rB, cy: -hh + rB, r: rB, a0: Math.PI, a1: Math.PI * 1.5 },
    ];

    let idx = 0;
    for (let c = 0; c < 4; c++) {
      const corner = corners[c];
      for (let s = 0; s <= MORPH_ARC_SEGS; s++) {
        const a = corner.a0 + ((corner.a1 - corner.a0) * s) / MORPH_ARC_SEGS;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        px[idx] = corner.cx + corner.r * ca;
        py[idx] = corner.cy + corner.r * sa;
        nx[idx] = ca;
        ny[idx] = sa;
        idx++;
      }
    }

    // Update face perimeter vertices & undistorted planar UVs
    for (let i = 0; i < N; i++) {
      const fx = px[i] - nx[i] * BEVEL_SIZE;
      const fy = py[i] - ny[i] * BEVEL_SIZE;
      const vOff = (1 + i) * 3;
      facePos[vOff] = fx;
      facePos[vOff + 1] = fy;
      facePos[vOff + 2] = 0;
      const uvOff = (1 + i) * 2;
      faceUv[uvOff] = (fx + innerW / 2) / innerW;
      faceUv[uvOff + 1] = (fy + innerH / 2) / innerH;
    }
    facePosAttr.needsUpdate = true;
    faceUvAttr.needsUpdate = true;

    // Update beveled edge rings & outward normals
    for (let r = 0; r < R; r++) {
      const ring = EDGE_PROFILE_RINGS[r];
      const rowOff = r * N;
      for (let i = 0; i < N; i++) {
        const vOff = (rowOff + i) * 3;
        edgePos[vOff] = px[i] - nx[i] * ring.inset;
        edgePos[vOff + 1] = py[i] - ny[i] * ring.inset;
        edgePos[vOff + 2] = ring.z;
        edgeNorm[vOff] = nx[i] * ring.nxy;
        edgeNorm[vOff + 1] = ny[i] * ring.nxy;
        edgeNorm[vOff + 2] = ring.nz;
      }
    }
    edgePosAttr.needsUpdate = true;
    edgeNormAttr.needsUpdate = true;
  };

  updateRadii(initialTopR, initialBottomR);
  faceGeo.computeBoundingSphere();
  edgeGeo.computeBoundingSphere();
  return { faceGeo, edgeGeo, updateRadii };
}

function extractDigits(v: string): string {
  return v.replace(/\D/g, '');
}

function computeFrontLayout(
  spec: CardSurfaceSpec,
  numQuadW: number,
  expQuadW: number,
  cardInnerH = CARD_INNER_H,
  digitScale = 1.0,
  safePart1Layout = false,
) {
  let scale = spec.frontNumStepScale;
  let startXNorm = spec.frontNumStartXNorm;
  let numYNorm = spec.frontNumYNorm;
  let validThruYNorm = spec.frontValidThruYNorm;
  let expYNorm = spec.frontExpYNorm;

  if (safePart1Layout) {
    // Move 16-digit row to y=58% and VALID THRU + MM/YY cleanly inward/upward to x=10%, y=77%
    // with +5% front digit size & +6% MM/YY size while staying clear of iPhone 17's 49px corner.
    numYNorm = 0.58;
    validThruYNorm = 0.692;
    expYNorm = 0.77;

    if (spec.frontNumStepScale <= 0.79) {
      // AVO: cleanly inside darkened brushed gunmetal left half (x < 60%)
      startXNorm = 0.064;
      scale = 0.675;
    } else if (spec.frontNumStepScale <= 0.83) {
      // HUMO: clear of golden swooping right wings
      startXNorm = 0.076;
      scale = 0.76;
    } else if (spec.frontNumStepScale <= 0.9) {
      // UZCARD: clear of right emblem
      startXNorm = 0.09;
      scale = 0.86;
    } else {
      startXNorm = 0.092;
      scale = 1.0;
    }

    const startX = (startXNorm - 0.5) * CARD_INNER_W;
    const stepX = 0.15 * scale;
    const groupGap = 0.124 * scale;
    const expStepX = 0.112;
    const numY = (0.5 - numYNorm) * cardInnerH;
    const validThruY = (0.5 - validThruYNorm) * cardInnerH;
    const expY = (0.5 - expYNorm) * cardInnerH;
    const leftInkX = startX - numQuadW * scale * 0.205;
    const lastSlotX = startX + 15 * stepX + 3 * groupGap;
    const rightInkX = lastSlotX + numQuadW * scale * 0.205;
    // Guarantee VALID THRU & MM/YY ALWAYS start at x >= 10% for safe bottom-left corner clearance
    const expLeftInkX = Math.max(leftInkX, (0.1 - 0.5) * CARD_INNER_W - expQuadW * 0.08);
    const expStartX = expLeftInkX + expQuadW * 0.205;
    const expRightInkX = expStartX + 4 * expStepX + expQuadW * 0.205;

    return {
      scale,
      startX,
      stepX,
      groupGap,
      expStepX,
      numY,
      validThruY,
      expY,
      leftInkX,
      rightInkX,
      expLeftInkX,
      expStartX,
      expRightInkX,
    };
  }

  if (digitScale > 1.01) {
    if (spec.frontNumStepScale <= 0.79) {
      startXNorm = 0.064;
      scale = 0.76;
    } else if (spec.frontNumStepScale <= 0.83) {
      startXNorm = 0.064;
      scale = 0.8;
    } else if (spec.frontNumStepScale <= 0.9) {
      startXNorm = 0.076;
      scale = 0.86;
    } else {
      startXNorm = 0.08;
    }
  }

  const stepMult = 1 + (digitScale - 1) * 0.72;
  const gapMult = 1 + (digitScale - 1) * 0.5;
  const expStepX = EXP_STEP_X * (1 + (digitScale - 1) * 0.9);

  const startX = (startXNorm - 0.5) * CARD_INNER_W;
  const stepX = BASE_NUM_STEP_X * stepMult * scale;
  const groupGap = BASE_NUM_GROUP_GAP * gapMult * scale;
  const numY = (0.5 - numYNorm) * cardInnerH;
  const validThruY = (0.5 - validThruYNorm) * cardInnerH;
  const expY = (0.5 - expYNorm) * cardInnerH;
  const leftInkX = startX - numQuadW * scale * 0.205;
  const lastSlotX = startX + 15 * stepX + 3 * groupGap;
  const rightInkX = lastSlotX + numQuadW * scale * 0.205;
  const expLeftInkX = leftInkX;
  const expStartX = expLeftInkX + expQuadW * 0.205;
  const expRightInkX = expStartX + 4 * expStepX + expQuadW * 0.205;
  return {
    scale,
    startX,
    stepX,
    groupGap,
    expStepX,
    numY,
    validThruY,
    expY,
    leftInkX,
    rightInkX,
    expLeftInkX,
    expStartX,
    expRightInkX,
  };
}

interface SlotUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uAtlas: THREE.IUniform<THREE.Texture>;
  uCols: THREE.IUniform<number>;
  uRows: THREE.IUniform<number>;
  uCellIndex: THREE.IUniform<number>;
  uProgress: THREE.IUniform<number>;
  uIsPlaceholder: THREE.IUniform<number>;
  uOpacity: THREE.IUniform<number>;
  uEnableEdgeSheen: THREE.IUniform<number>;
  uTiltSheen: THREE.IUniform<number>;
}

interface GlyphSlotInstance {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  material: THREE.ShaderMaterial;
  uniforms: SlotUniforms;
  placeholderCell: number;
  currentDigit: string;
  phase: 'idle' | 'entering' | 'exiting';
  startTime: number;
  x: number;
  y: number;
}

function createSlotQuad(
  geo: THREE.PlaneGeometry,
  atlasTex: THREE.Texture,
  cols: number,
  rows: number,
  placeholderCell: number,
  enableEdgeSheen: boolean,
  x: number,
  y: number,
  z: number,
): GlyphSlotInstance {
  const uniforms: SlotUniforms = {
    uAtlas: { value: atlasTex },
    uCols: { value: cols },
    uRows: { value: rows },
    uCellIndex: { value: placeholderCell },
    uProgress: { value: 1.0 },
    uIsPlaceholder: { value: 1.0 },
    uOpacity: { value: 1.0 },
    uEnableEdgeSheen: { value: enableEdgeSheen ? 1.0 : 0.0 },
    uTiltSheen: { value: 0.0 },
  };
  const material = new THREE.ShaderMaterial({
    vertexShader: SLOT_VERTEX_SHADER,
    fragmentShader: SLOT_FRAGMENT_SHADER,
    uniforms,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.set(x, y, z);
  mesh.renderOrder = 2;
  return {
    mesh,
    material,
    uniforms,
    placeholderCell,
    currentDigit: '',
    phase: 'idle',
    startTime: 0,
    x,
    y,
  };
}

export interface CardSharedPool {
  edgeGeo: THREE.BufferGeometry;
  faceGeo: THREE.BufferGeometry;
  fixedEdgeGeo: THREE.BufferGeometry;
  fixedFaceGeo: THREE.BufferGeometry;
  numQuadGeo: THREE.PlaneGeometry;
  expQuadGeo: THREE.PlaneGeometry;
  cvvQuadGeo: THREE.PlaneGeometry;
  validThruGeo: THREE.PlaneGeometry;
  frostedStripGeo: THREE.PlaneGeometry;
  underlineGeo: THREE.PlaneGeometry;
  numQuadW: number;
  expQuadW: number;
  cardInnerH: number;
  digitScale: number;
  validThruWorldW: number;
  cvvStepX: number;
  liteStandardMode: boolean;
  cvvBoxCenterX: number;
  cvvBoxCenterY: number;
  blankGpuTex: CardGpuTextures;
  networkLogoTextures: Record<PaymentNetworkId, THREE.CanvasTexture>;
  backAtlasTex: THREE.CanvasTexture;
  updateCornerRadii: (topR: number, bottomR: number) => void;
  getOrCreateBankTextures: (id: ProgressiveBankId) => CardGpuTextures;
  getFrontAtlasForTheme: (theme: CardSurfaceSpec['digitTheme']) => THREE.CanvasTexture;
  getValidThruForTheme: (theme: CardSurfaceSpec['digitTheme']) => THREE.CanvasTexture;
  getLegibilityStripTex: (mode: CardSurfaceSpec['frontLegibilityStrip']) => THREE.CanvasTexture;
  getLegibilityExpPillTex: (mode: CardSurfaceSpec['frontLegibilityStrip']) => THREE.CanvasTexture;
  isDarkTheme: (theme: CardSurfaceSpec['digitTheme']) => boolean;
  prewarmBanks: () => void;
  dispose: () => void;
}

export interface CardCornerOptions {
  topCornerRadius?: number;
  bottomCornerRadius?: number;
  cardHeight?: number;
  digitScale?: number;
  liteStandardMode?: boolean;
}

/**
 * Allocates all 3D card geometries, PBR texture cache, pixel-locked Stage-1
 * network overlays, and static GPU glyph atlases ONCE per renderer so spawning a new
 * blank card or freezing a card into the wallet costs ZERO texture baking or GPU uploads.
 */
export function createCardSharedPool(
  renderer: THREE.WebGLRenderer,
  isSoftwareGl: boolean,
  cornerOptions?: CardCornerOptions,
): CardSharedPool {
  const liteStandardMode = Boolean(cornerOptions?.liteStandardMode);
  const maxAniso =
    isSoftwareGl || liteStandardMode ? 1 : Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const atlasAniso = isSoftwareGl ? 1 : renderer.capabilities.getMaxAnisotropy();
  const poolCardH = cornerOptions?.cardHeight ?? CARD_H;
  const cardInnerH = poolCardH - BEVEL_SIZE * 2;
  const digitScale = cornerOptions?.digitScale ?? 1.0;
  let disposed = false;

  const makeCardTex = (canvas: HTMLCanvasElement, isColor: boolean) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.anisotropy = maxAniso;
    const useMipmaps = !isSoftwareGl && !liteStandardMode;
    tex.generateMipmaps = useMipmaps;
    tex.minFilter = useMipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    renderer.initTexture(tex);
    return tex;
  };

  // Retina-sharp static mipmapped glyph atlas texture (baked ONCE on mount, zero per-keystroke cost)
  const makeStaticAtlasTex = (canvas: HTMLCanvasElement) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = atlasAniso;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    renderer.initTexture(tex);
    return tex;
  };

  const gpuTexCache = new Map<ProgressiveBankId, CardGpuTextures>();
  const getOrCreateBankTextures = (id: ProgressiveBankId): CardGpuTextures => {
    const existing = gpuTexCache.get(id);
    if (existing) return existing;
    const spec = getProgressiveCardSpec(id);
    const maps = liteStandardMode ? getOrBuildLiteBankStaticMaps(id) : spec.getStaticMaps();
    const created: CardGpuTextures = {
      frontColor: makeCardTex(maps.frontColor, true),
      frontMetal: makeCardTex(maps.frontMetalness, false),
      frontRough: makeCardTex(maps.frontRoughness, false),
      frontBump: makeCardTex(maps.frontBump, false),
      backColor: makeCardTex(maps.backColor, true),
      backRough: makeCardTex(maps.backRoughness, false),
      backBump: makeCardTex(maps.backBump, false),
    };
    gpuTexCache.set(id, created);
    return created;
  };

  const blankMaps = liteStandardMode
    ? getOrBuildLiteBlankStaticMaps()
    : getOrBuildBlankCardStaticMaps();
  const blankGpuTex: CardGpuTextures = {
    frontColor: makeCardTex(blankMaps.frontColor, true),
    frontMetal: makeCardTex(blankMaps.frontMetalness, false),
    frontRough: makeCardTex(blankMaps.frontRoughness, false),
    frontBump: makeCardTex(blankMaps.frontBump, false),
    backColor: makeCardTex(blankMaps.backColor, true),
    backRough: makeCardTex(blankMaps.backRoughness, false),
    backBump: makeCardTex(blankMaps.backBump, false),
  };

  // Canonical 1024x646 Stage-1 network overlays match 1:1 on both 1024x646 and 2048x1292 ISO cards
  const netCanvases = getOrBuildNetworkLogoCanvases();
  const makeNetTex = (canvas: HTMLCanvasElement) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    renderer.initTexture(tex);
    return tex;
  };
  const networkLogoTextures: Record<PaymentNetworkId, THREE.CanvasTexture> = {
    visa: makeNetTex(netCanvases.visa),
    mastercard: makeNetTex(netCanvases.mastercard),
    uzcard: makeNetTex(netCanvases.uzcard),
    humo: makeNetTex(netCanvases.humo),
  };

  const atlases = buildStaticGlyphAtlases();
  const frontNeutralCanvas = document.createElement('canvas');
  frontNeutralCanvas.width = ATLAS_WIDTH;
  frontNeutralCanvas.height = ATLAS_HEIGHT;
  bakeNeutralSilverFrontAtlas(frontNeutralCanvas);

  const frontDarkCanvas = document.createElement('canvas');
  frontDarkCanvas.width = ATLAS_WIDTH;
  frontDarkCanvas.height = ATLAS_HEIGHT;
  bakeDarkPetrolFrontAtlas(frontDarkCanvas);

  const validThruDarkCanvas = document.createElement('canvas');
  validThruDarkCanvas.width = VALID_THRU_WIDTH;
  validThruDarkCanvas.height = VALID_THRU_HEIGHT;
  bakeDarkValidThruLabel(validThruDarkCanvas);

  const frontCharcoalCanvas = document.createElement('canvas');
  frontCharcoalCanvas.width = ATLAS_WIDTH;
  frontCharcoalCanvas.height = ATLAS_HEIGHT;
  bakeDarkCharcoalFrontAtlas(frontCharcoalCanvas);

  const validThruCharcoalCanvas = document.createElement('canvas');
  validThruCharcoalCanvas.width = VALID_THRU_WIDTH;
  validThruCharcoalCanvas.height = VALID_THRU_HEIGHT;
  bakeDarkCharcoalValidThruLabel(validThruCharcoalCanvas);

  const frostedStripCanvas = document.createElement('canvas');
  frostedStripCanvas.width = 1024;
  frostedStripCanvas.height = 112;
  bakeFrostedLegibilityStrip(frostedStripCanvas);

  const frostedExpPillCanvas = document.createElement('canvas');
  frostedExpPillCanvas.width = 384;
  frostedExpPillCanvas.height = 168;
  bakeFrostedExpiryPill(frostedExpPillCanvas);

  const darkGlassStripCanvas = document.createElement('canvas');
  darkGlassStripCanvas.width = 512;
  darkGlassStripCanvas.height = 128;
  bakeDarkGlassLegibilityStrip(darkGlassStripCanvas);

  const frontAtlasPurpleTex = makeStaticAtlasTex(atlases.frontAtlas);
  const frontAtlasNeutralTex = makeStaticAtlasTex(frontNeutralCanvas);
  const frontAtlasDarkTex = makeStaticAtlasTex(frontDarkCanvas);
  const frontAtlasCharcoalTex = makeStaticAtlasTex(frontCharcoalCanvas);
  const backAtlasTex = makeStaticAtlasTex(atlases.backAtlas);
  const validThruTex = makeStaticAtlasTex(atlases.validThruLabel);
  const validThruDarkTex = makeStaticAtlasTex(validThruDarkCanvas);
  const validThruCharcoalTex = makeStaticAtlasTex(validThruCharcoalCanvas);
  const frostedStripTex = makeStaticAtlasTex(frostedStripCanvas);
  const frostedExpPillTex = makeStaticAtlasTex(frostedExpPillCanvas);
  const darkGlassStripTex = makeStaticAtlasTex(darkGlassStripCanvas);

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      if (disposed) return;
      bakeFrontGlyphAtlas(atlases.frontAtlas);
      bakeNeutralSilverFrontAtlas(frontNeutralCanvas);
      bakeDarkPetrolFrontAtlas(frontDarkCanvas);
      bakeDarkCharcoalFrontAtlas(frontCharcoalCanvas);
      bakeBackGlyphAtlas(atlases.backAtlas);
      bakeValidThruLabel(atlases.validThruLabel);
      bakeDarkValidThruLabel(validThruDarkCanvas);
      bakeDarkCharcoalValidThruLabel(validThruCharcoalCanvas);
      frontAtlasPurpleTex.needsUpdate = true;
      frontAtlasNeutralTex.needsUpdate = true;
      frontAtlasDarkTex.needsUpdate = true;
      frontAtlasCharcoalTex.needsUpdate = true;
      backAtlasTex.needsUpdate = true;
      validThruTex.needsUpdate = true;
      validThruDarkTex.needsUpdate = true;
      validThruCharcoalTex.needsUpdate = true;
    });
  }

  // Shared Geometries (allocated ONCE for every card in the scene!)
  const initialTopR = cornerOptions?.topCornerRadius ?? CARD_R;
  const initialBottomR = cornerOptions?.bottomCornerRadius ?? CARD_R;

  let edgeGeo: THREE.BufferGeometry;
  let faceGeo: THREE.BufferGeometry;
  let fixedEdgeGeo: THREE.BufferGeometry;
  let fixedFaceGeo: THREE.BufferGeometry;
  let updateCornerRadii: (topR: number, bottomR: number) => void;

  if (liteStandardMode) {
    const morphable = createMorphableCardGeometries(
      CARD_W,
      poolCardH,
      initialTopR,
      initialBottomR,
    );
    faceGeo = morphable.faceGeo;
    edgeGeo = morphable.edgeGeo;
    updateCornerRadii = morphable.updateRadii;

    // Dedicated immutable 0.155 ISO bank-card geometry for cards flying into / seated inside LeatherWallet3D
    const fixedBank = createMorphableCardGeometries(CARD_W, poolCardH, CARD_R, CARD_R);
    fixedFaceGeo = fixedBank.faceGeo;
    fixedEdgeGeo = fixedBank.edgeGeo;
  } else {
    const innerTopR = Math.max(0.04, initialTopR - BEVEL_SIZE);
    const innerBottomR = Math.max(0.04, initialBottomR - BEVEL_SIZE);
    const edgeShape = createRoundedRectShape(CARD_INNER_W, cardInnerH, innerTopR, innerBottomR);
    const extrude = new THREE.ExtrudeGeometry(edgeShape, {
      depth: CORE_DEPTH,
      bevelEnabled: true,
      bevelThickness: BEVEL_THICKNESS,
      bevelSize: BEVEL_SIZE,
      bevelSegments: 5,
      curveSegments: 36,
    });
    extrude.translate(0, 0, -CORE_DEPTH / 2);
    edgeGeo = extrude;
    faceGeo = createNormalizedFaceGeometry(CARD_INNER_W, cardInnerH, innerTopR, innerBottomR);
    fixedEdgeGeo = edgeGeo;
    fixedFaceGeo = faceGeo;
    updateCornerRadii = () => {};
  }

  const frontCellAspect =
    (ATLAS_WIDTH / FRONT_ATLAS_COLS) / (ATLAS_HEIGHT / FRONT_ATLAS_ROWS);
  const backCellAspect =
    (ATLAS_WIDTH / BACK_ATLAS_COLS) / (ATLAS_HEIGHT / BACK_ATLAS_ROWS);

  // Calibrated for 184px (front) / 188px (back) bold glyphs inside 292.57x256 px 2x7 atlas cells:
  // Part 1 gets +5% front 16-digit clarity, +6% MM/YY clarity, and crisp large back CVV
  const numQuadH = liteStandardMode ? 0.298 : 0.228 * digitScale;
  const numQuadW = numQuadH * frontCellAspect;
  const expQuadH = liteStandardMode ? 0.202 : 0.147 * digitScale;
  const expQuadW = expQuadH * frontCellAspect;

  const cvvScale = 1 + (digitScale - 1) * 0.85;
  const cvvQuadH = liteStandardMode ? 0.222 : 0.15 * cvvScale;
  const cvvQuadW = cvvQuadH * backCellAspect;
  const validThruWorldW = liteStandardMode
    ? 0.59
    : VALID_THRU_WORLD_W * (digitScale > 1 ? digitScale * 1.08 : 1);
  const validThruWorldH = validThruWorldW * (VALID_THRU_HEIGHT / VALID_THRU_WIDTH);
  const cvvStepX = liteStandardMode ? 0.114 : 0.098 * (1 + (digitScale - 1) * 0.72);

  const numQuadGeo = new THREE.PlaneGeometry(numQuadW, numQuadH);
  const expQuadGeo = new THREE.PlaneGeometry(expQuadW, expQuadH);
  const cvvQuadGeo = new THREE.PlaneGeometry(cvvQuadW, cvvQuadH);
  const validThruGeo = new THREE.PlaneGeometry(validThruWorldW, validThruWorldH);
  const frostedStripGeo = new THREE.PlaneGeometry(1, 1);
  const underlineGeo = new THREE.PlaneGeometry(1, 1);

  const cvvBoxCenterX = ((BACK_CVV_X_MIN + BACK_CVV_X_MAX) / 2 - 0.5) * CARD_INNER_W;
  const cvvBoxCenterY = (0.5 - (BACK_CVV_Y_MIN + BACK_CVV_Y_MAX) / 2) * cardInnerH;

  const prewarmTimers: number[] = [];
  const prewarmBanks = () => {
    if (isSoftwareGl) return;
    const order: ProgressiveBankId[] = ['uzum', 'avo', 'monix', 'tez', 'tbc', 'humo', 'uzcard'];
    const initialDelay = liteStandardMode ? 30 : 240;
    const stepDelay = liteStandardMode ? 35 : 140;
    order.forEach((id, idx) => {
      const tId = window.setTimeout(() => {
        if (!disposed) {
          getOrCreateBankTextures(id);
        }
      }, initialDelay + idx * stepDelay);
      prewarmTimers.push(tId);
    });
  };

  const getFrontAtlasForTheme = (theme: CardSurfaceSpec['digitTheme']) => {
    if (theme === 'light-purple') return frontAtlasPurpleTex;
    if (theme === 'dark-petrol') return frontAtlasDarkTex;
    if (theme === 'dark-charcoal') return frontAtlasCharcoalTex;
    return frontAtlasNeutralTex;
  };

  const getValidThruForTheme = (theme: CardSurfaceSpec['digitTheme']) => {
    if (theme === 'dark-petrol') return validThruDarkTex;
    if (theme === 'dark-charcoal') return validThruCharcoalTex;
    return validThruTex;
  };

  const getLegibilityStripTex = (mode: CardSurfaceSpec['frontLegibilityStrip']) =>
    mode === 'dark-glass' ? darkGlassStripTex : frostedStripTex;

  const getLegibilityExpPillTex = (mode: CardSurfaceSpec['frontLegibilityStrip']) =>
    mode === 'dark-glass' ? darkGlassStripTex : frostedExpPillTex;

  const isDarkTheme = (theme: CardSurfaceSpec['digitTheme']) =>
    theme === 'dark-petrol' || theme === 'dark-charcoal';

  const dispose = () => {
    disposed = true;
    prewarmTimers.forEach((id) => window.clearTimeout(id));
    edgeGeo.dispose();
    faceGeo.dispose();
    if (fixedEdgeGeo !== edgeGeo) fixedEdgeGeo.dispose();
    if (fixedFaceGeo !== faceGeo) fixedFaceGeo.dispose();
    numQuadGeo.dispose();
    expQuadGeo.dispose();
    cvvQuadGeo.dispose();
    validThruGeo.dispose();
    frostedStripGeo.dispose();
    underlineGeo.dispose();

    gpuTexCache.forEach((t) => {
      t.frontColor.dispose();
      t.frontMetal.dispose();
      t.frontRough.dispose();
      t.frontBump.dispose();
      t.backColor.dispose();
      t.backRough.dispose();
      t.backBump.dispose();
    });
    gpuTexCache.clear();

    blankGpuTex.frontColor.dispose();
    blankGpuTex.frontMetal.dispose();
    blankGpuTex.frontRough.dispose();
    blankGpuTex.frontBump.dispose();
    blankGpuTex.backColor.dispose();
    blankGpuTex.backRough.dispose();
    blankGpuTex.backBump.dispose();

    networkLogoTextures.visa.dispose();
    networkLogoTextures.mastercard.dispose();
    networkLogoTextures.uzcard.dispose();
    networkLogoTextures.humo.dispose();

    frontAtlasPurpleTex.dispose();
    frontAtlasNeutralTex.dispose();
    frontAtlasDarkTex.dispose();
    frontAtlasCharcoalTex.dispose();
    backAtlasTex.dispose();
    validThruTex.dispose();
    validThruDarkTex.dispose();
    validThruCharcoalTex.dispose();
    frostedStripTex.dispose();
    frostedExpPillTex.dispose();
    darkGlassStripTex.dispose();
  };

  return {
    edgeGeo,
    faceGeo,
    fixedEdgeGeo,
    fixedFaceGeo,
    numQuadGeo,
    expQuadGeo,
    cvvQuadGeo,
    validThruGeo,
    frostedStripGeo,
    underlineGeo,
    numQuadW,
    expQuadW,
    cardInnerH,
    digitScale,
    validThruWorldW,
    cvvStepX,
    liteStandardMode,
    cvvBoxCenterX,
    cvvBoxCenterY,
    blankGpuTex,
    networkLogoTextures,
    backAtlasTex,
    updateCornerRadii,
    getOrCreateBankTextures,
    getFrontAtlasForTheme,
    getValidThruForTheme,
    getLegibilityStripTex,
    getLegibilityExpPillTex,
    isDarkTheme,
    prewarmBanks,
    dispose,
  };
}

export interface KeystrokeImpulse {
  recoilZVel: number;
  recoilRotXVel: number;
  recoilRotYVel: number;
  digitNormX?: number | null;
  stage1Triggered?: boolean;
  stage2Triggered?: boolean;
  stage2GlowHex?: number;
}

export interface CardRevealState {
  bankWaveProgress: number;
  bankWaveActive: boolean;
  bankWaveGlowHex: number;
  networkRevealProgress: number;
  networkRevealActive: boolean;
}

export interface ProgressiveCardRig {
  group: THREE.Group;
  syncValues: (
    cardNumber: string,
    expiry: string,
    cvv: string,
    activeField: ActiveUzumField,
    showDigits?: boolean,
  ) => KeystrokeImpulse;
  resetToBlankStage0: () => void;
  getRevealState: () => CardRevealState;
  update: (now: number, dt: number, tiltSheen: number) => void;
  dispose: () => void;
}

/**
 * Interactive active foreground 3D card rig supporting Stage 0 (Пустая карта) -> Stage 1
 * (pixel-locked payment network overlay) -> Stage 2 (550ms GPU diagonal bank wave) + zero-lag GPU digits.
 */
export function createProgressiveCardRig(pool: CardSharedPool): ProgressiveCardRig {
  const group = new THREE.Group();
  const isLite = pool.liteStandardMode;

  const edgeMat: THREE.MeshStandardMaterial = isLite
    ? new THREE.MeshStandardMaterial({
        color: new THREE.Color(BLANK_CARD_SPEC.edgeColor),
        emissive: new THREE.Color(BLANK_CARD_SPEC.edgeEmissive),
        emissiveIntensity: BLANK_CARD_SPEC.edgeEmissiveIntensity,
        roughness: BLANK_CARD_SPEC.edgeRoughness,
        metalness: BLANK_CARD_SPEC.edgeMetalness,
        envMapIntensity: BLANK_CARD_SPEC.edgeEnvMapIntensity,
      })
    : new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(BLANK_CARD_SPEC.edgeColor),
        emissive: new THREE.Color(BLANK_CARD_SPEC.edgeEmissive),
        emissiveIntensity: BLANK_CARD_SPEC.edgeEmissiveIntensity,
        roughness: BLANK_CARD_SPEC.edgeRoughness,
        metalness: BLANK_CARD_SPEC.edgeMetalness,
        clearcoat: BLANK_CARD_SPEC.edgeClearcoat,
        clearcoatRoughness: BLANK_CARD_SPEC.edgeClearcoatRoughness,
        envMapIntensity: BLANK_CARD_SPEC.edgeEnvMapIntensity,
      });
  const edgeMesh = new THREE.Mesh(pool.edgeGeo, edgeMat);
  group.add(edgeMesh);

  const frontMat: THREE.MeshStandardMaterial = isLite
    ? new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: pool.blankGpuTex.frontColor,
        metalnessMap: pool.blankGpuTex.frontMetal,
        metalness: 1.0,
        roughnessMap: pool.blankGpuTex.frontRough,
        roughness: 1.0,
        bumpMap: pool.blankGpuTex.frontBump,
        bumpScale: BLANK_CARD_SPEC.frontBumpScale,
        envMapIntensity: BLANK_CARD_SPEC.frontEnvMapIntensity,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      })
    : new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: pool.blankGpuTex.frontColor,
        metalnessMap: pool.blankGpuTex.frontMetal,
        metalness: 1.0,
        roughnessMap: pool.blankGpuTex.frontRough,
        roughness: 1.0,
        bumpMap: pool.blankGpuTex.frontBump,
        bumpScale: BLANK_CARD_SPEC.frontBumpScale,
        clearcoat: BLANK_CARD_SPEC.frontClearcoat,
        clearcoatRoughness: BLANK_CARD_SPEC.frontClearcoatRoughness,
        envMapIntensity: BLANK_CARD_SPEC.frontEnvMapIntensity,
        specularIntensity: BLANK_CARD_SPEC.frontSpecularIntensity,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
  const frontMesh = new THREE.Mesh(pool.faceGeo, frontMat);
  frontMesh.position.z = HALF_T + 0.0015;
  group.add(frontMesh);

  const backMat: THREE.MeshStandardMaterial = isLite
    ? new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: pool.blankGpuTex.backColor,
        roughnessMap: pool.blankGpuTex.backRough,
        roughness: 1.0,
        bumpMap: pool.blankGpuTex.backBump,
        bumpScale: 0.014,
        metalness: 0.05,
        envMapIntensity: BLANK_CARD_SPEC.backEnvMapIntensity,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      })
    : new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: pool.blankGpuTex.backColor,
        roughnessMap: pool.blankGpuTex.backRough,
        roughness: 1.0,
        bumpMap: pool.blankGpuTex.backBump,
        bumpScale: 0.014,
        metalness: 0.05,
        clearcoat: BLANK_CARD_SPEC.backClearcoat,
        clearcoatRoughness: BLANK_CARD_SPEC.backClearcoatRoughness,
        envMapIntensity: BLANK_CARD_SPEC.backEnvMapIntensity,
        specularIntensity: BLANK_CARD_SPEC.backSpecularIntensity,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
  const backMesh = new THREE.Mesh(pool.faceGeo, backMat);
  backMesh.position.z = -HALF_T - 0.0015;
  backMesh.rotation.y = Math.PI;
  group.add(backMesh);

  // Stage-2 GPU Diagonal Wave Reveal Overlay Meshes
  const revealFrontUniforms: BankWaveUniforms = {
    uBankReveal: { value: 0.0 },
    uRevealEdgeColor: { value: new THREE.Color(0xd9c2ff) },
  };
  const revealFrontMat: THREE.MeshStandardMaterial = isLite
    ? new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: pool.blankGpuTex.frontColor,
        metalnessMap: pool.blankGpuTex.frontMetal,
        metalness: 1.0,
        roughnessMap: pool.blankGpuTex.frontRough,
        roughness: 1.0,
        bumpMap: pool.blankGpuTex.frontBump,
        bumpScale: 0.018,
        envMapIntensity: 0.65,
        transparent: true,
        depthTest: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
    : new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: pool.blankGpuTex.frontColor,
        metalnessMap: pool.blankGpuTex.frontMetal,
        metalness: 1.0,
        roughnessMap: pool.blankGpuTex.frontRough,
        roughness: 1.0,
        bumpMap: pool.blankGpuTex.frontBump,
        bumpScale: 0.018,
        clearcoat: 0.24,
        clearcoatRoughness: 0.26,
        envMapIntensity: 0.65,
        specularIntensity: 1.0,
        transparent: true,
        depthTest: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
  attachBankWaveRevealShader(
    revealFrontMat,
    revealFrontUniforms,
    isLite ? 'tiyin-onb-wave-front-std-v1' : 'tiyin-onb-wave-front-v1',
  );
  const revealFrontMesh = new THREE.Mesh(pool.faceGeo, revealFrontMat);
  revealFrontMesh.position.z = HALF_T + 0.0021;
  revealFrontMesh.renderOrder = 1;
  revealFrontMesh.visible = false;
  group.add(revealFrontMesh);

  const revealBackUniforms: BankWaveUniforms = {
    uBankReveal: { value: 0.0 },
    uRevealEdgeColor: { value: new THREE.Color(0xd9c2ff) },
  };
  const revealBackMat: THREE.MeshStandardMaterial = isLite
    ? new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: pool.blankGpuTex.backColor,
        roughnessMap: pool.blankGpuTex.backRough,
        roughness: 1.0,
        bumpMap: pool.blankGpuTex.backBump,
        bumpScale: 0.014,
        metalness: 0.05,
        envMapIntensity: 0.55,
        transparent: true,
        depthTest: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
    : new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: pool.blankGpuTex.backColor,
        roughnessMap: pool.blankGpuTex.backRough,
        roughness: 1.0,
        bumpMap: pool.blankGpuTex.backBump,
        bumpScale: 0.014,
        metalness: 0.05,
        clearcoat: 0.14,
        clearcoatRoughness: 0.34,
        envMapIntensity: 0.55,
        specularIntensity: 1.0,
        transparent: true,
        depthTest: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
  attachBankWaveRevealShader(
    revealBackMat,
    revealBackUniforms,
    isLite ? 'tiyin-onb-wave-back-std-v1' : 'tiyin-onb-wave-back-v1',
  );
  const revealBackMesh = new THREE.Mesh(pool.faceGeo, revealBackMat);
  revealBackMesh.position.z = -HALF_T - 0.0021;
  revealBackMesh.rotation.y = Math.PI;
  revealBackMesh.renderOrder = 1;
  revealBackMesh.visible = false;
  group.add(revealBackMesh);

  // Full-Face Stage-1 Payment Network Logo Overlay
  const networkOverlayUniforms = {
    uMap: { value: pool.networkLogoTextures.visa },
    uOpacity: { value: 0.0 },
    uBankReveal: revealFrontUniforms.uBankReveal,
  };
  const networkOverlayMat = new THREE.ShaderMaterial({
    vertexShader: SLOT_VERTEX_SHADER,
    fragmentShader: NETWORK_OVERLAY_FRAGMENT_SHADER,
    uniforms: networkOverlayUniforms,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const networkOverlayMesh = new THREE.Mesh(pool.faceGeo, networkOverlayMat);
  networkOverlayMesh.position.set(0, 0, 0.0012);
  networkOverlayMesh.renderOrder = 2;
  networkOverlayMesh.visible = false;
  frontMesh.add(networkOverlayMesh);

  // Front GPU Glyph Slots
  const frontSlotsGroup = new THREE.Group();
  frontMesh.add(frontSlotsGroup);

  const initLayout = computeFrontLayout(
    BLANK_CARD_SPEC,
    pool.numQuadW,
    pool.expQuadW,
    pool.cardInnerH,
    pool.digitScale,
    isLite,
  );
  const initFrontAtlas = pool.getFrontAtlasForTheme(BLANK_CARD_SPEC.digitTheme);
  const initSheen = !pool.isDarkTheme(BLANK_CARD_SPEC.digitTheme);

  const numberSlots: GlyphSlotInstance[] = [];
  for (let i = 0; i < 16; i++) {
    const groupIdx = Math.floor(i / 4);
    const x = initLayout.startX + i * initLayout.stepX + groupIdx * initLayout.groupGap;
    const slot = createSlotQuad(
      pool.numQuadGeo,
      initFrontAtlas,
      FRONT_ATLAS_COLS,
      FRONT_ATLAS_ROWS,
      FRONT_CELL_DOT,
      initSheen,
      x,
      initLayout.numY,
      SLOT_Z,
    );
    slot.mesh.scale.set(initLayout.scale, initLayout.scale, 1);
    numberSlots.push(slot);
    frontSlotsGroup.add(slot.mesh);
  }

  const validThruMat = new THREE.MeshBasicMaterial({
    map: pool.getValidThruForTheme(BLANK_CARD_SPEC.digitTheme),
    transparent: true,
    opacity: 0.8,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const validThruMesh = new THREE.Mesh(pool.validThruGeo, validThruMat);
  validThruMesh.position.set(
    initLayout.expLeftInkX + pool.validThruWorldW / 2,
    initLayout.validThruY,
    SLOT_Z,
  );
  validThruMesh.renderOrder = 2;
  frontSlotsGroup.add(validThruMesh);

  const expiryDigitSlots: GlyphSlotInstance[] = [];
  for (let d = 0; d < 4; d++) {
    const colPos = EXP_DIGIT_INDICES[d];
    const x = initLayout.expStartX + colPos * initLayout.expStepX;
    const slot = createSlotQuad(
      pool.expQuadGeo,
      initFrontAtlas,
      FRONT_ATLAS_COLS,
      FRONT_ATLAS_ROWS,
      d < 2 ? FRONT_CELL_M : FRONT_CELL_Y,
      initSheen,
      x,
      initLayout.expY,
      SLOT_Z,
    );
    expiryDigitSlots.push(slot);
    frontSlotsGroup.add(slot.mesh);
  }

  const expirySlashSlot = createSlotQuad(
    pool.expQuadGeo,
    initFrontAtlas,
    FRONT_ATLAS_COLS,
    FRONT_ATLAS_ROWS,
    FRONT_CELL_SLASH,
    initSheen,
    initLayout.expStartX + 2 * initLayout.expStepX,
    initLayout.expY,
    SLOT_Z,
  );
  frontSlotsGroup.add(expirySlashSlot.mesh);

  const frostedStripMat = new THREE.MeshBasicMaterial({
    map: pool.getLegibilityStripTex(BLANK_CARD_SPEC.frontLegibilityStrip),
    transparent: true,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const frostedNumStripMesh = new THREE.Mesh(pool.frostedStripGeo, frostedStripMat);
  frostedNumStripMesh.renderOrder = 1;
  frostedNumStripMesh.visible = false;
  frontSlotsGroup.add(frostedNumStripMesh);

  const frostedExpStripMat = new THREE.MeshBasicMaterial({
    map: pool.getLegibilityExpPillTex(BLANK_CARD_SPEC.frontLegibilityStrip),
    transparent: true,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const frostedExpStripMesh = new THREE.Mesh(pool.frostedStripGeo, frostedExpStripMat);
  frostedExpStripMesh.renderOrder = 1;
  frostedExpStripMesh.visible = false;
  frontSlotsGroup.add(frostedExpStripMesh);

  const frontUnderlineMat = new THREE.MeshBasicMaterial({
    color: BLANK_CARD_SPEC.underlineColor,
    transparent: true,
    opacity: 0,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const frontUnderlineMesh = new THREE.Mesh(pool.underlineGeo, frontUnderlineMat);
  frontUnderlineMesh.renderOrder = 3;
  frontUnderlineMesh.visible = false;
  frontSlotsGroup.add(frontUnderlineMesh);

  // Back CVV GPU Glyph Slots
  const backSlotsGroup = new THREE.Group();
  backMesh.add(backSlotsGroup);

  const cvvStepX = pool.cvvStepX;
  const cvvSlots: GlyphSlotInstance[] = [];
  for (let i = 0; i < 3; i++) {
    const x = pool.cvvBoxCenterX + (i - 1) * cvvStepX;
    const slot = createSlotQuad(
      pool.cvvQuadGeo,
      pool.backAtlasTex,
      BACK_ATLAS_COLS,
      BACK_ATLAS_ROWS,
      BACK_CELL_DOT,
      false,
      x,
      pool.cvvBoxCenterY,
      SLOT_Z,
    );
    cvvSlots.push(slot);
    backSlotsGroup.add(slot.mesh);
  }

  const backUnderlineMat = new THREE.MeshBasicMaterial({
    color: 0x18181b,
    transparent: true,
    opacity: 0,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const backUnderlineYOff = isLite ? 0.088 : 0.068 * pool.digitScale;
  const backUnderlineMesh = new THREE.Mesh(pool.underlineGeo, backUnderlineMat);
  backUnderlineMesh.position.set(
    cvvSlots[0].x,
    pool.cvvBoxCenterY - backUnderlineYOff,
    SLOT_Z + 0.0005,
  );
  backUnderlineMesh.scale.set(
    isLite ? 0.084 : 0.068 * pool.digitScale,
    isLite ? 0.009 : 0.008 * pool.digitScale,
    1,
  );
  backUnderlineMesh.renderOrder = 3;
  backUnderlineMesh.visible = false;
  backSlotsGroup.add(backUnderlineMesh);

  const allSlots: GlyphSlotInstance[] = [
    ...numberSlots,
    ...expiryDigitSlots,
    expirySlashSlot,
    ...cvvSlots,
  ];

  // Runtime progressive state
  let currentShowDigits = true;
  let currentActiveField: ActiveUzumField = null;
  let lastRawNumber = '';
  let lastRawExpiry = '';
  let activeDigitSpec: CardSurfaceSpec = BLANK_CARD_SPEC;

  let activeDigitScale = initLayout.scale;

  const frontUnderlineState = {
    initialized: false,
    visible: false,
    x: numberSlots[0].x,
    y: initLayout.numY - 0.092 * pool.digitScale * initLayout.scale,
    w: 0.088 * pool.digitScale * initLayout.scale,
    targetX: numberSlots[0].x,
    targetY: initLayout.numY - 0.092 * pool.digitScale * initLayout.scale,
    targetW: 0.088 * pool.digitScale * initLayout.scale,
  };
  const backUnderlineState = {
    initialized: false,
    visible: false,
    x: cvvSlots[0].x,
    targetX: cvvSlots[0].x,
  };

  const networkReveal = {
    activeNetwork: null as PaymentNetworkId | null,
    displayedNetwork: null as PaymentNetworkId | null,
    value: 0,
    startVal: 0,
    target: 0,
    startTime: 0,
    duration: 240,
  };

  const bankWaveReveal = {
    detectedBankId: null as ProgressiveBankId | null,
    renderedBankId: null as ProgressiveBankId | null,
    value: 0,
    startVal: 0,
    target: 0,
    startTime: 0,
    duration: 520,
  };

  const edgeColorFrom = new THREE.Color(BLANK_CARD_SPEC.edgeColor);
  const edgeColorTo = new THREE.Color(BLANK_CARD_SPEC.edgeColor);
  const edgeEmissiveFrom = new THREE.Color(BLANK_CARD_SPEC.edgeEmissive);
  const edgeEmissiveTo = new THREE.Color(BLANK_CARD_SPEC.edgeEmissive);

  function updateSlotVisibility() {
    let hasFrontContent = false;
    for (let i = 0; i < numberSlots.length; i++) {
      const s = numberSlots[i];
      const occupied = s.currentDigit !== '' || s.phase === 'exiting';
      s.mesh.visible = currentShowDigits || occupied;
      if (occupied) hasFrontContent = true;
    }

    let hasExpiryContent = false;
    for (let i = 0; i < expiryDigitSlots.length; i++) {
      const s = expiryDigitSlots[i];
      const occupied = s.currentDigit !== '' || s.phase === 'exiting';
      s.mesh.visible = currentShowDigits || occupied;
      if (occupied) hasExpiryContent = true;
    }

    frontSlotsGroup.visible = currentShowDigits || hasFrontContent || hasExpiryContent;
    const showExpiryBlock = currentShowDigits || hasExpiryContent;
    validThruMesh.visible = showExpiryBlock;
    expirySlashSlot.mesh.visible = showExpiryBlock;
    expirySlashSlot.uniforms.uIsPlaceholder.value = hasExpiryContent ? 0.0 : 1.0;

    const needsFrosted = activeDigitSpec.frontLegibilityStrip !== 'none';
    frostedNumStripMesh.visible = needsFrosted && (currentShowDigits || hasFrontContent);
    frostedExpStripMesh.visible = needsFrosted && showExpiryBlock;

    let hasBackContent = false;
    for (let i = 0; i < cvvSlots.length; i++) {
      const s = cvvSlots[i];
      const occupied = s.currentDigit !== '' || s.phase === 'exiting';
      s.mesh.visible = currentShowDigits || occupied;
      if (occupied) hasBackContent = true;
    }
    backSlotsGroup.visible = currentShowDigits || hasBackContent;
  }

  function applyFrontDigitThemeAndLayout(spec: CardSurfaceSpec) {
    activeDigitSpec = spec;
    const nextAtlas = pool.getFrontAtlasForTheme(spec.digitTheme);
    const nextSheen = pool.isDarkTheme(spec.digitTheme) ? 0.0 : 1.0;
    const layout = computeFrontLayout(
      spec,
      pool.numQuadW,
      pool.expQuadW,
      pool.cardInnerH,
      pool.digitScale,
      isLite,
    );
    activeDigitScale = layout.scale;

    for (let i = 0; i < numberSlots.length; i++) {
      const groupIdx = Math.floor(i / 4);
      const x = layout.startX + i * layout.stepX + groupIdx * layout.groupGap;
      numberSlots[i].uniforms.uAtlas.value = nextAtlas;
      numberSlots[i].uniforms.uEnableEdgeSheen.value = nextSheen;
      numberSlots[i].x = x;
      numberSlots[i].y = layout.numY;
      numberSlots[i].mesh.position.set(x, layout.numY, SLOT_Z);
      numberSlots[i].mesh.scale.set(layout.scale, layout.scale, 1);
    }
    for (let d = 0; d < expiryDigitSlots.length; d++) {
      const colPos = EXP_DIGIT_INDICES[d];
      const x = layout.expStartX + colPos * layout.expStepX;
      expiryDigitSlots[d].uniforms.uAtlas.value = nextAtlas;
      expiryDigitSlots[d].uniforms.uEnableEdgeSheen.value = nextSheen;
      expiryDigitSlots[d].x = x;
      expiryDigitSlots[d].y = layout.expY;
      expiryDigitSlots[d].mesh.position.set(x, layout.expY, SLOT_Z);
    }
    const slashX = layout.expStartX + 2 * layout.expStepX;
    expirySlashSlot.uniforms.uAtlas.value = nextAtlas;
    expirySlashSlot.uniforms.uEnableEdgeSheen.value = nextSheen;
    expirySlashSlot.x = slashX;
    expirySlashSlot.y = layout.expY;
    expirySlashSlot.mesh.position.set(slashX, layout.expY, SLOT_Z);

    validThruMat.map = pool.getValidThruForTheme(spec.digitTheme);
    validThruMesh.position.set(
      layout.expLeftInkX + pool.validThruWorldW / 2,
      layout.validThruY,
      SLOT_Z,
    );
    frontUnderlineMat.color.setHex(spec.underlineColor);

    frostedStripMat.map = pool.getLegibilityStripTex(spec.frontLegibilityStrip);
    frostedExpStripMat.map = pool.getLegibilityExpPillTex(spec.frontLegibilityStrip);
    const numStripPad = isLite ? 0.2 : 0.16 * pool.digitScale;
    const nextFrostedNumW = layout.rightInkX - layout.leftInkX + numStripPad;
    const nextFrostedNumH = isLite
      ? 0.295 * (0.85 + 0.15 * layout.scale)
      : 0.245 * pool.digitScale * (0.85 + 0.15 * layout.scale);
    frostedNumStripMesh.scale.set(nextFrostedNumW, nextFrostedNumH, 1);
    frostedNumStripMesh.position.set(
      (layout.leftInkX + layout.rightInkX) / 2,
      layout.numY,
      SLOT_Z - 0.0008,
    );

    // Balanced symmetric horizontal padding & crisp ~10px corners on TBC VALID THRU / MM/YY pill
    const expPadEachSide = isLite ? 0.115 : 0.08 * pool.digitScale;
    const expContentRightX = Math.max(
      layout.expLeftInkX + pool.validThruWorldW * 0.92,
      layout.expRightInkX,
    );
    const nextFrostedExpW = expContentRightX - layout.expLeftInkX + expPadEachSide * 2;
    const nextFrostedExpH = isLite ? 0.37 : 0.28 * pool.digitScale;
    frostedExpStripMesh.scale.set(nextFrostedExpW, nextFrostedExpH, 1);
    frostedExpStripMesh.position.set(
      (layout.expLeftInkX + expContentRightX) / 2,
      (layout.validThruY + layout.expY) / 2 - 0.004,
      SLOT_Z - 0.0008,
    );

    if (frontUnderlineState.visible) {
      if (currentActiveField === 'number') {
        const idx = Math.min(15, extractDigits(lastRawNumber).length);
        frontUnderlineState.targetX = numberSlots[idx].x;
        frontUnderlineState.targetY =
          layout.numY - (isLite ? 0.116 : 0.092 * pool.digitScale) * layout.scale;
        frontUnderlineState.targetW = (isLite ? 0.108 : 0.088 * pool.digitScale) * layout.scale;
      } else if (currentActiveField === 'expiry') {
        const idx = Math.min(3, extractDigits(lastRawExpiry).length);
        frontUnderlineState.targetX = expiryDigitSlots[idx].x;
        frontUnderlineState.targetY = layout.expY - (isLite ? 0.082 : 0.062 * pool.digitScale);
        frontUnderlineState.targetW = isLite ? 0.072 : 0.056 * pool.digitScale;
      }
    }
    updateSlotVisibility();
  }

  function applyEdgeSurface(spec: CardSurfaceSpec) {
    edgeMat.color.set(spec.edgeColor);
    edgeMat.emissive.set(spec.edgeEmissive);
    edgeMat.emissiveIntensity = spec.edgeEmissiveIntensity;
    edgeMat.roughness = spec.edgeRoughness;
    edgeMat.metalness = spec.edgeMetalness;
    edgeMat.envMapIntensity = spec.edgeEnvMapIntensity;
    if (!isLite) {
      const pEdge = edgeMat as THREE.MeshPhysicalMaterial;
      pEdge.clearcoat = spec.edgeClearcoat;
      pEdge.clearcoatRoughness = spec.edgeClearcoatRoughness;
    }
  }

  function lerpEdgeSurface(fromSpec: CardSurfaceSpec, toSpec: CardSurfaceSpec, t: number) {
    edgeColorFrom.set(fromSpec.edgeColor);
    edgeColorTo.set(toSpec.edgeColor);
    edgeMat.color.copy(edgeColorFrom).lerp(edgeColorTo, t);

    edgeEmissiveFrom.set(fromSpec.edgeEmissive);
    edgeEmissiveTo.set(toSpec.edgeEmissive);
    edgeMat.emissive.copy(edgeEmissiveFrom).lerp(edgeEmissiveTo, t);

    edgeMat.emissiveIntensity = THREE.MathUtils.lerp(
      fromSpec.edgeEmissiveIntensity,
      toSpec.edgeEmissiveIntensity,
      t,
    );
    edgeMat.roughness = THREE.MathUtils.lerp(fromSpec.edgeRoughness, toSpec.edgeRoughness, t);
    edgeMat.metalness = THREE.MathUtils.lerp(fromSpec.edgeMetalness, toSpec.edgeMetalness, t);
    edgeMat.envMapIntensity = THREE.MathUtils.lerp(
      fromSpec.edgeEnvMapIntensity,
      toSpec.edgeEnvMapIntensity,
      t,
    );
    if (!isLite) {
      const pEdge = edgeMat as THREE.MeshPhysicalMaterial;
      pEdge.clearcoat = THREE.MathUtils.lerp(fromSpec.edgeClearcoat, toSpec.edgeClearcoat, t);
      pEdge.clearcoatRoughness = THREE.MathUtils.lerp(
        fromSpec.edgeClearcoatRoughness,
        toSpec.edgeClearcoatRoughness,
        t,
      );
    }
  }

  function bindBankToWaveOverlay(bankId: ProgressiveBankId) {
    const spec = getProgressiveCardSpec(bankId);
    const gpuTex = pool.getOrCreateBankTextures(bankId);

    revealFrontMat.map = gpuTex.frontColor;
    revealFrontMat.metalnessMap = gpuTex.frontMetal;
    revealFrontMat.roughnessMap = gpuTex.frontRough;
    revealFrontMat.bumpMap = gpuTex.frontBump;
    revealFrontMat.bumpScale = spec.frontBumpScale;
    revealFrontMat.envMapIntensity = spec.frontEnvMapIntensity;

    revealBackMat.map = gpuTex.backColor;
    revealBackMat.roughnessMap = gpuTex.backRough;
    revealBackMat.bumpMap = gpuTex.backBump;
    revealBackMat.envMapIntensity = spec.backEnvMapIntensity;

    if (!isLite) {
      const pFront = revealFrontMat as THREE.MeshPhysicalMaterial;
      pFront.clearcoat = spec.frontClearcoat;
      pFront.clearcoatRoughness = spec.frontClearcoatRoughness;
      pFront.specularIntensity = spec.frontSpecularIntensity;

      const pBack = revealBackMat as THREE.MeshPhysicalMaterial;
      pBack.clearcoat = spec.backClearcoat;
      pBack.clearcoatRoughness = spec.backClearcoatRoughness;
      pBack.specularIntensity = spec.backSpecularIntensity;
    }

    const glowHex = BANK_WAVE_GLOW_HEX[bankId];
    revealFrontUniforms.uRevealEdgeColor.value.setHex(glowHex);
    revealBackUniforms.uRevealEdgeColor.value.setHex(glowHex);
    bankWaveReveal.renderedBankId = bankId;
  }

  function syncSlotGroup(slots: GlyphSlotInstance[], digits: string, now: number): number | null {
    let newlyTypedIdx: number | null = null;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const ch = digits[i] ?? '';
      if (ch !== slot.currentDigit) {
        if (ch !== '') {
          const cell = ch.charCodeAt(0) - 48;
          if (cell >= 0 && cell <= 9) {
            slot.currentDigit = ch;
            slot.phase = 'entering';
            slot.startTime = now;
            slot.uniforms.uCellIndex.value = cell;
            slot.uniforms.uIsPlaceholder.value = 0.0;
            slot.uniforms.uProgress.value = ENTER_START_PROGRESS;
            slot.uniforms.uOpacity.value = 1.0;
            newlyTypedIdx = i;
          }
        } else if (slot.currentDigit !== '') {
          slot.currentDigit = '';
          slot.phase = 'exiting';
          slot.startTime = now;
          slot.uniforms.uIsPlaceholder.value = 0.0;
          slot.uniforms.uProgress.value = 1.0;
          slot.uniforms.uOpacity.value = 1.0;
        }
      }
    }
    return newlyTypedIdx;
  }

  function syncValues(
    nextNumber: string,
    nextExpiry: string,
    nextCvv: string,
    nextActiveField: ActiveUzumField,
    nextShowDigits = true,
  ): KeystrokeImpulse {
    const now = performance.now();
    currentShowDigits = nextShowDigits;
    currentActiveField = nextActiveField;
    lastRawNumber = nextNumber;
    lastRawExpiry = nextExpiry;

    const impulse: KeystrokeImpulse = {
      recoilZVel: 0,
      recoilRotXVel: 0,
      recoilRotYVel: 0,
      digitNormX: null,
      stage1Triggered: false,
      stage2Triggered: false,
    };
    const numDigits = extractDigits(nextNumber).slice(0, 16);
    const expDigits = extractDigits(nextExpiry).slice(0, 4);
    const cvvDigits = extractDigits(nextCvv).slice(0, 3);

    const numChanged = syncSlotGroup(numberSlots, numDigits, now);
    const expChanged = syncSlotGroup(expiryDigitSlots, expDigits, now);
    const cvvChanged = syncSlotGroup(cvvSlots, cvvDigits, now);

    const detected = detectCardProgressiveState(nextNumber);

    // Stage 1: Payment network logo reveal
    if (detected.network !== networkReveal.activeNetwork) {
      const prevNet = networkReveal.activeNetwork;
      networkReveal.activeNetwork = detected.network;
      if (detected.network) {
        networkReveal.displayedNetwork = detected.network;
        networkOverlayUniforms.uMap.value = pool.networkLogoTextures[detected.network];
        networkReveal.startVal = prevNet ? 0.0 : networkReveal.value;
        networkReveal.target = 1.0;
        networkReveal.startTime = now;
        networkReveal.duration = 220;
        if (bankWaveReveal.target < 0.5) {
          impulse.stage1Triggered = true;
          impulse.recoilRotYVel += 1.0;
          impulse.recoilRotXVel -= 0.2;
          impulse.recoilZVel -= 0.22;
        }
      } else {
        networkReveal.startVal = networkReveal.value;
        networkReveal.target = 0.0;
        networkReveal.startTime = now;
        networkReveal.duration = 150;
      }
    }

    // Stage 2: Bank BIN diagonal wave reveal
    if (detected.bankId !== bankWaveReveal.detectedBankId) {
      bankWaveReveal.detectedBankId = detected.bankId;
      if (detected.bankId) {
        const isNewBank = bankWaveReveal.renderedBankId !== detected.bankId;
        bindBankToWaveOverlay(detected.bankId);
        bankWaveReveal.startVal = isNewBank ? 0.0 : bankWaveReveal.value;
        if (isNewBank) bankWaveReveal.value = 0.0;
        bankWaveReveal.target = 1.0;
        bankWaveReveal.startTime = performance.now();
        bankWaveReveal.duration = 520;
        impulse.stage2Triggered = true;
        impulse.stage2GlowHex = BANK_WAVE_GLOW_HEX[detected.bankId];
        impulse.recoilRotYVel += 2.2;
        impulse.recoilRotXVel -= 0.38;
        impulse.recoilZVel -= 0.44;
      } else {
        bankWaveReveal.startVal = bankWaveReveal.value;
        bankWaveReveal.target = 0.0;
        bankWaveReveal.startTime = now;
        bankWaveReveal.duration = 380;
      }
    }

    if (numChanged !== null) {
      const normX = (numChanged / 15) * 2 - 1;
      impulse.digitNormX = normX;
      impulse.recoilZVel -= 0.36;
      impulse.recoilRotYVel += normX * 0.32;
      impulse.recoilRotXVel -= 0.14;
    } else if (expChanged !== null) {
      impulse.digitNormX = -0.68 + (expChanged / 3) * 0.28;
      impulse.recoilZVel -= 0.28;
      impulse.recoilRotYVel -= 0.22;
      impulse.recoilRotXVel -= 0.16;
    } else if (cvvChanged !== null) {
      impulse.digitNormX = (cvvChanged - 1) * 0.55;
      impulse.recoilZVel -= 0.3;
      impulse.recoilRotYVel += (cvvChanged - 1) * 0.22;
      impulse.recoilRotXVel += 0.12;
    }

    if (currentShowDigits && currentActiveField === 'number') {
      const idx = Math.min(15, numDigits.length);
      const slot = numberSlots[idx];
      const yOff = (isLite ? 0.116 : 0.092 * pool.digitScale) * activeDigitScale;
      const barW = (isLite ? 0.108 : 0.088 * pool.digitScale) * activeDigitScale;
      frontUnderlineState.visible = true;
      frontUnderlineState.targetX = slot.x;
      frontUnderlineState.targetY = slot.y - yOff;
      frontUnderlineState.targetW = barW;
      if (!frontUnderlineState.initialized) {
        frontUnderlineState.x = slot.x;
        frontUnderlineState.y = slot.y - yOff;
        frontUnderlineState.w = barW;
        frontUnderlineState.initialized = true;
      }
    } else if (currentShowDigits && currentActiveField === 'expiry') {
      const idx = Math.min(3, expDigits.length);
      const slot = expiryDigitSlots[idx];
      const yOff = isLite ? 0.082 : 0.062 * pool.digitScale;
      const barW = isLite ? 0.072 : 0.056 * pool.digitScale;
      frontUnderlineState.visible = true;
      frontUnderlineState.targetX = slot.x;
      frontUnderlineState.targetY = slot.y - yOff;
      frontUnderlineState.targetW = barW;
      if (!frontUnderlineState.initialized) {
        frontUnderlineState.x = slot.x;
        frontUnderlineState.y = slot.y - yOff;
        frontUnderlineState.w = barW;
        frontUnderlineState.initialized = true;
      }
    } else {
      frontUnderlineState.visible = false;
    }

    if (currentShowDigits && currentActiveField === 'cvv') {
      const idx = Math.min(2, cvvDigits.length);
      const slot = cvvSlots[idx];
      backUnderlineState.visible = true;
      backUnderlineState.targetX = slot.x;
      if (!backUnderlineState.initialized) {
        backUnderlineState.x = slot.x;
        backUnderlineState.initialized = true;
      }
    } else {
      backUnderlineState.visible = false;
    }

    updateSlotVisibility();
    return impulse;
  }

  function resetToBlankStage0() {
    lastRawNumber = '';
    lastRawExpiry = '';
    currentActiveField = null;
    currentShowDigits = true;

    networkReveal.activeNetwork = null;
    networkReveal.displayedNetwork = null;
    networkReveal.value = 0;
    networkReveal.startVal = 0;
    networkReveal.target = 0;
    networkOverlayMesh.visible = false;
    networkOverlayUniforms.uOpacity.value = 0;

    bankWaveReveal.detectedBankId = null;
    bankWaveReveal.renderedBankId = null;
    bankWaveReveal.value = 0;
    bankWaveReveal.startVal = 0;
    bankWaveReveal.target = 0;
    revealFrontUniforms.uBankReveal.value = 0;
    revealBackUniforms.uBankReveal.value = 0;
    revealFrontMesh.visible = false;
    revealBackMesh.visible = false;

    for (let i = 0; i < allSlots.length; i++) {
      const s = allSlots[i];
      s.currentDigit = '';
      s.phase = 'idle';
      s.uniforms.uCellIndex.value = s.placeholderCell;
      s.uniforms.uIsPlaceholder.value = 1.0;
      s.uniforms.uProgress.value = 1.0;
      s.uniforms.uOpacity.value = 1.0;
    }
    frontUnderlineState.visible = false;
    frontUnderlineState.initialized = false;
    backUnderlineState.visible = false;
    backUnderlineState.initialized = false;
    frontUnderlineMesh.visible = false;
    backUnderlineMesh.visible = false;

    applyEdgeSurface(BLANK_CARD_SPEC);
    applyFrontDigitThemeAndLayout(BLANK_CARD_SPEC);
    updateSlotVisibility();
  }

  function update(now: number, dt: number, tiltSheen: number) {
    let visibilityNeedsRefresh = false;
    for (let i = 0; i < allSlots.length; i++) {
      const slot = allSlots[i];
      slot.uniforms.uTiltSheen.value = tiltSheen;

      if (slot.phase === 'entering') {
        const t = Math.min(1, Math.max(0, (now - slot.startTime) / ENTER_DURATION_MS));
        slot.uniforms.uProgress.value =
          ENTER_START_PROGRESS + (1 - ENTER_START_PROGRESS) * easeOutCubic(t);
        if (t >= 1) {
          slot.uniforms.uProgress.value = 1.0;
          slot.phase = 'idle';
        }
      } else if (slot.phase === 'exiting') {
        const t = Math.min(1, Math.max(0, (now - slot.startTime) / EXIT_DURATION_MS));
        slot.uniforms.uOpacity.value = 1 - easeOutCubic(t);
        if (t >= 1) {
          slot.uniforms.uCellIndex.value = slot.placeholderCell;
          slot.uniforms.uIsPlaceholder.value = 1.0;
          slot.uniforms.uProgress.value = 1.0;
          slot.uniforms.uOpacity.value = 1.0;
          slot.phase = 'idle';
          visibilityNeedsRefresh = true;
        }
      }
    }
    if (visibilityNeedsRefresh) updateSlotVisibility();

    const glideAlpha = 1 - Math.exp(-24 * dt);
    const pulse = 0.48 + 0.52 * ((Math.sin(now * 0.0065) + 1) * 0.5);

    frontUnderlineMesh.visible = frontUnderlineState.visible;
    if (frontUnderlineState.visible) {
      frontUnderlineState.x += (frontUnderlineState.targetX - frontUnderlineState.x) * glideAlpha;
      frontUnderlineState.y += (frontUnderlineState.targetY - frontUnderlineState.y) * glideAlpha;
      frontUnderlineState.w += (frontUnderlineState.targetW - frontUnderlineState.w) * glideAlpha;
      frontUnderlineMesh.position.set(
        frontUnderlineState.x,
        frontUnderlineState.y,
        SLOT_Z + 0.0005,
      );
      frontUnderlineMesh.scale.set(frontUnderlineState.w, 0.008 * pool.digitScale, 1);
      frontUnderlineMat.opacity = pulse;
    }

    backUnderlineMesh.visible = backUnderlineState.visible;
    if (backUnderlineState.visible) {
      backUnderlineState.x += (backUnderlineState.targetX - backUnderlineState.x) * glideAlpha;
      backUnderlineMesh.position.set(
        backUnderlineState.x,
        pool.cvvBoxCenterY - backUnderlineYOff,
        SLOT_Z + 0.0005,
      );
      backUnderlineMat.opacity = pulse;
    }

    if (Math.abs(networkReveal.value - networkReveal.target) > 0.0005) {
      const tNet = Math.min(1, Math.max(0, (now - networkReveal.startTime) / networkReveal.duration));
      networkReveal.value =
        networkReveal.startVal + (networkReveal.target - networkReveal.startVal) * easeOutCubic(tNet);
      if (tNet >= 1) networkReveal.value = networkReveal.target;
    }

    if (Math.abs(bankWaveReveal.value - bankWaveReveal.target) > 0.0005) {
      const tWave = Math.min(
        1,
        Math.max(0, (now - bankWaveReveal.startTime) / bankWaveReveal.duration),
      );
      bankWaveReveal.value =
        bankWaveReveal.startVal +
        (bankWaveReveal.target - bankWaveReveal.startVal) * easeOutCubic(tWave);
      if (tWave >= 1) bankWaveReveal.value = bankWaveReveal.target;
    }

    const p = bankWaveReveal.value;
    revealFrontUniforms.uBankReveal.value = p;
    revealBackUniforms.uBankReveal.value = p;
    const showWave = p > 0.002 && bankWaveReveal.renderedBankId !== null;
    revealFrontMesh.visible = showWave;
    revealBackMesh.visible = showWave;

    if (bankWaveReveal.renderedBankId) {
      const targetSpec = getProgressiveCardSpec(bankWaveReveal.renderedBankId);
      lerpEdgeSurface(BLANK_CARD_SPEC, targetSpec, p);
      const desiredDigitSpec = p >= 0.4 ? targetSpec : BLANK_CARD_SPEC;
      if (activeDigitSpec !== desiredDigitSpec) {
        applyFrontDigitThemeAndLayout(desiredDigitSpec);
      }
    } else {
      applyEdgeSurface(BLANK_CARD_SPEC);
      if (activeDigitSpec !== BLANK_CARD_SPEC) {
        applyFrontDigitThemeAndLayout(BLANK_CARD_SPEC);
      }
    }

    const showNet =
      networkReveal.value > 0.004 && networkReveal.displayedNetwork !== null && p < 0.996;
    networkOverlayMesh.visible = showNet;
    if (showNet && networkReveal.displayedNetwork) {
      networkOverlayUniforms.uOpacity.value = networkReveal.value;
      const layout = NETWORK_LOGO_LAYOUT[networkReveal.displayedNetwork];
      const pivotX = (layout.pivotXNorm - 0.5) * CARD_INNER_W;
      const pivotY = (0.5 - layout.pivotYNorm) * pool.cardInnerH;
      const s = 0.9 + 0.1 * networkReveal.value;
      networkOverlayMesh.scale.set(s, s, 1);
      networkOverlayMesh.position.set(pivotX * (1 - s), pivotY * (1 - s), 0.0012);
    }
  }

  const dispose = () => {
    edgeMat.dispose();
    frontMat.dispose();
    backMat.dispose();
    revealFrontMat.dispose();
    revealBackMat.dispose();
    networkOverlayMat.dispose();
    validThruMat.dispose();
    frostedStripMat.dispose();
    frostedExpStripMat.dispose();
    frontUnderlineMat.dispose();
    backUnderlineMat.dispose();
    allSlots.forEach((s) => s.material.dispose());
  };

  const revealStateScratch: CardRevealState = {
    bankWaveProgress: 0,
    bankWaveActive: false,
    bankWaveGlowHex: 0xd9c2ff,
    networkRevealProgress: 0,
    networkRevealActive: false,
  };

  function getRevealState(): CardRevealState {
    revealStateScratch.bankWaveProgress = bankWaveReveal.value;
    revealStateScratch.bankWaveActive =
      bankWaveReveal.target > 0.5 && bankWaveReveal.value > 0.005 && bankWaveReveal.value < 0.995;
    revealStateScratch.bankWaveGlowHex = bankWaveReveal.renderedBankId
      ? BANK_WAVE_GLOW_HEX[bankWaveReveal.renderedBankId]
      : 0xd9c2ff;
    revealStateScratch.networkRevealProgress = networkReveal.value;
    revealStateScratch.networkRevealActive =
      networkReveal.target > 0.5 && networkReveal.value > 0.005 && networkReveal.value < 0.995;
    return revealStateScratch;
  }

  resetToBlankStage0();

  return { group, syncValues, resetToBlankStage0, getRevealState, update, dispose };
}

export interface FrozenCardPayload {
  id: string;
  cardNumber: string;
  expiry: string;
  cvv: string;
  bankId: ProgressiveBankId | null;
  network: PaymentNetworkId | null;
  label: string;
}

export interface FrozenCardRig {
  id: string;
  group: THREE.Group;
  pickTarget: THREE.Mesh;
  pickTargets: THREE.Mesh[];
  setOpacity: (alpha: number) => void;
  dispose: () => void;
}

/**
 * Spawns a lightweight frozen 3D bank card sharing 100% of cached 2048x1292 PBR maps,
 * geometries, and static GPU glyph atlases (zero texture baking/upload). Designed to fly
 * along the 3D Bézier arc and seat snugly inside LeatherWallet3D with exact depth occlusion.
 */
export function createFrozenCardRig(
  pool: CardSharedPool,
  payload: FrozenCardPayload,
): FrozenCardRig {
  const group = new THREE.Group();
  const spec: CardSurfaceSpec = payload.bankId
    ? getProgressiveCardSpec(payload.bankId)
    : BLANK_CARD_SPEC;
  const gpuTex = payload.bankId
    ? pool.getOrCreateBankTextures(payload.bankId)
    : pool.blankGpuTex;

  const edgeMat = pool.liteStandardMode
    ? new THREE.MeshStandardMaterial({
        color: new THREE.Color(spec.edgeColor),
        emissive: new THREE.Color(spec.edgeEmissive),
        emissiveIntensity: spec.edgeEmissiveIntensity,
        roughness: spec.edgeRoughness,
        metalness: spec.edgeMetalness,
        envMapIntensity: spec.edgeEnvMapIntensity,
      })
    : new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(spec.edgeColor),
        emissive: new THREE.Color(spec.edgeEmissive),
        emissiveIntensity: spec.edgeEmissiveIntensity,
        roughness: spec.edgeRoughness,
        metalness: spec.edgeMetalness,
        clearcoat: spec.edgeClearcoat,
        clearcoatRoughness: spec.edgeClearcoatRoughness,
        envMapIntensity: spec.edgeEnvMapIntensity,
      });
  const edgeMesh = new THREE.Mesh(pool.fixedEdgeGeo, edgeMat);
  edgeMesh.userData.seatedCardId = payload.id;
  group.add(edgeMesh);

  const frontMat = pool.liteStandardMode
    ? new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: gpuTex.frontColor,
        metalnessMap: gpuTex.frontMetal,
        metalness: 0.9,
        roughnessMap: gpuTex.frontRough,
        roughness: 0.95,
        envMapIntensity: spec.frontEnvMapIntensity * 0.92,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      })
    : new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: gpuTex.frontColor,
        metalnessMap: gpuTex.frontMetal,
        metalness: 1.0,
        roughnessMap: gpuTex.frontRough,
        roughness: 1.0,
        bumpMap: gpuTex.frontBump,
        bumpScale: spec.frontBumpScale,
        clearcoat: spec.frontClearcoat,
        clearcoatRoughness: spec.frontClearcoatRoughness,
        envMapIntensity: spec.frontEnvMapIntensity,
        specularIntensity: spec.frontSpecularIntensity,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
  const frontMesh = new THREE.Mesh(pool.fixedFaceGeo, frontMat);
  frontMesh.position.z = HALF_T + 0.0014;
  frontMesh.userData.seatedCardId = payload.id;
  group.add(frontMesh);

  const backMat = pool.liteStandardMode
    ? new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: gpuTex.backColor,
        roughnessMap: gpuTex.backRough,
        roughness: 0.92,
        metalness: 0.08,
        envMapIntensity: spec.backEnvMapIntensity * 0.9,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      })
    : new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: gpuTex.backColor,
        roughnessMap: gpuTex.backRough,
        roughness: 1.0,
        bumpMap: gpuTex.backBump,
        bumpScale: 0.014,
        metalness: 0.05,
        clearcoat: spec.backClearcoat,
        clearcoatRoughness: spec.backClearcoatRoughness,
        envMapIntensity: spec.backEnvMapIntensity,
        specularIntensity: spec.backSpecularIntensity,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
  const backMesh = new THREE.Mesh(pool.fixedFaceGeo, backMat);
  backMesh.position.z = -HALF_T - 0.0014;
  backMesh.rotation.y = Math.PI;
  backMesh.userData.seatedCardId = payload.id;
  group.add(backMesh);

  const disposables: THREE.Material[] = [edgeMat, frontMat, backMat];
  const baseOpaqueMats: THREE.Material[] = [edgeMat, frontMat, backMat];
  const overlayAlphaMats: Array<{ mat: THREE.MeshBasicMaterial; baseOpacity: number }> = [];
  const slotOpacityUniforms: Array<{ value: number }> = [];

  // If custom/unrecognized BIN on blank card, preserve its Stage-1 payment network logo
  if (!payload.bankId && payload.network) {
    const netMat = new THREE.MeshBasicMaterial({
      map: pool.networkLogoTextures[payload.network],
      transparent: true,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const netMesh = new THREE.Mesh(pool.fixedFaceGeo, netMat);
    netMesh.position.set(0, 0, 0.0012);
    netMesh.renderOrder = 2;
    frontMesh.add(netMesh);
    disposables.push(netMat);
    overlayAlphaMats.push({ mat: netMat, baseOpacity: 1 });
  }

  // Frozen Front GPU Glyph Quads (strictly depth-tested so leather front panel occludes lower half)
  const layout = computeFrontLayout(
    spec,
    pool.numQuadW,
    pool.expQuadW,
    pool.cardInnerH,
    pool.digitScale,
    pool.liteStandardMode,
  );
  const frontAtlas = pool.getFrontAtlasForTheme(spec.digitTheme);
  const sheen = !pool.isDarkTheme(spec.digitTheme);
  const numDigits = extractDigits(payload.cardNumber).slice(0, 16);
  const expDigits = extractDigits(payload.expiry).slice(0, 4);
  const cvvDigits = extractDigits(payload.cvv).slice(0, 3);

  if (spec.frontLegibilityStrip !== 'none' && (numDigits.length > 0 || expDigits.length > 0)) {
    const stripMat = new THREE.MeshBasicMaterial({
      map: pool.getLegibilityStripTex(spec.frontLegibilityStrip),
      transparent: true,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    disposables.push(stripMat);
    overlayAlphaMats.push({ mat: stripMat, baseOpacity: 1 });

    if (numDigits.length > 0) {
      const numStripPad = pool.liteStandardMode ? 0.2 : 0.16 * pool.digitScale;
      const stripNum = new THREE.Mesh(pool.frostedStripGeo, stripMat);
      stripNum.scale.set(
        layout.rightInkX - layout.leftInkX + numStripPad,
        (pool.liteStandardMode ? 0.295 : 0.245 * pool.digitScale) * (0.85 + 0.15 * layout.scale),
        1,
      );
      stripNum.position.set((layout.leftInkX + layout.rightInkX) / 2, layout.numY, SLOT_Z - 0.0008);
      stripNum.renderOrder = 1;
      frontMesh.add(stripNum);
    }

    if (expDigits.length > 0) {
      const expStripMat = new THREE.MeshBasicMaterial({
        map: pool.getLegibilityExpPillTex(spec.frontLegibilityStrip),
        transparent: true,
        depthTest: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      disposables.push(expStripMat);
      overlayAlphaMats.push({ mat: expStripMat, baseOpacity: 1 });

      const expW =
        Math.max(pool.validThruWorldW, layout.expRightInkX - layout.expLeftInkX) +
        (pool.liteStandardMode ? 0.18 : 0.16);
      const expH = pool.liteStandardMode ? 0.365 : 0.275;
      const stripExp = new THREE.Mesh(pool.frostedStripGeo, expStripMat);
      stripExp.scale.set(expW, expH, 1);
      stripExp.position.set(
        layout.expLeftInkX + expW / 2 - (pool.liteStandardMode ? 0.09 : 0.08),
        (layout.validThruY + layout.expY) / 2 - 0.008,
        SLOT_Z - 0.0008,
      );
      stripExp.renderOrder = 1;
      frontMesh.add(stripExp);
    }
  }

  for (let i = 0; i < numDigits.length; i++) {
    const cell = numDigits.charCodeAt(i) - 48;
    if (cell < 0 || cell > 9) continue;
    const groupIdx = Math.floor(i / 4);
    const x = layout.startX + i * layout.stepX + groupIdx * layout.groupGap;
    const slot = createSlotQuad(
      pool.numQuadGeo,
      frontAtlas,
      FRONT_ATLAS_COLS,
      FRONT_ATLAS_ROWS,
      cell,
      sheen,
      x,
      layout.numY,
      SLOT_Z,
    );
    slot.uniforms.uIsPlaceholder.value = 0.0;
    slot.uniforms.uProgress.value = 1.0;
    slot.mesh.scale.set(layout.scale, layout.scale, 1);
    frontMesh.add(slot.mesh);
    disposables.push(slot.material);
    slotOpacityUniforms.push(slot.uniforms.uOpacity);
  }

  if (expDigits.length > 0) {
    const vtMat = new THREE.MeshBasicMaterial({
      map: pool.getValidThruForTheme(spec.digitTheme),
      transparent: true,
      opacity: 0.8,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const vtMesh = new THREE.Mesh(pool.validThruGeo, vtMat);
    vtMesh.position.set(
      layout.expLeftInkX + pool.validThruWorldW / 2,
      layout.validThruY,
      SLOT_Z,
    );
    vtMesh.renderOrder = 2;
    frontMesh.add(vtMesh);
    disposables.push(vtMat);
    overlayAlphaMats.push({ mat: vtMat, baseOpacity: 0.8 });

    const slashSlot = createSlotQuad(
      pool.expQuadGeo,
      frontAtlas,
      FRONT_ATLAS_COLS,
      FRONT_ATLAS_ROWS,
      FRONT_CELL_SLASH,
      sheen,
      layout.expStartX + 2 * layout.expStepX,
      layout.expY,
      SLOT_Z,
    );
    slashSlot.uniforms.uIsPlaceholder.value = 0.0;
    frontMesh.add(slashSlot.mesh);
    disposables.push(slashSlot.material);
    slotOpacityUniforms.push(slashSlot.uniforms.uOpacity);

    for (let d = 0; d < expDigits.length; d++) {
      const cell = expDigits.charCodeAt(d) - 48;
      if (cell < 0 || cell > 9) continue;
      const colPos = EXP_DIGIT_INDICES[d];
      const slot = createSlotQuad(
        pool.expQuadGeo,
        frontAtlas,
        FRONT_ATLAS_COLS,
        FRONT_ATLAS_ROWS,
        cell,
        sheen,
        layout.expStartX + colPos * layout.expStepX,
        layout.expY,
        SLOT_Z,
      );
      slot.uniforms.uIsPlaceholder.value = 0.0;
      frontMesh.add(slot.mesh);
      disposables.push(slot.material);
      slotOpacityUniforms.push(slot.uniforms.uOpacity);
    }
  }

  for (let i = 0; i < cvvDigits.length; i++) {
    const cell = cvvDigits.charCodeAt(i) - 48;
    if (cell < 0 || cell > 9) continue;
    const slot = createSlotQuad(
      pool.cvvQuadGeo,
      pool.backAtlasTex,
      BACK_ATLAS_COLS,
      BACK_ATLAS_ROWS,
      cell,
      false,
      pool.cvvBoxCenterX + (i - 1) * pool.cvvStepX,
      pool.cvvBoxCenterY,
      SLOT_Z,
    );
    slot.uniforms.uIsPlaceholder.value = 0.0;
    backMesh.add(slot.mesh);
    disposables.push(slot.material);
    slotOpacityUniforms.push(slot.uniforms.uOpacity);
  }

  let lastOpacity = 1;
  const setOpacity = (alpha: number) => {
    const clamped = Math.max(0, Math.min(1, alpha));
    if (Math.abs(clamped - lastOpacity) < 0.002) return;
    lastOpacity = clamped;
    const isTransparent = clamped < 0.995;
    for (let i = 0; i < baseOpaqueMats.length; i++) {
      const m = baseOpaqueMats[i];
      if (m.transparent !== isTransparent) {
        m.transparent = isTransparent;
        m.needsUpdate = true;
      }
      m.opacity = clamped;
    }
    for (let i = 0; i < overlayAlphaMats.length; i++) {
      overlayAlphaMats[i].mat.opacity = overlayAlphaMats[i].baseOpacity * clamped;
    }
    for (let i = 0; i < slotOpacityUniforms.length; i++) {
      slotOpacityUniforms[i].value = clamped;
    }
  };

  const dispose = () => {
    disposables.forEach((m) => m.dispose());
  };

  return {
    id: payload.id,
    group,
    pickTarget: frontMesh,
    pickTargets: [frontMesh, backMesh, edgeMesh],
    setOpacity,
    dispose,
  };
}
