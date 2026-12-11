import * as THREE from 'three';
import { TIYIN_OBVERSE_URL, TIYIN_REVERSE_URL } from '../constants/coinAssets';

export { TIYIN_OBVERSE_URL, TIYIN_REVERSE_URL };

export const COIN_RADIUS = 0.72;
export const COIN_HALF_THICKNESS = 0.062 * COIN_RADIUS;
export const COIN_TOTAL_THICKNESS = COIN_HALF_THICKNESS * 2;

const FACE_TEX_SIZE = 512;
const BRASS_PAD_R = 204;
const BRASS_PAD_G = 162;
const BRASS_PAD_B = 68;

interface ProcessedFaceCanvases {
  color: HTMLCanvasElement;
  normal: HTMLCanvasElement;
  roughness: HTMLCanvasElement;
}

const processedFaceCache = new Map<string, ProcessedFaceCanvases>();
let cachedReededBumpCanvas: HTMLCanvasElement | null = null;

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Generates a procedural 120-reed sine-wave bump map for the coin's milled rim edge.
 */
function getOrCreateReededBumpCanvas(): HTMLCanvasElement {
  if (cachedReededBumpCanvas) return cachedReededBumpCanvas;
  const w = 512;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  const data = img.data;
  const reeds = 120;

  for (let x = 0; x < w; x++) {
    const phase = (x / w) * reeds * Math.PI * 2;
    const ridge = 0.5 + 0.5 * Math.sin(phase);
    const val = clampByte(70 + ridge * 175);
    for (let y = 0; y < h; y++) {
      const idx = (y * w + x) * 4;
      data[idx] = val;
      data[idx + 1] = val;
      data[idx + 2] = val;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  cachedReededBumpCanvas = canvas;
  return canvas;
}

/**
 * Generates a clean warm-brass fallback canvas pair while local coin images decode (~5ms).
 */
function createFallbackBrassFace(): ProcessedFaceCanvases {
  const s = 64;
  const color = document.createElement('canvas');
  color.width = s;
  color.height = s;
  const cctx = color.getContext('2d')!;
  const grad = cctx.createRadialGradient(s * 0.42, s * 0.38, 2, s * 0.5, s * 0.5, s * 0.52);
  grad.addColorStop(0, '#E2BE63');
  grad.addColorStop(0.65, '#C89E3A');
  grad.addColorStop(1, '#A98126');
  cctx.fillStyle = grad;
  cctx.fillRect(0, 0, s, s);

  const normal = document.createElement('canvas');
  normal.width = s;
  normal.height = s;
  const nctx = normal.getContext('2d')!;
  nctx.fillStyle = 'rgb(128, 128, 255)';
  nctx.fillRect(0, 0, s, s);

  const roughness = document.createElement('canvas');
  roughness.width = s;
  roughness.height = s;
  const rctx = roughness.getContext('2d')!;
  rctx.fillStyle = 'rgb(185, 185, 185)';
  rctx.fillRect(0, 0, s, s);

  return { color, normal, roughness };
}

/**
 * Auto-detects tight circular coin bounds from an uploaded coin photo, strips borders via
 * 1.2% inset, pads outside with warm brass, runs warm color balance + S-curve luminance height
 * + separable 5x5 Gaussian smoothing ([1,4,6,4,1]/16) + 3x3 Sobel normal map (strength 2.6)
 * + satin-matte roughness map (210 - height * 55).
 */
function bakeCoinFacePbrMaps(img: HTMLImageElement): ProcessedFaceCanvases {
  const srcW = Math.max(1, img.naturalWidth || img.width);
  const srcH = Math.max(1, img.naturalHeight || img.height);

  // Downsample large source photos cleanly for fast bounding-box detection
  const probeSize = Math.min(512, Math.max(srcW, srcH));
  const probeW = Math.max(1, Math.round((srcW / Math.max(srcW, srcH)) * probeSize));
  const probeH = Math.max(1, Math.round((srcH / Math.max(srcW, srcH)) * probeSize));
  const probeCanvas = document.createElement('canvas');
  probeCanvas.width = probeW;
  probeCanvas.height = probeH;
  const pctx = probeCanvas.getContext('2d', { willReadFrequently: true })!;
  pctx.drawImage(img, 0, 0, probeW, probeH);
  const probeData = pctx.getImageData(0, 0, probeW, probeH).data;

  // Detect corner background style (transparent vs white vs black)
  let minX = probeW;
  let maxX = 0;
  let minY = probeH;
  let maxY = 0;

  for (let y = 0; y < probeH; y++) {
    for (let x = 0; x < probeW; x++) {
      const idx = (y * probeW + x) * 4;
      const r = probeData[idx];
      const g = probeData[idx + 1];
      const b = probeData[idx + 2];
      const a = probeData[idx + 3];

      const isTransparentBg = a < 28;
      const isWhiteBg = r > 240 && g > 240 && b > 240;
      const isBlackBg = r < 14 && g < 14 && b < 14;
      if (!isTransparentBg && !isWhiteBg && !isBlackBg) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // Fallback to centered inscribed circle if detection fails
  if (maxX <= minX || maxY <= minY) {
    minX = 0;
    maxX = probeW - 1;
    minY = 0;
    maxY = probeH - 1;
  }

  const scaleX = srcW / probeW;
  const scaleY = srcH / probeH;
  const cx = ((minX + maxX) * 0.5) * scaleX;
  const cy = ((minY + maxY) * 0.5) * scaleY;
  const detectedRadius = Math.min((maxX - minX) * scaleX, (maxY - minY) * scaleY) * 0.5;
  // Inset by 1.2% to cleanly strip any black/white photo edge halo
  const cropRadius = Math.max(4, detectedRadius * 0.988);

  // 1. Color Albedo Canvas (512x512) padded outside circle with warm brass rgb(204, 162, 68)
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = FACE_TEX_SIZE;
  colorCanvas.height = FACE_TEX_SIZE;
  const cctx = colorCanvas.getContext('2d', { willReadFrequently: true })!;
  cctx.fillStyle = `rgb(${BRASS_PAD_R}, ${BRASS_PAD_G}, ${BRASS_PAD_B})`;
  cctx.fillRect(0, 0, FACE_TEX_SIZE, FACE_TEX_SIZE);

  cctx.save();
  cctx.beginPath();
  cctx.arc(FACE_TEX_SIZE * 0.5, FACE_TEX_SIZE * 0.5, FACE_TEX_SIZE * 0.498, 0, Math.PI * 2);
  cctx.clip();
  cctx.drawImage(
    img,
    cx - cropRadius,
    cy - cropRadius,
    cropRadius * 2,
    cropRadius * 2,
    0,
    0,
    FACE_TEX_SIZE,
    FACE_TEX_SIZE,
  );
  cctx.restore();

  const colorImg = cctx.getImageData(0, 0, FACE_TEX_SIZE, FACE_TEX_SIZE);
  const cData = colorImg.data;
  const totalPx = FACE_TEX_SIZE * FACE_TEX_SIZE;
  const rawHeight = new Float32Array(totalPx);

  const half = FACE_TEX_SIZE * 0.5;
  const maxR2 = (half - 1.5) * (half - 1.5);

  for (let y = 0; y < FACE_TEX_SIZE; y++) {
    const dy = y - half + 0.5;
    for (let x = 0; x < FACE_TEX_SIZE; x++) {
      const dx = x - half + 0.5;
      const p = y * FACE_TEX_SIZE + x;
      const idx = p * 4;
      const inside = dx * dx + dy * dy <= maxR2 && cData[idx + 3] > 200;

      if (inside) {
        const r = clampByte(cData[idx] * 0.98);
        const g = clampByte(cData[idx + 1] * 0.96);
        const b = clampByte(cData[idx + 2] * 0.9);
        cData[idx] = r;
        cData[idx + 1] = g;
        cData[idx + 2] = b;
        cData[idx + 3] = 255;

        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        const contrasted = Math.min(1, Math.max(0, 0.5 + (lum - 0.52) * 1.95));
        // Gentle S-curve contrast shaping
        rawHeight[p] = contrasted * contrasted * (3 - 2 * contrasted);
      } else {
        cData[idx] = BRASS_PAD_R;
        cData[idx + 1] = BRASS_PAD_G;
        cData[idx + 2] = BRASS_PAD_B;
        cData[idx + 3] = 255;
        rawHeight[p] = 0.5;
      }
    }
  }
  cctx.putImageData(colorImg, 0, 0);

  // 2. Separable 5x5 Gaussian Smoothing Pass ([1, 4, 6, 4, 1] / 16) to remove photo grain
  const tempHeight = new Float32Array(totalPx);
  const smoothHeight = new Float32Array(totalPx);
  const N = FACE_TEX_SIZE;

  for (let y = 0; y < N; y++) {
    const row = y * N;
    for (let x = 0; x < N; x++) {
      const xm2 = x >= 2 ? x - 2 : 0;
      const xm1 = x >= 1 ? x - 1 : 0;
      const xp1 = x + 1 < N ? x + 1 : N - 1;
      const xp2 = x + 2 < N ? x + 2 : N - 1;
      tempHeight[row + x] =
        (rawHeight[row + xm2] +
          rawHeight[row + xm1] * 4 +
          rawHeight[row + x] * 6 +
          rawHeight[row + xp1] * 4 +
          rawHeight[row + xp2]) *
        0.0625;
    }
  }

  for (let y = 0; y < N; y++) {
    const ym2 = (y >= 2 ? y - 2 : 0) * N;
    const ym1 = (y >= 1 ? y - 1 : 0) * N;
    const y0 = y * N;
    const yp1 = (y + 1 < N ? y + 1 : N - 1) * N;
    const yp2 = (y + 2 < N ? y + 2 : N - 1) * N;
    for (let x = 0; x < N; x++) {
      smoothHeight[y0 + x] =
        (tempHeight[ym2 + x] +
          tempHeight[ym1 + x] * 4 +
          tempHeight[y0 + x] * 6 +
          tempHeight[yp1 + x] * 4 +
          tempHeight[yp2 + x]) *
        0.0625;
    }
  }

  // 3. 3x3 Sobel Tangent-Space Normal Map (strength = 2.6) + Satin-Matte Roughness Map (210 - h * 55)
  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = N;
  normalCanvas.height = N;
  const nctx = normalCanvas.getContext('2d')!;
  const nImg = nctx.createImageData(N, N);
  const nData = nImg.data;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = N;
  roughCanvas.height = N;
  const rctx = roughCanvas.getContext('2d')!;
  const rImg = rctx.createImageData(N, N);
  const rData = rImg.data;

  const sobelStrength = 2.6;

  for (let y = 0; y < N; y++) {
    const ym1 = (y > 0 ? y - 1 : 0) * N;
    const y0 = y * N;
    const yp1 = (y < N - 1 ? y + 1 : N - 1) * N;
    for (let x = 0; x < N; x++) {
      const xm1 = x > 0 ? x - 1 : 0;
      const xp1 = x < N - 1 ? x + 1 : N - 1;

      const tl = smoothHeight[ym1 + xm1];
      const tc = smoothHeight[ym1 + x];
      const tr = smoothHeight[ym1 + xp1];
      const ml = smoothHeight[y0 + xm1];
      const mr = smoothHeight[y0 + xp1];
      const bl = smoothHeight[yp1 + xm1];
      const bc = smoothHeight[yp1 + x];
      const br = smoothHeight[yp1 + xp1];

      const gx = (tr + 2 * mr + br) - (tl + 2 * ml + bl);
      const gy = (bl + 2 * bc + br) - (tl + 2 * tc + tr);

      let nx = -gx * sobelStrength;
      let ny = gy * sobelStrength;
      let nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y0 + x) * 4;
      nData[idx] = clampByte((nx * 0.5 + 0.5) * 255);
      nData[idx + 1] = clampByte((ny * 0.5 + 0.5) * 255);
      nData[idx + 2] = clampByte((nz * 0.5 + 0.5) * 255);
      nData[idx + 3] = 255;

      const hVal = smoothHeight[y0 + x];
      const roughVal = clampByte(210 - hVal * 55);
      rData[idx] = roughVal;
      rData[idx + 1] = roughVal;
      rData[idx + 2] = roughVal;
      rData[idx + 3] = 255;
    }
  }

  nctx.putImageData(nImg, 0, 0);
  rctx.putImageData(rImg, 0, 0);

  return { color: colorCanvas, normal: normalCanvas, roughness: roughCanvas };
}

function loadAndBakeFace(url: string): Promise<ProcessedFaceCanvases> {
  const cached = processedFaceCache.get(url);
  if (cached) return Promise.resolve(cached);

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => {
      try {
        const baked = bakeCoinFacePbrMaps(img);
        processedFaceCache.set(url, baked);
        resolve(baked);
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = (err) => reject(err);
    img.src = url;
  });
}

export interface TiyinCoin3DRig {
  group: THREE.Group;
  setVaultDropAppearance: (brightness: number, opacity: number) => void;
  dispose: () => void;
}

/**
 * Builds the photorealistic 3D "1 Tiyin" brass coin mesh (`rotation.order = 'YXZ'`)
 * with reeded milled cylinder edge, raised rim collars, planar Obverse (+Z, 1 ТИЙИН 1994)
 * and Coin-Aligned Reverse (-Z, State Emblem) faces, and low-glare satin brass PBR maps.
 */
export function createTiyinCoin3D(
  renderer: THREE.WebGLRenderer,
  isSoftwareGl: boolean,
): TiyinCoin3DRig {
  const group = new THREE.Group();
  group.rotation.order = 'YXZ';

  let disposed = false;
  const maxAniso = isSoftwareGl ? 1 : Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const ownedTextures: THREE.Texture[] = [];

  const createCanvasTex = (canvas: HTMLCanvasElement, isColor: boolean, repeatX = 1) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.anisotropy = maxAniso;
    tex.generateMipmaps = !isSoftwareGl;
    tex.minFilter = isSoftwareGl ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    if (repeatX > 1) {
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.repeat.set(repeatX, 1);
    }
    renderer.initTexture(tex);
    ownedTextures.push(tex);
    return tex;
  };

  // 1. Warm gold-brass rim & milled edge material (#C89E3A, roughness 0.46, metalness 0.64)
  const reedBumpTex = createCanvasTex(getOrCreateReededBumpCanvas(), false);
  reedBumpTex.wrapS = THREE.RepeatWrapping;
  reedBumpTex.wrapT = THREE.ClampToEdgeWrapping;

  const milledEdgeMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#C89E3A'),
    roughness: 0.46,
    metalness: 0.64,
    bumpMap: reedBumpTex,
    bumpScale: 0.016,
    envMapIntensity: 0.55,
  });

  const rimCollarMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#C89E3A'),
    roughness: 0.46,
    metalness: 0.64,
    envMapIntensity: 0.52,
  });

  // Open-ended milled core cylinder (96 radial segments) oriented so faces lie in XY
  const cylinderGeo = new THREE.CylinderGeometry(
    COIN_RADIUS,
    COIN_RADIUS,
    COIN_TOTAL_THICKNESS,
    96,
    1,
    true,
  );
  const cylinderMesh = new THREE.Mesh(cylinderGeo, milledEdgeMat);
  cylinderMesh.rotation.x = Math.PI / 2;
  group.add(cylinderMesh);

  // Two raised protective rim collar toruses along front (+Z) and back (-Z) perimeters
  const collarGeo = new THREE.TorusGeometry(COIN_RADIUS - 0.011, 0.0155, 16, 96);
  const frontCollar = new THREE.Mesh(collarGeo, rimCollarMat);
  frontCollar.position.z = COIN_HALF_THICKNESS - 0.002;
  group.add(frontCollar);

  const backCollar = new THREE.Mesh(collarGeo, rimCollarMat);
  backCollar.position.z = -COIN_HALF_THICKNESS + 0.002;
  group.add(backCollar);

  // 2. Low-glare satin brass Obverse & Reverse face materials
  const makeFaceMaterial = (initial: ProcessedFaceCanvases) => {
    const mapTex = createCanvasTex(initial.color, true);
    const normalTex = createCanvasTex(initial.normal, false);
    const roughTex = createCanvasTex(initial.roughness, false);
    return new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: mapTex,
      normalMap: normalTex,
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughnessMap: roughTex,
      roughness: 0.64,
      metalness: 0.42,
      clearcoat: 0.0,
      envMapIntensity: 0.32,
    });
  };

  const fallback = createFallbackBrassFace();
  const cachedObverse = processedFaceCache.get(TIYIN_OBVERSE_URL);
  const cachedReverse = processedFaceCache.get(TIYIN_REVERSE_URL);

  const obverseMat = makeFaceMaterial(cachedObverse ?? fallback);
  const reverseMat = makeFaceMaterial(cachedReverse ?? fallback);

  // Planar CircleGeometry faces (96 segments) with upright planar UVs
  const faceGeo = new THREE.CircleGeometry(COIN_RADIUS - 0.006, 96);

  // Obverse (+Z, 1 ТИЙИН 1994 upright)
  const obverseMesh = new THREE.Mesh(faceGeo, obverseMat);
  obverseMesh.position.z = COIN_HALF_THICKNESS + 0.0008;
  group.add(obverseMesh);

  // Reverse (-Z, State Emblem upright on 180-deg Y-axis coin flip)
  const reverseMesh = new THREE.Mesh(faceGeo, reverseMat);
  reverseMesh.position.z = -COIN_HALF_THICKNESS - 0.0008;
  reverseMesh.rotation.y = Math.PI;
  group.add(reverseMesh);

  const applyBakedToMaterial = (
    mat: THREE.MeshPhysicalMaterial,
    baked: ProcessedFaceCanvases,
  ) => {
    if (disposed) return;
    const prevMap = mat.map;
    const prevNormal = mat.normalMap;
    const prevRough = mat.roughnessMap;

    mat.map = createCanvasTex(baked.color, true);
    mat.normalMap = createCanvasTex(baked.normal, false);
    mat.roughnessMap = createCanvasTex(baked.roughness, false);
    mat.needsUpdate = true;

    prevMap?.dispose();
    prevNormal?.dispose();
    prevRough?.dispose();
  };

  if (!cachedObverse) {
    void loadAndBakeFace(TIYIN_OBVERSE_URL)
      .then((baked) => applyBakedToMaterial(obverseMat, baked))
      .catch(() => {});
  }

  if (!cachedReverse) {
    void loadAndBakeFace(TIYIN_REVERSE_URL)
      .then((baked) => applyBakedToMaterial(reverseMat, baked))
      .catch(() => {});
  }

  const baseRimColor = new THREE.Color('#C89E3A');
  const allMats = [milledEdgeMat, rimCollarMat, obverseMat, reverseMat] as const;
  let lastBrightness = 1;
  let lastOpacity = 1;

  const setVaultDropAppearance = (brightness: number, opacity: number) => {
    const b = Math.min(1, Math.max(0.08, brightness));
    const a = Math.min(1, Math.max(0, opacity));
    if (Math.abs(b - lastBrightness) < 0.002 && Math.abs(a - lastOpacity) < 0.002) {
      return;
    }
    lastBrightness = b;
    lastOpacity = a;

    const needsAlpha = a < 0.996;
    milledEdgeMat.color.copy(baseRimColor).multiplyScalar(b);
    rimCollarMat.color.copy(baseRimColor).multiplyScalar(b);
    obverseMat.color.setRGB(b, b, b);
    reverseMat.color.setRGB(b, b, b);

    milledEdgeMat.envMapIntensity = 0.55 * b;
    rimCollarMat.envMapIntensity = 0.52 * b;
    obverseMat.envMapIntensity = 0.32 * b;
    reverseMat.envMapIntensity = 0.32 * b;

    for (let i = 0; i < allMats.length; i++) {
      const mat = allMats[i];
      if (mat.transparent !== needsAlpha) {
        mat.transparent = needsAlpha;
        mat.depthWrite = !needsAlpha;
        mat.needsUpdate = true;
      }
      mat.opacity = a;
    }
  };

  const dispose = () => {
    disposed = true;
    cylinderGeo.dispose();
    collarGeo.dispose();
    faceGeo.dispose();
    milledEdgeMat.dispose();
    rimCollarMat.dispose();
    obverseMat.dispose();
    reverseMat.dispose();
    ownedTextures.forEach((t) => t.dispose());
  };

  return { group, setVaultDropAppearance, dispose };
}
