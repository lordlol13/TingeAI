import { forwardRef, memo, MutableRefObject, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import { ActiveUzumField } from '../utils/uzumCardTextures';
import {
  CARD_H,
  CARD_T,
  CARD_W,
  createCardSharedPool,
  createProgressiveCardRig,
  ProgressiveCardRig,
} from '../utils/cardMeshFactory';
import { leatherFoley } from '../utils/leatherFoleyAudio';
import { createSpring, snapSpring, stepSpring } from '../utils/springPhysics';
import { COIN_RADIUS, createTiyinCoin3D } from './TiyinCoin3D';
import type { CardHandoffPose } from './WalletBackdropScene3D';
import type { HeroCoinScreenAnchor } from './VoiceWaveVisualizerCanvas';

export type DevicePlatform = 'ios' | 'android';
export type SplashStage = 'flip' | 'header-ready' | 'done';

const FOV_DEG = 36;
const HALF_T = CARD_T / 2;

const IOS_DOCKED_TOP_R = 0.2;
const IOS_DOCKED_BOTTOM_R = (49 / 402) * CARD_W; // ~0.4174 matching iPhone 17 49px inner OLED corner
const ANDROID_DOCKED_TOP_R = 0.18;
const ANDROID_DOCKED_BOTTOM_R = (32 / 412) * CARD_W; // ~0.2659 matching Android 32px inner screen corner
const LIFTED_CORNER_R = 0.16;

const INITIAL_DELAY_MS = 180;
const LIFT_PULL_Z = -0.45;
const LIFT_SCALE = 0.925; // Combines with z=-0.45 for crisp ~89% screen width with symmetric side margins
const FLIP_ANTICIPATION_MS = 60;
const FLIP_ANTICIPATION_RAD = (6 * Math.PI) / 180; // Crisp 6-degree wrist-flick anticipation
const FLIP_LIFT_Y = 0.22;
const FLIP_PULL_Z = -0.34;
const MAX_PARALLAX_RAD = (5 * Math.PI) / 180; // Smooth +-5 deg pointer/finger parallax while lifted
const STAGE1_PULSE_DURATION_MS = 320;
const DOCKED_COIN_DIAMETER_PX = 44;
const PIN_HERO_COIN_DIAMETER_PX = 156;

// Clean Coin-Only Flip Launch (~0.95s)
const LAUNCH_FLIP_END_SEC = 0.52;
const LAUNCH_CARD_RISE_SEC = 0.68;
const LAUNCH_HEADER_READY_SEC = 0.72;
const LAUNCH_DONE_SEC = 0.95;

const _whiteColor = new THREE.Color(0xffffff);
const _projCenter = new THREE.Vector3();
const _projEdge = new THREE.Vector3();
const _coinRaycaster = new THREE.Raycaster();
const _coinNdc = new THREE.Vector2();

function easeOutCubic(u: number): number {
  const t = Math.min(1, Math.max(0, u));
  return 1 - Math.pow(1 - t, 3);
}

function easeOutQuart(u: number): number {
  const t = Math.min(1, Math.max(0, u));
  return 1 - Math.pow(1 - t, 4);
}

function easeInOutCubic(u: number): number {
  const t = Math.min(1, Math.max(0, u));
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Exact zero-allocation cubic-bezier(x1, y1, x2, y2) evaluator via 7-step binary search.
 */
function evalCubicBezier(x1: number, y1: number, x2: number, y2: number, u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  let lo = 0;
  let hi = 1;
  let t = u;
  for (let i = 0; i < 8; i++) {
    t = (lo + hi) * 0.5;
    const inv = 1 - t;
    const x = 3 * inv * inv * t * x1 + 3 * inv * t * t * x2 + t * t * t;
    if (x < u) {
      lo = t;
    } else {
      hi = t;
    }
  }
  const inv = 1 - t;
  return 3 * inv * inv * t * y1 + 3 * inv * t * t * y2 + t * t * t;
}

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

function createCalibratedStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x9ca4b4);

  const panelGeo = new THREE.PlaneGeometry(1, 1);
  const mats: THREE.Material[] = [];

  const addPanel = (
    pos: [number, number, number],
    scale: [number, number],
    rgb: [number, number, number],
  ) => {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(rgb[0], rgb[1], rgb[2]),
      side: THREE.DoubleSide,
    });
    mats.push(mat);
    const mesh = new THREE.Mesh(panelGeo, mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.scale.set(scale[0], scale[1], 1);
    mesh.lookAt(0, 0, 0);
    envScene.add(mesh);
  };

  addPanel([0.0, 5.4, 2.4], [7.8, 3.8], [2.15, 2.13, 2.1]);
  addPanel([-1.5, 1.8, 6.2], [7.2, 4.6], [1.36, 1.4, 1.45]);
  addPanel([4.6, 2.0, 5.2], [4.8, 3.8], [1.85, 1.86, 1.88]);
  addPanel([5.8, 0.4, -1.2], [2.2, 4.6], [1.55, 1.68, 1.95]);
  addPanel([-1.8, 3.8, -5.2], [6.4, 3.2], [1.75, 1.8, 1.92]);
  addPanel([0, -4.8, 1.2], [9.0, 4.2], [0.24, 0.26, 0.32]);

  const envRT = pmrem.fromScene(envScene, 0.04);
  panelGeo.dispose();
  mats.forEach((m) => m.dispose());
  pmrem.dispose();
  return envRT;
}

/**
 * Soft upward drop shadow hugging the docked card's rounded top edge.
 */
function createTopEdgeShadowTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 128;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  const cornerR = Math.round((IOS_DOCKED_TOP_R / CARD_W) * w);
  ctx.save();
  ctx.filter = 'blur(18px)';
  ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
  ctx.beginPath();
  ctx.moveTo(2, h + 20);
  ctx.lineTo(2, 64 + cornerR);
  ctx.quadraticCurveTo(2, 64, 2 + cornerR, 64);
  ctx.lineTo(w - 2 - cornerR, 64);
  ctx.quadraticCurveTo(w - 2, 64, w - 2, 64 + cornerR);
  ctx.lineTo(w - 2, h + 20);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  const hMask = ctx.createLinearGradient(0, 0, w, 0);
  hMask.addColorStop(0.0, 'rgba(0, 0, 0, 0.0)');
  hMask.addColorStop(0.05, 'rgba(0, 0, 0, 0.85)');
  hMask.addColorStop(0.12, 'rgba(0, 0, 0, 1.0)');
  hMask.addColorStop(0.88, 'rgba(0, 0, 0, 1.0)');
  hMask.addColorStop(0.95, 'rgba(0, 0, 0, 0.85)');
  hMask.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = hMask;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

/**
 * Soft radial-layered grounded contact shadow texture rendered dynamically behind the lifted/flipping card.
 */
function createFloatingCardShadowTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 360;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  const drawRoundedLayer = (
    padX: number,
    padY: number,
    radius: number,
    blurPx: number,
    alpha: number,
  ) => {
    const rw = w - padX * 2;
    const rh = h - padY * 2;
    ctx.save();
    ctx.filter = `blur(${blurPx}px)`;
    ctx.fillStyle = `rgba(15, 23, 42, ${alpha})`;
    ctx.beginPath();
    ctx.moveTo(padX + radius, padY);
    ctx.lineTo(padX + rw - radius, padY);
    ctx.quadraticCurveTo(padX + rw, padY, padX + rw, padY + radius);
    ctx.lineTo(padX + rw, padY + rh - radius);
    ctx.quadraticCurveTo(padX + rw, padY + rh, padX + rw - radius, padY + rh);
    ctx.lineTo(padX + radius, padY + rh);
    ctx.quadraticCurveTo(padX, padY + rh, padX, padY + rh - radius);
    ctx.lineTo(padX, padY + radius);
    ctx.quadraticCurveTo(padX, padY, padX + radius, padY);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  drawRoundedLayer(66, 62, 28, 30, 0.22);
  drawRoundedLayer(84, 78, 22, 16, 0.14);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

/**
 * Whisper-soft circular elevation shadow behind the 1 Tiyin brass coin on the pure white stage.
 */
function createCoinShadowTexture(): THREE.CanvasTexture {
  const s = 128;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, s, s);
  const grad = ctx.createRadialGradient(s * 0.5, s * 0.5, s * 0.14, s * 0.5, s * 0.5, s * 0.48);
  grad.addColorStop(0.0, 'rgba(15, 23, 42, 0.22)');
  grad.addColorStop(0.48, 'rgba(15, 23, 42, 0.12)');
  grad.addColorStop(0.78, 'rgba(15, 23, 42, 0.03)');
  grad.addColorStop(1.0, 'rgba(15, 23, 42, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, s, s);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

type MotionPhase =
  | 'waiting-splash'
  | 'initial-delay'
  | 'entering'
  | 'exiting'
  | 'flying-to-wallet'
  | 'docked';

export interface DockedCardSceneHandle {
  syncValues: (
    cardNumber: string,
    expiry: string,
    cvv: string,
    activeField: ActiveUzumField,
  ) => void;
  setFlipped: (flipped: boolean) => void;
  setKeyboardOpen: (open: boolean) => void;
  setPlatform: (platform: DevicePlatform) => void;
  setCompactHeader: (compact: boolean) => void;
  setInspectHidden: (hidden: boolean) => void;
  setVoiceStage: (active: boolean) => void;
  setVoiceListening: (listening: boolean) => void;
  setVoiceAmplitude: (amplitude: number, low?: number, mid?: number, high?: number, isPeak?: boolean) => void;
  triggerVoiceCoinPress: () => void;
  triggerVoiceCelebrationFlip: () => void;
  setPinScratchStage: (active: boolean) => void;
  triggerPinScratchRecoil: (dirX: number, dirY: number) => void;
  triggerPinRevealShine: () => void;
  triggerPinStageFlip: (onMidFlip?: () => void) => void;
  triggerPinMismatchHollow: (onResetFoil?: () => void, onComplete?: () => void) => void;
  hitTestHeroCoin: (clientX: number, clientY: number) => boolean;
  replayAppear: () => void;
  replayLaunch: () => void;
  flipDockedCoin: () => void;
  prepareHandoffToWallet: () => CardHandoffPose;
  spawnNextBlankCard: () => void;
  transitionForDemoBank: (onSwappedToBlank: () => void, onReadyToType: () => void) => void;
  cancelPendingTransition: () => void;
  triggerMicroPress: () => void;
  resetImmediate: () => void;
}

export interface DockedCardScene3DProps {
  initialPlatform?: DevicePlatform;
  paused?: boolean;
  coinAnchorRef?: MutableRefObject<HeroCoinScreenAnchor>;
  onAppearComplete?: () => void;
  onSplashStageChange?: (stage: SplashStage) => void;
}

export const DockedCardScene3D = memo(
  forwardRef<DockedCardSceneHandle, DockedCardScene3DProps>(function DockedCardScene3D(
    { initialPlatform = 'ios', paused = false, coinAnchorRef, onAppearComplete, onSplashStageChange },
    ref,
  ) {
    const mountRef = useRef<HTMLDivElement>(null);
    const pausedPropRef = useRef(paused);
    pausedPropRef.current = paused;
    const resumeLoopRef = useRef<(() => void) | null>(null);
    const onAppearCompleteRef = useRef(onAppearComplete);
    onAppearCompleteRef.current = onAppearComplete;
    const onSplashStageChangeRef = useRef(onSplashStageChange);
    onSplashStageChangeRef.current = onSplashStageChange;
    const coinAnchorPropRef = useRef(coinAnchorRef);
    coinAnchorPropRef.current = coinAnchorRef;

    useEffect(() => {
      if (!paused) {
        resumeLoopRef.current?.();
      }
    }, [paused]);

    const actionsRef = useRef<DockedCardSceneHandle | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        syncValues: (cardNumber, expiry, cvv, activeField) =>
          actionsRef.current?.syncValues(cardNumber, expiry, cvv, activeField),
        setFlipped: (flipped) => actionsRef.current?.setFlipped(flipped),
        setKeyboardOpen: (open) => actionsRef.current?.setKeyboardOpen(open),
        setPlatform: (platform) => actionsRef.current?.setPlatform(platform),
        setCompactHeader: (compact) => actionsRef.current?.setCompactHeader(compact),
        setInspectHidden: (hidden) => actionsRef.current?.setInspectHidden(hidden),
        setVoiceStage: (active) => actionsRef.current?.setVoiceStage(active),
        setVoiceListening: (listening) => actionsRef.current?.setVoiceListening(listening),
        setVoiceAmplitude: (amplitude, low, mid, high, isPeak) =>
          actionsRef.current?.setVoiceAmplitude(amplitude, low, mid, high, isPeak),
        triggerVoiceCoinPress: () => actionsRef.current?.triggerVoiceCoinPress(),
        triggerVoiceCelebrationFlip: () => actionsRef.current?.triggerVoiceCelebrationFlip(),
        setPinScratchStage: (active) => actionsRef.current?.setPinScratchStage(active),
        triggerPinScratchRecoil: (dirX, dirY) =>
          actionsRef.current?.triggerPinScratchRecoil(dirX, dirY),
        triggerPinRevealShine: () => actionsRef.current?.triggerPinRevealShine(),
        triggerPinStageFlip: (onMidFlip) => actionsRef.current?.triggerPinStageFlip(onMidFlip),
        triggerPinMismatchHollow: (onResetFoil, onComplete) =>
          actionsRef.current?.triggerPinMismatchHollow(onResetFoil, onComplete),
        hitTestHeroCoin: (clientX, clientY) =>
          actionsRef.current?.hitTestHeroCoin(clientX, clientY) ?? false,
        replayAppear: () => actionsRef.current?.replayAppear(),
        replayLaunch: () => actionsRef.current?.replayLaunch(),
        flipDockedCoin: () => actionsRef.current?.flipDockedCoin(),
        prepareHandoffToWallet: () =>
          actionsRef.current?.prepareHandoffToWallet() ?? {
            pos: [0, -1.6, 0],
            rot: [0, 0, 0],
            scale: 1,
          },
        spawnNextBlankCard: () => actionsRef.current?.spawnNextBlankCard(),
        transitionForDemoBank: (onSwappedToBlank, onReadyToType) =>
          actionsRef.current?.transitionForDemoBank(onSwappedToBlank, onReadyToType),
        cancelPendingTransition: () => actionsRef.current?.cancelPendingTransition(),
        triggerMicroPress: () => actionsRef.current?.triggerMicroPress(),
        resetImmediate: () => actionsRef.current?.resetImmediate(),
      }),
      [],
    );

    useEffect(() => {
      const container = mountRef.current;
      if (!container) return;
      const unbindAudioUnlock = leatherFoley.bindAutoUnlock();

      let disposed = false;
      const isSoftwareGl = detectSoftwareWebGL();
      const reducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      let activePlatform: DevicePlatform = initialPlatform;
      let curDockedTopR =
        activePlatform === 'ios' ? IOS_DOCKED_TOP_R : ANDROID_DOCKED_TOP_R;
      let curDockedBottomR =
        activePlatform === 'ios' ? IOS_DOCKED_BOTTOM_R : ANDROID_DOCKED_BOTTOM_R;

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(FOV_DEG, 388 / 860, 0.1, 60);

      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({
          antialias: !isSoftwareGl,
          alpha: true,
          powerPreference: 'high-performance',
        });
      } catch {
        onSplashStageChangeRef.current?.('done');
        onAppearCompleteRef.current?.();
        return;
      }
      renderer.shadowMap.enabled = false;
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
      renderer.domElement.style.display = 'block';
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      container.appendChild(renderer.domElement);

      const handleContextLost = (e: Event) => {
        e.preventDefault();
      };
      renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false);

      const envRT = createCalibratedStudioEnvironment(renderer);
      scene.environment = envRT.texture;

      const hemiLight = new THREE.HemisphereLight(0xf8faff, 0xd8dee9, 0.48);
      scene.add(hemiLight);

      const keyLight = new THREE.DirectionalLight(0xfff9f0, 1.16);
      keyLight.position.set(2.4, 3.6, 5.6);
      scene.add(keyLight);

      const kickerLight = new THREE.DirectionalLight(0xdcebff, 0.62);
      kickerLight.position.set(4.5, 4.4, 2.6);
      scene.add(kickerLight);

      const rimLeftLight = new THREE.DirectionalLight(0xf0f4ff, 0.42);
      rimLeftLight.position.set(-4.6, 3.0, 2.2);
      scene.add(rimLeftLight);

      // Velocity-linked dynamic entrance glint & Beat-2 coin brass shimmer
      const sweepLight = new THREE.DirectionalLight(0xfff4d4, 0.0);
      sweepLight.position.set(-4.6, -1.8, 4.8);
      scene.add(sweepLight);

      // Reactive Stage-1 logo pulse & Stage-2 diagonal bank-wave studio rim light
      const waveRimLight = new THREE.DirectionalLight(0xffffff, 0.0);
      waveRimLight.position.set(-3.0, 2.4, 3.6);
      scene.add(waveRimLight);

      // Step 3 Voice Mode: dedicated warm champagne-gold specular rim light sweeping across brass relief
      const voiceRimLight = new THREE.DirectionalLight(0xffe6a6, 0.0);
      voiceRimLight.position.set(-2.6, 1.8, 3.6);
      scene.add(voiceRimLight);

      // Lean 60 FPS pool with 2048x512 mipmapped Retina glyph atlases + morphable card corners
      const pool = createCardSharedPool(renderer, isSoftwareGl, {
        topCornerRadius: curDockedTopR,
        bottomCornerRadius: curDockedBottomR,
        cardHeight: CARD_H,
        digitScale: 1.08,
        liteStandardMode: true,
      });
      pool.prewarmBanks();

      // Active Add-Card Progressive Rig
      const cardRig: ProgressiveCardRig = createProgressiveCardRig(pool);
      scene.add(cardRig.group);

      // Hero & Docked 1 Tiyin Brass Coin + Soft Contact Shadow (Coin-Only Flip Launch -> 44px Header Badge -> Step 3 Voice Hero)
      const tiyinCoin = createTiyinCoin3D(renderer, isSoftwareGl);
      scene.add(tiyinCoin.group);

      const coinShadowTex = createCoinShadowTexture();
      renderer.initTexture(coinShadowTex);
      const coinShadowGeo = new THREE.PlaneGeometry(COIN_RADIUS * 2.55, COIN_RADIUS * 2.55);
      const coinShadowMat = new THREE.MeshBasicMaterial({
        map: coinShadowTex,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      });
      const coinShadowMesh = new THREE.Mesh(coinShadowGeo, coinShadowMat);
      coinShadowMesh.renderOrder = 1;
      scene.add(coinShadowMesh);

      // Subtle docked top-edge shadow attached to card back
      const topShadowTex = createTopEdgeShadowTexture();
      renderer.initTexture(topShadowTex);
      const topShadowGeo = new THREE.PlaneGeometry(CARD_W, 0.4);
      const topShadowMat = new THREE.MeshBasicMaterial({
        map: topShadowTex,
        transparent: true,
        opacity: 1.0,
        depthTest: true,
        depthWrite: false,
      });
      const topShadowMesh = new THREE.Mesh(topShadowGeo, topShadowMat);
      topShadowMesh.position.set(0, CARD_H / 2 + 0.018, -HALF_T - 0.015);
      topShadowMesh.renderOrder = 0;
      cardRig.group.add(topShadowMesh);

      // Dynamic grounded contact shadow in world space (stays flat against screen even as card flips 180 deg)
      const floatShadowTex = createFloatingCardShadowTexture();
      renderer.initTexture(floatShadowTex);
      const floatShadowGeo = new THREE.PlaneGeometry(CARD_W * 1.32, CARD_H * 1.44);
      const floatShadowMat = new THREE.MeshBasicMaterial({
        map: floatShadowTex,
        transparent: true,
        opacity: 0.0,
        depthTest: true,
        depthWrite: false,
      });
      const floatShadowMesh = new THREE.Mesh(floatShadowGeo, floatShadowMat);
      floatShadowMesh.position.set(0, 0, -0.5);
      floatShadowMesh.renderOrder = 0;
      floatShadowMesh.visible = false;
      scene.add(floatShadowMesh);

      // Exact edge-to-edge screen framing updated on mount, resize, & OS switch
      let visibleHeight = 7.589;
      let baseCamZ = 11.7;
      let dockedY = -visibleHeight / 2 + CARD_H / 2;
      let containerHeightPx = 860;
      let containerRect = container.getBoundingClientRect();

      const computeLiftedY = () => {
        const d0 = Math.max(0.1, camera.position.z - HALF_T);
        const d1 = Math.max(0.1, camera.position.z - (LIFT_PULL_Z + HALF_T));
        const visibleHeightAtLiftZ = visibleHeight * (d1 / d0);
        const kbFrac = activePlatform === 'ios' ? 0.34 : 0.33;
        const gapFrac = 18 / Math.max(1, containerHeightPx);
        const cardBottomFrac = kbFrac + gapFrac;
        return (cardBottomFrac - 0.5) * visibleHeightAtLiftZ + (CARD_H * LIFT_SCALE) / 2;
      };

      const computeOffscreenY = () => dockedY - CARD_H - 0.9;

      let compactHeader = false;

      // Exact top-center header badge world coordinates & ~44px diameter scale for the 1 Tiyin coin
      const computeDockedCoinPose = (kbOpen: boolean) => {
        const compactShift = compactHeader ? 6 : 0;
        const topCenterPx =
          (activePlatform === 'ios' ? (kbOpen ? 76 : 86) : kbOpen ? 64 : 74) - compactShift;
        const worldPerPx = visibleHeight / Math.max(1, containerHeightPx);
        const y = visibleHeight * 0.5 - topCenterPx * worldPerPx;
        const scale = (DOCKED_COIN_DIAMETER_PX * worldPerPx) / (2 * COIN_RADIUS);
        return { y, scale };
      };

      // ===== Card Damped Harmonic Springs (Zero React Re-renders, Full Velocity Carry-Over) =====
      const ySpring = createSpring(0, 0);
      const zSpring = createSpring(0, 0);
      const scaleSpring = createSpring(1, 0);
      const rotXSpring = createSpring(0, 0);
      const rotYSpring = createSpring(0, 0);
      const rotZSpring = createSpring(0, 0);
      const cornerMorphSpring = createSpring(0, 0);
      const flipHopSpring = createSpring(0, 0);

      // Secondary impulse springs (directional keystroke ripple + Stage-1 / Stage-2 energy)
      const impulseZSpring = createSpring(0, 0);
      const impulseRotXSpring = createSpring(0, 0);
      const impulseRotYSpring = createSpring(0, 0);
      const impulseRotZSpring = createSpring(0, 0);

      // Smooth pointer / finger parallax tilt springs (+-5 deg while lifted above keypad)
      const parallaxXSpring = createSpring(0, 0);
      const parallaxYSpring = createSpring(0, 0);
      const pointerTarget = { x: 0, y: 0 };

      // ===== 1 Tiyin Coin Springs (Coin-Only Flip Launch -> 44px Header Badge -> Step 3 Voice Hero) =====
      const coinYSpring = createSpring(0, 0);
      const coinZSpring = createSpring(HALF_T, 0);
      const coinScaleSpring = createSpring(0.45, 0);
      const coinRotYSpring = createSpring(0, 0);
      const coinRotXSpring = createSpring(0, 0);
      const coinHopSpring = createSpring(0, 0);
      const voiceAmpSpring = createSpring(0, 0);
      const voicePressSpring = createSpring(1.0, 0);

      const voiceState = {
        active: false,
        listening: false,
        targetAmp: 0,
        targetLow: 0,
        targetMid: 0,
        targetHigh: 0,
        peakFlare: 0,
        speechPhase: 0,
        celebrationTurns: 0,
        celebrationGlow: 0,
      };

      const pinScratchState = {
        active: false,
        revealShine: 0,
        stageFlipTurns: 0,
        stageFlipActive: false,
        stageFlipElapsedMs: 0,
        stageFlipDurationMs: 340,
        stageFlipFromRad: 0,
        stageFlipToRad: Math.PI,
        stageFlipMidFired: false,
        stageFlipOnMid: null as (() => void) | null,
        hollowActive: false,
        hollowElapsedMs: 0,
        hollowOpenSoundFired: false,
        hollowDropSoundFired: false,
        hollowShutSoundFired: false,
        hollowFoilResetFired: false,
        hollowFreshArrived: false,
        hollowOnResetFoil: null as (() => void) | null,
        hollowOnComplete: null as (() => void) | null,
      };

      const coinLaunch = {
        active: !reducedMotion,
        elapsedSec: 0,
        stage: (reducedMotion ? 'done' : 'flip') as SplashStage,
        dockStarted: reducedMotion,
        cardLaunchFired: reducedMotion,
        headerFired: reducedMotion,
        doneFired: reducedMotion,
        flipped: false,
      };

      const motion = {
        phase: (reducedMotion ? 'docked' : 'waiting-splash') as MotionPhase,
        elapsedMs: 0,
        keyboardOpen: false,
        inspectHidden: false,
        flipped: false,
        flipAnticipationEndMs: 0,
        flipReleaseBoostPending: false,
        glideAudioFired: false,
        seatAudioPending: false,
        lastSyncImpulseMs: -1000,
        stage1PulseStartMs: -1000,
        pendingSwappedCb: null as (() => void) | null,
        pendingReadyCb: null as (() => void) | null,
      };

      const placeAtEntranceStartPose = () => {
        const startY = computeOffscreenY();
        snapSpring(ySpring, startY, 0);
        snapSpring(zSpring, -0.85, 0);
        snapSpring(scaleSpring, 1.0, 0);
        snapSpring(rotXSpring, 0.62, 0);
        snapSpring(rotYSpring, 0.1, 0);
        snapSpring(rotZSpring, -0.06, 0);
        snapSpring(cornerMorphSpring, 0, 0);
        snapSpring(flipHopSpring, 0, 0);
        snapSpring(impulseZSpring, 0, 0);
        snapSpring(impulseRotXSpring, 0, 0);
        snapSpring(impulseRotYSpring, 0, 0);
        snapSpring(impulseRotZSpring, 0, 0);
        snapSpring(parallaxXSpring, 0, 0);
        snapSpring(parallaxYSpring, 0, 0);
      };

      const snapDockedCoinToHeader = (kbOpen: boolean) => {
        const pose = computeDockedCoinPose(kbOpen);
        snapSpring(coinYSpring, pose.y, 0);
        snapSpring(coinZSpring, HALF_T, 0);
        snapSpring(coinScaleSpring, pose.scale, 0);
        snapSpring(coinRotYSpring, coinLaunch.flipped ? Math.PI : 0, 0);
        snapSpring(coinRotXSpring, 0, 0);
        snapSpring(coinHopSpring, 0, 0);
      };

      const emitSplashStage = (next: SplashStage) => {
        if (coinLaunch.stage === next) return;
        coinLaunch.stage = next;
        container.dataset.splashStage = next;
        onSplashStageChangeRef.current?.(next);
      };

      const startCoinOnlyLaunch = () => {
        coinLaunch.active = true;
        coinLaunch.elapsedSec = 0;
        coinLaunch.dockStarted = false;
        coinLaunch.cardLaunchFired = false;
        coinLaunch.headerFired = false;
        coinLaunch.doneFired = false;
        coinLaunch.flipped = false;
        container.dataset.coinFlipped = '0';

        // Frame 0: Hero coin at lower-center ready to launch upward with 2 crisp 3D flips
        snapSpring(coinYSpring, -0.35, 0);
        snapSpring(coinZSpring, 0.52, 0);
        snapSpring(coinScaleSpring, 0.45, 0);
        snapSpring(coinRotXSpring, -4 * Math.PI, 0);
        snapSpring(coinRotYSpring, 0.18, 0);
        snapSpring(coinHopSpring, 0, 0);

        placeAtEntranceStartPose();
        motion.phase = 'waiting-splash';
        motion.elapsedMs = 0;
        container.dataset.animPhase = 'waiting-splash';

        coinLaunch.stage = 'flip';
        container.dataset.splashStage = 'flip';
        onSplashStageChangeRef.current?.('flip');
      };

      let lastCanvasW = 0;
      let lastCanvasH = 0;

      const updateFraming = () => {
        const prevDockedY = dockedY;
        const rect = container.getBoundingClientRect();
        containerRect = rect;
        const w = Math.max(1, Math.round(rect.width));
        const h = Math.max(1, Math.round(rect.height));
        if (w === lastCanvasW && h === lastCanvasH) return;
        lastCanvasW = w;
        lastCanvasH = h;
        containerHeightPx = h;
        const aspect = w / h;
        const halfTan = Math.tan(((FOV_DEG * Math.PI) / 180) / 2);

        visibleHeight = CARD_W / aspect;
        baseCamZ = HALF_T + visibleHeight / (2 * halfTan);
        dockedY = -visibleHeight / 2 + CARD_H / 2;

        camera.aspect = aspect;
        camera.position.set(0, 0, baseCamZ);
        camera.lookAt(0, 0, 0);
        camera.updateProjectionMatrix();
        renderer.setSize(w, h, false);

        if (
          motion.phase === 'initial-delay' ||
          motion.phase === 'waiting-splash' ||
          motion.phase === 'flying-to-wallet'
        ) {
          snapSpring(ySpring, computeOffscreenY(), 0);
        } else if (
          Math.abs(dockedY - prevDockedY) > 0.001 &&
          !motion.keyboardOpen &&
          motion.phase === 'docked'
        ) {
          ySpring.value += dockedY - prevDockedY;
        }
        if (!coinLaunch.active && coinLaunch.dockStarted) {
          const pose = computeDockedCoinPose(motion.keyboardOpen);
          if (voiceState.active) {
            const heroY = visibleHeight * 0.055;
            const heroScale = pose.scale * 2.42;
            snapSpring(coinYSpring, heroY, 0);
            snapSpring(coinScaleSpring, heroScale, 0);
            tiyinCoin.group.position.y = heroY;
            tiyinCoin.group.scale.setScalar(heroScale);
          } else if (pinScratchState.active) {
            const worldPerPx = visibleHeight / Math.max(1, containerHeightPx);
            const pinZ = 0.24;
            const perspRatio = Math.max(0.5, (baseCamZ - pinZ) / Math.max(0.5, baseCamZ));
            const pinY = visibleHeight * 0.165;
            const pinScale = ((PIN_HERO_COIN_DIAMETER_PX * worldPerPx) / (2 * COIN_RADIUS)) * perspRatio;
            snapSpring(coinYSpring, pinY, 0);
            snapSpring(coinScaleSpring, pinScale, 0);
            tiyinCoin.group.position.y = pinY;
            tiyinCoin.group.scale.setScalar(pinScale);
          } else {
            snapSpring(coinYSpring, pose.y, 0);
            snapSpring(coinScaleSpring, pose.scale, 0);
            tiyinCoin.group.position.y = pose.y;
            tiyinCoin.group.scale.setScalar(pose.scale);
          }
        }
        renderer.render(scene, camera);
      };

      updateFraming();
      if (reducedMotion) {
        snapSpring(ySpring, dockedY, 0);
        snapSpring(zSpring, 0, 0);
        snapSpring(scaleSpring, 1.0, 0);
        snapDockedCoinToHeader(false);
        container.dataset.splashStage = 'done';
        onSplashStageChangeRef.current?.('done');
      } else {
        startCoinOnlyLaunch();
      }

      const resizeObserver = new ResizeObserver(updateFraming);
      resizeObserver.observe(container);

      // Smooth Pointer / Finger Parallax Listener (non-blocking, works cleanly over input hit zones)
      const handlePointerMove = (e: PointerEvent) => {
        const r = containerRect;
        if (r.width <= 1 || r.height <= 1) return;
        const nx = ((e.clientX - r.left) / r.width) * 2 - 1;
        const ny = ((e.clientY - r.top) / r.height) * 2 - 1;
        if (Math.abs(nx) <= 1.18 && Math.abs(ny) <= 1.18) {
          pointerTarget.x = THREE.MathUtils.clamp(nx, -1, 1);
          pointerTarget.y = THREE.MathUtils.clamp(ny, -1, 1);
        } else {
          pointerTarget.x = 0;
          pointerTarget.y = 0;
        }
      };
      const handlePointerLeave = () => {
        pointerTarget.x = 0;
        pointerTarget.y = 0;
      };
      window.addEventListener('pointermove', handlePointerMove, { passive: true });
      window.addEventListener('pointerleave', handlePointerLeave, { passive: true });
      window.addEventListener('blur', handlePointerLeave);
      window.addEventListener('resize', updateFraming, { passive: true });

      container.dataset.animPhase = motion.phase;
      container.dataset.flipped = '0';
      container.dataset.keyboardOpen = '0';
      container.dataset.platform = activePlatform;
      container.dataset.coinFlipped = '0';

      const setPhase = (next: MotionPhase) => {
        motion.phase = next;
        motion.elapsedMs = 0;
        container.dataset.animPhase = next;
      };

      const launchEntranceSpring = () => {
        setPhase('entering');
        ySpring.velocity = Math.max(ySpring.velocity, 2.8);
        zSpring.velocity = Math.max(zSpring.velocity, 0.9);
      };

      actionsRef.current = {
        syncValues: (cardNumber, expiry, cvv, activeField) => {
          const now = performance.now();
          const impulse = cardRig.syncValues(cardNumber, expiry, cvv, activeField, true);
          if (reducedMotion) return;

          const liftBoost = 0.48 + 0.52 * THREE.MathUtils.clamp(cornerMorphSpring.value, 0, 1);
          const hasDigitRipple =
            impulse.digitNormX !== null && impulse.digitNormX !== undefined;

          if (hasDigitRipple) {
            motion.lastSyncImpulseMs = now;
            const normX = impulse.digitNormX!;
            impulseZSpring.velocity -= 0.78 * liftBoost;
            impulseRotYSpring.velocity += normX * 1.42 * liftBoost;
            impulseRotXSpring.velocity -= 0.42 * liftBoost;
            impulseRotZSpring.velocity -= normX * 0.22 * liftBoost;
          } else if (Math.abs(impulse.recoilZVel) > 0.05) {
            motion.lastSyncImpulseMs = now;
            impulseZSpring.velocity += impulse.recoilZVel * 1.5 * liftBoost;
            impulseRotXSpring.velocity += impulse.recoilRotXVel * 1.6 * liftBoost;
            impulseRotYSpring.velocity += impulse.recoilRotYVel * 1.4 * liftBoost;
          }

          if (impulse.stage1Triggered) {
            motion.stage1PulseStartMs = now;
            impulseRotXSpring.velocity -= 1.25 * liftBoost;
            impulseRotYSpring.velocity += 1.05 * liftBoost;
            impulseZSpring.velocity -= 0.34 * liftBoost;
          }

          if (impulse.stage2Triggered) {
            impulseRotYSpring.velocity += 2.65 * (0.65 + 0.35 * liftBoost);
            impulseRotXSpring.velocity -= 1.18 * (0.65 + 0.35 * liftBoost);
            impulseRotZSpring.velocity -= 0.78 * liftBoost;
            impulseZSpring.velocity -= 0.62 * liftBoost;
            if (motion.keyboardOpen) {
              ySpring.velocity += 0.55;
            }
          }
        },
        setFlipped: (flipped) => {
          container.dataset.flipped = flipped ? '1' : '0';
          if (motion.flipped === flipped) return;
          motion.flipped = flipped;

          if (motion.phase === 'entering' || motion.phase === 'initial-delay') {
            setPhase('docked');
          }

          if (reducedMotion) {
            snapSpring(rotYSpring, flipped ? Math.PI : 0, 0);
            snapSpring(flipHopSpring, 0, 0);
            motion.flipAnticipationEndMs = 0;
            motion.flipReleaseBoostPending = false;
            return;
          }

          motion.flipAnticipationEndMs = performance.now() + FLIP_ANTICIPATION_MS;
          motion.flipReleaseBoostPending = true;
          flipHopSpring.velocity = Math.max(flipHopSpring.velocity + 2.45, 2.55);
          impulseRotXSpring.velocity -= 0.72;
        },
        setKeyboardOpen: (open) => {
          container.dataset.keyboardOpen = open ? '1' : '0';
          if (motion.keyboardOpen === open) return;
          const prevOpen = motion.keyboardOpen;
          motion.keyboardOpen = open;

          if (
            open &&
            (motion.phase === 'initial-delay' ||
              motion.phase === 'entering' ||
              motion.phase === 'waiting-splash')
          ) {
            if (motion.phase === 'initial-delay' || motion.phase === 'waiting-splash') {
              placeAtEntranceStartPose();
              ySpring.velocity = 2.8;
            }
            if (coinLaunch.active) {
              coinLaunch.active = false;
              coinLaunch.dockStarted = true;
              coinLaunch.doneFired = true;
              snapDockedCoinToHeader(open);
              emitSplashStage('done');
            }
            setPhase('docked');
          }

          if (reducedMotion) {
            if (!open && prevOpen) {
              leatherFoley.playLeatherSeat(0.85);
              const ev = leatherFoley.getLastEvent();
              if (ev) container.dataset.lastFoley = ev;
            }
            snapSpring(ySpring, open ? computeLiftedY() : dockedY, 0);
            snapSpring(zSpring, open ? LIFT_PULL_Z : 0, 0);
            snapSpring(scaleSpring, open ? LIFT_SCALE : 1.0, 0);
            snapSpring(cornerMorphSpring, open ? 1.0 : 0.0, 0);
            snapSpring(rotXSpring, 0, 0);
            snapSpring(rotZSpring, 0, 0);
            motion.glideAudioFired = false;
            motion.seatAudioPending = false;
            return;
          }

          if (open && !prevOpen) {
            leatherFoley.playCardSlide(true);
            const ev = leatherFoley.getLastEvent();
            if (ev) container.dataset.lastFoley = ev;
            motion.glideAudioFired = false;
            motion.seatAudioPending = false;
          } else if (!open && prevOpen) {
            motion.glideAudioFired = false;
            motion.seatAudioPending = true;
          }
        },
        setPlatform: (platform) => {
          activePlatform = platform;
          container.dataset.platform = platform;
          requestAnimationFrame(updateFraming);
        },
        setCompactHeader: (compact) => {
          compactHeader = compact;
        },
        setInspectHidden: (hidden) => {
          if (hidden && coinLaunch.active) {
            coinLaunch.active = false;
            coinLaunch.dockStarted = true;
            coinLaunch.doneFired = true;
            snapDockedCoinToHeader(false);
            emitSplashStage('done');
            if (motion.phase === 'waiting-splash' || motion.phase === 'initial-delay') {
              placeAtEntranceStartPose();
              setPhase('docked');
            }
          }
          if (motion.inspectHidden === hidden) return;
          motion.inspectHidden = hidden;
          container.dataset.inspectHidden = hidden ? '1' : '0';
          if (reducedMotion && motion.phase === 'docked') {
            snapSpring(ySpring, hidden || voiceState.active ? computeOffscreenY() : dockedY, 0);
            snapSpring(zSpring, hidden || voiceState.active ? -0.35 : 0, 0);
          } else if (hidden && motion.phase === 'docked') {
            ySpring.velocity = Math.min(ySpring.velocity, -2.6);
          } else if (!hidden && !voiceState.active && motion.phase === 'docked') {
            ySpring.velocity = Math.max(ySpring.velocity, 2.2);
          }
        },
        setVoiceStage: (active) => {
          if (voiceState.active === active) return;
          voiceState.active = active;
          container.dataset.voiceStage = active ? '1' : '0';

          if (active) {
            if (coinLaunch.active) {
              coinLaunch.active = false;
              coinLaunch.dockStarted = true;
              coinLaunch.doneFired = true;
              snapDockedCoinToHeader(false);
              emitSplashStage('done');
              if (motion.phase === 'waiting-splash' || motion.phase === 'initial-delay') {
                placeAtEntranceStartPose();
                setPhase('docked');
              }
            }
            if (reducedMotion) {
              const pose = computeDockedCoinPose(false);
              snapSpring(coinYSpring, visibleHeight * 0.055, 0);
              snapSpring(coinZSpring, 0.28, 0);
              snapSpring(coinScaleSpring, pose.scale * 2.42, 0);
              if (motion.phase === 'docked') {
                snapSpring(ySpring, computeOffscreenY(), 0);
                snapSpring(zSpring, -0.35, 0);
              }
            } else {
              // Smooth spatial detachment: coin glides down into center hero, docked card glides offscreen in unison (~380ms)
              coinYSpring.velocity = Math.min(coinYSpring.velocity, -2.0);
              coinScaleSpring.velocity = Math.max(coinScaleSpring.velocity, 0.75);
              coinRotXSpring.velocity -= 0.75;
              if (motion.phase === 'docked') {
                ySpring.velocity = Math.min(ySpring.velocity, -4.4);
              }
            }
          } else {
            voiceState.listening = false;
            voiceState.targetAmp = 0;
            voiceState.celebrationGlow = 0;
            if (reducedMotion) {
              const pose = computeDockedCoinPose(motion.keyboardOpen);
              snapSpring(coinYSpring, pose.y, 0);
              snapSpring(coinZSpring, HALF_T, 0);
              snapSpring(coinScaleSpring, pose.scale, 0);
              snapSpring(voiceAmpSpring, 0, 0);
              if (motion.phase === 'docked' && !motion.inspectHidden) {
                snapSpring(ySpring, motion.keyboardOpen ? computeLiftedY() : dockedY, 0);
                snapSpring(zSpring, motion.keyboardOpen ? LIFT_PULL_Z : 0, 0);
              }
            } else {
              coinYSpring.velocity = Math.max(coinYSpring.velocity, 2.2);
              if (motion.phase === 'docked' && !motion.inspectHidden) {
                ySpring.velocity = Math.max(ySpring.velocity, 2.6);
              }
            }
          }
        },
        setVoiceListening: (listening) => {
          voiceState.listening = listening;
          if (!listening) {
            voiceState.targetAmp = 0;
            voiceState.targetLow = 0;
            voiceState.targetMid = 0;
            voiceState.targetHigh = 0;
          }
        },
        setVoiceAmplitude: (amplitude, low = amplitude, mid = amplitude, high = amplitude, isPeak = false) => {
          voiceState.targetAmp = THREE.MathUtils.clamp(amplitude, 0, 1);
          voiceState.targetLow = THREE.MathUtils.clamp(low, 0, 1);
          voiceState.targetMid = THREE.MathUtils.clamp(mid, 0, 1);
          voiceState.targetHigh = THREE.MathUtils.clamp(high, 0, 1);
          if (isPeak) {
            voiceState.peakFlare = 1.0;
          }
        },
        triggerVoiceCoinPress: () => {
          if (!voiceState.active) return;
          if (reducedMotion) {
            snapSpring(voicePressSpring, 1.0, 0);
            return;
          }
          // Tactile physical spring press-down & rebound: 1.0 -> 0.92 -> 1.04 -> 1.0
          snapSpring(voicePressSpring, 0.92, 1.38);
          coinZSpring.velocity -= 1.05;
          coinRotXSpring.velocity += 0.78;
          voiceState.peakFlare = Math.max(voiceState.peakFlare, 0.75);
        },
        triggerVoiceCelebrationFlip: () => {
          if (!voiceState.active) return;
          voiceState.celebrationTurns += 1;
          voiceState.celebrationGlow = 1.0;
          voiceState.peakFlare = 1.0;
          if (reducedMotion) {
            snapSpring(
              coinRotYSpring,
              (coinLaunch.flipped ? Math.PI : 0) + voiceState.celebrationTurns * Math.PI * 2,
              0,
            );
            return;
          }
          coinRotYSpring.velocity += 8.2;
          coinHopSpring.velocity = Math.max(coinHopSpring.velocity + 1.9, 2.15);
          coinRotXSpring.velocity -= 1.35;
          snapSpring(voicePressSpring, 1.06, 0.6);
        },
        setPinScratchStage: (active) => {
          if (pinScratchState.active === active) return;
          pinScratchState.active = active;
          container.dataset.pinScratchStage = active ? '1' : '0';

          // Always clear transient stage flip & hollow states when entering or leaving Beat 4A
          pinScratchState.stageFlipActive = false;
          pinScratchState.stageFlipOnMid = null;
          pinScratchState.hollowActive = false;
          pinScratchState.hollowOnResetFoil = null;
          pinScratchState.hollowOnComplete = null;
          pinScratchState.stageFlipTurns = 0;

          if (active) {
            if (coinLaunch.active) {
              coinLaunch.active = false;
              coinLaunch.dockStarted = true;
              coinLaunch.doneFired = true;
              snapDockedCoinToHeader(false);
              emitSplashStage('done');
              if (motion.phase === 'waiting-splash' || motion.phase === 'initial-delay') {
                placeAtEntranceStartPose();
                setPhase('docked');
              }
            }
            pinScratchState.revealShine = 0;
            if (reducedMotion) {
              const worldPerPx = visibleHeight / Math.max(1, containerHeightPx);
              const pinZ = 0.24;
              const perspRatio = Math.max(0.5, (baseCamZ - pinZ) / Math.max(0.5, baseCamZ));
              const pinScale =
                ((PIN_HERO_COIN_DIAMETER_PX * worldPerPx) / (2 * COIN_RADIUS)) * perspRatio;
              snapSpring(coinYSpring, visibleHeight * 0.165, 0);
              snapSpring(coinZSpring, pinZ, 0);
              snapSpring(coinScaleSpring, pinScale, 0);
            } else {
              coinScaleSpring.velocity = Math.max(coinScaleSpring.velocity, 0.9);
            }
          } else {
            pinScratchState.revealShine = 0;
            if (!voiceState.active && !reducedMotion) {
              coinYSpring.velocity = Math.max(coinYSpring.velocity, 2.0);
            }
          }
        },
        triggerPinScratchRecoil: (dirX, dirY) => {
          if (!pinScratchState.active || reducedMotion) return;
          // Tactile directional scrape nudge along the scratch trajectory
          coinRotYSpring.velocity += THREE.MathUtils.clamp(dirX, -1.5, 1.5) * 2.1;
          coinRotXSpring.velocity -= THREE.MathUtils.clamp(dirY, -1.5, 1.5) * 1.85;
          coinZSpring.velocity -= 0.55;
          snapSpring(voicePressSpring, 0.972, 0.65);
        },
        triggerPinRevealShine: () => {
          if (!pinScratchState.active) return;
          pinScratchState.revealShine = 1.0;
          if (reducedMotion) return;
          // Celebratory spring micro-hop (scale: 1.0 -> 1.08 -> 1.0) + crisp golden tilt glint
          snapSpring(voicePressSpring, 1.08, 0.25);
          coinHopSpring.velocity = Math.max(coinHopSpring.velocity + 0.95, 1.15);
          coinRotYSpring.velocity += 2.2;
          coinRotXSpring.velocity -= 0.7;
        },
        triggerPinStageFlip: (onMidFlip) => {
          if (!pinScratchState.active) {
            onMidFlip?.();
            return;
          }
          const fromRad =
            (coinLaunch.flipped ? Math.PI : 0) +
            voiceState.celebrationTurns * Math.PI * 2 +
            pinScratchState.stageFlipTurns * Math.PI;
          pinScratchState.stageFlipTurns += 1;
          const toRad = fromRad + Math.PI;

          if (reducedMotion) {
            snapSpring(coinRotYSpring, toRad, 0);
            onMidFlip?.();
            return;
          }

          pinScratchState.stageFlipActive = true;
          pinScratchState.stageFlipElapsedMs = 0;
          pinScratchState.stageFlipDurationMs = 340;
          pinScratchState.stageFlipFromRad = fromRad;
          pinScratchState.stageFlipToRad = toRad;
          pinScratchState.stageFlipMidFired = false;
          pinScratchState.stageFlipOnMid = onMidFlip ?? null;
          leatherFoley.playCardSlide(true);
        },
        triggerPinMismatchHollow: (onResetFoil, onComplete) => {
          if (!pinScratchState.active) {
            onResetFoil?.();
            onComplete?.();
            return;
          }
          pinScratchState.stageFlipActive = false;
          pinScratchState.stageFlipOnMid = null;
          pinScratchState.revealShine = 0;

          if (reducedMotion) {
            pinScratchState.stageFlipTurns = 0;
            onResetFoil?.();
            onComplete?.();
            return;
          }

          pinScratchState.hollowActive = true;
          pinScratchState.hollowElapsedMs = 0;
          pinScratchState.hollowOpenSoundFired = false;
          pinScratchState.hollowDropSoundFired = false;
          pinScratchState.hollowShutSoundFired = false;
          pinScratchState.hollowFoilResetFired = false;
          pinScratchState.hollowFreshArrived = false;
          pinScratchState.hollowOnResetFoil = onResetFoil ?? null;
          pinScratchState.hollowOnComplete = onComplete ?? null;
        },
        hitTestHeroCoin: (clientX, clientY) => {
          if (!voiceState.active) return false;
          const rect = container.getBoundingClientRect();
          if (rect.width <= 1 || rect.height <= 1) return false;
          const localX = clientX - rect.left;
          const localY = clientY - rect.top;
          _coinNdc.set((localX / rect.width) * 2 - 1, -(localY / rect.height) * 2 + 1);
          _coinRaycaster.setFromCamera(_coinNdc, camera);
          const hits = _coinRaycaster.intersectObject(tiyinCoin.group, true);
          if (hits.length > 0) return true;
          const anchor = coinAnchorPropRef.current?.current;
          if (anchor && anchor.valid) {
            const dist = Math.hypot(localX - anchor.cx, localY - anchor.cy);
            return dist <= anchor.radiusPx * 1.28;
          }
          return false;
        },
        replayAppear: () => {
          motion.flipped = false;
          motion.inspectHidden = false;
          voiceState.active = false;
          voiceState.listening = false;
          voiceState.targetAmp = 0;
          voiceState.celebrationGlow = 0;
          voiceState.celebrationTurns = 0;
          pinScratchState.active = false;
          pinScratchState.revealShine = 0;
          pinScratchState.stageFlipTurns = 0;
          pinScratchState.stageFlipActive = false;
          pinScratchState.hollowActive = false;
          snapSpring(voiceAmpSpring, 0, 0);
          motion.flipAnticipationEndMs = 0;
          motion.flipReleaseBoostPending = false;
          container.dataset.flipped = '0';
          container.dataset.inspectHidden = '0';
          container.dataset.voiceStage = '0';

          motion.keyboardOpen = false;
          motion.glideAudioFired = false;
          motion.seatAudioPending = false;
          container.dataset.keyboardOpen = '0';

          motion.pendingSwappedCb = null;
          motion.pendingReadyCb = null;
          cardRig.resetToBlankStage0();
          cardRig.syncValues('', '', '', null, true);

          if (coinLaunch.active) {
            coinLaunch.active = false;
            coinLaunch.dockStarted = true;
            coinLaunch.doneFired = true;
            snapDockedCoinToHeader(false);
            emitSplashStage('done');
          }

          if (reducedMotion) {
            snapSpring(ySpring, dockedY, 0);
            snapSpring(zSpring, 0, 0);
            snapSpring(scaleSpring, 1.0, 0);
            snapSpring(rotXSpring, 0, 0);
            snapSpring(rotYSpring, 0, 0);
            snapSpring(rotZSpring, 0, 0);
            snapSpring(cornerMorphSpring, 0, 0);
            setPhase('docked');
            onAppearCompleteRef.current?.();
            return;
          }

          placeAtEntranceStartPose();
          setPhase('initial-delay');
        },
        replayLaunch: () => {
          motion.flipped = false;
          motion.inspectHidden = false;
          voiceState.active = false;
          voiceState.listening = false;
          voiceState.targetAmp = 0;
          voiceState.celebrationGlow = 0;
          voiceState.celebrationTurns = 0;
          pinScratchState.active = false;
          pinScratchState.revealShine = 0;
          pinScratchState.stageFlipTurns = 0;
          pinScratchState.stageFlipActive = false;
          pinScratchState.hollowActive = false;
          snapSpring(voiceAmpSpring, 0, 0);
          motion.flipAnticipationEndMs = 0;
          motion.flipReleaseBoostPending = false;
          container.dataset.flipped = '0';
          container.dataset.inspectHidden = '0';
          container.dataset.voiceStage = '0';

          motion.keyboardOpen = false;
          motion.glideAudioFired = false;
          motion.seatAudioPending = false;
          container.dataset.keyboardOpen = '0';

          motion.pendingSwappedCb = null;
          motion.pendingReadyCb = null;
          cardRig.resetToBlankStage0();
          cardRig.syncValues('', '', '', null, true);

          if (reducedMotion) {
            coinLaunch.active = false;
            coinLaunch.dockStarted = true;
            coinLaunch.doneFired = true;
            snapDockedCoinToHeader(false);
            emitSplashStage('done');
            snapSpring(ySpring, dockedY, 0);
            snapSpring(zSpring, 0, 0);
            snapSpring(scaleSpring, 1.0, 0);
            setPhase('docked');
            onAppearCompleteRef.current?.();
            return;
          }

          startCoinOnlyLaunch();
        },
        flipDockedCoin: () => {
          if (!coinLaunch.dockStarted) return;
          coinLaunch.flipped = !coinLaunch.flipped;
          container.dataset.coinFlipped = coinLaunch.flipped ? '1' : '0';
          if (reducedMotion) {
            snapSpring(
              coinRotYSpring,
              (coinLaunch.flipped ? Math.PI : 0) + voiceState.celebrationTurns * Math.PI * 2,
              0,
            );
            return;
          }
          coinRotYSpring.velocity += coinLaunch.flipped ? 3.4 : -3.4;
          coinHopSpring.velocity = Math.max(coinHopSpring.velocity + 1.5, 1.65);
          coinRotXSpring.velocity -= 1.35;
        },
        prepareHandoffToWallet: () => {
          // Capture exact live world pose (locked front-facing) for zero-flicker handoff to WalletBackdropScene3D
          const liveRotY =
            Math.abs(cardRig.group.rotation.y) < 0.45 ? cardRig.group.rotation.y : 0;
          const handoffPose: CardHandoffPose = {
            pos: [cardRig.group.position.x, cardRig.group.position.y, cardRig.group.position.z],
            rot: [cardRig.group.rotation.x, liveRotY, cardRig.group.rotation.z],
            scale: Math.max(0.55, cardRig.group.scale.x),
          };

          motion.seatAudioPending = false;
          motion.glideAudioFired = false;
          motion.flipped = false;
          motion.flipAnticipationEndMs = 0;
          motion.flipReleaseBoostPending = false;
          container.dataset.flipped = '0';

          // Immediately hide & reset foreground active card offscreen below bottom bezel
          cardRig.group.visible = false;
          cardRig.resetToBlankStage0();
          cardRig.syncValues('', '', '', null, true);
          placeAtEntranceStartPose();
          setPhase('flying-to-wallet');

          // Immediately flush one clear frame of the hidden active card so there is ZERO double-card overlap frame
          renderer.render(scene, camera);

          return handoffPose;
        },
        spawnNextBlankCard: () => {
          if (motion.phase !== 'flying-to-wallet') return;
          if (reducedMotion) {
            cardRig.resetToBlankStage0();
            cardRig.syncValues('', '', '', null, true);
            snapSpring(ySpring, dockedY, 0);
            snapSpring(zSpring, 0, 0);
            snapSpring(scaleSpring, 1.0, 0);
            snapSpring(cornerMorphSpring, 0, 0);
            setPhase('docked');
            onAppearCompleteRef.current?.();
            return;
          }
          placeAtEntranceStartPose();
          launchEntranceSpring();
        },
        transitionForDemoBank: (onSwappedToBlank, onReadyToType) => {
          motion.flipped = false;
          motion.flipAnticipationEndMs = 0;
          motion.flipReleaseBoostPending = false;
          container.dataset.flipped = '0';

          if (coinLaunch.active) {
            coinLaunch.active = false;
            coinLaunch.dockStarted = true;
            coinLaunch.doneFired = true;
            snapDockedCoinToHeader(motion.keyboardOpen);
            emitSplashStage('done');
          }

          if (reducedMotion) {
            cardRig.resetToBlankStage0();
            cardRig.syncValues('', '', '', 'number', true);
            onSwappedToBlank();
            snapSpring(ySpring, motion.keyboardOpen ? computeLiftedY() : dockedY, 0);
            snapSpring(zSpring, motion.keyboardOpen ? LIFT_PULL_Z : 0, 0);
            snapSpring(scaleSpring, motion.keyboardOpen ? LIFT_SCALE : 1.0, 0);
            snapSpring(cornerMorphSpring, motion.keyboardOpen ? 1.0 : 0.0, 0);
            snapSpring(rotXSpring, 0, 0);
            snapSpring(rotYSpring, 0, 0);
            snapSpring(rotZSpring, 0, 0);
            setPhase('docked');
            onReadyToType();
            return;
          }

          motion.pendingSwappedCb = onSwappedToBlank;
          motion.pendingReadyCb = onReadyToType;
          setPhase('exiting');
          ySpring.velocity -= 4.2;
        },
        cancelPendingTransition: () => {
          motion.pendingSwappedCb = null;
          motion.pendingReadyCb = null;
        },
        triggerMicroPress: () => {
          if (reducedMotion) return;
          if (performance.now() - motion.lastSyncImpulseMs < 22) return;
          impulseZSpring.velocity -= 0.52;
        },
        resetImmediate: () => {
          motion.flipped = false;
          motion.inspectHidden = false;
          voiceState.active = false;
          voiceState.listening = false;
          voiceState.targetAmp = 0;
          voiceState.targetLow = 0;
          voiceState.targetMid = 0;
          voiceState.targetHigh = 0;
          voiceState.peakFlare = 0;
          voiceState.celebrationGlow = 0;
          voiceState.celebrationTurns = 0;
          snapSpring(voiceAmpSpring, 0, 0);
          snapSpring(voicePressSpring, 1.0, 0);
          motion.flipAnticipationEndMs = 0;
          motion.flipReleaseBoostPending = false;
          container.dataset.flipped = '0';
          container.dataset.inspectHidden = '0';
          container.dataset.voiceStage = '0';
          motion.pendingSwappedCb = null;
          motion.pendingReadyCb = null;
          if (coinLaunch.active) {
            coinLaunch.active = false;
            coinLaunch.dockStarted = true;
            coinLaunch.doneFired = true;
            snapDockedCoinToHeader(motion.keyboardOpen);
            emitSplashStage('done');
          }
          cardRig.resetToBlankStage0();
          cardRig.syncValues('', '', '', null, true);
          snapSpring(ySpring, motion.keyboardOpen ? computeLiftedY() : dockedY, 0);
          snapSpring(zSpring, motion.keyboardOpen ? LIFT_PULL_Z : 0, 0);
          snapSpring(scaleSpring, motion.keyboardOpen ? LIFT_SCALE : 1.0, 0);
          snapSpring(cornerMorphSpring, motion.keyboardOpen ? 1.0 : 0.0, 0);
          snapSpring(rotXSpring, 0, 0);
          snapSpring(rotYSpring, 0, 0);
          snapSpring(rotZSpring, 0, 0);
          snapSpring(flipHopSpring, 0, 0);
          snapSpring(impulseZSpring, 0, 0);
          snapSpring(impulseRotXSpring, 0, 0);
          snapSpring(impulseRotYSpring, 0, 0);
          snapSpring(impulseRotZSpring, 0, 0);
          setPhase('docked');
        },
      };

      cardRig.syncValues('', '', '', null, true);
      if (reducedMotion) {
        onAppearCompleteRef.current?.();
      }

      if (!isSoftwareGl) {
        renderer.compile(scene, camera);
      }

      let frameId = 0;
      let lastTime = performance.now();

      function afterDraw(cb: () => void) {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (!sync) {
          frameId = window.setTimeout(cb, 45);
          return;
        }
        gl.flush();
        const poll = () => {
          if (disposed) {
            gl.deleteSync(sync);
            return;
          }
          const status = gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (status === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 5);
          } else {
            gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 45);
          }
        };
        frameId = window.setTimeout(poll, 5);
      }

      let isPausedIdle = false;
      const tick = () => {
        if (disposed) return;
        if (pausedPropRef.current) {
          isPausedIdle = true;
          return;
        }

        const now = performance.now();
        const rawDtSec = Math.max(0.001, (now - lastTime) / 1000);
        const dt = Math.min(isSoftwareGl ? 0.35 : 0.05, rawDtSec);
        const dtMs = dt * 1000;
        lastTime = now;
        const tSec = now * 0.001;

        const liftedY = computeLiftedY();
        const offscreenY = computeOffscreenY();
        const dockedCoinPose = computeDockedCoinPose(motion.keyboardOpen);

        // ===== 0. Clean Coin-Only Flip Launch (~0.95s) & Docked 44px 1 Tiyin Header Badge =====
        camera.position.set(0, 0, baseCamZ);
        camera.lookAt(0, 0, 0);

        let coinGlintIntensity = 0;
        let coinGlintProgress = 0;

        if (coinLaunch.active) {
          coinLaunch.elapsedSec += dt;
          const e = coinLaunch.elapsedSec;

          if (e < LAUNCH_FLIP_END_SEC) {
            // 0.00s -> 0.52s: Hero 1 Tiyin coin launches upward from center doing 2 crisp 3D flips
            const u = e / LAUNCH_FLIP_END_SEC;
            const flipEase = easeOutQuart(u);
            const arcY = -0.35 + Math.sin(Math.PI * Math.pow(u, 0.78)) * 0.92 + u * 0.43;
            const targetSc =
              u < 0.42
                ? THREE.MathUtils.lerp(0.45, 1.15, easeOutCubic(u / 0.42))
                : THREE.MathUtils.lerp(1.15, 1.0, easeInOutCubic((u - 0.42) / 0.58));

            snapSpring(coinYSpring, arcY, 0);
            snapSpring(coinZSpring, 0.52 + Math.sin(Math.PI * u) * 0.34, 0);
            snapSpring(coinScaleSpring, targetSc, 0);
            // 2 full crisp flips (-4*PI -> 0) clearly showcasing the Uzbekistan State Emblem reverse before snapping onto 1 TIYIN 1994
            snapSpring(coinRotXSpring, THREE.MathUtils.lerp(-4 * Math.PI, 0, flipEase), 0);
            snapSpring(
              coinRotYSpring,
              Math.sin(u * Math.PI * 2) * 0.38 * (1 - u * 0.7),
              0,
            );

            coinGlintProgress = u;
            coinGlintIntensity = Math.sin(Math.PI * u) * 1.1;
          } else {
            if (!coinLaunch.dockStarted) {
              coinLaunch.dockStarted = true;
              coinRotXSpring.velocity += 1.4;
            }
            if (e >= LAUNCH_CARD_RISE_SEC && !coinLaunch.cardLaunchFired) {
              coinLaunch.cardLaunchFired = true;
              if (motion.phase === 'waiting-splash') {
                launchEntranceSpring();
              }
            }
            if (e >= LAUNCH_HEADER_READY_SEC && !coinLaunch.headerFired) {
              coinLaunch.headerFired = true;
              emitSplashStage('header-ready');
            }
            if (e >= LAUNCH_DONE_SEC && !coinLaunch.doneFired) {
              coinLaunch.doneFired = true;
              coinLaunch.active = false;
              emitSplashStage('done');
            }
          }
        }

        // ===== Step 3 Living 3D 1 Tiyin Hero Coin Physics, Orbiting Gold Key Light & Screen Anchor =====
        const ampTarget = voiceState.active && voiceState.listening ? voiceState.targetAmp : 0;
        stepSpring(voiceAmpSpring, ampTarget, 230, 18.5, dt);
        // Tactile press dip (0.92) rebounds cleanly through ~1.04 back to 1.0 so QUIET stays 1.01-1.03 while LOUD punches 1.04-1.13
        stepSpring(voicePressSpring, 1.0, 260, 15.5, dt);
        const smoothVoiceAmp = THREE.MathUtils.clamp(voiceAmpSpring.value, 0, 1);
        voiceState.speechPhase += dt * (voiceState.listening ? 2.6 + smoothVoiceAmp * 6.8 : 1.15);
        voiceState.celebrationGlow = Math.max(0, voiceState.celebrationGlow - dt * 1.65);
        voiceState.peakFlare = Math.max(0, voiceState.peakFlare - dt * 2.8);
        pinScratchState.revealShine = Math.max(0, pinScratchState.revealShine - dt * 2.1);

        // Beat 4A transient choreography overrides (180-deg Stage 1->2 Y-flip & 1100ms Mechanical Iris Vault Drop)
        const worldPerPxNow = visibleHeight / Math.max(1, containerHeightPx);
        const pinZConst = 0.24;
        const pinPerspRatio = Math.max(0.5, (baseCamZ - pinZConst) / Math.max(0.5, baseCamZ));
        const pinHeroYNow = visibleHeight * 0.165;
        const pinHeroScaleNow =
          ((PIN_HERO_COIN_DIAMETER_PX * worldPerPxNow) / (2 * COIN_RADIUS)) * pinPerspRatio;

        let pinOffsetXWorld = 0;
        let pinOffsetYWorld = 0;
        let pinOffsetZWorld = 0;
        let pinOverrideRotX: number | null = null;
        let pinOverrideRotY: number | null = null;
        let pinExtraRotZ = 0;
        let pinScaleMult = 1;
        let pinBrightness = 1;
        let pinOpacity = 1;
        let pinDarken = 0;
        let pinCoinHidden = false;
        let irisOpen = 0;
        let irisClipActive = false;

        if (pinScratchState.active && pinScratchState.stageFlipActive) {
          pinScratchState.stageFlipElapsedMs += dtMs;
          const u = Math.min(1, pinScratchState.stageFlipElapsedMs / pinScratchState.stageFlipDurationMs);
          const eased = easeInOutCubic(u);
          const flipAngle = THREE.MathUtils.lerp(
            pinScratchState.stageFlipFromRad,
            pinScratchState.stageFlipToRad,
            eased,
          );
          pinOverrideRotY = flipAngle;
          snapSpring(coinRotYSpring, flipAngle, 0);
          pinOffsetZWorld = Math.sin(Math.PI * u) * 0.16;
          pinOffsetYWorld = Math.sin(Math.PI * u) * 0.055;

          if (u >= 0.5 && !pinScratchState.stageFlipMidFired) {
            pinScratchState.stageFlipMidFired = true;
            const midCb = pinScratchState.stageFlipOnMid;
            pinScratchState.stageFlipOnMid = null;
            midCb?.();
          }
          if (u >= 1) {
            pinScratchState.stageFlipActive = false;
            snapSpring(coinRotYSpring, pinScratchState.stageFlipToRad, 0);
          }
        }

        if (pinScratchState.active && pinScratchState.hollowActive) {
          pinScratchState.hollowElapsedMs += dtMs;
          const eMs = pinScratchState.hollowElapsedMs;
          const baseRotY =
            (coinLaunch.flipped ? Math.PI : 0) +
            voiceState.celebrationTurns * Math.PI * 2 +
            pinScratchState.stageFlipTurns * Math.PI;

          if (eMs < 220) {
            // Beat 1 (0ms -> 220ms): Crisp +-7px damped coin shudder + 8 iris blades twist open (200ms cubic-bezier(0.22, 1, 0.36, 1))
            if (!pinScratchState.hollowOpenSoundFired) {
              pinScratchState.hollowOpenSoundFired = true;
              leatherFoley.playIrisOpen();
            }

            const u1 = eMs / 220;
            const rattlePx = Math.sin(u1 * Math.PI * 6.5) * 7.2 * (1 - u1 * 0.58);
            pinOffsetXWorld = rattlePx * worldPerPxNow * pinPerspRatio;
            pinExtraRotZ = -rattlePx * 0.0085;

            const uOpen = Math.min(1, eMs / 200);
            irisOpen = evalCubicBezier(0.22, 1, 0.36, 1, uOpen);
            irisClipActive = false;
          } else if (eMs < 620) {
            // Beat 2 (220ms -> 620ms): Strict circular iris clip mask + heavy 3D tumble deep into the dark obsidian pit
            irisOpen = 1;
            irisClipActive = true;

            if (eMs >= 240 && !pinScratchState.hollowDropSoundFired) {
              pinScratchState.hollowDropSoundFired = true;
              leatherFoley.playVaultDropEcho();
            }

            const u2 = (eMs - 220) / 400;
            const gravityEase = Math.pow(u2, 2.15); // Heavy ease-in gravitational acceleration into depth
            const tumbleEase = Math.pow(u2, 1.32);

            // Sharp 3D tumble: rotX: 0 -> +65 deg, rotY: 0 -> -45 deg, rotZ: 0 -> +28 deg
            pinOverrideRotX = tumbleEase * ((65 * Math.PI) / 180);
            pinOverrideRotY = baseRotY - tumbleEase * ((45 * Math.PI) / 180);
            pinExtraRotZ = tumbleEase * ((28 * Math.PI) / 180);

            // Accelerate deep into shadowed vault: scale 1.0 -> 0.36, slight downward Y-drift +22px, Z retreat
            pinScaleMult = THREE.MathUtils.lerp(1.0, 0.36, gravityEase);
            pinOffsetYWorld = -22 * worldPerPxNow * pinPerspRatio * gravityEase;
            pinOffsetZWorld = -0.52 * gravityEase;

            // Progressively darken (brightness 1.0 -> 0.12) & fade out (opacity 1.0 -> 0.0) into the void
            pinBrightness = THREE.MathUtils.lerp(1.0, 0.12, Math.pow(u2, 1.15));
            pinDarken = 1 - pinBrightness;
            pinOpacity =
              u2 < 0.42
                ? 1.0
                : Math.max(0, 1.0 - easeInOutCubic(Math.min(1, (u2 - 0.42) / 0.54)));

            if (pinOpacity <= 0.005) {
              pinCoinHidden = true;
            }
          } else if (eMs < 820) {
            // Beat 3 (620ms -> 820ms): 8 mechanical blades twist rapidly inward & snap shut (180ms cubic-bezier(0.32, 0, 0.2, 1))
            pinCoinHidden = true;
            pinOpacity = 0;
            irisClipActive = false;

            const uClose = Math.min(1, (eMs - 620) / 180);
            irisOpen = Math.max(0, 1 - evalCubicBezier(0.32, 0, 0.2, 1, uClose));

            if (eMs >= 765 && !pinScratchState.hollowShutSoundFired) {
              pinScratchState.hollowShutSoundFired = true;
              leatherFoley.playIrisSnapShut();
            }

            if (eMs >= 780 && !pinScratchState.hollowFoilResetFired) {
              pinScratchState.hollowFoilResetFired = true;
              pinScratchState.stageFlipTurns = 0;
              const resetCb = pinScratchState.hollowOnResetFoil;
              pinScratchState.hollowOnResetFoil = null;
              resetCb?.();
            }
          } else {
            // Beat 4 (820ms -> 1100ms): Iris sealed into pure #FAFAFC white; fresh silver-coated coin ejects smoothly
            irisOpen = 0;
            irisClipActive = false;

            if (!pinScratchState.hollowFoilResetFired) {
              pinScratchState.hollowFoilResetFired = true;
              pinScratchState.stageFlipTurns = 0;
              const resetCb = pinScratchState.hollowOnResetFoil;
              pinScratchState.hollowOnResetFoil = null;
              resetCb?.();
            }

            if (!pinScratchState.hollowFreshArrived) {
              pinScratchState.hollowFreshArrived = true;
              const ejectStartY = pinHeroYNow - 14 * worldPerPxNow * pinPerspRatio;
              snapSpring(coinYSpring, ejectStartY, 1.55);
              snapSpring(coinZSpring, pinZConst - 0.1, 1.25);
              snapSpring(coinScaleSpring, pinHeroScaleNow, 0);
              // Dimensionless spring overshoot: 0.74 -> ~1.05 -> 1.0 regardless of viewport scale
              snapSpring(voicePressSpring, 0.74, 0.55);
              snapSpring(coinRotXSpring, (20 * Math.PI) / 180, -1.25);
              snapSpring(
                coinRotYSpring,
                (coinLaunch.flipped ? Math.PI : 0) + voiceState.celebrationTurns * Math.PI * 2,
                0,
              );
            }

            pinCoinHidden = false;
            pinBrightness = 1;
            pinOpacity = 1;

            if (eMs >= 1100) {
              pinScratchState.hollowActive = false;
              const doneCb = pinScratchState.hollowOnComplete;
              pinScratchState.hollowOnComplete = null;
              doneCb?.();
            }
          }
        }

        if (coinLaunch.dockStarted) {
          const heroY = visibleHeight * 0.05;
          const heroScale = dockedCoinPose.scale * 2.48;
          const pinZ = pinZConst;
          const pinHeroY = pinHeroYNow;
          const pinHeroScale = pinHeroScaleNow;

          // QUIET (<0.30): 1.01..1.03 calm; MID (0.30..0.55): 1.03..1.04; LOUD (>=0.55): 1.04..1.13 crisp punch
          let dynamicVoiceScale = 1.0;
          if (voiceState.active && (voiceState.listening || smoothVoiceAmp > 0.005)) {
            if (smoothVoiceAmp < 0.3) {
              dynamicVoiceScale = 1.01 + (smoothVoiceAmp / 0.3) * 0.02;
            } else if (smoothVoiceAmp < 0.55) {
              dynamicVoiceScale = 1.03 + ((smoothVoiceAmp - 0.3) / 0.25) * 0.01;
            } else {
              dynamicVoiceScale = 1.04 + ((smoothVoiceAmp - 0.55) / 0.45) * 0.09;
            }
          }
          const coinScalePulse =
            voiceState.active || pinScratchState.active
              ? voicePressSpring.value * (voiceState.active ? dynamicVoiceScale : 1)
              : 1;

          const idleFloatY =
            voiceState.active && !reducedMotion
              ? Math.sin(tSec * 1.65) * 0.028 * (1 - smoothVoiceAmp * 0.4)
              : pinScratchState.active && !pinScratchState.hollowActive && !reducedMotion
                ? Math.sin(tSec * 1.35) * 0.014
                : 0;
          const targetCoinY = voiceState.active
            ? heroY + idleFloatY
            : pinScratchState.active
              ? pinHeroY + idleFloatY
              : dockedCoinPose.y;
          const targetCoinZ = voiceState.active
            ? 0.28 + smoothVoiceAmp * 0.16
            : pinScratchState.active
              ? pinZ
              : HALF_T;
          const targetCoinScale =
            (voiceState.active
              ? heroScale
              : pinScratchState.active
                ? pinHeroScale
                : dockedCoinPose.scale) * coinScalePulse;
          const targetCoinRotY =
            (coinLaunch.flipped ? Math.PI : 0) +
            voiceState.celebrationTurns * Math.PI * 2 +
            (pinScratchState.active ? pinScratchState.stageFlipTurns * Math.PI : 0);

          const isHeroMode = voiceState.active || pinScratchState.active;
          const coinPosStiff = isHeroMode ? 210 : 265;
          const coinPosDamp = isHeroMode ? 21.5 : 24.5;
          stepSpring(coinYSpring, targetCoinY, coinPosStiff, coinPosDamp, dt);
          stepSpring(coinZSpring, targetCoinZ, isHeroMode ? 205 : 230, isHeroMode ? 20.5 : 22.5, dt);
          stepSpring(
            coinScaleSpring,
            targetCoinScale,
            isHeroMode ? 260 : 245,
            isHeroMode ? 22 : 23,
            dt,
          );
          if (!pinScratchState.stageFlipActive) {
            stepSpring(coinRotYSpring, targetCoinRotY, 175, 16, dt);
          }
          stepSpring(coinRotXSpring, 0, 165, 16, dt);
          stepSpring(coinHopSpring, 0, 220, 16, dt);
        }

        // Subtle living idle breathing tilt (very gentle during PIN scratch so foil stays flush)
        const suppressPinIdle = pinScratchState.hollowActive || pinScratchState.stageFlipActive;
        const coinAmbientY =
          coinLaunch.dockStarted && !reducedMotion && !suppressPinIdle
            ? Math.sin(tSec * (voiceState.active ? 1.1 : 1.05)) *
              (voiceState.active ? 0.052 : pinScratchState.active ? 0.018 : 0.04)
            : 0;
        const coinAmbientX =
          coinLaunch.dockStarted && !reducedMotion && !suppressPinIdle
            ? Math.cos(tSec * (voiceState.active ? 0.88 : 0.85)) *
              (voiceState.active ? 0.052 : pinScratchState.active ? 0.014 : 0.03)
            : 0;

        // Responsive 3D tilt: barely perceptible in QUIET, crisp kinetic tilt in LOUD
        const tiltDrive = smoothVoiceAmp < 0.3 ? smoothVoiceAmp * 0.28 : smoothVoiceAmp * 1.15;
        const voiceTiltX =
          voiceState.active && !reducedMotion
            ? (Math.sin(voiceState.speechPhase * 1.18) * (0.14 + voiceState.targetLow * 0.14) +
                Math.cos(voiceState.speechPhase * 0.64) * (0.06 + voiceState.targetHigh * 0.07)) *
              tiltDrive
            : 0;
        const voiceTiltY =
          voiceState.active && !reducedMotion
            ? (Math.cos(voiceState.speechPhase * 0.96 + 0.5) * (0.18 + voiceState.targetMid * 0.16) +
                Math.sin(voiceState.speechPhase * 1.56) * (0.06 + voiceState.targetHigh * 0.08)) *
              tiltDrive
            : 0;
        const voiceTiltZ =
          voiceState.active && !reducedMotion
            ? Math.sin(voiceState.speechPhase * 0.82) * 0.055 * tiltDrive
            : 0;

        const coinFlipRoll =
          coinLaunch.active && coinLaunch.elapsedSec < LAUNCH_FLIP_END_SEC
            ? Math.sin((coinLaunch.elapsedSec / LAUNCH_FLIP_END_SEC) * Math.PI) * 0.14
            : voiceTiltZ + pinExtraRotZ;

        const coinPosX = pinOffsetXWorld;
        const coinPosY = coinYSpring.value + coinHopSpring.value + pinOffsetYWorld;
        const coinPosZ = coinZSpring.value + pinOffsetZWorld;
        const finalCoinRotX =
          pinOverrideRotX !== null
            ? pinOverrideRotX
            : coinRotXSpring.value + coinAmbientX + voiceTiltX;
        const finalCoinRotY =
          pinOverrideRotY !== null
            ? pinOverrideRotY
            : coinRotYSpring.value + coinAmbientY + voiceTiltY;

        tiyinCoin.setVaultDropAppearance(pinBrightness, pinOpacity);
        tiyinCoin.group.visible = !pinCoinHidden;
        tiyinCoin.group.position.set(coinPosX, coinPosY, coinPosZ);
        tiyinCoin.group.rotation.set(finalCoinRotX, finalCoinRotY, coinFlipRoll);
        const curCoinScale = Math.max(0.01, coinScaleSpring.value * pinScaleMult);
        tiyinCoin.group.scale.setScalar(curCoinScale);

        const isHeroCoinActive = voiceState.active || pinScratchState.active;
        coinShadowMesh.visible = !pinCoinHidden && irisOpen < 0.35;
        coinShadowMesh.position.set(
          coinPosX + (isHeroCoinActive ? 0.015 : 0.02) * curCoinScale,
          coinPosY - (isHeroCoinActive ? 0.125 : 0.075) * curCoinScale,
          coinPosZ - (isHeroCoinActive ? 0.16 : 0.14),
        );
        coinShadowMesh.scale.setScalar(
          curCoinScale * (isHeroCoinActive ? 1.05 + smoothVoiceAmp * 0.06 : 1),
        );
        coinShadowMat.opacity =
          (isHeroCoinActive
            ? 0.26 + smoothVoiceAmp * 0.12
            : coinLaunch.dockStarted
              ? 0.42
              : 0.68) * Math.max(0, 1 - irisOpen * 3.0);

        // Project exact live 3D coin center, rim radius, tumble foreshortening & mechanical iris aperture into shared anchor
        const anchorRef = coinAnchorPropRef.current;
        if (anchorRef && lastCanvasW > 0 && lastCanvasH > 0) {
          if (isHeroCoinActive) {
            _projCenter.set(coinPosX, coinPosY, coinPosZ).project(camera);
            _projEdge
              .set(coinPosX + COIN_RADIUS * curCoinScale, coinPosY, coinPosZ)
              .project(camera);
            const cx = (_projCenter.x * 0.5 + 0.5) * lastCanvasW;
            const cy = (-_projCenter.y * 0.5 + 0.5) * lastCanvasH;
            const edgeX = (_projEdge.x * 0.5 + 0.5) * lastCanvasW;
            anchorRef.current.cx = cx;
            anchorRef.current.cy = cy;
            anchorRef.current.radiusPx = Math.max(12, Math.abs(edgeX - cx));
            anchorRef.current.scaleX = pinScratchState.active
              ? Math.max(0.02, Math.abs(Math.cos(finalCoinRotY)))
              : 1;
            anchorRef.current.scaleY = pinScratchState.active
              ? Math.max(0.06, Math.abs(Math.cos(finalCoinRotX)))
              : 1;
            anchorRef.current.rotZ = pinScratchState.active ? coinFlipRoll : 0;
            // Keep 2D silver foil crisp on flat/slight tilt; softly fade out past steep 52-deg tumble so 3D brass edge gleams cleanly
            anchorRef.current.foilAlpha = pinScratchState.active
              ? THREE.MathUtils.clamp(1 - (Math.abs(finalCoinRotX) - 0.88) / 0.36, 0, 1)
              : 1;
            anchorRef.current.darken = pinDarken;
            anchorRef.current.opacity = pinOpacity;
            anchorRef.current.hidden = pinCoinHidden;
            anchorRef.current.valid = true;

            if (pinScratchState.active && irisOpen > 0.002) {
              // Center mechanical iris aperture (~184px outer housing, ~176px open vault pit) cleanly behind the hero coin
              _projCenter.set(0, pinHeroYNow, pinZConst).project(camera);
              const iCx = (_projCenter.x * 0.5 + 0.5) * lastCanvasW;
              const iCy = (-_projCenter.y * 0.5 + 0.5) * lastCanvasH;
              const baseOuterR = 92; // 184px circular aperture container
              const baseMaxInnerR = 88; // 176px deep circular obsidian vault pit
              anchorRef.current.irisCx = iCx;
              anchorRef.current.irisCy = iCy;
              anchorRef.current.irisOuterR = baseOuterR;
              anchorRef.current.irisInnerR = baseMaxInnerR * irisOpen;
              anchorRef.current.irisOpen = irisOpen;
              anchorRef.current.irisClipActive = irisClipActive;
            } else {
              anchorRef.current.irisOpen = 0;
              anchorRef.current.irisInnerR = 0;
              anchorRef.current.irisClipActive = false;
            }
          } else {
            anchorRef.current.valid = false;
            anchorRef.current.irisOpen = 0;
            anchorRef.current.irisInnerR = 0;
            anchorRef.current.irisClipActive = false;
            anchorRef.current.foilAlpha = 1;
            anchorRef.current.rotZ = 0;
            anchorRef.current.opacity = 1;
            anchorRef.current.hidden = false;
            anchorRef.current.darken = 0;
          }
        }

        // Warm orbiting champagne-gold rim light tuned cleanly for Step 3 Voice & Beat 4A Scratch Reveal
        if (voiceState.active) {
          const orbitAngle = tSec * (voiceState.listening ? 1.8 : 0.72) + voiceState.speechPhase * 0.35;
          const orbitRadius = 3.5;
          voiceRimLight.position.set(
            Math.cos(orbitAngle) * orbitRadius,
            1.35 + Math.sin(orbitAngle * 0.85) * 1.75,
            3.5 + Math.sin(orbitAngle) * 0.65,
          );
          const activeLift = voiceState.listening ? 0.52 : 0.22;
          const peakBoost = voiceState.peakFlare * 1.05 + voiceState.celebrationGlow * 1.35;
          voiceRimLight.intensity = activeLift + smoothVoiceAmp * 1.3 + peakBoost;
          if (voiceState.celebrationGlow > 0.01) {
            coinGlintIntensity = Math.max(coinGlintIntensity, voiceState.celebrationGlow * 1.0);
            coinGlintProgress = 1 - voiceState.celebrationGlow;
          }
          keyLight.intensity = voiceState.listening ? 1.66 + smoothVoiceAmp * 0.16 : 1.55;
          hemiLight.intensity = 0.48;
          rimLeftLight.intensity = 0.42;
        } else if (pinScratchState.active) {
          const shine = pinScratchState.revealShine;
          const pitDim = 1 - pinDarken * 0.78;
          const orbitAngle = tSec * 0.68;
          voiceRimLight.position.set(
            Math.cos(orbitAngle) * 3.4,
            1.55 + Math.sin(orbitAngle) * 1.2,
            3.6,
          );
          voiceRimLight.intensity = (0.28 + shine * 1.65) * pitDim;
          if (shine > 0.01) {
            coinGlintIntensity = Math.max(coinGlintIntensity, Math.sin(Math.PI * shine) * 1.25);
            coinGlintProgress = 1 - shine;
          }
          keyLight.intensity = (1.58 + shine * 0.34) * pitDim;
          hemiLight.intensity = 0.48 * pitDim;
          rimLeftLight.intensity = 0.42 * pitDim;
        } else {
          voiceRimLight.intensity = 0;
          keyLight.intensity = 1.55;
          hemiLight.intensity = 0.48;
          rimLeftLight.intensity = 0.42;
        }

        // ===== 1. Update Active Editable Card Spring Targets =====
        const inFlipAnticipation =
          motion.flipAnticipationEndMs > 0 && now < motion.flipAnticipationEndMs;
        if (motion.flipAnticipationEndMs > 0 && now >= motion.flipAnticipationEndMs) {
          motion.flipAnticipationEndMs = 0;
          if (motion.flipReleaseBoostPending) {
            motion.flipReleaseBoostPending = false;
            rotYSpring.velocity += motion.flipped ? 2.15 : -2.15;
          }
        }

        const cardHiddenOffscreen = motion.inspectHidden || voiceState.active;
        const waitingForFlipToRestore =
          !motion.keyboardOpen &&
          (motion.flipped || inFlipAnticipation || Math.abs(rotYSpring.value) > 0.14);
        const effectiveLifted = !cardHiddenOffscreen && (motion.keyboardOpen || waitingForFlipToRestore);

        let targetY = cardHiddenOffscreen
          ? offscreenY
          : effectiveLifted
            ? liftedY
            : dockedY;
        let targetZ = cardHiddenOffscreen ? -0.32 : effectiveLifted ? LIFT_PULL_Z : 0;
        let targetScale = effectiveLifted ? LIFT_SCALE : 1.0;
        let targetCornerMorph = effectiveLifted ? 1.0 : 0.0;
        let targetRotX = cardHiddenOffscreen ? 0.24 : 0;
        let targetRotZ = 0;
        let targetRotY = cardHiddenOffscreen ? 0 : motion.flipped ? Math.PI : 0;

        let yStiff = effectiveLifted ? 210 : 215;
        let yDamp = effectiveLifted ? 21 : 23.5;
        let zStiff = 205;
        let zDamp = 21.5;
        let rotXStiff = 175;
        let rotXDamp = 19;
        let rotYStiff = 180;
        let rotYDamp = 17;
        let rotZStiff = 165;
        let rotZDamp = 18;

        if (inFlipAnticipation && motion.phase === 'docked') {
          targetRotY = motion.flipped
            ? -FLIP_ANTICIPATION_RAD
            : Math.PI + FLIP_ANTICIPATION_RAD;
          rotYStiff = 320;
          rotYDamp = 20;
        }

        let sweepIntensity = coinGlintIntensity;
        let sweepProgress = coinGlintProgress;

        if (motion.phase === 'waiting-splash' || motion.phase === 'flying-to-wallet') {
          cardRig.group.visible = false;
          placeAtEntranceStartPose();
        } else if (motion.phase === 'initial-delay') {
          cardRig.group.visible = false;
          motion.elapsedMs += dtMs;
          placeAtEntranceStartPose();
          if (motion.elapsedMs >= INITIAL_DELAY_MS) {
            launchEntranceSpring();
          }
        } else if (motion.phase === 'exiting') {
          cardRig.group.visible = true;
          motion.elapsedMs += dtMs;
          targetY = offscreenY;
          targetZ = -0.85;
          targetScale = 1.0;
          targetCornerMorph = 0.0;
          targetRotX = 0.56;
          targetRotY = 0.08;
          targetRotZ = -0.05;
          yStiff = 250;
          yDamp = 24;
          zStiff = 220;
          zDamp = 22;

          stepSpring(ySpring, targetY, yStiff, yDamp, dt);
          stepSpring(zSpring, targetZ, zStiff, zDamp, dt);
          stepSpring(scaleSpring, targetScale, 210, 22, dt);
          stepSpring(cornerMorphSpring, targetCornerMorph, 220, 22, dt);
          stepSpring(rotXSpring, targetRotX, 180, 19, dt);
          stepSpring(rotYSpring, targetRotY, 180, 19, dt);
          stepSpring(rotZSpring, targetRotZ, 180, 19, dt);

          if (ySpring.value <= dockedY - CARD_H - 0.34 || motion.elapsedMs >= 320) {
            cardRig.resetToBlankStage0();
            cardRig.syncValues('', '', '', null, true);
            const swapCb = motion.pendingSwappedCb;
            motion.pendingSwappedCb = null;
            swapCb?.();
            placeAtEntranceStartPose();
            launchEntranceSpring();
          }
        } else if (motion.phase === 'entering') {
          cardRig.group.visible = true;
          motion.elapsedMs += dtMs;
          yStiff = 155;
          yDamp = 18;
          zStiff = 148;
          zDamp = 18;
          rotXStiff = 122;
          rotXDamp = 16;
          rotYStiff = 112;
          rotYDamp = 15;
          rotZStiff = 108;
          rotZDamp = 14.8;

          stepSpring(ySpring, targetY, yStiff, yDamp, dt);
          stepSpring(zSpring, targetZ, zStiff, zDamp, dt);
          stepSpring(scaleSpring, targetScale, 165, 19, dt);
          stepSpring(cornerMorphSpring, targetCornerMorph, 185, 20, dt);
          stepSpring(rotXSpring, targetRotX, rotXStiff, rotXDamp, dt);
          stepSpring(rotYSpring, targetRotY, rotYStiff, rotYDamp, dt);
          stepSpring(rotZSpring, targetRotZ, rotZStiff, rotZDamp, dt);

          const travelSpan = Math.max(0.1, targetY - offscreenY);
          sweepProgress = THREE.MathUtils.clamp((ySpring.value - offscreenY) / travelSpan, 0, 1);
          const upVelFactor = THREE.MathUtils.clamp(ySpring.velocity / 11.0, 0, 1);
          sweepIntensity = Math.max(
            sweepIntensity,
            upVelFactor * Math.sin(Math.PI * sweepProgress) * 0.98,
          );

          const settled =
            (Math.abs(ySpring.value - targetY) < 0.03 &&
              Math.abs(ySpring.velocity) < 0.14 &&
              Math.abs(rotXSpring.value) < 0.03) ||
            motion.elapsedMs >= 1250;
          if (settled) {
            setPhase('docked');
            if (leatherFoley.isUnlocked()) {
              leatherFoley.playLeatherSeat(0.62, true);
              const ev = leatherFoley.getLastEvent();
              if (ev) container.dataset.lastFoley = ev;
            }
            const readyCb = motion.pendingReadyCb;
            motion.pendingReadyCb = null;
            if (readyCb) {
              readyCb();
            } else {
              onAppearCompleteRef.current?.();
            }
          }
        } else {
          cardRig.group.visible = true;
          if (!effectiveLifted && motion.seatAudioPending && !motion.glideAudioFired) {
            motion.glideAudioFired = true;
            leatherFoley.playPocketGlide(0.28, 0.92);
            const ev = leatherFoley.getLastEvent();
            if (ev) container.dataset.lastFoley = ev;
          }

          stepSpring(ySpring, targetY, yStiff, yDamp, dt);
          stepSpring(zSpring, targetZ, zStiff, zDamp, dt);
          stepSpring(scaleSpring, targetScale, 210, 22, dt);
          stepSpring(cornerMorphSpring, targetCornerMorph, 220, 22.5, dt);
          stepSpring(rotXSpring, targetRotX, rotXStiff, rotXDamp, dt);
          stepSpring(rotYSpring, targetRotY, rotYStiff, rotYDamp, dt);
          stepSpring(rotZSpring, targetRotZ, rotZStiff, rotZDamp, dt);

          if (
            !effectiveLifted &&
            motion.seatAudioPending &&
            Math.abs(ySpring.value - dockedY) < 0.075 &&
            ySpring.velocity <= 0.25
          ) {
            motion.seatAudioPending = false;
            motion.glideAudioFired = false;
            leatherFoley.playLeatherSeat(0.88);
            const ev = leatherFoley.getLastEvent();
            if (ev) container.dataset.lastFoley = ev;
          }
        }

        // ===== 2. Secondary Springs (Flip Hop, Directional Keystroke & Reveal Energy, Parallax) =====
        stepSpring(flipHopSpring, 0, 165, 15, dt);
        stepSpring(impulseZSpring, 0, 330, 22, dt);
        stepSpring(impulseRotXSpring, 0, 240, 17, dt);
        stepSpring(impulseRotYSpring, 0, 215, 16, dt);
        stepSpring(impulseRotZSpring, 0, 200, 16, dt);

        const liftAmt = THREE.MathUtils.clamp(cornerMorphSpring.value, 0, 1);
        const hoverWeight =
          motion.phase === 'docked' ? (effectiveLifted ? liftAmt : liftAmt * liftAmt * 0.6) : 0;
        const flipSign = Math.cos(rotYSpring.value) >= 0 ? 1 : -1;

        const targetParallaxX = reducedMotion
          ? 0
          : pointerTarget.y * MAX_PARALLAX_RAD * hoverWeight;
        const targetParallaxY = reducedMotion
          ? 0
          : pointerTarget.x * MAX_PARALLAX_RAD * hoverWeight * flipSign;
        stepSpring(parallaxXSpring, targetParallaxX, 118, 16, dt);
        stepSpring(parallaxYSpring, targetParallaxY, 118, 16, dt);

        const breathY = reducedMotion ? 0 : Math.sin(tSec * 1.45) * 0.018 * hoverWeight;
        const breathRotX = reducedMotion ? 0 : Math.sin(tSec * 1.05 + 0.7) * 0.015 * hoverWeight;
        const breathRotY = reducedMotion ? 0 : Math.cos(tSec * 0.88 + 1.4) * 0.015 * hoverWeight;
        const breathRotZ = reducedMotion ? 0 : Math.sin(tSec * 0.72 + 2.3) * 0.008 * hoverWeight;

        const liftVelPitch =
          motion.phase === 'docked'
            ? THREE.MathUtils.clamp(ySpring.velocity * 0.045, -0.22, 0.22)
            : 0;

        const flipProgress = THREE.MathUtils.clamp(rotYSpring.value / Math.PI, 0, 1);
        const extraFlipY = FLIP_LIFT_Y * (1 - liftAmt) * flipProgress;
        const extraFlipZ = FLIP_PULL_Z * (1 - liftAmt) * flipProgress;
        const flipMidPitch = -0.06 * Math.sin(Math.PI * flipProgress);

        const finalY = ySpring.value + flipHopSpring.value + breathY + extraFlipY;
        const finalZ = zSpring.value + impulseZSpring.value + extraFlipZ;
        const finalScale = Math.max(0.5, scaleSpring.value);
        const finalRotX =
          rotXSpring.value +
          liftVelPitch +
          flipMidPitch +
          parallaxXSpring.value +
          breathRotX +
          impulseRotXSpring.value;
        const finalRotY =
          rotYSpring.value +
          parallaxYSpring.value +
          breathRotY +
          impulseRotYSpring.value;
        const finalRotZ =
          rotZSpring.value +
          breathRotZ +
          impulseRotZSpring.value;

        cardRig.group.position.set(0, finalY, finalZ);
        cardRig.group.rotation.set(finalRotX, finalRotY, finalRotZ);
        cardRig.group.scale.set(finalScale, finalScale, 1);

        // ===== 3. Zero-Allocation Smooth Corner Morphing (iOS 49px <-> Android 32px <-> 0.16 Lifted) =====
        const targetDockedTopR =
          activePlatform === 'ios' ? IOS_DOCKED_TOP_R : ANDROID_DOCKED_TOP_R;
        const targetDockedBottomR =
          activePlatform === 'ios' ? IOS_DOCKED_BOTTOM_R : ANDROID_DOCKED_BOTTOM_R;
        const osBlend = 1 - Math.exp(-16 * dt);
        curDockedTopR += (targetDockedTopR - curDockedTopR) * osBlend;
        curDockedBottomR += (targetDockedBottomR - curDockedBottomR) * osBlend;

        const cornerMorph = THREE.MathUtils.clamp(
          Math.max(cornerMorphSpring.value, flipProgress * 0.88),
          0,
          1,
        );
        const activeTopR = THREE.MathUtils.lerp(curDockedTopR, LIFTED_CORNER_R, cornerMorph);
        const activeBottomR = THREE.MathUtils.lerp(
          curDockedBottomR,
          LIFTED_CORNER_R,
          cornerMorph,
        );
        pool.updateCornerRadii(activeTopR, activeBottomR);

        // ===== 4. Dynamic Grounded Contact Shadow (Reacts Live to Z-Height, Hop & Tilt) =====
        const elevationNorm = THREE.MathUtils.clamp(
          (-finalZ) / 0.48 + Math.max(0, flipHopSpring.value) * 2.4,
          0,
          1.4,
        );
        const flipEdgeWidth = 0.24 + 0.76 * Math.abs(Math.cos(finalRotY));
        const localYaw = finalRotY - Math.round(finalRotY / Math.PI) * Math.PI;
        const tiltMagnitude = Math.min(1, Math.hypot(finalRotX, localYaw) * 1.45);
        const cardVisible =
          cardRig.group.visible &&
          motion.phase !== 'initial-delay' &&
          motion.phase !== 'waiting-splash';

        const inspectHideFactor = THREE.MathUtils.clamp(
          (finalY - (dockedY - 0.85)) / 0.85,
          0,
          1,
        );
        const topShadowAlpha = THREE.MathUtils.clamp(
          (1 - elevationNorm * 1.35) * (1 - flipProgress * 1.8) * inspectHideFactor,
          0,
          1,
        );
        topShadowMat.opacity = topShadowAlpha;
        topShadowMesh.visible = cardVisible && topShadowAlpha > 0.02;

        const contactOpacity = THREE.MathUtils.clamp(
          (elevationNorm * 0.84 + tiltMagnitude * 0.12) * (0.45 + 0.55 * flipEdgeWidth),
          0,
          0.92,
        );
        floatShadowMat.opacity = contactOpacity;
        floatShadowMesh.visible =
          cardVisible && contactOpacity > 0.02 && motion.phase !== 'exiting';
        if (floatShadowMesh.visible) {
          const sx =
            finalScale * (0.94 + elevationNorm * 0.2 + tiltMagnitude * 0.06) * flipEdgeWidth;
          const sy = finalScale * (0.92 + elevationNorm * 0.22 + tiltMagnitude * 0.06);
          floatShadowMesh.scale.set(sx, sy, 1);
          floatShadowMesh.position.set(
            -Math.sin(localYaw) * 0.26 - finalRotZ * 0.32,
            finalY - 0.09 - elevationNorm * 0.13 + finalRotX * 0.2,
            finalZ - HALF_T - 0.14,
          );
        }

        // ===== 5. Reactive Studio Lighting (Splash Coin Glint + Velocity Glint + Stage-1/Stage-2 Rim) =====
        sweepLight.intensity = sweepIntensity;
        if (sweepIntensity > 0.005) {
          sweepLight.position.set(
            THREE.MathUtils.lerp(-4.6, 4.6, sweepProgress),
            THREE.MathUtils.lerp(-1.6, 4.2, sweepProgress),
            4.8,
          );
        }

        keyLight.position.set(
          2.4 + parallaxYSpring.value * 8.5,
          3.6 - parallaxXSpring.value * 7.5,
          5.6,
        );

        if (!reducedMotion) {
          kickerLight.position.set(
            2.2 + Math.sin(tSec * 0.58) * 3.4 + localYaw * 4.5,
            3.6 + Math.cos(tSec * 0.41) * 1.1 - finalRotX * 3.2,
            3.8,
          );
          kickerLight.intensity = 0.58 + 0.08 * Math.sin(tSec * 0.65) + tiltMagnitude * 0.18;
        }

        const tiltSheen = THREE.MathUtils.clamp(
          (reducedMotion ? 0.14 : 0.2 + 0.16 * Math.sin(tSec * 0.72)) +
            sweepIntensity * 0.35 +
            tiltMagnitude * 0.42,
          0,
          1,
        );
        cardRig.update(now, dt, tiltSheen);

        const rev = cardRig.getRevealState();
        if (rev.bankWaveActive) {
          const p = rev.bankWaveProgress;
          waveRimLight.position.set(
            THREE.MathUtils.lerp(-3.6, 3.6, p),
            THREE.MathUtils.lerp(2.8, -2.4, p),
            3.4,
          );
          waveRimLight.color.setHex(rev.bankWaveGlowHex).lerp(_whiteColor, 0.45);
          waveRimLight.intensity = Math.sin(Math.PI * p) * 1.55;
        } else if (
          motion.stage1PulseStartMs > 0 &&
          now - motion.stage1PulseStartMs < STAGE1_PULSE_DURATION_MS
        ) {
          const u = (now - motion.stage1PulseStartMs) / STAGE1_PULSE_DURATION_MS;
          waveRimLight.position.set(1.55, -0.88, 3.6);
          waveRimLight.color.setHex(0xffffff);
          waveRimLight.intensity = Math.sin(Math.PI * u) * 0.95;
        } else {
          waveRimLight.intensity = 0;
        }

        renderer.render(scene, camera);

        if (isSoftwareGl) {
          afterDraw(tick);
        } else {
          frameId = requestAnimationFrame(tick);
        }
      };

      resumeLoopRef.current = () => {
        if (disposed || !isPausedIdle || pausedPropRef.current) return;
        isPausedIdle = false;
        lastTime = performance.now();
        tick();
      };

      tick();

      return () => {
        disposed = true;
        resumeLoopRef.current = null;
        unbindAudioUnlock();
        cancelAnimationFrame(frameId);
        clearTimeout(frameId);
        resizeObserver.disconnect();
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerleave', handlePointerLeave);
        window.removeEventListener('blur', handlePointerLeave);
        window.removeEventListener('resize', updateFraming);
        renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
        actionsRef.current = null;

        topShadowGeo.dispose();
        topShadowMat.dispose();
        topShadowTex.dispose();
        floatShadowGeo.dispose();
        floatShadowMat.dispose();
        floatShadowTex.dispose();
        coinShadowGeo.dispose();
        coinShadowMat.dispose();
        coinShadowTex.dispose();
        tiyinCoin.dispose();
        cardRig.dispose();
        pool.dispose();
        envRT.dispose();
        renderer.dispose();
        if (renderer.domElement.parentNode === container) {
          container.removeChild(renderer.domElement);
        }
      };
    }, []);

    return (
      <div
        ref={mountRef}
        data-testid="docked-card-canvas"
        aria-label="Интерактивная 3D банковская карта и монета 1 тийин"
        role="img"
        className="pointer-events-none absolute inset-0 z-30 h-full w-full"
      />
    );
  }),
);
