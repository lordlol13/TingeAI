import { forwardRef, memo, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import {
  CARD_H,
  CARD_T,
  CARD_W,
  createCardSharedPool,
  createFrozenCardRig,
  FrozenCardPayload,
  FrozenCardRig,
} from '../utils/cardMeshFactory';
import { leatherFoley } from '../utils/leatherFoleyAudio';
import { createSpring, snapSpring, SpringState, stepSpring } from '../utils/springPhysics';
import {
  buildUnitedLeatherWalletAssembly,
  WALLET_OUTER_H,
  WALLET_OUTER_W,
  WALLET_TOP_Y,
} from '../utils/walletMeshBuilder';
import type { DevicePlatform } from './DockedCardScene3D';

export interface CardHandoffPose {
  pos: [number, number, number];
  rot: [number, number, number];
  scale: number;
}

export interface WalletBackdropSceneHandle {
  setPlatform: (platform: DevicePlatform) => void;
  setDepthBlurred: (blurred: boolean) => void;
  setInspectMode: (active: boolean) => void;
  setDismissedOffscreen: (dismissed: boolean) => void;
  returnPulledCardToWallet: () => void;
  deletePulledCard: () => void;
  flyCompletedCardToWallet: (payload: FrozenCardPayload, startPose: CardHandoffPose) => void;
  flyBackUndoneCard: (payload: FrozenCardPayload, targetIndex: number) => void;
  commitPendingFlightIfAny: () => void;
  removeCardById: (cardId: string) => void;
  triggerTapBounce: () => void;
  clearWallet: () => void;
}

export interface WalletBackdropScene3DProps {
  initialPlatform?: DevicePlatform;
  inspectActive?: boolean;
  onFlightOverlapReady?: (payload: FrozenCardPayload, totalCount: number) => void;
  onCardSeatedInWallet?: (payload: FrozenCardPayload, totalCount: number) => void;
  onWalletSettledChange?: (settled: boolean) => void;
  onPulledCardChange?: (card: FrozenCardPayload | null) => void;
  onDragDeleteThresholdChange?: (pastThreshold: boolean) => void;
  onCardDeleted?: (payload: FrozenCardPayload, originalIndex: number, remainingCount: number) => void;
  onCardRestored?: (payload: FrozenCardPayload, restoredIndex: number, totalCount: number) => void;
}

const FOV_DEG = 36;

// Balanced LeatherWallet3D resting pose (~51% of inner phone screen width with ~45-50pt vertical cushions)
const WALLET_REST_SCALE = 0.735;
const WALLET_REST_Y = 0.56;
const WALLET_REST_Z = -0.35;
const WALLET_REST_ROT_X = 0.2;

// Inspect Mode pose: centered slightly lower & ~1.06x larger so fanned cards are effortless to tap
const WALLET_INSPECT_SCALE = WALLET_REST_SCALE * 1.06; // ~0.779
const WALLET_INSPECT_Z = -0.25;
const WALLET_INSPECT_RECEDE_Z = WALLET_INSPECT_Z - 0.6; // -0.85 when a card is pulled forward

// Pulled-out card inspection hero pose in front of the receding wallet
const PULLED_CARD_Y = 0.36;
const PULLED_CARD_Z = 0.95;
const PULLED_CARD_SCALE = 0.8;

// Calm full-scale depth-of-field backdrop pose while filling a card (recedes ~8% deeper in Z, NEVER shrinks!)
const WALLET_BLUR_SCALE = 0.735;
const WALLET_BLUR_Y = 0.6;
const WALLET_BLUR_Z = -1.25;

// Beat 1–4 Catch Posture: wallet dips below header safe line and leans gently forward (+0.16 rad, +0.14 Z)
// so the dark hollow top pocket visibly opens up to catch the incoming card
const WALLET_CATCH_SCALE = 0.7;
const WALLET_CATCH_Y = -1.32;
const WALLET_CATCH_Z = WALLET_REST_Z + 0.14; // -0.21
const WALLET_CATCH_ROT_X = WALLET_REST_ROT_X + 0.16; // +0.36 rad

// Flagship 5-Beat Card-Into-Wallet Choreography (~1.05s total, zero React re-renders per frame)
const BEAT1_END_SEC = 0.16; // 0.00s -> 0.16s: Wallet catch posture + card spring-loaded anticipation dip
const BEAT2_END_SEC = 0.56; // 0.16s -> 0.56s: Curved 3D Bézier arc, early 75% scale & -90 deg twist + studio glint
const BEAT3_END_SEC = 0.82; // 0.56s -> 0.82s: Viscous leather-friction glide 1-(1-t)^3.6 + living stack shift
const BEAT4_SETTLE_IMPULSE_SEC = 0.86; // +40ms after 0.82s impact: cohesive +0.04 Y stack micro-settle
const BEAT5_OVERLAP_SEC = 0.92; // 0.92s: Restore header opacity & spawn fresh blank card overlapping wallet rebound
const BEAT4_END_SEC = 1.05; // 1.05s: Flight ends; Continue CTA fades in strictly after recoil settles

// Undo fly-back & return-to-wallet timing
const UNDO_APPROACH_END_SEC = 0.28;
const UNDO_INSERT_END_SEC = 0.54;
const UNDO_RECOIL_AT_SEC = 0.48;
const RETURN_APPROACH_END_SEC = 0.22;
const RETURN_INSERT_END_SEC = 0.42;
const RETURN_RECOIL_AT_SEC = 0.36;
const FLICK_DELETE_DURATION_SEC = 0.28;

// Subtle +-6 deg pointer/touch parallax during Inspect Mode
const MAX_INSPECT_PARALLAX_RAD = (6 * Math.PI) / 180;
const INSPECT_STAGGER_MS = 40;
const DELETE_DRAG_THRESHOLD_PX = 95;
const DELETE_FLICK_SPEED_PX_SEC = 760;

// Hard header safe-zone ceiling, bounded multi-card peek, deck riffle & strict hollow Z-cavity constants
const HEADER_SAFE_MAX_Y = 2.26;
const MAX_RESTING_PEEK = 0.68;
const MIN_CARD_PEEK_LOCAL = 0.16; // Keeps card bottom (-1.454) safely above wallet's 0.34 rounded bottom corners (-1.47)
const MAX_INSPECT_FAN_STEP = 0.46;
const USABLE_Z_SPAN = 0.14; // Strictly inside 0.20 hollow cavity centered at z = 0 (zero leather wall clipping)
const MAX_Z_SPACING = 0.034;
const RIFFLE_HOVER_LIFT = 0.22;
const RIFFLE_ABOVE_PART = 0.12;
const RIFFLE_BELOW_NUDGE = -0.06;

// Exact clearance above hollow top slot so bottom edge clears front pebbled leather lip cleanly (ZERO clipping)
const WALLET_HOVER_LOCAL_Y = WALLET_TOP_Y + CARD_W / 2 + 0.04;
const WALLET_SEATED_Z_SCALE = 0.52;

const _tmpVecA = new THREE.Vector3();
const _tmpVecB = new THREE.Vector3();
const _bezP0 = new THREE.Vector3();
const _bezP1 = new THREE.Vector3();
const _bezP2 = new THREE.Vector3();
const _bezP3 = new THREE.Vector3();
const _bezOut = new THREE.Vector3();
const _tmpQuatA = new THREE.Quaternion();
const _tmpQuatB = new THREE.Quaternion();
const _tmpQuatC = new THREE.Quaternion();
const _dipQuat = new THREE.Quaternion();
const _bankQuat = new THREE.Quaternion();
const _tmpEuler = new THREE.Euler(0, 0, 0, 'XYZ');
const _slotRotZQuat = new THREE.Quaternion().setFromAxisAngle(
  new THREE.Vector3(0, 0, 1),
  -Math.PI / 2,
);

function easeOutCubic(u: number): number {
  const t = Math.min(1, Math.max(0, u));
  return 1 - Math.pow(1 - t, 3);
}

function easeInOutCubic(u: number): number {
  const t = Math.min(1, Math.max(0, u));
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function evalCubicBezier(
  p0: THREE.Vector3,
  p1: THREE.Vector3,
  p2: THREE.Vector3,
  p3: THREE.Vector3,
  t: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const w0 = mt2 * mt;
  const w1 = 3 * mt2 * t;
  const w2 = 3 * mt * t2;
  const w3 = t2 * t;
  out.set(
    w0 * p0.x + w1 * p1.x + w2 * p2.x + w3 * p3.x,
    w0 * p0.y + w1 * p1.y + w2 * p2.y + w3 * p3.y,
    w0 * p0.z + w1 * p1.z + w2 * p2.z + w3 * p3.z,
  );
  return out;
}

function computeWalletSlotPose(
  slotIndex: number,
  totalCount: number,
  fanned: boolean,
  maxLocalPeek: number,
): {
  settledLocalY: number;
  laneZ: number;
  peekHeight: number;
} {
  const count = Math.max(1, totalCount);
  const idx = Math.max(0, Math.min(slotIndex, count - 1));

  // Strict hollow-slot Z-lane clamping centered at z = 0 inside usableZSpan = 0.14
  // slotIndex 0 is front-most (lowest peek, +Z), count - 1 is back-most (tallest peek, -Z)
  const zSpacing = Math.min(MAX_Z_SPACING, USABLE_Z_SPAN / Math.max(1, count - 1));
  const backToFrontIdx = count - 1 - idx;
  const laneZ = -((count - 1) * zSpacing) / 2 + backToFrontIdx * zSpacing;

  let peekHeight: number;
  if (fanned) {
    // Inspect Mode: bounded dynamic fan-out strictly capped at or below HEADER_SAFE_MAX_Y
    const base = count >= 4 ? 0.3 : 0.38;
    const maxInspectFanHeight = Math.max(0.18, maxLocalPeek - base);
    const fanStep =
      count <= 1 ? 0 : Math.min(MAX_INSPECT_FAN_STEP, maxInspectFanHeight / (count - 1));
    peekHeight = base + idx * fanStep;
  } else {
    // Resting State: bounded dynamic peek capped at MAX_RESTING_PEEK (0.68) & HEADER_SAFE_MAX_Y
    const cap = Math.max(0.28, Math.min(MAX_RESTING_PEEK, maxLocalPeek));
    if (count <= 3) {
      const base = 0.24;
      const step = count <= 1 ? 0 : Math.min(0.16, Math.max(0, (cap - base) / (count - 1)));
      peekHeight = base + idx * step;
    } else {
      const base = 0.22;
      const step = Math.max(0, (cap - base) / (count - 1));
      peekHeight = base + idx * step;
    }
  }

  peekHeight = THREE.MathUtils.clamp(peekHeight, MIN_CARD_PEEK_LOCAL, Math.max(MIN_CARD_PEEK_LOCAL, maxLocalPeek));
  const settledLocalY = WALLET_TOP_Y + peekHeight - CARD_W / 2;
  return { settledLocalY, laneZ, peekHeight };
}

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (!dbg) return false;
    const rendererStr = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|Software|llvmpipe|Mesa OffScreen/i.test(rendererStr);
  } catch {
    return false;
  }
}

/**
 * Dedicated studio softbox environment tuned specifically for full-grain black calfskin:
 * strong grazing side strips and crisp overhead specular bands illuminate leather pebble domes
 * and waxed saddle-stitching without ever washing the jet-black hide out to gray.
 */
function createWalletLeatherStudioEnv(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x2a2d35);

  const addPanel = (
    color: number,
    w: number,
    h: number,
    pos: [number, number, number],
    lookAt: [number, number, number] = [0, 0, 0],
  ) => {
    const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.position.set(...pos);
    mesh.lookAt(...lookAt);
    envScene.add(mesh);
  };

  addPanel(0xffffff, 15, 10, [0, 8.2, 5.0]);
  addPanel(0xfafcff, 11, 16, [-8.5, 4.5, 4.2]);
  addPanel(0xeef4ff, 9, 15, [8.8, 3.0, 3.5]);
  addPanel(0x9ea5b5, 14, 7, [0, -7.2, 6.2]);

  const rt = pmrem.fromScene(envScene, 0.03);
  envScene.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      (obj.material as THREE.Material).dispose();
    }
  });
  pmrem.dispose();
  return rt;
}

/**
 * Grounded elliptical contact shadow texture positioned directly beneath LeatherWallet3D's
 * rounded base for authentic weight and spatial depth on the pure white studio stage.
 */
function createWalletGroundedShadowTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  ctx.save();
  ctx.translate(w * 0.5, h * 0.5);
  ctx.scale(1.0, 0.44);
  const outer = ctx.createRadialGradient(0, 0, 10, 0, 0, w * 0.44);
  outer.addColorStop(0.0, 'rgba(15, 23, 42, 0.22)');
  outer.addColorStop(0.45, 'rgba(15, 23, 42, 0.10)');
  outer.addColorStop(0.78, 'rgba(15, 23, 42, 0.025)');
  outer.addColorStop(1.0, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = outer;
  ctx.beginPath();
  ctx.arc(0, 0, w * 0.44, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.translate(w * 0.5, h * 0.46);
  ctx.scale(1.0, 0.3);
  const core = ctx.createRadialGradient(0, 0, 6, 0, 0, w * 0.34);
  core.addColorStop(0.0, 'rgba(10, 12, 18, 0.28)');
  core.addColorStop(0.55, 'rgba(15, 23, 42, 0.11)');
  core.addColorStop(1.0, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(0, 0, w * 0.34, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

export const WalletBackdropScene3D = memo(
  forwardRef<WalletBackdropSceneHandle, WalletBackdropScene3DProps>(function WalletBackdropScene3D(
    {
      initialPlatform = 'ios',
      inspectActive = false,
      onFlightOverlapReady,
      onCardSeatedInWallet,
      onWalletSettledChange,
      onPulledCardChange,
      onDragDeleteThresholdChange,
      onCardDeleted,
      onCardRestored,
    },
    ref,
  ) {
    const mountRef = useRef<HTMLDivElement>(null);
    const onFlightOverlapReadyRef = useRef(onFlightOverlapReady);
    onFlightOverlapReadyRef.current = onFlightOverlapReady;
    const onCardSeatedRef = useRef(onCardSeatedInWallet);
    onCardSeatedRef.current = onCardSeatedInWallet;
    const onWalletSettledRef = useRef(onWalletSettledChange);
    onWalletSettledRef.current = onWalletSettledChange;
    const onPulledCardChangeRef = useRef(onPulledCardChange);
    onPulledCardChangeRef.current = onPulledCardChange;
    const onDragDeleteThresholdRef = useRef(onDragDeleteThresholdChange);
    onDragDeleteThresholdRef.current = onDragDeleteThresholdChange;
    const onCardDeletedRef = useRef(onCardDeleted);
    onCardDeletedRef.current = onCardDeleted;
    const onCardRestoredRef = useRef(onCardRestored);
    onCardRestoredRef.current = onCardRestored;

    const actionsRef = useRef<WalletBackdropSceneHandle | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        setPlatform: (platform) => actionsRef.current?.setPlatform(platform),
        setDepthBlurred: (blurred) => actionsRef.current?.setDepthBlurred(blurred),
        setInspectMode: (active) => actionsRef.current?.setInspectMode(active),
        setDismissedOffscreen: (dismissed) =>
          actionsRef.current?.setDismissedOffscreen(dismissed),
        returnPulledCardToWallet: () => actionsRef.current?.returnPulledCardToWallet(),
        deletePulledCard: () => actionsRef.current?.deletePulledCard(),
        flyCompletedCardToWallet: (payload, startPose) =>
          actionsRef.current?.flyCompletedCardToWallet(payload, startPose),
        flyBackUndoneCard: (payload, targetIndex) =>
          actionsRef.current?.flyBackUndoneCard(payload, targetIndex),
        commitPendingFlightIfAny: () => actionsRef.current?.commitPendingFlightIfAny(),
        removeCardById: (cardId) => actionsRef.current?.removeCardById(cardId),
        triggerTapBounce: () => actionsRef.current?.triggerTapBounce(),
        clearWallet: () => actionsRef.current?.clearWallet(),
      }),
      [],
    );

    useEffect(() => {
      const container = mountRef.current;
      if (!container) return;

      const isSoftwareGl = detectSoftwareWebGL();
      const reducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const getWalletPixelRatio = () =>
        isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);

      let disposed = false;

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(FOV_DEG, 402 / 874, 0.1, 100);

      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({
          antialias: !isSoftwareGl,
          alpha: true,
          powerPreference: 'high-performance',
          stencil: false,
        });
      } catch {
        return;
      }
      renderer.setPixelRatio(getWalletPixelRatio());
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.setClearColor(0x000000, 0);
      renderer.domElement.style.display = 'block';
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      renderer.domElement.style.pointerEvents = 'none';
      container.replaceChildren();
      container.appendChild(renderer.domElement);

      const handleContextLost = (e: Event) => {
        e.preventDefault();
      };
      renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false);

      const envRT = createWalletLeatherStudioEnv(renderer);
      scene.environment = envRT.texture;

      // Dedicated studio lighting tuned for black pebbled calfskin + vivid bank cards
      const ambient = new THREE.AmbientLight(0xffffff, 0.68);
      scene.add(ambient);

      const hemiLight = new THREE.HemisphereLight(0xf6f8ff, 0xdfe4ef, 0.42);
      scene.add(hemiLight);

      const leatherKeyLight = new THREE.DirectionalLight(0xffffff, 1.42);
      leatherKeyLight.position.set(-4.6, 4.4, 3.8);
      scene.add(leatherKeyLight);

      const leatherRimLight = new THREE.DirectionalLight(0xeef4ff, 0.92);
      leatherRimLight.position.set(5.4, 2.2, 2.6);
      scene.add(leatherRimLight);

      const frontFillLight = new THREE.DirectionalLight(0xffffff, 0.56);
      frontFillLight.position.set(0.4, 1.2, 7.5);
      scene.add(frontFillLight);

      // Dedicated Beat-2 specular glint sweep light (intensity 0 at rest so resting leather lighting stays untouched)
      const flightGlintLight = new THREE.DirectionalLight(0xffffff, 0);
      flightGlintLight.position.set(-5.5, 4.5, 6.5);
      scene.add(flightGlintLight);

      // Shared lightweight card pool (1024x646 liteStandardMode = true + mipmaps/anisotropy on GPU)
      const pool = createCardSharedPool(renderer, isSoftwareGl, { liteStandardMode: true });

      const walletAssembly = buildUnitedLeatherWalletAssembly(renderer, isSoftwareGl);
      walletAssembly.group.visible = false;
      scene.add(walletAssembly.group);

      // Soft grounded elliptical contact shadow directly beneath the wallet's rounded base
      const walletShadowTex = createWalletGroundedShadowTexture();
      const walletShadowGeo = new THREE.PlaneGeometry(WALLET_OUTER_W * 1.48, WALLET_OUTER_W * 0.72);
      const walletShadowMat = new THREE.MeshBasicMaterial({
        map: walletShadowTex,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      });
      const walletShadowMesh = new THREE.Mesh(walletShadowGeo, walletShadowMat);
      walletShadowMesh.visible = false;
      scene.add(walletShadowMesh);

      interface SeatedCardRecord {
        rig: FrozenCardRig;
        payload: FrozenCardPayload;
        ySpring: SpringState;
        zSpring: SpringState;
        hoverSpring: SpringState;
      }

      interface ActiveWalletFlight {
        kind: 'completed' | 'undo';
        rig: FrozenCardRig;
        payload: FrozenCardPayload;
        targetIndex: number;
        settledLocalY: number;
        laneZ: number;
        elapsedSec: number;
        startPos: THREE.Vector3;
        startQuat: THREE.Quaternion;
        startScale: number;
        dipEndPos: THREE.Vector3;
        dipEndQuat: THREE.Quaternion;
        dipEndScale: number;
        reparented: boolean;
        recoilFired: boolean;
        stackSettleFired: boolean;
        overlapFired: boolean;
        settledEventFired: boolean;
        seatYSpring: SpringState;
      }

      interface PulledCardState {
        record: SeatedCardRecord;
        originalIndex: number;
        phase: 'pulled' | 'returning' | 'flicking-out';
        posXSpring: SpringState;
        posYSpring: SpringState;
        posZSpring: SpringState;
        scaleSpring: SpringState;
        rotXSpring: SpringState;
        rotYSpring: SpringState;
        rotZSpring: SpringState;
        flipHopSpring: SpringState;
        opacity: number;
        flipped: boolean;
        // Drag & flick tracking
        dragging: boolean;
        pointerId: number | null;
        dragStartClientX: number;
        dragStartClientY: number;
        dragStartTimeMs: number;
        lastClientX: number;
        lastClientY: number;
        lastMoveTimeMs: number;
        dragDxPx: number;
        dragDyPx: number;
        dragVelX: number;
        dragVelY: number;
        maxMovePx: number;
        pastThreshold: boolean;
        // Return-to-wallet animation
        returnElapsedSec: number;
        returnStartPos: THREE.Vector3;
        returnStartQuat: THREE.Quaternion;
        returnStartScale: number;
        returnReparented: boolean;
        returnRecoilFired: boolean;
        // Flick-out delete animation (~280ms)
        flickElapsedSec: number;
        flickVelX: number;
        flickVelY: number;
        flickVelZ: number;
        flickSpinX: number;
        flickSpinY: number;
        flickSpinZ: number;
      }

      const seatedCards: SeatedCardRecord[] = [];
      let activeFlight: ActiveWalletFlight | null = null;
      let pulledCard: PulledCardState | null = null;
      let activePlatform: DevicePlatform = initialPlatform;
      let walletVisible = false;
      let depthBlurred = false;
      let inspectMode = false;
      let dismissedOffscreen = false;
      let inspectToggleMs = 0;
      let hoveredCardId: string | null = null;
      let hasClearedOnce = false;
      let lastDragThresholdEmitted = false;

      // Subtle +-6 deg pointer/touch parallax springs in Inspect Mode
      let parallaxTargetX = 0;
      let parallaxTargetY = 0;
      const parallaxXSpring = createSpring(0);
      const parallaxYSpring = createSpring(0);

      const walletYSpring = createSpring(WALLET_REST_Y);
      const walletZSpring = createSpring(WALLET_REST_Z);
      const walletScaleSpring = createSpring(0.001);
      const walletRotXSpring = createSpring(WALLET_REST_ROT_X);
      const walletRotYSpring = createSpring(-0.07);
      const walletRecoilYSpring = createSpring(0);
      const walletRecoilRotXSpring = createSpring(0);
      const walletShadowPulseSpring = createSpring(0);

      // Pre-allocated raycasting helpers (zero GC inside event handlers)
      const raycaster = new THREE.Raycaster();
      const pointerNdc = new THREE.Vector2();
      let lastHoverRaycastMs = 0;

      // Pending tap detection on peeking cards (distinguishes tap from slight finger jitter)
      let pendingCardTap: {
        cardId: string;
        pointerId: number;
        startX: number;
        startY: number;
      } | null = null;

      let lastCanvasW = 0;
      let lastCanvasH = 0;
      let frameId = 0;
      let isLoopRunning = false;
      let needsRender = false;
      let lastTime = performance.now();
      let settledEmitted = false;

      const emitWalletSettled = (next: boolean) => {
        if (settledEmitted === next) return;
        settledEmitted = next;
        container.dataset.walletSettled = next ? '1' : '0';
        onWalletSettledRef.current?.(next);
      };

      const emitDragThreshold = (next: boolean) => {
        if (lastDragThresholdEmitted === next) return;
        lastDragThresholdEmitted = next;
        container.dataset.dragDeleteThreshold = next ? '1' : '0';
        onDragDeleteThresholdRef.current?.(next);
      };

      const emitPulledCard = (payload: FrozenCardPayload | null) => {
        container.dataset.pulledCardId = payload ? payload.id : '';
        onPulledCardChangeRef.current?.(payload);
      };

      const wakeRenderLoop = () => {
        if (disposed) return;
        needsRender = true;
        if (!isLoopRunning) {
          isLoopRunning = true;
          lastTime = performance.now();
          frameId = requestAnimationFrame(() => tick());
        }
      };

      const updateCursor = () => {
        if (!inspectMode) {
          container.style.cursor = 'default';
          return;
        }
        if (pulledCard && pulledCard.phase === 'pulled') {
          container.style.cursor = pulledCard.dragging ? 'grabbing' : 'grab';
          return;
        }
        container.style.cursor = hoveredCardId ? 'pointer' : 'default';
      };

      const updateFraming = () => {
        const w = Math.max(container.clientWidth, 1);
        const h = Math.max(container.clientHeight, 1);
        if (w === lastCanvasW && h === lastCanvasH) return;
        lastCanvasW = w;
        lastCanvasH = h;

        renderer.setPixelRatio(getWalletPixelRatio());
        renderer.setSize(w, h, false);

        const aspect = w / h;
        camera.aspect = aspect;
        const tanHalf = Math.tan(THREE.MathUtils.degToRad(FOV_DEG / 2));
        const halfH = CARD_W / 2 / aspect;
        const camZ = CARD_T / 2 + halfH / tanHalf;

        camera.position.set(0, 0, camZ);
        camera.lookAt(0, 0, 0);
        camera.updateProjectionMatrix();
        if (walletVisible || activeFlight || pulledCard) {
          renderer.render(scene, camera);
          wakeRenderLoop();
        }
      };

      updateFraming();

      const resizeObserver = new ResizeObserver(() => {
        updateFraming();
      });
      resizeObserver.observe(container);
      window.addEventListener('resize', updateFraming);

      const getWorldPerPxAtZ = (worldZ: number): number => {
        const h = Math.max(container.clientHeight, 1);
        const dist = Math.max(0.5, camera.position.z - worldZ);
        const worldH = 2 * dist * Math.tan(THREE.MathUtils.degToRad(FOV_DEG / 2));
        return worldH / h;
      };

      const setPointerNdcFromEvent = (e: PointerEvent) => {
        const rect = container.getBoundingClientRect();
        const w = Math.max(rect.width, 1);
        const h = Math.max(rect.height, 1);
        pointerNdc.x = ((e.clientX - rect.left) / w) * 2 - 1;
        pointerNdc.y = -((e.clientY - rect.top) / h) * 2 + 1;
      };

      const raycastSeatedCard = (e: PointerEvent): string | null => {
        if (seatedCards.length === 0) return null;
        setPointerNdcFromEvent(e);
        raycaster.setFromCamera(pointerNdc, camera);
        const targets: THREE.Object3D[] = [];
        for (let i = 0; i < seatedCards.length; i++) {
          targets.push(seatedCards[i].rig.pickTarget);
        }
        const hits = raycaster.intersectObjects(targets, false);
        if (hits.length === 0) return null;
        const id = hits[0].object.userData.seatedCardId;
        return typeof id === 'string' ? id : null;
      };

      const raycastPulledCard = (e: PointerEvent): boolean => {
        if (!pulledCard || pulledCard.phase !== 'pulled') return false;
        setPointerNdcFromEvent(e);
        raycaster.setFromCamera(pointerNdc, camera);
        const hits = raycaster.intersectObjects(pulledCard.record.rig.pickTargets, false);
        return hits.length > 0;
      };

      // Viewport- & platform-aware strict Header Safe-Zone Ceiling (leaves >= 24px white space below title/subtitle)
      const getHeaderSafeMaxY = (worldZ: number, includeSubtitle: boolean): number => {
        const h = Math.max(container.clientHeight, 1);
        const headerBottomPx =
          activePlatform === 'ios'
            ? includeSubtitle
              ? 152
              : 131
            : includeSubtitle
              ? 144
              : 123;
        const safeTopPx = headerBottomPx + 24;
        const ndcY = 1 - (2 * safeTopPx) / h;
        const tanHalf = Math.tan(THREE.MathUtils.degToRad(FOV_DEG / 2));
        const dist = Math.max(1, camera.position.z - worldZ);
        const projectedSafeY = ndcY * dist * tanHalf;
        return Math.min(includeSubtitle ? HEADER_SAFE_MAX_Y : HEADER_SAFE_MAX_Y + 0.16, projectedSafeY);
      };

      // Inspect Mode lower framing: sits noticeably lower than resting pose with clean padding above "Готово" pill
      const getInspectWalletY = (cardCount: number): number => {
        const h = Math.max(container.clientHeight, 1);
        const ndcBottomSafe = -1 + (2 * 100) / h; // 34px bottom + 40px button + 26px clean cushion
        const tanHalf = Math.tan(THREE.MathUtils.degToRad(FOV_DEG / 2));
        const dist = Math.max(1, camera.position.z - WALLET_INSPECT_Z);
        const doneTopWorldY = ndcBottomSafe * dist * tanHalf;
        const minWalletY = doneTopWorldY + (WALLET_OUTER_H * 0.5 + 0.16) * WALLET_INSPECT_SCALE;
        const clampedCount = Math.max(1, Math.min(cardCount, 7));
        const desiredY = WALLET_REST_Y - 0.52 - Math.max(0, clampedCount - 1) * 0.15;
        return Math.max(minWalletY, desiredY);
      };

      const getMaxLocalPeek = (fanned: boolean, cardCount: number): number => {
        if (!fanned) {
          const safeY = getHeaderSafeMaxY(WALLET_REST_Z, false);
          const maxFromHeader = (safeY - WALLET_REST_Y) / WALLET_REST_SCALE - WALLET_TOP_Y;
          return Math.max(0.28, Math.min(MAX_RESTING_PEEK, maxFromHeader));
        }
        const safeY = getHeaderSafeMaxY(WALLET_INSPECT_Z, true);
        const wy = getInspectWalletY(cardCount);
        const maxFromHeader = (safeY - wy) / WALLET_INSPECT_SCALE - WALLET_TOP_Y;
        return Math.max(0.55, maxFromHeader);
      };

      const createSeatedRecord = (
        rig: FrozenCardRig,
        payload: FrozenCardPayload,
        slotIndex: number,
        totalCount: number,
        fanned: boolean,
      ): SeatedCardRecord => {
        const maxPeek = getMaxLocalPeek(fanned, totalCount);
        const pose = computeWalletSlotPose(slotIndex, totalCount, fanned, maxPeek);
        return {
          rig,
          payload,
          ySpring: createSpring(pose.settledLocalY),
          zSpring: createSpring(pose.laneZ),
          hoverSpring: createSpring(0),
        };
      };

      const totalLogicalCards = () =>
        seatedCards.length +
        (pulledCard && pulledCard.phase !== 'flicking-out' ? 1 : 0);

      const pullOutCardById = (cardId: string) => {
        if (!inspectMode || pulledCard || activeFlight) return;
        const idx = seatedCards.findIndex((c) => c.payload.id === cardId);
        if (idx === -1) return;

        leatherFoley.unlock();
        const [record] = seatedCards.splice(idx, 1);
        hoveredCardId = null;
        snapSpring(record.hoverSpring, 0, 0);

        // Capture exact current world transform so pull-out starts seamlessly with zero 1-frame jump
        walletAssembly.group.updateMatrixWorld(true);
        record.rig.group.updateMatrixWorld(true);
        record.rig.group.getWorldPosition(_tmpVecA);
        record.rig.group.getWorldQuaternion(_tmpQuatA);
        record.rig.group.getWorldScale(_tmpVecB);
        _tmpEuler.setFromQuaternion(_tmpQuatA, 'XYZ');

        scene.add(record.rig.group);
        record.rig.group.position.copy(_tmpVecA);
        record.rig.group.rotation.copy(_tmpEuler);
        const initScale = Math.max(0.2, _tmpVecB.x);
        record.rig.group.scale.set(initScale, initScale, initScale);
        record.rig.setOpacity(1);

        const posXSpring = createSpring(_tmpVecA.x);
        const posYSpring = createSpring(_tmpVecA.y);
        const posZSpring = createSpring(_tmpVecA.z);
        const scaleSpring = createSpring(initScale);
        const rotXSpring = createSpring(_tmpEuler.x);
        const rotYSpring = createSpring(_tmpEuler.y);
        const rotZSpring = createSpring(_tmpEuler.z);
        const flipHopSpring = createSpring(0);

        if (reducedMotion) {
          snapSpring(posXSpring, 0, 0);
          snapSpring(posYSpring, PULLED_CARD_Y, 0);
          snapSpring(posZSpring, PULLED_CARD_Z, 0);
          snapSpring(scaleSpring, PULLED_CARD_SCALE, 0);
          snapSpring(rotXSpring, 0, 0);
          snapSpring(rotYSpring, 0, 0);
          snapSpring(rotZSpring, 0, 0);
        } else {
          // Physical upward pull impulse out of the leather pocket
          posYSpring.velocity = 2.1;
          posZSpring.velocity = 1.6;
          leatherFoley.playCardSlide(true);
        }

        pulledCard = {
          record,
          originalIndex: idx,
          phase: 'pulled',
          posXSpring,
          posYSpring,
          posZSpring,
          scaleSpring,
          rotXSpring,
          rotYSpring,
          rotZSpring,
          flipHopSpring,
          opacity: 1,
          flipped: false,
          dragging: false,
          pointerId: null,
          dragStartClientX: 0,
          dragStartClientY: 0,
          dragStartTimeMs: 0,
          lastClientX: 0,
          lastClientY: 0,
          lastMoveTimeMs: 0,
          dragDxPx: 0,
          dragDyPx: 0,
          dragVelX: 0,
          dragVelY: 0,
          maxMovePx: 0,
          pastThreshold: false,
          returnElapsedSec: 0,
          returnStartPos: new THREE.Vector3(),
          returnStartQuat: new THREE.Quaternion(),
          returnStartScale: initScale,
          returnReparented: false,
          returnRecoilFired: false,
          flickElapsedSec: 0,
          flickVelX: 0,
          flickVelY: 0,
          flickVelZ: 0,
          flickSpinX: 0,
          flickSpinY: 0,
          flickSpinZ: 0,
        };

        emitDragThreshold(false);
        emitPulledCard(record.payload);
        updateCursor();
        wakeRenderLoop();
      };

      const startReturnPulledCard = (immediate = false) => {
        if (!pulledCard || pulledCard.phase !== 'pulled') return;
        const pc = pulledCard;
        pc.dragging = false;
        pc.pointerId = null;
        pc.record.rig.setOpacity(1);
        emitDragThreshold(false);

        const restoreIdx = Math.max(0, Math.min(pc.originalIndex, seatedCards.length));

        if (immediate || reducedMotion) {
          const nextCount = seatedCards.length + 1;
          const pose = computeWalletSlotPose(
            restoreIdx,
            nextCount,
            inspectMode,
            getMaxLocalPeek(inspectMode, nextCount),
          );
          walletAssembly.cardsContainer.add(pc.record.rig.group);
          pc.record.rig.group.position.set(0, pose.settledLocalY, pose.laneZ);
          pc.record.rig.group.rotation.set(0, 0, -Math.PI / 2);
          pc.record.rig.group.scale.set(1, 1, WALLET_SEATED_Z_SCALE);
          snapSpring(pc.record.ySpring, pose.settledLocalY, 0);
          snapSpring(pc.record.zSpring, pose.laneZ, 0);
          snapSpring(pc.record.hoverSpring, 0, 0);
          seatedCards.splice(restoreIdx, 0, pc.record);
          pulledCard = null;
          emitPulledCard(null);
          updateCursor();
          wakeRenderLoop();
          return;
        }

        pc.phase = 'returning';
        pc.returnElapsedSec = 0;
        pc.returnStartPos.copy(pc.record.rig.group.position);
        pc.returnStartQuat.copy(pc.record.rig.group.quaternion);
        pc.returnStartScale = Math.max(0.2, pc.record.rig.group.scale.x);
        pc.returnReparented = false;
        pc.returnRecoilFired = false;
        pc.originalIndex = restoreIdx;
        emitPulledCard(null);
        updateCursor();
        wakeRenderLoop();
      };

      const launchFlickOutDelete = (dirX: number, dirY: number, speedMult = 1.0) => {
        if (!pulledCard || pulledCard.phase === 'flicking-out') return;
        const pc = pulledCard;
        pc.dragging = false;
        pc.pointerId = null;
        emitDragThreshold(false);

        const deletedPayload = pc.record.payload;
        const deletedIndex = pc.originalIndex;
        const remainingCount = seatedCards.length;

        // Normalize flick vector with crisp upward/horizontal launch energy
        const mag = Math.hypot(dirX, dirY);
        const nx = mag > 0.05 ? dirX / mag : 0.86;
        const ny = mag > 0.05 ? dirY / mag : 0.5;

        // Subtle wallet relief bounce when card leaves the wallet
        if (!reducedMotion) {
          walletRecoilYSpring.velocity = 0.72;
          walletRecoilRotXSpring.velocity = -0.36;
          walletScaleSpring.velocity = 0.18;
          leatherFoley.playCardSlide(false);
        }

        // Notify React immediately so addedCards & 3.5s undo pill update instantaneously
        container.dataset.walletCount = String(remainingCount);
        emitPulledCard(null);
        onCardDeletedRef.current?.(deletedPayload, deletedIndex, remainingCount);

        if (remainingCount === 0) {
          inspectMode = false;
          hoveredCardId = null;
          parallaxTargetX = 0;
          parallaxTargetY = 0;
          emitWalletSettled(false);
        }

        if (reducedMotion) {
          pc.record.rig.group.removeFromParent();
          pc.record.rig.dispose();
          pulledCard = null;
          if (seatedCards.length === 0 && !activeFlight) {
            clearAllWalletCards();
          } else {
            wakeRenderLoop();
          }
          updateCursor();
          return;
        }

        pc.phase = 'flicking-out';
        pc.flickElapsedSec = 0;
        pc.flickVelX = nx * 16.5 * speedMult;
        pc.flickVelY = ny * 14.5 * speedMult + 2.4;
        pc.flickVelZ = 2.6;
        pc.flickSpinZ = -nx * 5.4;
        pc.flickSpinY = nx * 3.8;
        pc.flickSpinX = -ny * 2.2;

        updateCursor();
        wakeRenderLoop();
      };

      // Pointer handlers on container (active strictly during Inspect Mode!)
      const handlePointerDown = (e: PointerEvent) => {
        if (!inspectMode || activeFlight) return;
        if (e.button !== 0 && e.pointerType === 'mouse') return;

        leatherFoley.unlock();

        // 1. If a card is currently pulled out in front of the wallet:
        if (pulledCard && pulledCard.phase === 'pulled') {
          if (raycastPulledCard(e)) {
            pulledCard.dragging = true;
            pulledCard.pointerId = e.pointerId;
            pulledCard.dragStartClientX = e.clientX;
            pulledCard.dragStartClientY = e.clientY;
            pulledCard.dragStartTimeMs = performance.now();
            pulledCard.lastClientX = e.clientX;
            pulledCard.lastClientY = e.clientY;
            pulledCard.lastMoveTimeMs = pulledCard.dragStartTimeMs;
            pulledCard.dragDxPx = 0;
            pulledCard.dragDyPx = 0;
            pulledCard.dragVelX = 0;
            pulledCard.dragVelY = 0;
            pulledCard.maxMovePx = 0;
            pulledCard.pastThreshold = false;
            try {
              container.setPointerCapture(e.pointerId);
            } catch {
              // ignore if synthetic event
            }
            updateCursor();
            wakeRenderLoop();
          } else {
            // Tapping outside the pulled card glides it smoothly back into its leather slot
            startReturnPulledCard(false);
          }
          return;
        }

        // 2. Otherwise, check if the user pressed a peeking fanned card inside LeatherWallet3D
        const hitId = raycastSeatedCard(e);
        if (hitId) {
          pendingCardTap = {
            cardId: hitId,
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
          };
          hoveredCardId = hitId;
          updateCursor();
          wakeRenderLoop();
        }
      };

      const handlePointerMove = (e: PointerEvent) => {
        if (!inspectMode) return;

        const now = performance.now();

        // Active 3D drag on pulled-out card
        if (pulledCard && pulledCard.phase === 'pulled' && pulledCard.dragging) {
          if (pulledCard.pointerId !== null && e.pointerId !== pulledCard.pointerId) return;

          const dtMoveSec = Math.max(0.004, (now - pulledCard.lastMoveTimeMs) / 1000);
          const instVx = (e.clientX - pulledCard.lastClientX) / dtMoveSec;
          const instVy = (e.clientY - pulledCard.lastClientY) / dtMoveSec;
          pulledCard.dragVelX = pulledCard.dragVelX * 0.45 + instVx * 0.55;
          pulledCard.dragVelY = pulledCard.dragVelY * 0.45 + instVy * 0.55;
          pulledCard.lastClientX = e.clientX;
          pulledCard.lastClientY = e.clientY;
          pulledCard.lastMoveTimeMs = now;

          pulledCard.dragDxPx = e.clientX - pulledCard.dragStartClientX;
          pulledCard.dragDyPx = e.clientY - pulledCard.dragStartClientY;
          const totalTravel = Math.hypot(pulledCard.dragDxPx, pulledCard.dragDyPx);
          if (totalTravel > pulledCard.maxMovePx) pulledCard.maxMovePx = totalTravel;

          const effectiveDragPx = Math.hypot(
            pulledCard.dragDxPx,
            Math.min(0, pulledCard.dragDyPx),
          );
          const speedUpOrHoriz = Math.hypot(
            pulledCard.dragVelX,
            Math.min(0, pulledCard.dragVelY),
          );
          const past =
            effectiveDragPx > DELETE_DRAG_THRESHOLD_PX ||
            (effectiveDragPx > 34 && speedUpOrHoriz > DELETE_FLICK_SPEED_PX_SEC);

          pulledCard.pastThreshold = past;
          emitDragThreshold(past);
          wakeRenderLoop();
          return;
        }

        // Subtle +-6 deg pointer/touch parallax in Inspect Mode
        const rect = container.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const nx = THREE.MathUtils.clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
          const ny = THREE.MathUtils.clamp(((e.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
          if (
            Math.abs(nx - parallaxTargetX) > 0.004 ||
            Math.abs(ny - parallaxTargetY) > 0.004
          ) {
            parallaxTargetX = nx;
            parallaxTargetY = ny;
            wakeRenderLoop();
          }
        }

        // Tactile 60fps hover / vertical finger-drag riffle raycast on fanned peeking cards
        if (!pulledCard && !activeFlight && now - lastHoverRaycastMs >= 16) {
          lastHoverRaycastMs = now;
          const nextHover = raycastSeatedCard(e);
          if (nextHover !== hoveredCardId) {
            hoveredCardId = nextHover;
            updateCursor();
            wakeRenderLoop();
          }
        }
      };

      const finishPointer = (e: PointerEvent, cancelled: boolean) => {
        if (pulledCard && pulledCard.phase === 'pulled' && pulledCard.dragging) {
          if (pulledCard.pointerId !== null && e.pointerId !== pulledCard.pointerId) return;
          try {
            if (container.hasPointerCapture(e.pointerId)) {
              container.releasePointerCapture(e.pointerId);
            }
          } catch {
            // ignore
          }

          const pc = pulledCard;
          pc.dragging = false;
          pc.pointerId = null;

          const elapsedTapMs = performance.now() - pc.dragStartTimeMs;
          const effectiveDragPx = Math.hypot(pc.dragDxPx, Math.min(0, pc.dragDyPx));
          const speedUpOrHoriz = Math.hypot(pc.dragVelX, Math.min(0, pc.dragVelY));
          const isFastFlick =
            !cancelled &&
            effectiveDragPx > 28 &&
            speedUpOrHoriz > DELETE_FLICK_SPEED_PX_SEC;
          const isPastDistance = !cancelled && effectiveDragPx > DELETE_DRAG_THRESHOLD_PX;

          if (isPastDistance || isFastFlick) {
            const worldDirX =
              Math.abs(pc.dragVelX) > 220 ? pc.dragVelX : pc.dragDxPx;
            const worldDirY =
              -(Math.abs(pc.dragVelY) > 220 ? Math.min(0, pc.dragVelY) : Math.min(0, pc.dragDyPx));
            const speedBoost = THREE.MathUtils.clamp(
              0.95 + speedUpOrHoriz / 2200,
              0.95,
              1.65,
            );
            launchFlickOutDelete(worldDirX, worldDirY, speedBoost);
            return;
          }

          // Tap-to-Flip! (small movement, quick release)
          if (!cancelled && pc.maxMovePx < 10 && elapsedTapMs < 400) {
            pc.flipped = !pc.flipped;
            if (reducedMotion) {
              snapSpring(pc.rotYSpring, pc.flipped ? Math.PI : 0, 0);
            } else {
              pc.rotYSpring.velocity += pc.flipped ? 2.85 : -2.85;
              pc.flipHopSpring.velocity = 1.95;
              pc.rotXSpring.velocity -= 0.65;
              leatherFoley.playCardSlide(pc.flipped);
            }
          }

          // Release below threshold: spring smoothly back to center inspection pose
          pc.dragDxPx = 0;
          pc.dragDyPx = 0;
          pc.dragVelX = 0;
          pc.dragVelY = 0;
          pc.pastThreshold = false;
          emitDragThreshold(false);
          updateCursor();
          wakeRenderLoop();
          return;
        }

        if (pendingCardTap && pendingCardTap.pointerId === e.pointerId) {
          const tap = pendingCardTap;
          pendingCardTap = null;
          if (!cancelled) {
            const moveDist = Math.hypot(e.clientX - tap.startX, e.clientY - tap.startY);
            if (moveDist < 14) {
              pullOutCardById(tap.cardId);
            } else if (e.pointerType !== 'mouse' && hoveredCardId !== null) {
              // Touch finger finished vertical deck riffle: settle cards back smoothly
              hoveredCardId = null;
              updateCursor();
              wakeRenderLoop();
            }
          } else if (e.pointerType !== 'mouse' && hoveredCardId !== null) {
            hoveredCardId = null;
            updateCursor();
            wakeRenderLoop();
          }
        }
      };

      const handlePointerUp = (e: PointerEvent) => finishPointer(e, false);
      const handlePointerCancel = (e: PointerEvent) => finishPointer(e, true);
      const handlePointerLeave = () => {
        if (!inspectMode) return;
        if (hoveredCardId !== null) {
          hoveredCardId = null;
          updateCursor();
          wakeRenderLoop();
        }
        if (parallaxTargetX !== 0 || parallaxTargetY !== 0) {
          parallaxTargetX = 0;
          parallaxTargetY = 0;
          wakeRenderLoop();
        }
      };

      container.addEventListener('pointerdown', handlePointerDown);
      container.addEventListener('pointermove', handlePointerMove);
      container.addEventListener('pointerup', handlePointerUp);
      container.addEventListener('pointercancel', handlePointerCancel);
      container.addEventListener('pointerleave', handlePointerLeave);

      const commitFlightImmediately = (notify: boolean) => {
        if (!activeFlight) return;
        const prev = activeFlight;
        activeFlight = null;
        flightGlintLight.intensity = 0;
        const insertIdx = Math.max(0, Math.min(prev.targetIndex, seatedCards.length));
        const nextTotal = seatedCards.length + 1;
        const pose = computeWalletSlotPose(
          insertIdx,
          nextTotal,
          inspectMode,
          getMaxLocalPeek(inspectMode, nextTotal),
        );
        walletAssembly.cardsContainer.add(prev.rig.group);
        prev.rig.group.position.set(0, pose.settledLocalY, pose.laneZ);
        prev.rig.group.rotation.set(0, 0, -Math.PI / 2);
        prev.rig.group.scale.set(1, 1, WALLET_SEATED_Z_SCALE);
        prev.rig.setOpacity(1);
        const rec = createSeatedRecord(prev.rig, prev.payload, insertIdx, nextTotal, inspectMode);
        seatedCards.splice(insertIdx, 0, rec);
        container.dataset.walletCount = String(totalLogicalCards());
        container.dataset.cardFlying = '0';
        if (notify) {
          if (prev.kind === 'completed' && !prev.overlapFired) {
            prev.overlapFired = true;
            onFlightOverlapReadyRef.current?.(prev.payload, totalLogicalCards());
          }
          if (!prev.settledEventFired) {
            prev.settledEventFired = true;
            if (prev.kind === 'undo') {
              onCardRestoredRef.current?.(prev.payload, insertIdx, totalLogicalCards());
            } else {
              onCardSeatedRef.current?.(prev.payload, totalLogicalCards());
            }
          }
        }
        wakeRenderLoop();
      };

      const clearAllWalletCards = () => {
        if (activeFlight) {
          activeFlight.rig.group.removeFromParent();
          activeFlight.rig.dispose();
          activeFlight = null;
        }
        if (pulledCard) {
          pulledCard.record.rig.group.removeFromParent();
          pulledCard.record.rig.dispose();
          pulledCard = null;
        }
        while (seatedCards.length > 0) {
          const rec = seatedCards.pop()!;
          rec.rig.group.removeFromParent();
          rec.rig.dispose();
        }
        flightGlintLight.intensity = 0;
        walletVisible = false;
        depthBlurred = false;
        inspectMode = false;
        dismissedOffscreen = false;
        hoveredCardId = null;
        pendingCardTap = null;
        parallaxTargetX = 0;
        parallaxTargetY = 0;
        snapSpring(parallaxXSpring, 0, 0);
        snapSpring(parallaxYSpring, 0, 0);
        hasClearedOnce = false;
        walletAssembly.group.visible = false;
        walletShadowMesh.visible = false;
        snapSpring(walletScaleSpring, 0.001, 0);
        snapSpring(walletYSpring, WALLET_REST_Y, 0);
        snapSpring(walletZSpring, WALLET_REST_Z, 0);
        snapSpring(walletRotXSpring, WALLET_REST_ROT_X, 0);
        snapSpring(walletRotYSpring, -0.07, 0);
        snapSpring(walletRecoilYSpring, 0, 0);
        snapSpring(walletRecoilRotXSpring, 0, 0);
        snapSpring(walletShadowPulseSpring, 0, 0);
        container.dataset.walletCount = '0';
        container.dataset.cardFlying = '0';
        container.dataset.inspectMode = '0';
        container.style.filter = 'none';
        container.style.opacity = '1';
        emitDragThreshold(false);
        emitPulledCard(null);
        emitWalletSettled(false);
        updateCursor();
        renderer.clear();
        hasClearedOnce = true;
      };

      container.dataset.platform = initialPlatform;
      container.dataset.walletCount = '0';
      container.dataset.cardFlying = '0';
      container.dataset.walletSettled = '0';
      container.dataset.inspectMode = '0';

      actionsRef.current = {
        setPlatform: (platform) => {
          activePlatform = platform;
          container.dataset.platform = platform;
          requestAnimationFrame(updateFraming);
        },
        setDepthBlurred: (blurred) => {
          if (depthBlurred === blurred) return;
          depthBlurred = blurred;
          container.dataset.depthBlurred = blurred ? '1' : '0';
          container.style.filter = blurred ? 'blur(6px)' : 'none';
          container.style.opacity = blurred ? '0.88' : '1';
          if (walletVisible || activeFlight || pulledCard) {
            wakeRenderLoop();
          }
        },
        setInspectMode: (active) => {
          if (inspectMode === active) return;
          inspectMode = active;
          inspectToggleMs = performance.now();
          container.dataset.inspectMode = active ? '1' : '0';
          hoveredCardId = null;
          pendingCardTap = null;

          if (!active) {
            parallaxTargetX = 0;
            parallaxTargetY = 0;
            if (pulledCard && pulledCard.phase === 'pulled') {
              startReturnPulledCard(false);
            }
          } else {
            // Entering Inspect Mode: ensure blur is off and give a crisp subtle welcome bounce
            if (depthBlurred) {
              depthBlurred = false;
              container.style.filter = 'none';
              container.style.opacity = '1';
            }
            if (!reducedMotion) {
              walletRecoilYSpring.velocity = -0.68;
              walletRecoilRotXSpring.velocity = 0.38;
              leatherFoley.playPocketGlide(0.32, 1.04);
            }
          }

          if (reducedMotion) {
            const n = Math.max(1, seatedCards.length);
            const maxPeek = getMaxLocalPeek(active, n);
            for (let i = 0; i < seatedCards.length; i++) {
              const pose = computeWalletSlotPose(i, n, active, maxPeek);
              snapSpring(seatedCards[i].ySpring, pose.settledLocalY, 0);
              snapSpring(seatedCards[i].zSpring, pose.laneZ, 0);
              snapSpring(seatedCards[i].hoverSpring, 0, 0);
            }
          }

          updateCursor();
          wakeRenderLoop();
        },
        setDismissedOffscreen: (dismissed) => {
          if (dismissedOffscreen === dismissed) return;
          dismissedOffscreen = dismissed;
          container.dataset.walletDismissed = dismissed ? '1' : '0';
          if (dismissed) {
            inspectMode = false;
            container.dataset.inspectMode = '0';
            hoveredCardId = null;
            pendingCardTap = null;
            if (pulledCard && pulledCard.phase === 'pulled') {
              startReturnPulledCard(true);
            }
            emitWalletSettled(false);
            if (!reducedMotion && walletVisible) {
              walletYSpring.velocity = Math.min(walletYSpring.velocity, -4.8);
            }
          } else if (!reducedMotion && walletVisible) {
            walletYSpring.velocity = Math.max(walletYSpring.velocity, 3.6);
          }
          updateCursor();
          if (walletVisible || activeFlight || pulledCard) {
            wakeRenderLoop();
          }
        },
        returnPulledCardToWallet: () => {
          startReturnPulledCard(false);
        },
        deletePulledCard: () => {
          if (!pulledCard || pulledCard.phase !== 'pulled') return;
          launchFlickOutDelete(0.92, 0.42, 1.15);
        },
        commitPendingFlightIfAny: () => {
          commitFlightImmediately(true);
        },
        flyCompletedCardToWallet: (payload, startPose) => {
          if (activeFlight) {
            commitFlightImmediately(true);
          }
          if (pulledCard && pulledCard.phase === 'pulled') {
            startReturnPulledCard(true);
          }
          inspectMode = false;
          container.dataset.inspectMode = '0';
          // Beat 1: Immediately clear CSS depth-of-field blur (220ms) as wallet wakes into razor-sharp focus
          if (depthBlurred) {
            depthBlurred = false;
            container.dataset.depthBlurred = '0';
            container.style.filter = 'none';
            container.style.opacity = '1';
          }
          emitWalletSettled(false);

          // Newcomer inserts into front lane (slot 0) so existing stack visibly shifts back & steps up during Beat 3
          const targetIndex = 0;
          const nextCount = seatedCards.length + 1;
          const slotPose = computeWalletSlotPose(
            targetIndex,
            nextCount,
            false,
            getMaxLocalPeek(false, nextCount),
          );
          const rig = createFrozenCardRig(pool, payload);

          if (!walletVisible) {
            walletVisible = true;
            walletAssembly.group.visible = true;
            snapSpring(walletScaleSpring, 0.08, 2.6);
            snapSpring(walletYSpring, WALLET_CATCH_Y + 0.36, -1.2);
            snapSpring(walletZSpring, -0.95, 2.4);
            snapSpring(walletRotXSpring, WALLET_CATCH_ROT_X + 0.14, -0.45);
            snapSpring(walletRotYSpring, -0.14, 0.25);
          }

          if (reducedMotion) {
            walletAssembly.cardsContainer.add(rig.group);
            rig.group.position.set(0, slotPose.settledLocalY, slotPose.laneZ);
            rig.group.rotation.set(0, 0, -Math.PI / 2);
            rig.group.scale.set(1, 1, WALLET_SEATED_Z_SCALE);
            seatedCards.splice(
              targetIndex,
              0,
              createSeatedRecord(rig, payload, targetIndex, nextCount, false),
            );
            const maxPeek = getMaxLocalPeek(false, seatedCards.length);
            for (let i = 0; i < seatedCards.length; i++) {
              const p = computeWalletSlotPose(i, seatedCards.length, false, maxPeek);
              snapSpring(seatedCards[i].ySpring, p.settledLocalY, 0);
              snapSpring(seatedCards[i].zSpring, p.laneZ, 0);
              seatedCards[i].rig.group.position.set(0, p.settledLocalY, p.laneZ);
            }
            snapSpring(walletScaleSpring, WALLET_REST_SCALE, 0);
            snapSpring(walletYSpring, WALLET_REST_Y, 0);
            snapSpring(walletZSpring, WALLET_REST_Z, 0);
            snapSpring(walletRotXSpring, WALLET_REST_ROT_X, 0);
            snapSpring(walletRotYSpring, -0.07, 0);
            container.dataset.walletCount = String(seatedCards.length);
            container.dataset.cardFlying = '0';
            onFlightOverlapReadyRef.current?.(payload, seatedCards.length);
            onCardSeatedRef.current?.(payload, seatedCards.length);
            emitWalletSettled(true);
            wakeRenderLoop();
            return;
          }

          const startPos = new THREE.Vector3(...startPose.pos);
          _tmpEuler.set(...startPose.rot);
          const startQuat = new THREE.Quaternion().setFromEuler(_tmpEuler);
          const startScale = Math.max(0.55, startPose.scale);

          // Beat 1 anticipation dip end pose (y: -0.14, rotX: +0.09, scale: *0.98)
          const dipEndPos = startPos.clone().add(new THREE.Vector3(0, -0.14, 0));
          _tmpEuler.set(0.09, 0, 0);
          const dipEndQuat = startQuat.clone().multiply(new THREE.Quaternion().setFromEuler(_tmpEuler));
          const dipEndScale = startScale * 0.98;

          rig.group.position.copy(startPos);
          rig.group.quaternion.copy(startQuat);
          rig.group.scale.set(startScale, startScale, startScale);
          scene.add(rig.group);

          activeFlight = {
            kind: 'completed',
            rig,
            payload,
            targetIndex,
            settledLocalY: slotPose.settledLocalY,
            laneZ: slotPose.laneZ,
            elapsedSec: 0,
            startPos,
            startQuat,
            startScale,
            dipEndPos,
            dipEndQuat,
            dipEndScale,
            reparented: false,
            recoilFired: false,
            stackSettleFired: false,
            overlapFired: false,
            settledEventFired: false,
            seatYSpring: createSpring(slotPose.settledLocalY),
          };

          container.dataset.cardFlying = '1';
          // Flush exact handoff frame synchronously so there is ZERO 1-frame flicker across canvases
          renderer.render(scene, camera);
          wakeRenderLoop();
        },
        flyBackUndoneCard: (payload, targetIndex) => {
          if (activeFlight) {
            commitFlightImmediately(true);
          }
          // If a flick-out card is still vanishing off-screen, dispose it cleanly first
          if (pulledCard && pulledCard.phase === 'flicking-out') {
            pulledCard.record.rig.group.removeFromParent();
            pulledCard.record.rig.dispose();
            pulledCard = null;
          } else if (pulledCard && pulledCard.phase === 'pulled') {
            startReturnPulledCard(true);
          }

          const clampedIndex = Math.max(0, Math.min(targetIndex, seatedCards.length));
          const nextCount = seatedCards.length + 1;
          const slotPose = computeWalletSlotPose(
            clampedIndex,
            nextCount,
            inspectMode,
            getMaxLocalPeek(inspectMode, nextCount),
          );
          const rig = createFrozenCardRig(pool, payload);

          if (!walletVisible) {
            walletVisible = true;
            walletAssembly.group.visible = true;
            snapSpring(walletScaleSpring, 0.14, 3.2);
            snapSpring(
              walletYSpring,
              inspectMode ? getInspectWalletY(1) - 0.35 : WALLET_REST_Y - 0.35,
              1.4,
            );
            snapSpring(walletZSpring, -0.9, 2.0);
            snapSpring(walletRotXSpring, 0.32, -0.4);
            snapSpring(walletRotYSpring, -0.1, 0.2);
          }

          if (reducedMotion) {
            walletAssembly.cardsContainer.add(rig.group);
            rig.group.position.set(0, slotPose.settledLocalY, slotPose.laneZ);
            rig.group.rotation.set(0, 0, -Math.PI / 2);
            rig.group.scale.set(1, 1, WALLET_SEATED_Z_SCALE);
            seatedCards.splice(
              clampedIndex,
              0,
              createSeatedRecord(rig, payload, clampedIndex, nextCount, inspectMode),
            );
            const maxPeek = getMaxLocalPeek(inspectMode, seatedCards.length);
            for (let i = 0; i < seatedCards.length; i++) {
              const p = computeWalletSlotPose(i, seatedCards.length, inspectMode, maxPeek);
              snapSpring(seatedCards[i].ySpring, p.settledLocalY, 0);
              snapSpring(seatedCards[i].zSpring, p.laneZ, 0);
              seatedCards[i].rig.group.position.set(0, p.settledLocalY, p.laneZ);
            }
            container.dataset.walletCount = String(totalLogicalCards());
            onCardRestoredRef.current?.(payload, clampedIndex, totalLogicalCards());
            emitWalletSettled(!inspectMode);
            wakeRenderLoop();
            return;
          }

          // Launch smoothly from off-screen upper-right arc straight back into its wallet slot
          const startPos = new THREE.Vector3(3.6, 2.5, 1.25);
          _tmpEuler.set(-0.25, 0.45, -0.65);
          const startQuat = new THREE.Quaternion().setFromEuler(_tmpEuler);
          const startScale = 0.72;

          rig.group.position.copy(startPos);
          rig.group.quaternion.copy(startQuat);
          rig.group.scale.set(startScale, startScale, startScale);
          scene.add(rig.group);

          activeFlight = {
            kind: 'undo',
            rig,
            payload,
            targetIndex: clampedIndex,
            settledLocalY: slotPose.settledLocalY,
            laneZ: slotPose.laneZ,
            elapsedSec: 0,
            startPos,
            startQuat,
            startScale,
            dipEndPos: startPos.clone(),
            dipEndQuat: startQuat.clone(),
            dipEndScale: startScale,
            reparented: false,
            recoilFired: false,
            stackSettleFired: false,
            overlapFired: true,
            settledEventFired: false,
            seatYSpring: createSpring(slotPose.settledLocalY),
          };

          leatherFoley.playCardSlide(true);
          wakeRenderLoop();
        },
        removeCardById: (cardId) => {
          const idx = seatedCards.findIndex((c) => c.payload.id === cardId);
          if (idx === -1) return;
          const [removed] = seatedCards.splice(idx, 1);
          removed.rig.group.removeFromParent();
          removed.rig.dispose();

          if (seatedCards.length === 0 && !activeFlight && !pulledCard) {
            clearAllWalletCards();
            return;
          }

          container.dataset.walletCount = String(totalLogicalCards());
          if (reducedMotion) {
            const maxPeek = getMaxLocalPeek(inspectMode, seatedCards.length);
            for (let i = 0; i < seatedCards.length; i++) {
              const pose = computeWalletSlotPose(i, seatedCards.length, inspectMode, maxPeek);
              snapSpring(seatedCards[i].ySpring, pose.settledLocalY, 0);
              snapSpring(seatedCards[i].zSpring, pose.laneZ, 0);
              seatedCards[i].rig.group.position.set(0, pose.settledLocalY, pose.laneZ);
            }
          }
          wakeRenderLoop();
        },
        triggerTapBounce: () => {
          if (!walletVisible || activeFlight || reducedMotion) return;
          walletRecoilYSpring.velocity = -0.85;
          walletRecoilRotXSpring.velocity = 0.52;
          walletScaleSpring.velocity = -0.32;
          wakeRenderLoop();
        },
        clearWallet: () => {
          clearAllWalletCards();
        },
      };

      if (!isSoftwareGl) {
        renderer.compile(scene, camera);
      }

      function afterDraw(cb: () => void) {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (!sync) {
          frameId = window.setTimeout(cb, 50);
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
            frameId = window.setTimeout(poll, 6);
          } else {
            gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 50);
          }
        };
        frameId = window.setTimeout(poll, 6);
      }

      const SPRING_EPS = 0.0005;
      const isSpringMoving = (s: { value: number; velocity: number }, target: number) =>
        Math.abs(s.velocity) >= SPRING_EPS || Math.abs(s.value - target) >= SPRING_EPS;

      const tick = () => {
        if (disposed) return;

        const now = performance.now();
        const rawDtSec = Math.max(0.001, (now - lastTime) / 1000);
        const dt = Math.min(isSoftwareGl ? 0.35 : 0.05, rawDtSec);
        lastTime = now;
        needsRender = false;

        // Zero GPU cost when wallet is completely empty — stop loop immediately
        if (!walletVisible && !activeFlight && !pulledCard) {
          if (!hasClearedOnce) {
            renderer.clear();
            hasClearedOnce = true;
          }
          isLoopRunning = false;
          return;
        }
        hasClearedOnce = false;

        const isCompletedFlight = activeFlight !== null && activeFlight.kind === 'completed';
        const isCompletedFlightCatching =
          isCompletedFlight && activeFlight!.elapsedSec < BEAT5_OVERLAP_SEC;
        const isBlurred = !isCompletedFlight && !inspectMode && depthBlurred;
        const isCardPulledOut = pulledCard !== null && pulledCard.phase === 'pulled';
        const isEmptyWalletDismissing =
          seatedCards.length === 0 &&
          activeFlight === null &&
          (pulledCard === null || pulledCard.phase === 'flicking-out');

        const inspectCount = Math.max(1, totalLogicalCards());
        const inspectWalletY = getInspectWalletY(inspectCount);

        // Strict flight apex safe ceiling (keeps vertical flying card top edge <= HEADER_SAFE_MAX_Y + 0.15)
        const flightSafeTopY = getHeaderSafeMaxY(WALLET_CATCH_Z, false) + 0.15;
        const maxCatchYForHeader =
          flightSafeTopY - (WALLET_HOVER_LOCAL_Y + CARD_W / 2) * WALLET_CATCH_SCALE;
        const effectiveCatchY = Math.min(WALLET_CATCH_Y, maxCatchYForHeader);

        // Wallet target pose across all states: Dismissed (Step 3), Catch, Inspect-Receded, Inspect-Fanned, Blurred, Rest
        const targetWalletY = dismissedOffscreen
          ? -5.85
          : isCompletedFlightCatching
            ? effectiveCatchY
            : inspectMode
              ? isCardPulledOut
                ? inspectWalletY - 0.14
                : inspectWalletY
              : isBlurred
                ? WALLET_BLUR_Y
                : WALLET_REST_Y;
        const targetWalletZ = dismissedOffscreen
          ? WALLET_REST_Z - 0.35
          : isCompletedFlightCatching
            ? WALLET_CATCH_Z
            : inspectMode
              ? isCardPulledOut
                ? WALLET_INSPECT_RECEDE_Z
                : WALLET_INSPECT_Z
              : isBlurred
                ? WALLET_BLUR_Z
                : WALLET_REST_Z;
        const targetWalletScale = isEmptyWalletDismissing
          ? 0.001
          : dismissedOffscreen
            ? WALLET_REST_SCALE * 0.94
            : isCompletedFlightCatching
              ? WALLET_CATCH_SCALE
              : inspectMode
                ? isCardPulledOut
                  ? WALLET_INSPECT_SCALE * 0.96
                  : WALLET_INSPECT_SCALE
                : isBlurred
                  ? WALLET_BLUR_SCALE
                  : WALLET_REST_SCALE;

        // Pointer parallax (+-6 deg) active in Inspect Mode
        const parallaxWeight = inspectMode && !isCardPulledOut ? 1 : inspectMode ? 0.35 : 0;
        const pTargetX = reducedMotion ? 0 : parallaxTargetY * MAX_INSPECT_PARALLAX_RAD * parallaxWeight;
        const pTargetY = reducedMotion ? 0 : parallaxTargetX * MAX_INSPECT_PARALLAX_RAD * parallaxWeight;
        stepSpring(parallaxXSpring, pTargetX, 115, 16, dt);
        stepSpring(parallaxYSpring, pTargetY, 115, 16, dt);

        const targetWalletRotX =
          (dismissedOffscreen
            ? WALLET_REST_ROT_X + 0.16
            : isCompletedFlightCatching
              ? WALLET_CATCH_ROT_X
              : inspectMode
                ? isCardPulledOut
                  ? 0.28
                  : 0.14
                : isBlurred
                  ? 0.16
                  : WALLET_REST_ROT_X) + parallaxXSpring.value;
        const targetWalletRotY =
          (isCompletedFlightCatching
            ? -0.05
            : inspectMode
              ? isCardPulledOut
                ? -0.03
                : -0.02
              : isBlurred
                ? -0.05
                : -0.07) + parallaxYSpring.value;

        const walletPosStiff = dismissedOffscreen ? 195 : 175;
        const walletPosDamp = dismissedOffscreen ? 22 : 20.5;
        stepSpring(walletYSpring, targetWalletY, walletPosStiff, walletPosDamp, dt);
        stepSpring(walletZSpring, targetWalletZ, walletPosStiff, walletPosDamp, dt);
        stepSpring(walletScaleSpring, targetWalletScale, 185, 21, dt);
        stepSpring(walletRotXSpring, targetWalletRotX, 165, 18.5, dt);
        stepSpring(walletRotYSpring, targetWalletRotY, 160, 18.5, dt);

        // Beat 4 Weighted physical leather catch recoil & grounded shadow pulse (stiffness: 260, damping: 18)
        stepSpring(walletRecoilYSpring, 0, 260, 18, dt);
        stepSpring(walletRecoilRotXSpring, 0, 260, 18, dt);
        stepSpring(walletShadowPulseSpring, 0, 260, 18, dt);

        const wScale = Math.max(0.001, walletScaleSpring.value);
        const walletOnScreen = walletYSpring.value > -5.55;
        walletAssembly.group.visible = wScale > 0.015 && walletOnScreen;
        walletAssembly.group.position.set(
          0,
          walletYSpring.value + walletRecoilYSpring.value,
          walletZSpring.value,
        );
        walletAssembly.group.rotation.set(
          walletRotXSpring.value + walletRecoilRotXSpring.value,
          walletRotYSpring.value,
          0,
        );
        walletAssembly.group.scale.setScalar(wScale);
        walletAssembly.group.updateMatrixWorld(true);

        // Position grounded elliptical contact shadow cleanly beneath the wallet's rounded bottom base
        const shadowPulse = Math.max(-0.04, walletShadowPulseSpring.value);
        walletShadowMesh.visible = wScale > 0.05 && walletOnScreen && !dismissedOffscreen;
        walletShadowMesh.position.set(
          0.02 * wScale,
          walletAssembly.group.position.y - (WALLET_OUTER_H * 0.5 + 0.09) * wScale,
          walletAssembly.group.position.z - 0.14,
        );
        walletShadowMesh.scale.setScalar(
          wScale * (isBlurred ? 0.96 : 1.0) * (1 + shadowPulse * 0.95),
        );
        const baseShadowOpacity = isEmptyWalletDismissing
          ? Math.max(0, (wScale / WALLET_REST_SCALE) * 0.85)
          : isBlurred
            ? 0.55
            : isCompletedFlightCatching
              ? 0.76
              : isCardPulledOut
                ? 0.58
                : 0.92;
        walletShadowMat.opacity = THREE.MathUtils.clamp(
          baseShadowOpacity + shadowPulse * 1.45,
          0,
          1,
        );

        // ===== 1. Update Seated Cards (Bounded Multi-Card Peek + 40ms Inspect Fan-Out + Tactile Deck Riffle) =====
        let seatedCardsMoving = false;
        let staggerPending = false;
        const count = seatedCards.length;
        const incomingShiftActive = activeFlight !== null && activeFlight.reparented;
        const effectiveStackCount = Math.max(
          1,
          count +
            (pulledCard && pulledCard.phase !== 'flicking-out' ? 1 : 0) +
            (incomingShiftActive ? 1 : 0),
        );
        const maxRestLocalPeek = getMaxLocalPeek(false, effectiveStackCount);
        const maxInspectLocalPeek = getMaxLocalPeek(true, effectiveStackCount);

        // Identify hovered visual slot index for Apple-Wallet-style tactile deck riffle in Inspect Mode
        let hoveredVisualIdx = -1;
        if (inspectMode && !pulledCard && hoveredCardId !== null) {
          for (let j = 0; j < count; j++) {
            if (seatedCards[j].payload.id === hoveredCardId) {
              let vIdx = j;
              if (incomingShiftActive && j >= activeFlight!.targetIndex) {
                vIdx += 1;
              }
              hoveredVisualIdx = vIdx;
              break;
            }
          }
        }

        for (let i = 0; i < count; i++) {
          const rec = seatedCards[i];
          // Account for visual slot gap if a card is pulled out OR incoming card is gliding into its lane (Beat 3 Living Stack Shift)
          let visualSlotIdx = i;
          if (pulledCard && pulledCard.phase !== 'flicking-out' && i >= pulledCard.originalIndex) {
            visualSlotIdx += 1;
          }
          if (incomingShiftActive && i >= activeFlight!.targetIndex) {
            visualSlotIdx += 1;
          }

          const delayMs = inspectMode
            ? i * INSPECT_STAGGER_MS
            : (count - 1 - i) * 32;
          const elapsedSinceToggle = now - inspectToggleMs;
          const staggerReached = elapsedSinceToggle >= delayMs;
          if (!staggerReached) {
            staggerPending = true;
          }

          const effectiveFanned = staggerReached ? inspectMode : !inspectMode;
          const maxLocalPeek = effectiveFanned ? maxInspectLocalPeek : maxRestLocalPeek;
          const pose = computeWalletSlotPose(
            visualSlotIdx,
            effectiveStackCount,
            effectiveFanned,
            maxLocalPeek,
          );

          // Tactile Deck Riffle: lift hovered card (+0.22), part cards above (+0.12), nudge cards below (-0.06)
          // Strictly clamped so top card NEVER crosses HEADER_SAFE_MAX_Y and bottom card never pokes rounded corners
          let hoverTarget = 0;
          if (inspectMode && !pulledCard && effectiveFanned && hoveredVisualIdx !== -1) {
            if (visualSlotIdx === hoveredVisualIdx) {
              hoverTarget = RIFFLE_HOVER_LIFT;
            } else if (visualSlotIdx > hoveredVisualIdx) {
              hoverTarget = RIFFLE_ABOVE_PART;
            } else {
              hoverTarget = RIFFLE_BELOW_NUDGE;
            }
            const maxAllowedLift = Math.max(0, maxInspectLocalPeek - pose.peekHeight);
            const minAllowedNudge = MIN_CARD_PEEK_LOCAL - pose.peekHeight;
            hoverTarget = THREE.MathUtils.clamp(hoverTarget, minAllowedNudge, maxAllowedLift);
          }

          if (reducedMotion) {
            snapSpring(rec.ySpring, pose.settledLocalY, 0);
            snapSpring(rec.zSpring, pose.laneZ, 0);
            snapSpring(rec.hoverSpring, hoverTarget, 0);
          } else {
            stepSpring(rec.ySpring, pose.settledLocalY, 210, 21.5, dt);
            stepSpring(rec.zSpring, pose.laneZ, 200, 21, dt);
            stepSpring(rec.hoverSpring, hoverTarget, 340, 23, dt);
          }

          rec.rig.group.position.set(0, rec.ySpring.value + rec.hoverSpring.value, rec.zSpring.value);

          if (
            isSpringMoving(rec.ySpring, pose.settledLocalY) ||
            isSpringMoving(rec.zSpring, pose.laneZ) ||
            isSpringMoving(rec.hoverSpring, hoverTarget)
          ) {
            seatedCardsMoving = true;
          }
        }

        // ===== 2. Update Pulled-Out Card (Pull-Out, Tap-to-Flip, Drag-to-Delete, Return, Flick-Out) =====
        let pulledMoving = false;
        if (pulledCard) {
          const pc = pulledCard;

          if (pc.phase === 'pulled') {
            const worldPerPx = getWorldPerPxAtZ(PULLED_CARD_Z);
            const dragWorldX = pc.dragging ? pc.dragDxPx * worldPerPx : 0;
            const dragWorldY = pc.dragging
              ? pc.dragDyPx <= 0
                ? -pc.dragDyPx * worldPerPx
                : -pc.dragDyPx * worldPerPx * 0.25
              : 0;

            const effectiveDragPx = pc.dragging
              ? Math.hypot(pc.dragDxPx, Math.min(0, pc.dragDyPx))
              : 0;
            const dragRatio = effectiveDragPx / DELETE_DRAG_THRESHOLD_PX;

            // Smooth opacity fade past 45% drag distance
            const targetOpacity =
              pc.dragging && dragRatio > 0.45
                ? THREE.MathUtils.clamp(1.0 - (dragRatio - 0.45) * 0.56, 0.46, 1.0)
                : 1.0;
            pc.opacity = THREE.MathUtils.lerp(
              pc.opacity,
              targetOpacity,
              reducedMotion ? 1 : Math.min(1, dt * 18),
            );
            pc.record.rig.setOpacity(pc.opacity);

            // Aerodynamic bank proportional to drag delta
            const bankZ = pc.dragging
              ? THREE.MathUtils.clamp(-pc.dragDxPx * 0.0024, -0.44, 0.44)
              : 0;
            const bankY = pc.dragging
              ? THREE.MathUtils.clamp(pc.dragDxPx * 0.0028, -0.46, 0.46)
              : 0;
            const bankX = pc.dragging
              ? THREE.MathUtils.clamp(pc.dragDyPx * 0.0014, -0.22, 0.14)
              : 0;

            const flipSign = pc.flipped ? -1 : 1;
            const targetPosX = dragWorldX;
            const targetPosY = PULLED_CARD_Y + dragWorldY;
            const targetPosZ = PULLED_CARD_Z + (pc.dragging ? Math.min(0.32, dragRatio * 0.22) : 0);
            const targetScale = PULLED_CARD_SCALE;
            const targetRotX =
              bankX + (pc.dragging ? 0 : parallaxXSpring.value * 0.55);
            const targetRotY =
              (pc.flipped ? Math.PI : 0) +
              bankY * flipSign +
              (pc.dragging ? 0 : parallaxYSpring.value * 0.65 * flipSign);
            const targetRotZ = bankZ;

            const posStiff = pc.dragging ? 440 : 210;
            const posDamp = pc.dragging ? 31 : 21;

            stepSpring(pc.posXSpring, targetPosX, posStiff, posDamp, dt);
            stepSpring(pc.posYSpring, targetPosY, posStiff, posDamp, dt);
            stepSpring(pc.posZSpring, targetPosZ, 220, 22, dt);
            stepSpring(pc.scaleSpring, targetScale, 210, 21, dt);
            stepSpring(pc.rotXSpring, targetRotX, 200, 19, dt);
            stepSpring(pc.rotYSpring, targetRotY, 185, 17.5, dt);
            stepSpring(pc.rotZSpring, targetRotZ, 215, 20, dt);
            stepSpring(pc.flipHopSpring, 0, 180, 15.5, dt);

            pc.record.rig.group.position.set(
              pc.posXSpring.value,
              pc.posYSpring.value + pc.flipHopSpring.value * 0.14,
              pc.posZSpring.value + pc.flipHopSpring.value * 0.22,
            );
            pc.record.rig.group.rotation.set(
              pc.rotXSpring.value,
              pc.rotYSpring.value,
              pc.rotZSpring.value,
            );
            const s = Math.max(0.1, pc.scaleSpring.value);
            pc.record.rig.group.scale.set(s, s, s);

            if (
              pc.dragging ||
              Math.abs(pc.opacity - targetOpacity) > 0.005 ||
              isSpringMoving(pc.posXSpring, targetPosX) ||
              isSpringMoving(pc.posYSpring, targetPosY) ||
              isSpringMoving(pc.posZSpring, targetPosZ) ||
              isSpringMoving(pc.scaleSpring, targetScale) ||
              isSpringMoving(pc.rotXSpring, targetRotX) ||
              isSpringMoving(pc.rotYSpring, targetRotY) ||
              isSpringMoving(pc.rotZSpring, targetRotZ) ||
              isSpringMoving(pc.flipHopSpring, 0)
            ) {
              pulledMoving = true;
            }
          } else if (pc.phase === 'returning') {
            pulledMoving = true;
            pc.returnElapsedSec += dt;
            const re = pc.returnElapsedSec;
            const targetIdx = Math.max(0, Math.min(pc.originalIndex, seatedCards.length));
            const nextCount = seatedCards.length + 1;
            const targetPose = computeWalletSlotPose(
              targetIdx,
              nextCount,
              inspectMode,
              getMaxLocalPeek(inspectMode, nextCount),
            );

            if (re < RETURN_APPROACH_END_SEC) {
              _tmpVecA.set(0, WALLET_HOVER_LOCAL_Y, targetPose.laneZ);
              walletAssembly.group.localToWorld(_tmpVecA);
              walletAssembly.group.getWorldQuaternion(_tmpQuatA);
              _tmpQuatB.copy(_tmpQuatA).multiply(_slotRotZQuat);

              const u = easeInOutCubic(re / RETURN_APPROACH_END_SEC);
              _tmpVecB.lerpVectors(pc.returnStartPos, _tmpVecA, u);
              _tmpVecB.z += Math.sin(Math.PI * u) * 0.32;

              _tmpQuatC.copy(pc.returnStartQuat).slerp(_tmpQuatB, u);
              const curScale = THREE.MathUtils.lerp(
                pc.returnStartScale,
                Math.max(0.05, walletScaleSpring.value),
                u,
              );

              pc.record.rig.group.position.copy(_tmpVecB);
              pc.record.rig.group.quaternion.copy(_tmpQuatC);
              pc.record.rig.group.scale.set(
                curScale,
                curScale,
                curScale * THREE.MathUtils.lerp(1.0, WALLET_SEATED_Z_SCALE, u),
              );
            } else {
              if (!pc.returnReparented) {
                pc.returnReparented = true;
                walletAssembly.cardsContainer.add(pc.record.rig.group);
                pc.record.rig.group.rotation.set(0, 0, -Math.PI / 2);
                pc.record.rig.group.scale.set(1, 1, WALLET_SEATED_Z_SCALE);
                leatherFoley.playPocketGlide(0.32, 0.96);
              }
              const insertU = easeInOutCubic(
                THREE.MathUtils.clamp(
                  (re - RETURN_APPROACH_END_SEC) /
                    (RETURN_INSERT_END_SEC - RETURN_APPROACH_END_SEC),
                  0,
                  1,
                ),
              );
              const curY = THREE.MathUtils.lerp(
                WALLET_HOVER_LOCAL_Y,
                targetPose.settledLocalY,
                insertU,
              );
              pc.record.rig.group.position.set(0, curY, targetPose.laneZ);

              if (re >= RETURN_RECOIL_AT_SEC && !pc.returnRecoilFired) {
                pc.returnRecoilFired = true;
                walletRecoilYSpring.velocity = -1.35;
                walletRecoilRotXSpring.velocity = 0.82;
                leatherFoley.playLeatherSeat(0.82);
              }

              if (re >= RETURN_INSERT_END_SEC) {
                snapSpring(pc.record.ySpring, targetPose.settledLocalY, 0);
                snapSpring(pc.record.zSpring, targetPose.laneZ, 0);
                snapSpring(pc.record.hoverSpring, 0, 0);
                pc.record.rig.group.position.set(0, targetPose.settledLocalY, targetPose.laneZ);
                seatedCards.splice(targetIdx, 0, pc.record);
                pulledCard = null;
                updateCursor();
              }
            }
          } else if (pc.phase === 'flicking-out') {
            pulledMoving = true;
            pc.flickElapsedSec += dt;
            const u = THREE.MathUtils.clamp(
              pc.flickElapsedSec / FLICK_DELETE_DURATION_SEC,
              0,
              1,
            );

            // Physical ballistic spin & off-screen launch
            pc.record.rig.group.position.x += pc.flickVelX * dt;
            pc.record.rig.group.position.y += pc.flickVelY * dt;
            pc.record.rig.group.position.z += pc.flickVelZ * dt;
            pc.flickVelY -= 8.5 * dt; // subtle gravity curve

            pc.record.rig.group.rotation.x += pc.flickSpinX * dt;
            pc.record.rig.group.rotation.y += pc.flickSpinY * dt;
            pc.record.rig.group.rotation.z += pc.flickSpinZ * dt;

            const fadeAlpha =
              u < 0.35 ? pc.opacity : pc.opacity * (1 - easeOutCubic((u - 0.35) / 0.65));
            pc.record.rig.setOpacity(fadeAlpha);

            if (u >= 1) {
              pc.record.rig.group.removeFromParent();
              pc.record.rig.dispose();
              pulledCard = null;
              if (seatedCards.length === 0 && !activeFlight) {
                walletVisible = false;
                walletAssembly.group.visible = false;
                walletShadowMesh.visible = false;
                snapSpring(walletScaleSpring, 0.001, 0);
                renderer.clear();
                hasClearedOnce = true;
              }
              updateCursor();
            }
          }
        }

        // ===== 3. Advance Active Card-Into-Wallet Flight (5-Beat Completed Choreography OR 3.5s Undo Fly-Back) =====
        flightGlintLight.intensity = 0;
        if (activeFlight) {
          activeFlight.elapsedSec += dt;
          const fe = activeFlight.elapsedSec;
          const isUndo = activeFlight.kind === 'undo';

          const liveIdx = Math.max(0, Math.min(activeFlight.targetIndex, seatedCards.length));
          const liveTotal = seatedCards.length + 1;
          const liveFanned = isUndo && inspectMode;
          const livePose = computeWalletSlotPose(
            liveIdx,
            liveTotal,
            liveFanned,
            getMaxLocalPeek(liveFanned, liveTotal),
          );
          activeFlight.settledLocalY = livePose.settledLocalY;
          activeFlight.laneZ = livePose.laneZ;

          if (!isUndo) {
            // === FLAGSHIP 5-BEAT CARD-INTO-WALLET CHOREOGRAPHY (~1.05s) ===
            if (fe < BEAT1_END_SEC) {
              // Beat 1 (0.00s -> 0.16s): Spring-loaded downward anticipation dip (y: -0.14, rotX: +0.09, scale: *0.98)
              const dipU = easeOutCubic(fe / BEAT1_END_SEC);
              _tmpVecB.lerpVectors(activeFlight.startPos, activeFlight.dipEndPos, dipU);
              _tmpQuatC.copy(activeFlight.startQuat).slerp(activeFlight.dipEndQuat, dipU);
              const curScale = THREE.MathUtils.lerp(
                activeFlight.startScale,
                activeFlight.dipEndScale,
                dipU,
              );
              activeFlight.rig.group.position.copy(_tmpVecB);
              activeFlight.rig.group.quaternion.copy(_tmpQuatC);
              activeFlight.rig.group.scale.set(curScale, curScale, curScale);
            } else if (fe < BEAT2_END_SEC) {
              // Beat 2 (0.16s -> 0.56s): Safe-zone 3D Cubic Bézier arc, early 75% scale + -90 deg twist, banking & glint
              const u = THREE.MathUtils.clamp(
                (fe - BEAT1_END_SEC) / (BEAT2_END_SEC - BEAT1_END_SEC),
                0,
                1,
              );
              const arcT = 0.35 * easeInOutCubic(u) + 0.65 * easeOutCubic(u);
              const early75 = easeInOutCubic(Math.min(1, u / 0.75));

              const targetSlotScale = Math.max(0.05, wScale);
              const curFlightScale = THREE.MathUtils.lerp(
                activeFlight.dipEndScale,
                targetSlotScale,
                early75,
              );
              // Live vertical half-height of the rotating card in world units (horizontal -> vertical)
              const cardHalfHWorld =
                curFlightScale * THREE.MathUtils.lerp(CARD_H / 2, CARD_W / 2, early75);
              const maxAllowedCenterY = flightSafeTopY - cardHalfHWorld;

              // Exact hover alignment directly over the card's dedicated Z-lane above the hollow leather lip
              _bezP3.set(0, WALLET_HOVER_LOCAL_Y, activeFlight.laneZ);
              walletAssembly.group.localToWorld(_bezP3);
              _bezP3.y = Math.min(_bezP3.y, maxAllowedCenterY);
              walletAssembly.group.getWorldQuaternion(_tmpQuatA);
              _tmpQuatB.copy(_tmpQuatA).multiply(_slotRotZQuat);

              // Strict safe-zone Y ceiling so top edge of flying card stays strictly <= HEADER_SAFE_MAX_Y + 0.15
              const safeMaxY = Math.min(_bezP3.y, maxAllowedCenterY);

              _bezP0.copy(activeFlight.dipEndPos);
              // Forward +Z (+0.55 apex at t=0.5 via 0.75 * 0.73) clears front leather lip with graceful rightward sweep
              _bezP1.set(
                THREE.MathUtils.lerp(_bezP0.x, _bezP3.x, 0.35) + 0.24,
                Math.min(safeMaxY, THREE.MathUtils.lerp(_bezP0.y, _bezP3.y, 0.58)),
                Math.max(_bezP0.z, _bezP3.z) + 0.73,
              );
              _bezP2.set(
                _bezP3.x + 0.08,
                Math.min(safeMaxY, _bezP3.y),
                _bezP3.z + 0.73,
              );

              evalCubicBezier(_bezP0, _bezP1, _bezP2, _bezP3, arcT, _bezOut);
              _bezOut.y = Math.min(_bezOut.y, maxAllowedCenterY);

              // Early 90-deg clockwise quarter-turn completed across first 75% + aerodynamic mid-air banking
              const bankEnv = Math.sin(Math.PI * u);
              _tmpQuatC.copy(activeFlight.dipEndQuat).slerp(_tmpQuatB, early75);
              _tmpEuler.set(-0.24 * bankEnv, -0.38 * bankEnv, 0);
              _bankQuat.setFromEuler(_tmpEuler);
              _dipQuat.copy(_bankQuat).multiply(_tmpQuatC);

              activeFlight.rig.group.position.copy(_bezOut);
              activeFlight.rig.group.quaternion.copy(_dipQuat);
              activeFlight.rig.group.scale.set(
                curFlightScale,
                curFlightScale,
                curFlightScale * THREE.MathUtils.lerp(1.0, WALLET_SEATED_Z_SCALE, early75),
              );

              // Synced studio specular glint sweeping across the banking card face
              flightGlintLight.position.set(
                THREE.MathUtils.lerp(-5.5, 5.5, u),
                THREE.MathUtils.lerp(4.6, 1.8, u),
                6.5,
              );
              flightGlintLight.intensity = Math.pow(bankEnv, 1.6) * 1.45;
            } else {
              // Beat 3 (0.56s -> 0.82s) + Beat 4 (0.82s -> 1.05s) + Beat 5 overlap (0.92s)
              if (!activeFlight.reparented) {
                activeFlight.reparented = true;
                walletAssembly.cardsContainer.add(activeFlight.rig.group);
                activeFlight.rig.group.rotation.set(0, 0, -Math.PI / 2);
                activeFlight.rig.group.scale.set(1, 1, WALLET_SEATED_Z_SCALE);
                // Beat 3 Audio: soft low-pass filtered pink-noise leather slide swish
                leatherFoley.playPocketGlide(BEAT3_END_SEC - BEAT2_END_SEC, 0.92);
                const ev = leatherFoley.getLastEvent();
                if (ev) container.dataset.lastFoley = ev;
              }

              if (fe < BEAT3_END_SEC) {
                // Beat 3: Viscous leather-friction glide curve 1 - (1 - t)^3.6 along wallet local -Y
                const insertRaw = THREE.MathUtils.clamp(
                  (fe - BEAT2_END_SEC) / (BEAT3_END_SEC - BEAT2_END_SEC),
                  0,
                  1,
                );
                const viscousU = 1 - Math.pow(1 - insertRaw, 3.6);
                const curLocalY = THREE.MathUtils.lerp(
                  WALLET_HOVER_LOCAL_Y,
                  activeFlight.settledLocalY,
                  viscousU,
                );
                activeFlight.rig.group.position.set(0, curLocalY, activeFlight.laneZ);
              } else {
                // Beat 4 (0.82s): Card reaches seated depth -> Weighted impact recoil + shadow pulse + progressive-pitch thud
                if (!activeFlight.recoilFired) {
                  activeFlight.recoilFired = true;
                  snapSpring(activeFlight.seatYSpring, activeFlight.settledLocalY, 0);
                  // Tuned for (stiffness 260, damping 18): peaks at -0.085 Y dip & +0.06 rad forward pitch nod
                  walletRecoilYSpring.velocity = -2.65;
                  walletRecoilRotXSpring.velocity = 1.87;
                  walletShadowPulseSpring.velocity = 3.2;

                  // Pitch rises subtly +4% per added card (cardIndex = 0, 1, 2, ...)
                  const pitchMult = Math.pow(1.04, seatedCards.length);
                  leatherFoley.playLeatherSeat(0.95, false, pitchMult);
                  const ev = leatherFoley.getLastEvent();
                  if (ev) container.dataset.lastFoley = ev;
                }

                // +40ms after impact (0.86s): Cohesive +0.04 Y elastic micro-settle across all cards in the stack
                if (fe >= BEAT4_SETTLE_IMPULSE_SEC && !activeFlight.stackSettleFired) {
                  activeFlight.stackSettleFired = true;
                  activeFlight.seatYSpring.velocity += 1.31;
                  for (let i = 0; i < seatedCards.length; i++) {
                    seatedCards[i].ySpring.velocity += 1.31;
                  }
                }

                stepSpring(activeFlight.seatYSpring, activeFlight.settledLocalY, 210, 21.5, dt);
                activeFlight.rig.group.position.set(
                  0,
                  activeFlight.seatYSpring.value,
                  activeFlight.laneZ,
                );

                // Beat 5 (0.92s): Seamless overlap -> restore header opacity & launch fresh blank card upward
                if (fe >= BEAT5_OVERLAP_SEC && !activeFlight.overlapFired) {
                  activeFlight.overlapFired = true;
                  onFlightOverlapReadyRef.current?.(
                    activeFlight.payload,
                    totalLogicalCards() + 1,
                  );
                }

                // 1.05s: Transfer cleanly into seatedCards preserving live spring momentum
                if (fe >= BEAT4_END_SEC && !activeFlight.settledEventFired) {
                  activeFlight.settledEventFired = true;
                  const finished = activeFlight;
                  const insertIdx = Math.max(0, Math.min(finished.targetIndex, seatedCards.length));
                  const rec = createSeatedRecord(
                    finished.rig,
                    finished.payload,
                    insertIdx,
                    seatedCards.length + 1,
                    false,
                  );
                  snapSpring(
                    rec.ySpring,
                    finished.seatYSpring.value,
                    finished.seatYSpring.velocity,
                  );
                  snapSpring(rec.zSpring, finished.laneZ, 0);
                  seatedCards.splice(insertIdx, 0, rec);
                  activeFlight = null;

                  container.dataset.walletCount = String(totalLogicalCards());
                  container.dataset.cardFlying = '0';
                  onCardSeatedRef.current?.(finished.payload, totalLogicalCards());
                }
              }
            }
          } else {
            // === 3.5s UNDO FLY-BACK CHOREOGRAPHY (Preserved Intact) ===
            if (fe < UNDO_APPROACH_END_SEC) {
              _tmpVecA.set(0, WALLET_HOVER_LOCAL_Y, activeFlight.laneZ);
              walletAssembly.group.localToWorld(_tmpVecA);
              walletAssembly.group.getWorldQuaternion(_tmpQuatA);
              _tmpQuatB.copy(_tmpQuatA).multiply(_slotRotZQuat);

              const approachU = easeInOutCubic(Math.min(1, fe / UNDO_APPROACH_END_SEC));
              const earlyScaleU = easeOutCubic(Math.min(1, fe / (UNDO_APPROACH_END_SEC * 0.78)));
              const earlyRotU = easeInOutCubic(Math.min(1, fe / (UNDO_APPROACH_END_SEC * 0.85)));

              const arcForwardZ = Math.sin(Math.PI * approachU) * 0.55;
              const arcSubtleX = Math.sin(Math.PI * approachU) * 0.25;

              _tmpVecB.lerpVectors(activeFlight.startPos, _tmpVecA, approachU);
              _tmpVecB.x += arcSubtleX;
              _tmpVecB.z += arcForwardZ;

              _tmpEuler.set(-0.22 * Math.sin(Math.PI * approachU), 0, 0);
              _tmpQuatC.setFromEuler(_tmpEuler).premultiply(activeFlight.startQuat);
              _tmpQuatC.slerp(_tmpQuatB, earlyRotU);

              const targetFlightScale = Math.max(0.05, walletScaleSpring.value);
              const curFlightScale = THREE.MathUtils.lerp(
                activeFlight.startScale,
                targetFlightScale,
                earlyScaleU,
              );

              activeFlight.rig.group.position.copy(_tmpVecB);
              activeFlight.rig.group.quaternion.copy(_tmpQuatC);
              activeFlight.rig.group.scale.set(
                curFlightScale,
                curFlightScale,
                curFlightScale * THREE.MathUtils.lerp(1.0, WALLET_SEATED_Z_SCALE, earlyRotU),
              );
            } else {
              if (!activeFlight.reparented) {
                activeFlight.reparented = true;
                walletAssembly.cardsContainer.add(activeFlight.rig.group);
                activeFlight.rig.group.rotation.set(0, 0, -Math.PI / 2);
                activeFlight.rig.group.scale.set(1, 1, WALLET_SEATED_Z_SCALE);
                leatherFoley.playPocketGlide(0.26, 0.9);
                const ev = leatherFoley.getLastEvent();
                if (ev) container.dataset.lastFoley = ev;
              }

              const insertRaw = THREE.MathUtils.clamp(
                (fe - UNDO_APPROACH_END_SEC) / (UNDO_INSERT_END_SEC - UNDO_APPROACH_END_SEC),
                0,
                1,
              );
              const insertU = 1 - Math.pow(1 - insertRaw, 3.6);
              const curLocalY = THREE.MathUtils.lerp(
                WALLET_HOVER_LOCAL_Y,
                activeFlight.settledLocalY,
                insertU,
              );
              activeFlight.rig.group.position.set(0, curLocalY, activeFlight.laneZ);

              if (fe >= UNDO_RECOIL_AT_SEC && !activeFlight.recoilFired) {
                activeFlight.recoilFired = true;
                walletRecoilYSpring.velocity = -1.95;
                walletRecoilRotXSpring.velocity = 1.25;
                walletShadowPulseSpring.velocity = 2.1;
                leatherFoley.playLeatherSeat(0.88, false, Math.pow(1.04, seatedCards.length));
                const ev = leatherFoley.getLastEvent();
                if (ev) container.dataset.lastFoley = ev;
              }

              if (fe >= UNDO_INSERT_END_SEC && !activeFlight.settledEventFired) {
                activeFlight.settledEventFired = true;
                const finished = activeFlight;
                finished.rig.group.position.set(0, finished.settledLocalY, finished.laneZ);
                const insertIdx = Math.max(0, Math.min(finished.targetIndex, seatedCards.length));
                const rec = createSeatedRecord(
                  finished.rig,
                  finished.payload,
                  insertIdx,
                  seatedCards.length + 1,
                  inspectMode,
                );
                snapSpring(rec.ySpring, finished.settledLocalY, 0);
                snapSpring(rec.zSpring, finished.laneZ, 0);
                seatedCards.splice(insertIdx, 0, rec);
                activeFlight = null;

                container.dataset.walletCount = String(totalLogicalCards());
                container.dataset.cardFlying = '0';
                onCardRestoredRef.current?.(finished.payload, insertIdx, totalLogicalCards());
              }
            }
          }
        }

        // If empty wallet finished shrinking away cleanly, hide & clear
        if (isEmptyWalletDismissing && wScale <= 0.02 && !pulledCard) {
          walletVisible = false;
          walletAssembly.group.visible = false;
          walletShadowMesh.visible = false;
          renderer.clear();
          hasClearedOnce = true;
          isLoopRunning = false;
          return;
        }

        renderer.render(scene, camera);

        const springsMoving =
          isSpringMoving(walletYSpring, targetWalletY) ||
          isSpringMoving(walletZSpring, targetWalletZ) ||
          isSpringMoving(walletScaleSpring, targetWalletScale) ||
          isSpringMoving(walletRotXSpring, targetWalletRotX) ||
          isSpringMoving(walletRotYSpring, targetWalletRotY) ||
          isSpringMoving(walletRecoilYSpring, 0) ||
          isSpringMoving(walletRecoilRotXSpring, 0) ||
          isSpringMoving(walletShadowPulseSpring, 0) ||
          isSpringMoving(parallaxXSpring, pTargetX) ||
          isSpringMoving(parallaxYSpring, pTargetY);

        // Notify parent once wallet is 100% settled in resting pose (zero CTA overlap during flight/recoil!)
        const restingSettled =
          walletVisible &&
          !dismissedOffscreen &&
          activeFlight === null &&
          pulledCard === null &&
          !inspectMode &&
          !isBlurred &&
          !seatedCardsMoving &&
          !staggerPending &&
          Math.abs(walletYSpring.value - WALLET_REST_Y) < 0.015 &&
          Math.abs(walletRecoilYSpring.value) < 0.01 &&
          Math.abs(walletRecoilRotXSpring.value) < 0.01 &&
          Math.abs(walletYSpring.velocity) < 0.08 &&
          Math.abs(walletRecoilYSpring.velocity) < 0.06;

        if (restingSettled) {
          emitWalletSettled(true);
        } else if (activeFlight !== null || inspectMode || dismissedOffscreen) {
          emitWalletSettled(false);
        }

        const shouldContinue =
          activeFlight !== null ||
          springsMoving ||
          seatedCardsMoving ||
          staggerPending ||
          pulledMoving ||
          needsRender;

        if (shouldContinue) {
          if (isSoftwareGl) {
            afterDraw(tick);
          } else {
            frameId = requestAnimationFrame(tick);
          }
        } else {
          // Snap tiny sub-epsilon residuals cleanly & pause WebGL render loop completely (0 idle GPU frames!)
          snapSpring(walletYSpring, targetWalletY, 0);
          snapSpring(walletZSpring, targetWalletZ, 0);
          snapSpring(walletScaleSpring, targetWalletScale, 0);
          snapSpring(walletRotXSpring, targetWalletRotX, 0);
          snapSpring(walletRotYSpring, targetWalletRotY, 0);
          snapSpring(walletRecoilYSpring, 0, 0);
          snapSpring(walletRecoilRotXSpring, 0, 0);
          snapSpring(walletShadowPulseSpring, 0, 0);
          snapSpring(parallaxXSpring, pTargetX, 0);
          snapSpring(parallaxYSpring, pTargetY, 0);
          isLoopRunning = false;
        }
      };

      // Clear once on mount; do NOT run an idle 60fps loop until a card actually enters the wallet!
      renderer.clear();
      hasClearedOnce = true;

      return () => {
        disposed = true;
        isLoopRunning = false;
        cancelAnimationFrame(frameId);
        clearTimeout(frameId);
        resizeObserver.disconnect();
        window.removeEventListener('resize', updateFraming);
        container.removeEventListener('pointerdown', handlePointerDown);
        container.removeEventListener('pointermove', handlePointerMove);
        container.removeEventListener('pointerup', handlePointerUp);
        container.removeEventListener('pointercancel', handlePointerCancel);
        container.removeEventListener('pointerleave', handlePointerLeave);
        renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
        actionsRef.current = null;

        clearAllWalletCards();
        walletShadowGeo.dispose();
        walletShadowMat.dispose();
        walletShadowTex.dispose();
        walletAssembly.dispose();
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
        data-testid="wallet-backdrop-scene"
        aria-hidden={!inspectActive}
        style={{ transition: 'filter 220ms ease, opacity 220ms ease' }}
        className={`absolute inset-0 w-full h-full will-change-[filter,opacity] touch-none ${
          inspectActive ? 'z-[29] pointer-events-auto' : 'z-10 pointer-events-none'
        }`}
      />
    );
  }),
);
