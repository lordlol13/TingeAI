import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Bell,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Download,
  FlaskConical,
  HardDrive,
  KeyRound,
  Mic,
  Plus,
  QrCode,
  RotateCcw,
  ScanText,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Volume2,
  VolumeX,
  Wifi,
} from 'lucide-react';
import type { DevicePlatform } from '../DockedCardScene3D';
import {
  type ArgonAiStatus,
  type ArgonModelSelfTestItem,
  type ArgonNativeScanResult,
  type ArgonRecurringBill,
  type ArgonSpeakerStatus,
  type ArgonSystemPermissions,
  type ArgonWalletState,
  cancelAiModelDownloadApi,
  deleteModelApi,
  deleteSpeakerProfileApi,
  enrollSpeakerSampleApi,
  fetchAiStatusApi,
  fetchSpeakerStatusApi,
  fetchSystemPermissionsApi,
  finishSpeakerEnrollApi,
  loadAiModelApi,
  openAutostartSettingsApi,
  openBatterySettingsApi,
  openNotificationAccessApi,
  recordScannedReceiptApi,
  saveCloudAiConfigApi,
  setCaptureAllAppsApi,
  startAiModelDownloadApi,
  startModelBundleDownloadApi,
  startNativeOcrScanApi,
  startNativeQrScanApi,
  testModelsApi,
  testNotificationIngestApi,
  tiyinToUzs,
  unloadAiModelApi,
  verifySpeakerVoiceApi,
} from '../../api/argonClient';
import {
  formatUzs,
  MAIN_BANK_THEMES,
  type WalletCardAccount,
  type WalletTransaction,
} from '../../types/mainApp';
import { leatherFoley } from '../../utils/leatherFoleyAudio';
import { RealBankCard, RealBankCardThumb } from './BankCardArtwork';
import { OdometerBalance } from './OdometerBalance';
import { SpendingWaveSection } from './SpendingWaveSection';

export interface MainWalletHomeProps {
  platform: DevicePlatform;
  isNativeAndroid?: boolean;
  cards: WalletCardAccount[];
  activeCardIndex: number;
  totalBalanceUzs: number;
  privacyContextShared: boolean;
  railMode?: 'DEMO' | 'SMART_HANDOFF';
  transactions: WalletTransaction[];
  recurringBills: ArgonRecurringBill[];
  isActiveScreen?: boolean;
  onSelectCardIndex: (idx: number) => void;
  onOpenTransactions: (focusSearch?: boolean) => void;
  onOpenTransfer: (prefill?: { amountDigits: string; note: string }) => void;
  onOpenChatWithPrompt: (promptKey: 'daycare' | 'goals' | 'spending') => void;
  onOpenChatWithCommand?: (command: string) => void;
  onWalletStateSync?: (state: ArgonWalletState) => void;
  onTopUpCard: (cardId: string, amountUzs: number) => Promise<void>;
  onChangeRailMode?: (mode: 'DEMO' | 'SMART_HANDOFF') => Promise<void>;
  onOpenAddCard: () => void;
  onReplayOnboarding: () => void;
  onInlineSubViewChange?: (subViewOpen: boolean) => void;
  closeSubViewNonce?: number;
}

type InlineSubView = null | 'qr' | 'topup' | 'settings';

export function MainWalletHome({
  platform,
  isNativeAndroid = false,
  cards,
  activeCardIndex,
  totalBalanceUzs,
  privacyContextShared,
  railMode = 'DEMO',
  transactions,
  recurringBills,
  isActiveScreen = true,
  onSelectCardIndex,
  onOpenTransactions,
  onOpenTransfer,
  onOpenChatWithPrompt,
  onOpenChatWithCommand,
  onWalletStateSync,
  onTopUpCard,
  onChangeRailMode,
  onOpenAddCard,
  onReplayOnboarding,
  onInlineSubViewChange,
  closeSubViewNonce = 0,
}: MainWalletHomeProps) {
  const isIos = platform === 'ios';
  const topInsetClass = isNativeAndroid
    ? 'pt-4'
    : isIos
      ? 'pt-4 sm:pt-[56px]'
      : 'pt-4 sm:pt-[44px]';
  const subViewTopInsetClass = isNativeAndroid
    ? 'pt-4'
    : isIos
      ? 'pt-4 sm:pt-[54px]'
      : 'pt-4 sm:pt-[42px]';
  const activeCard = cards[activeCardIndex] ?? cards[0];
  const theme = MAIN_BANK_THEMES[activeCard.bankId];

  const [subView, setSubView] = useState<InlineSubView>(null);
  const [topUpDoneAmount, setTopUpDoneAmount] = useState<number | null>(null);
  const [topUpCustomAmount, setTopUpCustomAmount] = useState('');
  const [topUpBusy, setTopUpBusy] = useState(false);
  const [topUpError, setTopUpError] = useState<string | null>(null);
  const [qrScannedDone, setQrScannedDone] = useState(false);
  const [qrScanBusy, setQrScanBusy] = useState(false);
  const [qrScanError, setQrScanError] = useState<string | null>(null);
  const [qrScanResult, setQrScanResult] = useState<ArgonNativeScanResult | null>(null);
  const [qrRecordNotice, setQrRecordNotice] = useState<string | null>(null);

  useEffect(() => {
    if (closeSubViewNonce > 0) {
      setSubView(null);
    }
  }, [closeSubViewNonce]);
  const [audioMuted, setAudioMuted] = useState(() => leatherFoley.isMuted());

  // Settings: Rail Mode, On-Device Qwen3.5 Downloader & Optional Cloud AI Fallback
  const [railBusy, setRailBusy] = useState(false);
  const [aiStatus, setAiStatus] = useState<ArgonAiStatus | null>(null);
  const [selectedModelId, setSelectedModelId] = useState('qwen3.5-0.8b-q4_k_m');
  const [allowMeteredDownload, setAllowMeteredDownload] = useState(false);
  const [aiActionBusy, setAiActionBusy] = useState(false);
  const [aiActionError, setAiActionError] = useState<string | null>(null);
  const [cloudKeyInput, setCloudKeyInput] = useState('');
  const [cloudBaseUrlInput, setCloudBaseUrlInput] = useState('https://coarena.ai/api/v1');
  const [cloudModelInput, setCloudModelInput] = useState('gemini-3-8-flash');
  const [cloudSavedNotice, setCloudSavedNotice] = useState<string | null>(null);
  const [modelTestResults, setModelTestResults] = useState<ArgonModelSelfTestItem[] | null>(null);
  const [modelTestBusy, setModelTestBusy] = useState(false);
  const [sysPerms, setSysPerms] = useState<ArgonSystemPermissions | null>(null);
  const [notifNotice, setNotifNotice] = useState<string | null>(null);
  const [notifBusy, setNotifBusy] = useState(false);
  const [speakerStatus, setSpeakerStatus] = useState<ArgonSpeakerStatus | null>(null);
  const [speakerNotice, setSpeakerNotice] = useState<string | null>(null);
  const [speakerSamplesCollected, setSpeakerSamplesCollected] = useState(0);
  const [speakerBusy, setSpeakerBusy] = useState(false);

  useEffect(() => {
    if (subView !== 'settings') return;
    let cancelled = false;
    fetchAiStatusApi()
      .then((next) => {
        if (cancelled) return;
        setAiStatus(next);
        if (next.download_state === 'error' && next.download_error) {
          setAiActionError(next.download_error);
        }
        setCloudBaseUrlInput(next.cloud_base_url || 'https://coarena.ai/api/v1');
        setCloudModelInput(next.cloud_model || 'gemini-3-8-flash');
        if (next.available_models.length > 0 && !next.available_models.some((m) => m.id === selectedModelId)) {
          setSelectedModelId(next.recommended_model_id ?? next.available_models[0].id);
        }
      })
      .catch(() => {});

    fetchSystemPermissionsApi()
      .then((perms) => {
        if (!cancelled) setSysPerms(perms);
      })
      .catch(() => {});

    fetchSpeakerStatusApi()
      .then((sp) => {
        if (!cancelled) setSpeakerStatus(sp);
      })
      .catch(() => {});

    if (typeof window !== 'undefined') {
      window.__tiyinNativeAiEvent = (statusJson: string) => {
        if (cancelled) return;
        try {
          const parsed = JSON.parse(statusJson) as ArgonAiStatus;
          setAiStatus(parsed);
          if (parsed.download_state === 'error' && parsed.download_error) {
            setAiActionError(parsed.download_error);
          } else if (parsed.download_state === 'ready' || parsed.download_state === 'downloading') {
            setAiActionError(null);
          }
        } catch {
          // Ignore malformed progress events
        }
      };
    }

    return () => {
      cancelled = true;
      if (typeof window !== 'undefined') {
        window.__tiyinNativeAiEvent = undefined;
      }
    };
  }, [subView]);

  // Coin-gold delta pill flash + transient live transaction delta (+500 000 UZS / −500 000 UZS)
  const [deltaFlashKey, setDeltaFlashKey] = useState(0);
  const [liveTxDelta, setLiveTxDelta] = useState<number | null>(null);
  const liveTxDeltaTimerRef = useRef<number | null>(null);
  const isWalletHeaderVisible = isActiveScreen && subView === null;

  // Refs for locked 60 FPS pointer-driven 3D card hover tilt + smooth card changes (zero per-frame React re-renders)
  const cardTiltElRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const cardSheenElRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const activeCardIdRef = useRef<string>(activeCard.id);
  activeCardIdRef.current = activeCard.id;
  const auroraParallaxElRef = useRef<HTMLDivElement | null>(null);
  const cardHaloElRef = useRef<HTMLDivElement | null>(null);
  const swipeRafRef = useRef<number | null>(null);
  const lastRafTimeRef = useRef<number>(0);

  const swipePhysicsRef = useRef<{
    active: boolean;
    hovering: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    lastTime: number;
    vx: number;
    vy: number;
    grabRelY: number;
    // Target 3D pose
    targetTx: number;
    targetTy: number;
    targetRx: number;
    targetRy: number;
    targetRz: number;
    targetScale: number;
    targetProgress: number;
    // Current smoothed 3D pose
    tx: number;
    ty: number;
    rx: number;
    ry: number;
    rz: number;
    scale: number;
    progress: number;
  }>({
    active: false,
    hovering: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    lastTime: 0,
    vx: 0,
    vy: 0,
    grabRelY: 0,
    targetTx: 0,
    targetTy: 0,
    targetRx: 0,
    targetRy: 0,
    targetRz: 0,
    targetScale: 1,
    targetProgress: 0,
    tx: 0,
    ty: 0,
    rx: 0,
    ry: 0,
    rz: 0,
    scale: 1,
    progress: 0,
  });

  useEffect(() => {
    onInlineSubViewChange?.(subView !== null);
  }, [onInlineSubViewChange, subView]);

  // Trigger coin-gold flash + transient live transaction delta right when the visible counter begins rolling
  const handleBalanceCounterStart = (deltaUzs: number, isSameAccount: boolean) => {
    setDeltaFlashKey((k) => k + 1);
    if (liveTxDeltaTimerRef.current !== null) {
      window.clearTimeout(liveTxDeltaTimerRef.current);
      liveTxDeltaTimerRef.current = null;
    }
    if (isSameAccount && deltaUzs !== 0) {
      setLiveTxDelta(deltaUzs);
      liveTxDeltaTimerRef.current = window.setTimeout(() => {
        setLiveTxDelta(null);
        liveTxDeltaTimerRef.current = null;
      }, 1750);
    } else {
      setLiveTxDelta(null);
    }
  };

  useEffect(() => {
    return () => {
      if (liveTxDeltaTimerRef.current !== null) {
        window.clearTimeout(liveTxDeltaTimerRef.current);
      }
    };
  }, []);

  const REST_CARD_TRANSFORM =
    'perspective(900px) translate3d(0px, 0px, 0px) rotateX(0deg) rotateY(0deg) rotateZ(0deg) scale(1)';
  const CARD_GLIDE_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

  // Apply current 3D pose directly to active card DOM at 60 FPS (compositor-only transform/opacity, zero boxShadow repaints)
  const applySwipePoseToDom = () => {
    const p = swipePhysicsRef.current;
    const activeId = activeCardIdRef.current;
    const frontEl = cardTiltElRefs.current[activeId];
    if (frontEl) {
      frontEl.style.transition = 'none';
      frontEl.style.transform = `perspective(900px) translate3d(${p.tx.toFixed(2)}px, ${p.ty.toFixed(2)}px, ${(p.progress * 10).toFixed(2)}px) rotateX(${p.rx.toFixed(2)}deg) rotateY(${p.ry.toFixed(2)}deg) rotateZ(${p.rz.toFixed(2)}deg) scale(${p.scale.toFixed(4)})`;
    }

    const sheenEl = cardSheenElRefs.current[activeId];
    if (sheenEl) {
      const tiltIntensity = Math.min(1, (Math.abs(p.ry) + Math.abs(p.rx) * 0.9) / 9);
      const sheenShiftPct = (-p.ry * 2.8 + p.rx * 1.2).toFixed(1);
      sheenEl.style.transition = 'none';
      sheenEl.style.opacity = (tiltIntensity * 0.82).toFixed(3);
      sheenEl.style.transform = `translate3d(${sheenShiftPct}%, 0, 0)`;
    }

    // Gentle atmospheric parallax on aurora curtains & backstage halo during tilt/drag
    const auroraEl = auroraParallaxElRef.current;
    if (auroraEl) {
      const ax = (-p.ry * 0.72).toFixed(2);
      const ay = (p.rx * 0.6).toFixed(2);
      auroraEl.style.transition = 'none';
      auroraEl.style.transform = `translate3d(${ax}px, ${ay}px, 0)`;
    }

    const haloEl = cardHaloElRef.current;
    if (haloEl) {
      const hx = (-p.ry * 1.15 + p.tx * 0.08).toFixed(2);
      const hy = (p.rx * 0.85 + p.ty * 0.06).toFixed(2);
      const hScale = (1 + p.progress * 0.055 + (Math.abs(p.ry) + Math.abs(p.rx)) * 0.0025).toFixed(3);
      const hOpacity = Math.min(0.96, 0.84 + p.progress * 0.09 + Math.abs(p.ry) * 0.008).toFixed(3);
      haloEl.style.transition = 'none';
      haloEl.style.transform = `translate3d(${hx}px, ${hy}px, 0) scale(${hScale})`;
      haloEl.style.opacity = hOpacity;
    }
  };

  const stopSwipeLoop = () => {
    if (swipeRafRef.current !== null) {
      window.cancelAnimationFrame(swipeRafRef.current);
      swipeRafRef.current = null;
    }
    lastRafTimeRef.current = 0;
  };

  const startSwipeLoop = () => {
    if (swipeRafRef.current !== null) return;
    lastRafTimeRef.current = performance.now();
    const step = (now: number) => {
      const p = swipePhysicsRef.current;
      const dtSec = Math.min(0.05, Math.max(0.001, (now - lastRafTimeRef.current) / 1000));
      lastRafTimeRef.current = now;

      // Frame-rate-independent exponential smoothing (silky across 60Hz/120Hz with zero stutter)
      const speed = p.active ? 18 : p.hovering ? 10.5 : 9.5;
      const alpha = 1 - Math.exp(-speed * dtSec);

      p.tx += (p.targetTx - p.tx) * alpha;
      p.ty += (p.targetTy - p.ty) * alpha;
      p.rx += (p.targetRx - p.rx) * alpha;
      p.ry += (p.targetRy - p.ry) * alpha;
      p.rz += (p.targetRz - p.rz) * alpha;
      p.scale += (p.targetScale - p.scale) * alpha;
      p.progress += (p.targetProgress - p.progress) * alpha;

      applySwipePoseToDom();

      const remaining =
        Math.abs(p.targetTx - p.tx) +
        Math.abs(p.targetTy - p.ty) +
        Math.abs(p.targetRx - p.rx) +
        Math.abs(p.targetRy - p.ry) +
        Math.abs(p.targetRz - p.rz) +
        Math.abs(p.targetScale - p.scale) * 80 +
        Math.abs(p.targetProgress - p.progress) * 20;

      if (!p.active && !p.hovering && remaining < 0.06) {
        p.tx = p.targetTx;
        p.ty = p.targetTy;
        p.rx = p.targetRx;
        p.ry = p.targetRy;
        p.rz = p.targetRz;
        p.scale = p.targetScale;
        p.progress = p.targetProgress;
        applySwipePoseToDom();
        const frontEl = cardTiltElRefs.current[activeCardIdRef.current];
        if (frontEl) {
          frontEl.dataset.swipeTilt = 'idle';
        }
        swipeRafRef.current = null;
        lastRafTimeRef.current = 0;
        return;
      }

      swipeRafRef.current = window.requestAnimationFrame(step);
    };
    swipeRafRef.current = window.requestAnimationFrame(step);
  };

  // Smoothly release the outgoing card's 3D tilt back to rest and let GPU CSS transitions glide all slots cleanly
  const commitCardSwitch = (nextIndex: number) => {
    if (nextIndex === activeCardIndex) return;
    stopSwipeLoop();

    const p = swipePhysicsRef.current;
    p.active = false;
    p.hovering = false;
    p.pointerId = null;
    p.tx = 0;
    p.ty = 0;
    p.rx = 0;
    p.ry = 0;
    p.rz = 0;
    p.scale = 1;
    p.progress = 0;
    p.targetTx = 0;
    p.targetTy = 0;
    p.targetRx = 0;
    p.targetRy = 0;
    p.targetRz = 0;
    p.targetScale = 1;
    p.targetProgress = 0;

    const outgoingId = activeCardIdRef.current;
    const outgoingTiltEl = cardTiltElRefs.current[outgoingId];
    if (outgoingTiltEl) {
      outgoingTiltEl.style.transition = `transform 440ms ${CARD_GLIDE_EASE}`;
      outgoingTiltEl.style.transform = REST_CARD_TRANSFORM;
      outgoingTiltEl.dataset.swipeTilt = 'idle';
    }
    const outgoingSheenEl = cardSheenElRefs.current[outgoingId];
    if (outgoingSheenEl) {
      outgoingSheenEl.style.transition = 'opacity 240ms ease-out';
      outgoingSheenEl.style.opacity = '0';
      outgoingSheenEl.style.transform = 'translate3d(0%, 0, 0)';
    }

    const incomingCard = cards[nextIndex];
    if (incomingCard) {
      const incomingTiltEl = cardTiltElRefs.current[incomingCard.id];
      if (incomingTiltEl) {
        incomingTiltEl.style.transition = `transform 440ms ${CARD_GLIDE_EASE}`;
        incomingTiltEl.style.transform = REST_CARD_TRANSFORM;
        incomingTiltEl.dataset.swipeTilt = 'idle';
      }
      const incomingSheenEl = cardSheenElRefs.current[incomingCard.id];
      if (incomingSheenEl) {
        incomingSheenEl.style.transition = 'opacity 240ms ease-out';
        incomingSheenEl.style.opacity = '0';
      }
    }

    if (auroraParallaxElRef.current) {
      auroraParallaxElRef.current.style.transition = `transform 480ms ${CARD_GLIDE_EASE}`;
      auroraParallaxElRef.current.style.transform = 'translate3d(0px, 0px, 0)';
    }
    if (cardHaloElRef.current) {
      cardHaloElRef.current.style.transition = `transform 480ms ${CARD_GLIDE_EASE}, opacity 380ms ease-out`;
      cardHaloElRef.current.style.transform = 'translate3d(0px, 0px, 0) scale(1)';
      cardHaloElRef.current.style.opacity = '0.86';
    }

    onSelectCardIndex(nextIndex);
  };

  useEffect(() => {
    return () => {
      stopSwipeLoop();
    };
  }, []);

  const handleFrontCardPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (cards.length <= 1) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relY =
      rect.height > 0 ? Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height) * 2 - 1)) : 0;
    const now = performance.now();

    const p = swipePhysicsRef.current;
    p.active = true;
    p.hovering = false;
    p.pointerId = e.pointerId;
    p.startX = e.clientX;
    p.startY = e.clientY;
    p.lastX = e.clientX;
    p.lastY = e.clientY;
    p.lastTime = now;
    p.vx = 0;
    p.vy = 0;
    p.grabRelY = relY;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
    const frontEl = cardTiltElRefs.current[activeCardIdRef.current];
    if (frontEl) {
      frontEl.dataset.swipeTilt = 'dragging';
    }
    startSwipeLoop();
  };

  const handleFrontCardPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = swipePhysicsRef.current;

    // 1. Calm Studio Hover Parallax 3D Tilt (±3.6deg X, ±4.8deg Y) + Specular Foil Glint
    if (!p.active) {
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width) * 2 - 1));
      const ny = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height) * 2 - 1));
      p.hovering = true;
      p.targetTx = nx * 2.5;
      p.targetTy = ny * 2;
      p.targetRx = -ny * 3.6;
      p.targetRy = nx * 4.8;
      p.targetRz = nx * 0.4;
      p.targetScale = 1.006;
      p.targetProgress = 0.1;
      const frontEl = cardTiltElRefs.current[activeCardIdRef.current];
      if (frontEl) {
        frontEl.dataset.swipeTilt = 'hovering';
      }
      startSwipeLoop();
      return;
    }

    // 2. Smooth, Weighted Drag/Swipe 3D Tilt (restrained angles, zero aggressive snap)
    if (p.pointerId !== null && e.pointerId !== p.pointerId) return;

    const now = performance.now();
    const dt = Math.max(1, now - p.lastTime);
    p.vx = (e.clientX - p.lastX) / dt;
    p.vy = (e.clientY - p.lastY) / dt;
    p.lastX = e.clientX;
    p.lastY = e.clientY;
    p.lastTime = now;

    const dx = e.clientX - p.startX;
    const dy = e.clientY - p.startY;
    const absDx = Math.abs(dx);
    const progress = Math.min(1, Math.hypot(dx, Math.max(0, dy)) / 120);

    const tx = Math.tanh(dx / 150) * 56;
    const ty = Math.tanh(dy / 140) * 14 - Math.min(4, absDx * 0.025);
    const ry = Math.tanh(dx / 160) * 10.5;
    const rawRx = -Math.tanh(dy / 135) * 5.2 - p.grabRelY * Math.min(1, absDx / 85) * 2.8;
    const rx = Math.max(-6, Math.min(6, rawRx));
    const rz = Math.tanh(dx / 210) * 2.4;
    const scale = 1 + progress * 0.012;

    p.targetTx = tx;
    p.targetTy = ty;
    p.targetRx = rx;
    p.targetRy = ry;
    p.targetRz = rz;
    p.targetScale = scale;
    p.targetProgress = progress;
    startSwipeLoop();
  };

  const handleFrontCardPointerLeave = () => {
    const p = swipePhysicsRef.current;
    if (p.active) return;
    p.hovering = false;
    p.targetTx = 0;
    p.targetTy = 0;
    p.targetRx = 0;
    p.targetRy = 0;
    p.targetRz = 0;
    p.targetScale = 1;
    p.targetProgress = 0;
    startSwipeLoop();
  };

  const finishFrontCardSwipe = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const p = swipePhysicsRef.current;
    if (!p.active) return;
    if (p.pointerId !== null) {
      try {
        e.currentTarget.releasePointerCapture(p.pointerId);
      } catch {
        // Ignore
      }
    }

    const dx = e.clientX - p.startX;
    const dy = e.clientY - p.startY;
    const vx = p.vx;
    const vy = p.vy;
    p.active = false;
    p.pointerId = null;

    if (!cancelled && cards.length > 1) {
      const horizontalCommit =
        (Math.abs(dx) > 42 || Math.abs(vx) > 0.35) && Math.abs(dx) >= Math.abs(dy) * 0.85;
      const verticalCommit = (dy > 44 || vy > 0.4) && dy > Math.abs(dx);

      if (horizontalCommit || verticalCommit) {
        const goNext = horizontalCommit ? dx < 0 || (dx === 0 && vx < 0) : true;
        const nextIndex = goNext
          ? (activeCardIndex + 1) % cards.length
          : (activeCardIndex - 1 + cards.length) % cards.length;
        commitCardSwitch(nextIndex);
        return;
      }
    }

    // Calm damped settle back to flat rest
    p.targetTx = 0;
    p.targetTy = 0;
    p.targetRx = 0;
    p.targetRy = 0;
    p.targetRz = 0;
    p.targetScale = 1;
    p.targetProgress = 0;
    const frontEl = cardTiltElRefs.current[activeCardIdRef.current];
    if (frontEl) {
      frontEl.dataset.swipeTilt = 'settling';
    }
    startSwipeLoop();
  };

  // Immediate calm glide when tapping any peeking back card
  const handleSelectPeekCard = (cardIdx: number) => {
    commitCardSwitch(cardIdx);
  };

  const handleQuickTopUp = async (amount: number) => {
    if (topUpBusy || amount <= 0) return;
    setTopUpBusy(true);
    setTopUpError(null);
    try {
      await onTopUpCard(activeCard.id, amount);
      setTopUpDoneAmount(amount);
      setTopUpCustomAmount('');
      window.setTimeout(() => {
        setTopUpDoneAmount(null);
        setSubView(null);
      }, 950);
    } catch (err) {
      setTopUpError(err instanceof Error ? err.message : 'Ошибка пополнения');
    } finally {
      setTopUpBusy(false);
    }
  };

  const handleToggleAudio = () => {
    setAudioMuted((prev) => {
      const next = !prev;
      leatherFoley.setMuted(next);
      if (!next) leatherFoley.unlock();
      return next;
    });
  };

  const handleSimulatedQrPay = () => {
    setQrScannedDone(true);
    window.setTimeout(() => {
      setQrScannedDone(false);
      setSubView(null);
      onOpenTransfer({ amountDigits: '125000', note: 'Оплата по QR · Korzinka' });
    }, 620);
  };

  const handleLaunchCameraScan = async (mode: 'qr' | 'ocr') => {
    if (qrScanBusy) return;
    setQrScanBusy(true);
    setQrScanError(null);
    setQrRecordNotice(null);
    setQrScanResult(null);
    try {
      const res =
        mode === 'ocr'
          ? await startNativeOcrScanApi(activeCard.id)
          : await startNativeQrScanApi(activeCard.id);
      if (res.cancelled) {
        return;
      }
      if (!res.ok) {
        setQrScanError(res.error ?? 'Не удалось распознать QR или чек');
        return;
      }
      setQrScannedDone(true);
      setQrScanResult(res);
    } catch (err) {
      setQrScanError(err instanceof Error ? err.message : 'Ошибка сканирования');
    } finally {
      setQrScanBusy(false);
    }
  };

  const handleRecordScannedReceipt = async () => {
    if (!qrScanResult || qrScanBusy) return;
    setQrScanBusy(true);
    setQrScanError(null);
    try {
      const res = await recordScannedReceiptApi({
        source_card_id: activeCard.id,
        merchant: qrScanResult.merchant || qrScanResult.provider_hint || 'Чек QR/OCR',
        amount_tiyin: qrScanResult.amount_tiyin ?? 0,
        raw_text: qrScanResult.raw_text || qrScanResult.raw_qr || '',
      });
      onWalletStateSync?.(res.state);
      setQrRecordNotice(res.summary_ru);
    } catch (err) {
      setQrScanError(err instanceof Error ? err.message : 'Не удалось сохранить чек');
    } finally {
      setQrScanBusy(false);
    }
  };

  const handlePayScannedQr = () => {
    if (!qrScanResult) return;
    const amtUzs =
      qrScanResult.amount_tiyin && qrScanResult.amount_tiyin > 0
        ? String(tiyinToUzs(qrScanResult.amount_tiyin))
        : '';
    const note =
      qrScanResult.merchant ||
      qrScanResult.provider_hint ||
      qrScanResult.raw_qr ||
      'Оплата по QR';
    setSubView(null);
    setQrScannedDone(false);
    onOpenTransfer({ amountDigits: amtUzs, note });
  };

  return (
    <div
      data-testid="main-wallet-home"
      className="relative flex h-full w-full flex-col bg-[#FAFAFC] overflow-hidden"
    >
      <div
        data-testid="wallet-scroll-container"
        className="flex h-full w-full flex-col overflow-y-auto no-scrollbar"
      >
      {/* ===== 1. LIVING FLOWING AURORA HEADER (Rounded-b-[32px], Zero-Repaint GPU Opacity Palette Crossfade) ===== */}
      <div
        data-testid="wallet-adaptive-header"
        data-active-bank={activeCard.bankId}
        style={{
          backgroundColor: theme.auroraPalette.baseTop,
          contain: 'layout style paint',
        }}
        className="relative shrink-0 overflow-hidden rounded-b-[32px] pb-0"
      >
        {/* Pre-baked per-card static color stages: pure GPU opacity crossfade on card switch (0 paint invalidation!) */}
        {cards.map((card, idx) => {
          const cardPalette = MAIN_BANK_THEMES[card.bankId].auroraPalette;
          const isCurrent = idx === activeCardIndex;
          return (
            <div
              key={card.id}
              aria-hidden="true"
              style={{
                opacity: isCurrent ? 1 : 0,
                transition: `opacity 520ms ${CARD_GLIDE_EASE}`,
                willChange: 'opacity',
                backgroundImage: [
                  `radial-gradient(ellipse 92% 60% at 50% 14%, ${cardPalette.ambientGlow} 0%, transparent 72%)`,
                  `radial-gradient(ellipse 84% 66% at 18% 82%, ${cardPalette.ribbons[0][0]} 0%, transparent 70%)`,
                  `radial-gradient(ellipse 82% 64% at 84% 76%, ${cardPalette.ribbons[1][0]} 0%, transparent 70%)`,
                  `radial-gradient(ellipse 90% 58% at 50% 94%, ${cardPalette.ribbons[3][0]} 0%, transparent 74%)`,
                  `linear-gradient(180deg, ${cardPalette.baseTop} 0%, ${cardPalette.baseMid} 50%, ${cardPalette.baseBottom} 100%)`,
                ].join(', '),
              }}
              className="pointer-events-none absolute inset-0"
            />
          );
        })}

        {/* Breathing Ambient Crown Light (pure GPU transform/opacity) */}
        <div
          aria-hidden="true"
          style={{
            background:
              'radial-gradient(ellipse 90% 62% at 50% 16%, rgba(255,255,255,0.22) 0%, transparent 72%)',
            willChange: 'transform, opacity',
          }}
          className="aurora-ambient-breathe pointer-events-none absolute -inset-x-6 -top-4 h-[68%]"
        />

        {/* 4 Elongated Organic Lissajous Luminous Aurora Ribbons (100% GPU compositor animated, zero repaint on card change) */}
        <div
          ref={auroraParallaxElRef}
          aria-hidden="true"
          data-testid="wallet-aurora-ribbons"
          style={{ transform: 'translate3d(0px, 0px, 0)', willChange: 'transform' }}
          className="pointer-events-none absolute -inset-6"
        >
          {/* Ribbon 1 — Wide Upper-Left to Center-Right Luminous Curtain */}
          <div
            style={{ mixBlendMode: 'screen', willChange: 'transform' }}
            className="aurora-ribbon-1 absolute -left-[18%] -top-[14%] h-[230px] w-[350px]"
          >
            <div
              style={{
                background:
                  'radial-gradient(ellipse 68% 48% at 46% 50%, rgba(255,255,255,0.28) 0%, rgba(255,255,255,0.08) 46%, transparent 74%)',
                willChange: 'opacity',
              }}
              className="aurora-chroma-1a absolute inset-0"
            />
            <div
              style={{
                background:
                  'radial-gradient(ellipse 64% 52% at 56% 48%, rgba(224,242,254,0.24) 0%, transparent 72%)',
                transform: 'rotate(16deg)',
                willChange: 'opacity',
              }}
              className="aurora-chroma-1b absolute inset-0"
            />
          </div>

          {/* Ribbon 2 — Counter-Flowing Upper-Right Orbital Band */}
          <div
            style={{ mixBlendMode: 'screen', willChange: 'transform' }}
            className="aurora-ribbon-2 absolute -right-[16%] top-[4%] h-[220px] w-[340px]"
          >
            <div
              style={{
                background:
                  'radial-gradient(ellipse 66% 46% at 52% 48%, rgba(255,255,255,0.24) 0%, rgba(255,255,255,0.06) 48%, transparent 74%)',
                willChange: 'opacity',
              }}
              className="aurora-chroma-2a absolute inset-0"
            />
            <div
              style={{
                background:
                  'radial-gradient(ellipse 62% 52% at 44% 54%, rgba(254,243,199,0.2) 0%, transparent 72%)',
                transform: 'rotate(-18deg)',
                willChange: 'opacity',
              }}
              className="aurora-chroma-2b absolute inset-0"
            />
          </div>

          {/* Ribbon 3 — Deep Lower Horizon Glow Behind Card Stack */}
          <div
            style={{ mixBlendMode: 'screen', willChange: 'transform' }}
            className="aurora-ribbon-3 absolute left-[4%] bottom-[-14%] h-[210px] w-[370px]"
          >
            <div
              style={{
                background:
                  'radial-gradient(ellipse 72% 46% at 48% 52%, rgba(255,255,255,0.32) 0%, rgba(255,255,255,0.1) 46%, transparent 74%)',
                willChange: 'opacity',
              }}
              className="aurora-chroma-3a absolute inset-0"
            />
            <div
              style={{
                background:
                  'radial-gradient(ellipse 66% 50% at 56% 46%, rgba(196,181,253,0.26) 0%, transparent 72%)',
                transform: 'rotate(14deg)',
                willChange: 'opacity',
              }}
              className="aurora-chroma-3b absolute inset-0"
            />
          </div>

          {/* Ribbon 4 — Delicate Diagonal Accent Shimmer Stream */}
          <div
            style={{ mixBlendMode: 'screen', willChange: 'transform' }}
            className="aurora-ribbon-4 absolute right-[2%] bottom-[12%] h-[195px] w-[310px]"
          >
            <div
              style={{
                background:
                  'radial-gradient(ellipse 65% 44% at 50% 50%, rgba(255,255,255,0.24) 0%, transparent 70%)',
                willChange: 'opacity',
              }}
              className="aurora-chroma-4a absolute inset-0"
            />
            <div
              style={{
                background:
                  'radial-gradient(ellipse 60% 48% at 45% 54%, rgba(253,230,138,0.22) 0%, transparent 70%)',
                transform: 'rotate(-15deg)',
                willChange: 'opacity',
              }}
              className="aurora-chroma-4b absolute inset-0"
            />
          </div>

          {/* Dynamic Spinning Iridescent Conic Vortex Centered Behind the Active Bank Card */}
          <div
            data-testid="wallet-backstage-vortex"
            className="pointer-events-none absolute bottom-[-165px] left-1/2 h-[420px] w-[420px] -translate-x-1/2"
          >
            <div
              style={{
                background:
                  'conic-gradient(from 0deg at 50% 50%, rgba(255,255,255,0.28) 0deg, transparent 58deg, rgba(224,242,254,0.24) 118deg, rgba(255,255,255,0.34) 152deg, transparent 206deg, rgba(254,243,199,0.22) 262deg, transparent 316deg, rgba(255,255,255,0.28) 360deg)',
                mixBlendMode: 'screen',
                maskImage: 'radial-gradient(circle at 50% 50%, black 18%, transparent 70%)',
                WebkitMaskImage: 'radial-gradient(circle at 50% 50%, black 18%, transparent 70%)',
                willChange: 'transform',
              }}
              className="aurora-conic-primary absolute inset-0 rounded-full opacity-90"
            />
            <div
              style={{
                background:
                  'conic-gradient(from 180deg at 50% 50%, rgba(255,255,255,0.22) 0deg, transparent 74deg, rgba(233,213,255,0.22) 144deg, transparent 214deg, rgba(255,255,255,0.24) 288deg, transparent 344deg, rgba(255,255,255,0.22) 360deg)',
                mixBlendMode: 'screen',
                maskImage: 'radial-gradient(circle at 50% 50%, black 15%, transparent 68%)',
                WebkitMaskImage: 'radial-gradient(circle at 50% 50%, black 15%, transparent 68%)',
                willChange: 'transform',
              }}
              className="aurora-conic-secondary absolute inset-5 rounded-full opacity-80"
            />
          </div>

          {/* Sweeping Diagonal Liquid Silk Shimmer Wave Gliding Across the Card Backstage */}
          <div
            data-testid="wallet-backstage-shimmer"
            style={{
              background:
                'linear-gradient(112deg, transparent 14%, rgba(255,255,255,0.14) 36%, rgba(255,255,255,0.38) 50%, rgba(255,255,255,0.14) 64%, transparent 86%)',
              maskImage: 'linear-gradient(180deg, transparent 0%, black 36%, black 78%, transparent 100%)',
              WebkitMaskImage:
                'linear-gradient(180deg, transparent 0%, black 36%, black 78%, transparent 100%)',
              mixBlendMode: 'screen',
              willChange: 'transform, opacity',
            }}
            className="aurora-shimmer-sweep pointer-events-none absolute -bottom-8 left-[-25%] h-[235px] w-[150%]"
          />
        </div>

        {/* Top-focused contrast scrim: razor-sharp white balance on top while card backstage glows undimmed */}
        <div
          aria-hidden="true"
          style={{
            background:
              'linear-gradient(180deg, rgba(0,0,0,0.26) 0%, rgba(0,0,0,0.11) 42%, rgba(0,0,0,0) 66%)',
          }}
          className="pointer-events-none absolute inset-0"
        />

        <div className="relative flex flex-col">
          {/* Upper Header Controls & Balance — strictly z-20 so white buttons remain pure #FFFFFF */}
          <div className="relative z-20">
            {/* Top Bar */}
            <div
              className={`flex items-center justify-between px-5 ${topInsetClass}`}
            >
              <button
                type="button"
                data-testid="wallet-settings-btn"
                aria-label="Параметры и настройки"
                onClick={() => setSubView('settings')}
                className="flex h-[34px] w-[34px] items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm transition-transform duration-150 hover:bg-white/22 active:scale-95 cursor-pointer"
              >
                <SlidersHorizontal className="h-[15px] w-[15px]" strokeWidth={2} />
              </button>

              <span className="text-[12px] font-medium tracking-[-0.01em] text-white/80">
                Баланс
              </span>

              <button
                type="button"
                data-testid="wallet-search-btn"
                aria-label="Поиск по истории"
                onClick={() => onOpenTransactions(true)}
                className="flex h-[34px] w-[34px] items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm transition-transform duration-150 hover:bg-white/22 active:scale-95 cursor-pointer"
              >
                <Search className="h-[15px] w-[15px]" strokeWidth={2.1} />
              </button>
            </div>

            {/* 2. Digital Balance Counter + Masked Odometer Drums + Live Delta Pill */}
            <div className="mt-2 flex flex-col items-center px-5 text-center">
              <OdometerBalance
                data-testid="wallet-balance-amount"
                amountUzs={activeCard.balanceUzs}
                accountKey={activeCard.id}
                isVisible={isWalletHeaderVisible}
                onCounterStart={handleBalanceCounterStart}
                className="text-[30px] leading-none font-semibold tracking-[-0.03em] text-white"
              />
              <div
                key={deltaFlashKey}
                data-testid="wallet-delta-pill"
                className={`mt-2 inline-flex items-center rounded-full px-3 py-1 text-[11.5px] leading-none font-medium tracking-[-0.01em] backdrop-blur-sm tabular-nums transition-colors duration-300 ${
                  liveTxDelta !== null
                    ? liveTxDelta > 0
                      ? 'bg-[#10B981]/30 text-[#D1FAE5] ring-1 ring-[#A7F3D0]/35'
                      : 'bg-[#F59E0B]/28 text-[#FEF3C7] ring-1 ring-[#FDE68A]/35'
                    : `bg-white/15 text-white/95 ${deltaFlashKey > 0 ? 'delta-gold-flash' : ''}`
                }`}
              >
                {liveTxDelta !== null
                  ? formatUzs(liveTxDelta, true)
                  : `Всего: ${formatUzs(totalBalanceUzs)}`}
              </div>
            </div>

            {/* 3 Circular White Action Buttons: Перевести (↗), QR, Пополнить (↘) */}
            <div className="mt-3.5 flex items-center justify-center gap-5">
              <button
                type="button"
                data-testid="wallet-action-transfer"
                aria-label="Перевести"
                onClick={() => onOpenTransfer()}
                className="flex h-[42px] w-[42px] items-center justify-center rounded-full bg-white text-[#111114] shadow-sm transition-transform duration-150 hover:scale-[1.05] active:scale-95 cursor-pointer"
              >
                <ArrowUpRight className="h-[19px] w-[19px]" strokeWidth={2.1} />
              </button>
              <button
                type="button"
                data-testid="wallet-action-qr"
                aria-label="Оплата по QR"
                onClick={() => {
                  setQrScannedDone(false);
                  setQrScanResult(null);
                  setQrScanError(null);
                  setQrRecordNotice(null);
                  setSubView('qr');
                }}
                className="flex h-[42px] w-[42px] items-center justify-center rounded-full bg-white text-[#111114] shadow-sm transition-transform duration-150 hover:scale-[1.05] active:scale-95 cursor-pointer"
              >
                <QrCode className="h-[17px] w-[17px]" strokeWidth={2} />
              </button>
              <button
                type="button"
                data-testid="wallet-action-topup"
                aria-label="Пополнить"
                onClick={() => {
                  setTopUpDoneAmount(null);
                  setSubView('topup');
                }}
                className="flex h-[42px] w-[42px] items-center justify-center rounded-full bg-white text-[#111114] shadow-sm transition-transform duration-150 hover:scale-[1.05] active:scale-95 cursor-pointer"
              >
                <ArrowDownLeft className="h-[19px] w-[19px]" strokeWidth={2.1} />
              </button>
            </div>
          </div>

          {/* 3. Tactile 3D Living Card Stack (Upper Portion Visible, Lower Portion Tucked Behind Header Boundary) */}
          <div
            data-testid="wallet-card-stack"
            className="relative mx-auto mt-5 -mb-[78px] w-[88%] pt-[28px]"
          >
            <div className="relative w-full" style={{ aspectRatio: '1.586 / 1' }}>
              {/* Dedicated Breathing + Tilt-Reactive Luminous Backstage Halo (Zero Gaussian Blur Filter Overhead!) */}
              <div
                ref={cardHaloElRef}
                aria-hidden="true"
                data-testid="wallet-card-backstage-halo"
                style={{
                  transform: 'translate3d(0px, 0px, 0) scale(1)',
                  opacity: 0.86,
                  mixBlendMode: 'screen',
                  willChange: 'transform, opacity',
                }}
                className="pointer-events-none absolute -inset-x-6 -bottom-4 -top-4"
              >
                <div
                  style={{
                    background:
                      'radial-gradient(ellipse 84% 72% at 50% 56%, rgba(255,255,255,0.44) 0%, rgba(255,255,255,0.16) 44%, transparent 76%)',
                    willChange: 'transform, opacity',
                  }}
                  className="card-halo-pulse absolute inset-0 rounded-[36px]"
                />
                <div
                  style={{
                    background:
                      'conic-gradient(from 45deg at 50% 50%, rgba(255,255,255,0.34) 0deg, rgba(255,255,255,0.12) 68deg, transparent 132deg, rgba(255,255,255,0.28) 210deg, transparent 300deg, rgba(255,255,255,0.34) 360deg)',
                    maskImage: 'radial-gradient(ellipse 76% 68% at 50% 54%, black 22%, transparent 72%)',
                    WebkitMaskImage:
                      'radial-gradient(ellipse 76% 68% at 50% 54%, black 22%, transparent 72%)',
                    willChange: 'transform',
                  }}
                  className="aurora-conic-primary absolute -inset-2 rounded-[38px] opacity-80"
                />
              </div>

              {/* Stable DOM order so every card glides smoothly between stack slots without remounts or flash */}
              {cards.map((card, cardIdx) => {
                const depthFromFront = (cardIdx - activeCardIndex + cards.length) % cards.length;
                const isFront = depthFromFront === 0;
                const translateY =
                  depthFromFront === 0
                    ? 0
                    : depthFromFront === 1
                      ? -14
                      : depthFromFront === 2
                        ? -28
                        : -36;
                const scale =
                  depthFromFront === 0
                    ? 1
                    : depthFromFront === 1
                      ? 0.94
                      : depthFromFront === 2
                        ? 0.88
                        : 0.84;
                const slotOpacity =
                  depthFromFront === 0
                    ? 1
                    : depthFromFront === 1
                      ? 0.96
                      : depthFromFront === 2
                        ? 0.9
                        : 0;
                const zIndex = Math.max(1, 30 - depthFromFront * 5);

                return (
                  <div
                    key={card.id}
                    data-card-slot={card.bankId}
                    data-card-depth={depthFromFront}
                    style={{
                      transform: `translate3d(0, ${translateY}px, 0) scale(${scale})`,
                      opacity: slotOpacity,
                      zIndex,
                      transition: `transform 440ms ${CARD_GLIDE_EASE}, opacity 320ms ease-out`,
                      willChange: 'transform, opacity',
                    }}
                    className="pointer-events-none absolute inset-0 origin-top rounded-[20px]"
                  >
                    <div
                      ref={(el) => {
                        cardTiltElRefs.current[card.id] = el;
                      }}
                      data-testid={isFront ? `wallet-card-front-${card.bankId}` : undefined}
                      data-swipe-tilt={isFront ? 'idle' : undefined}
                      onPointerDown={isFront ? handleFrontCardPointerDown : undefined}
                      onPointerMove={isFront ? handleFrontCardPointerMove : undefined}
                      onPointerLeave={isFront ? handleFrontCardPointerLeave : undefined}
                      onPointerUp={isFront ? (e) => finishFrontCardSwipe(e, false) : undefined}
                      onPointerCancel={isFront ? (e) => finishFrontCardSwipe(e, true) : undefined}
                      style={{
                        transform: REST_CARD_TRANSFORM,
                        willChange: 'transform',
                      }}
                      className={`relative h-full w-full origin-center rounded-[20px] touch-none select-none ${
                        isFront
                          ? 'pointer-events-auto cursor-grab active:cursor-grabbing shadow-[0_12px_28px_rgba(0,0,0,0.24)]'
                          : 'pointer-events-none shadow-[0_6px_16px_rgba(0,0,0,0.16)]'
                      }`}
                    >
                      <div className="relative h-full w-full overflow-hidden rounded-[20px]">
                        <RealBankCard
                          bankId={card.bankId}
                          last4={card.last4}
                          showLast4={isFront}
                          className="h-full w-full"
                        />
                        {/* Diagonal Glossy Studio Specular Sheen Sweeping Across Real Card Artwork */}
                        <div
                          ref={(el) => {
                            cardSheenElRefs.current[card.id] = el;
                          }}
                          aria-hidden="true"
                          style={{
                            opacity: 0,
                            transform: 'translate3d(0%, 0, 0)',
                            background:
                              'linear-gradient(115deg, transparent 35%, rgba(255,255,255,0.26) 50%, transparent 65%)',
                            willChange: 'transform, opacity',
                          }}
                          className="pointer-events-none absolute -inset-y-4 -inset-x-[45%]"
                        />
                      </div>

                      {!isFront && depthFromFront <= 2 && (
                        <button
                          type="button"
                          data-testid={`wallet-card-peek-${card.bankId}`}
                          aria-label={`Выбрать карту ${card.label} •••• ${card.last4}`}
                          onClick={() => handleSelectPeekCard(cardIdx)}
                          className="pointer-events-auto absolute inset-x-0 top-0 h-[18px] rounded-t-[20px] bg-transparent cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-white/80"
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Subtle recessed pocket-lip edge gradient where the tucked cards disappear behind the boundary */}
        <div
          aria-hidden="true"
          style={{
            background:
              'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.18) 100%)',
          }}
          className="pointer-events-none absolute inset-x-0 bottom-0 z-40 h-[14px]"
        />
      </div>

      {/* ===== LOWER ZONE: BORDERLESS ACTION STRIP + FULL-HEIGHT SCRUBBABLE SPENDING WAVE ===== */}
      <div
        data-testid="wallet-lower-focus-zone"
        className="flex flex-1 min-h-0 flex-col justify-between"
      >
        {/* 1. Compact Borderless Action Strip */}
        <div className="shrink-0">
          <div className="flex items-center justify-between px-5 pt-4">
            <h2 className="text-[15.5px] leading-[20px] font-semibold tracking-[-0.02em] text-[#111114]">
              Фокус Tiyin
            </h2>
            <button
              type="button"
              data-testid="wallet-open-history-btn"
              onClick={() => onOpenTransactions(false)}
              className="inline-flex items-center gap-0.5 text-[13px] font-medium text-[#71717A] transition-colors hover:text-[#111114] cursor-pointer"
            >
              <span>История</span>
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={2.1} />
            </button>
          </div>

          <div className="px-5 mt-2.5">
            {recurringBills.length > 0 ? (
              <div
                data-testid="focus-action-strip"
                className="flex items-center justify-between gap-3 border-b border-[#F1F1F4] pb-3"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#D97706] ring-[4px] ring-[#FEF3C7]"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-[13.5px] leading-[17px] font-medium tracking-[-0.01em] text-[#111114]">
                      {recurringBills[0].title}
                    </p>
                    <p className="mt-0.5 truncate text-[12px] leading-[15px] text-[#71717A] tabular-nums">
                      {recurringBills[0].due_day_of_month}-го числа ·{' '}
                      {formatUzs(tiyinToUzs(recurringBills[0].expected_amount_tiyin))}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  data-testid="focus-daycare-pay-btn"
                  onClick={() => onOpenChatWithPrompt('daycare')}
                  className="h-[30px] shrink-0 rounded-full bg-[#111114] px-3.5 text-[12px] font-medium text-white transition-transform hover:bg-zinc-800 active:scale-95 cursor-pointer"
                >
                  Оплатить
                </button>
              </div>
            ) : (
              <div
                data-testid="focus-action-strip"
                className="flex items-center justify-between gap-3 border-b border-[#F1F1F4] pb-3"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#10B981] ring-[4px] ring-[#ECFDF5]"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-[13.5px] leading-[17px] font-medium tracking-[-0.01em] text-[#111114]">
                      Автоплатежи не настроены
                    </p>
                    <p className="mt-0.5 truncate text-[12px] leading-[15px] text-[#71717A]">
                      Напомнить об оплате интернета или детсада
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  data-testid="focus-daycare-pay-btn"
                  onClick={() => onOpenChatWithPrompt('goals')}
                  className="h-[30px] shrink-0 rounded-full bg-[#111114] px-3.5 text-[12px] font-medium text-white transition-transform hover:bg-zinc-800 active:scale-95 cursor-pointer"
                >
                  Настроить
                </button>
              </div>
            )}
          </div>
        </div>

        {/* 2. Full-Height Interactive Edge-to-Edge Scrubbable Spending Wave */}
        <SpendingWaveSection
          bankId={activeCard.bankId}
          cardId={activeCard.id}
          transactions={transactions}
          isVisible={isWalletHeaderVisible}
        />
      </div>
      </div>

      {/* ===== FULL-SCREEN INLINE SLIDE VIEW: ОПЛАТА ПО QR (Animated Laser + Breathing Brackets) ===== */}
      <div
        aria-hidden={subView !== 'qr'}
        data-testid="wallet-inline-qr-view"
        className={`absolute inset-0 z-[48] flex flex-col bg-[#FAFAFC] transition-all duration-[300ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
          subView === 'qr'
            ? 'translate-x-0 opacity-100 pointer-events-auto'
            : 'translate-x-full opacity-0 pointer-events-none'
        }`}
      >
        <div
          className={`flex items-center justify-between px-4 ${subViewTopInsetClass}`}
        >
          <button
            type="button"
            aria-label="Назад"
            onClick={() => setSubView(null)}
            className="flex h-9 w-9 items-center justify-center rounded-full text-[#111114] hover:bg-black/5 active:scale-95 cursor-pointer"
          >
            <ChevronLeft className="h-[21px] w-[21px]" strokeWidth={2} />
          </button>
          <h2 className="text-[15.5px] font-semibold tracking-[-0.02em] text-[#111114]">
            Оплата по QR
          </h2>
          <div className="w-9" />
        </div>

        <div className="flex flex-1 flex-col items-center justify-center px-6 pb-16">
          <div className="relative flex h-[232px] w-[232px] items-center justify-center overflow-hidden rounded-[28px] bg-[#111114] shadow-[0_18px_40px_rgba(17,17,20,0.16)]">
            {/* Gently Breathing Corner Brackets (snap emerald green on scan!) */}
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-4 ${
                qrScannedDone ? '' : 'qr-brackets-breathe'
              }`}
            >
              <div
                className={`absolute left-0 top-0 h-7 w-7 rounded-tl-xl border-l-[3px] border-t-[3px] transition-colors duration-200 ${
                  qrScannedDone ? 'border-[#10B981]' : 'border-white'
                }`}
              />
              <div
                className={`absolute right-0 top-0 h-7 w-7 rounded-tr-xl border-r-[3px] border-t-[3px] transition-colors duration-200 ${
                  qrScannedDone ? 'border-[#10B981]' : 'border-white'
                }`}
              />
              <div
                className={`absolute bottom-0 left-0 h-7 w-7 rounded-bl-xl border-b-[3px] border-l-[3px] transition-colors duration-200 ${
                  qrScannedDone ? 'border-[#10B981]' : 'border-white'
                }`}
              />
              <div
                className={`absolute bottom-0 right-0 h-7 w-7 rounded-br-xl border-b-[3px] border-r-[3px] transition-colors duration-200 ${
                  qrScannedDone ? 'border-[#10B981]' : 'border-white'
                }`}
              />
            </div>

            {/* Glowing Coin-Gold Laser Scan Line Sweeping Smoothly Up & Down */}
            {!qrScannedDone && (
              <div
                aria-hidden="true"
                data-testid="qr-gold-laser"
                style={{
                  background:
                    'linear-gradient(90deg, transparent 0%, #D4AF37 22%, #FFF3C4 50%, #D4AF37 78%, transparent 100%)',
                  boxShadow: '0 0 14px 2px rgba(212, 175, 55, 0.72)',
                  willChange: 'transform',
                }}
                className="qr-laser-sweep pointer-events-none absolute inset-x-7 h-[2.5px] rounded-full"
              />
            )}

            {qrScannedDone ? (
              <div className="spring-check-pop flex flex-col items-center gap-2 px-4 text-center text-[#10B981]">
                <Check className="h-11 w-11" strokeWidth={2.5} />
                <span className="text-[13px] font-medium text-white">
                  {qrScanResult?.summary_ru ?? 'QR распознан · Korzinka'}
                </span>
              </div>
            ) : (
              <QrCode className="h-24 w-24 text-white/85" strokeWidth={1.35} />
            )}
          </div>

          <p className="mt-6 text-[15px] font-semibold tracking-[-0.015em] text-[#111114]">
            {qrScanResult ? 'Результат сканирования' : 'Наведите камеру на QR-код или чек'}
          </p>
          <p className="mt-1 text-center text-[13px] text-[#71717A]">
            Поддерживаются Soliq.uz, Uzum, Payme, Click, HUMO QR и бумажные чеки (PP-OCRv5)
          </p>

          {qrScanResult && (
            <div className="mt-4 w-full max-w-[320px] rounded-[18px] bg-white p-3.5 ring-1 ring-[#EAEAEF] text-left">
              <div className="flex items-center justify-between gap-2">
                <span className="rounded-full bg-[#ECFDF5] px-2.5 py-0.5 text-[11px] font-semibold text-[#059669]">
                  {qrScanResult.qr_type ?? 'QR'}
                </span>
                {qrScanResult.amount_tiyin ? (
                  <span className="text-[14px] font-semibold text-[#111114] tabular-nums">
                    {formatUzs(tiyinToUzs(qrScanResult.amount_tiyin))}
                  </span>
                ) : null}
              </div>
              {qrScanResult.merchant && (
                <p className="mt-2 text-[13.5px] font-semibold text-[#111114]">
                  {qrScanResult.merchant}
                </p>
              )}
              {qrScanResult.raw_text && (
                <p className="mt-1 max-h-[68px] overflow-y-auto text-[11.5px] text-[#52525B] break-words">
                  {qrScanResult.raw_text}
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                {qrScanResult.amount_tiyin && qrScanResult.amount_tiyin > 0 ? (
                  <button
                    type="button"
                    disabled={qrScanBusy}
                    onClick={() => void handleRecordScannedReceipt()}
                    className="h-[34px] rounded-full bg-[#111114] px-3.5 text-[12px] font-medium text-white cursor-pointer"
                  >
                    Записать расход
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={handlePayScannedQr}
                  className="h-[34px] rounded-full bg-[#F4F4F6] px-3.5 text-[12px] font-medium text-[#111114] cursor-pointer"
                >
                  Перевести
                </button>
                {onOpenChatWithCommand && (qrScanResult.raw_text || qrScanResult.raw_qr) ? (
                  <button
                    type="button"
                    onClick={() => {
                      const txt = qrScanResult.raw_text || qrScanResult.raw_qr || '';
                      setSubView(null);
                      onOpenChatWithCommand(txt);
                    }}
                    className="h-[34px] rounded-full bg-[#F4F4F6] px-3.5 text-[12px] font-medium text-[#111114] cursor-pointer"
                  >
                    В ИИ-чат
                  </button>
                ) : null}
              </div>
            </div>
          )}

          {qrRecordNotice && (
            <p className="mt-3 text-[12.5px] font-medium text-[#059669]">{qrRecordNotice}</p>
          )}
          {qrScanError && (
            <p className="mt-3 text-center text-[12.5px] font-medium text-[#DC2626]">{qrScanError}</p>
          )}

          {isNativeAndroid ? (
            <div className="mt-6 flex w-full max-w-[300px] flex-col gap-2.5">
              <button
                type="button"
                disabled={qrScanBusy}
                data-testid="qr-camera-scan-btn"
                onClick={() => void handleLaunchCameraScan('qr')}
                className="inline-flex h-[48px] w-full items-center justify-center gap-2 rounded-full bg-[#111114] text-[14px] font-medium text-white transition-transform hover:bg-zinc-800 active:scale-[0.98] disabled:opacity-50 cursor-pointer"
              >
                <Camera className="h-4 w-4" />
                <span>{qrScanBusy ? 'Сканирование…' : 'Сканировать QR (Камера)'}</span>
              </button>
              <button
                type="button"
                disabled={qrScanBusy}
                data-testid="qr-ocr-scan-btn"
                onClick={() => void handleLaunchCameraScan('ocr')}
                className="inline-flex h-[44px] w-full items-center justify-center gap-2 rounded-full bg-white text-[13.5px] font-medium text-[#111114] ring-1 ring-[#EAEAEF] transition-transform active:scale-[0.98] disabled:opacity-50 cursor-pointer"
              >
                <ScanText className="h-4 w-4" />
                <span>Скан чека / Галерея (OCR)</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              data-testid="qr-simulate-scan-btn"
              onClick={handleSimulatedQrPay}
              className="mt-8 h-[48px] w-full max-w-[290px] rounded-full bg-[#111114] text-[14px] font-medium text-white transition-transform hover:bg-zinc-800 active:scale-[0.98] cursor-pointer"
            >
              Имитировать скан
            </button>
          )}
        </div>
      </div>

      {/* ===== FULL-SCREEN INLINE SLIDE VIEW: ПОПОЛНИТЬ ===== */}
      <div
        aria-hidden={subView !== 'topup'}
        data-testid="wallet-inline-topup-view"
        className={`absolute inset-0 z-[48] flex flex-col bg-[#FAFAFC] transition-all duration-[300ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
          subView === 'topup'
            ? 'translate-x-0 opacity-100 pointer-events-auto'
            : 'translate-x-full opacity-0 pointer-events-none'
        }`}
      >
        <div
          className={`flex items-center justify-between px-4 ${subViewTopInsetClass}`}
        >
          <button
            type="button"
            aria-label="Назад"
            onClick={() => {
              setTopUpError(null);
              setSubView(null);
            }}
            className="flex h-9 w-9 items-center justify-center rounded-full text-[#111114] hover:bg-black/5 active:scale-95 cursor-pointer"
          >
            <ChevronLeft className="h-[21px] w-[21px]" strokeWidth={2} />
          </button>
          <h2 className="text-[15.5px] font-semibold tracking-[-0.02em] text-[#111114]">
            Пополнить
          </h2>
          <div className="w-9" />
        </div>

        <div className="flex flex-1 flex-col px-5 pt-6 pb-10">
          <div className="flex items-center gap-3 rounded-[18px] bg-white px-4 py-3.5 ring-1 ring-[#EAEAEF]">
            <RealBankCardThumb bankId={activeCard.bankId} size="row" />
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-semibold text-[#111114]">
                {activeCard.label} · {activeCard.last4}
              </p>
              <p className="text-[12px] text-[#71717A] tabular-nums">
                Текущий баланс: {formatUzs(activeCard.balanceUzs)}
              </p>
            </div>
          </div>

          {topUpDoneAmount !== null ? (
            <div className="spring-check-pop mt-14 flex flex-col items-center text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#111114] text-white">
                <Check className="h-6 w-6" strokeWidth={2.4} />
              </span>
              <p className="mt-3 text-[18px] font-semibold text-[#111114] tabular-nums">
                +{formatUzs(topUpDoneAmount)}
              </p>
              <p className="mt-1 text-[13px] text-[#71717A]">
                Зачислено на {activeCard.label} · {activeCard.last4}
              </p>
            </div>
          ) : (
            <div className="mt-7">
              <p className="text-[12.5px] font-medium text-[#71717A]">
                Быстрое пополнение
              </p>
              <div className="mt-3 flex flex-col gap-2.5">
                {[500_000, 1_000_000, 2_500_000].map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    disabled={topUpBusy}
                    data-testid={`topup-quick-${amt}`}
                    onClick={() => void handleQuickTopUp(amt)}
                    className="flex h-[52px] w-full items-center justify-between rounded-[16px] bg-white px-4 text-[14.5px] font-semibold text-[#111114] ring-1 ring-[#EAEAEF] tabular-nums transition-all hover:bg-[#F4F4F5] active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                  >
                    <span>+{formatUzs(amt)}</span>
                    <ArrowDownLeft className="h-4 w-4 text-[#059669]" strokeWidth={2.1} />
                  </button>
                ))}
              </div>

              <div className="mt-5 flex w-full items-center gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  data-testid="topup-custom-input"
                  value={topUpCustomAmount}
                  onChange={(e) => setTopUpCustomAmount(e.target.value.replace(/\D/g, '').slice(0, 9))}
                  placeholder="Другая сумма (UZS)"
                  aria-label="Сумма пополнения"
                  className="h-[46px] min-w-0 flex-1 rounded-[14px] bg-white px-3.5 text-[14px] text-[#111114] ring-1 ring-[#EAEAEF] placeholder:text-[#9CA3AF] outline-none tabular-nums"
                />
                <button
                  type="button"
                  data-testid="topup-custom-submit"
                  disabled={topUpBusy || Number(topUpCustomAmount || '0') <= 0}
                  onClick={() => void handleQuickTopUp(Number(topUpCustomAmount || '0'))}
                  className="h-[46px] shrink-0 rounded-[14px] bg-[#111114] px-4 text-[13.5px] font-medium text-white whitespace-nowrap disabled:opacity-40 cursor-pointer"
                >
                  Пополнить
                </button>
              </div>

              {topUpError && (
                <p className="mt-3 text-[12.5px] font-medium text-[#DC2626]">{topUpError}</p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ===== FULL-SCREEN INLINE SLIDE VIEW: НАСТРОЙКИ ===== */}
      <div
        aria-hidden={subView !== 'settings'}
        data-testid="wallet-inline-settings-view"
        className={`absolute inset-0 z-[48] flex flex-col bg-[#FAFAFC] transition-all duration-[300ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
          subView === 'settings'
            ? 'translate-x-0 opacity-100 pointer-events-auto'
            : '-translate-x-full opacity-0 pointer-events-none'
        }`}
      >
        <div
          className={`flex items-center justify-between px-4 ${subViewTopInsetClass}`}
        >
          <button
            type="button"
            aria-label="Назад"
            onClick={() => setSubView(null)}
            className="flex h-9 w-9 items-center justify-center rounded-full text-[#111114] hover:bg-black/5 active:scale-95 cursor-pointer"
          >
            <ChevronLeft className="h-[21px] w-[21px]" strokeWidth={2} />
          </button>
          <h2 className="text-[15.5px] font-semibold tracking-[-0.02em] text-[#111114]">
            Параметры Tiyin
          </h2>
          <div className="w-9" />
        </div>

        <div className="flex flex-1 flex-col justify-between overflow-y-auto px-5 pt-4 pb-10">
          <div className="space-y-4">
            {/* 1. Transfer Rail Mode Toggle (DEMO vs SMART_HANDOFF) */}
            <div
              data-testid="settings-rail-mode-toggle"
              className="rounded-[18px] bg-white p-3.5 ring-1 ring-[#EAEAEF]"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-[14px] font-semibold text-[#111114]">Режим переводов</p>
                  <p className="mt-0.5 text-[11.5px] text-[#71717A]">
                    {railMode === 'DEMO'
                      ? 'Демо-баланс · мгновенное списание в локальном ядре'
                      : 'Реальный банк · Smart Handoff в приложение банка'}
                  </p>
                </div>
              </div>
              <div className="mt-2.5 grid grid-cols-2 gap-1.5 rounded-[12px] bg-[#F4F4F6] p-1">
                <button
                  type="button"
                  disabled={railBusy}
                  data-testid="rail-mode-demo-btn"
                  onClick={() => {
                    if (!onChangeRailMode || railMode === 'DEMO') return;
                    setRailBusy(true);
                    void onChangeRailMode('DEMO').finally(() => setRailBusy(false));
                  }}
                  className={`h-[34px] rounded-[9px] text-[12px] font-semibold transition-all cursor-pointer ${
                    railMode === 'DEMO'
                      ? 'bg-[#111114] text-white shadow-sm'
                      : 'text-[#71717A] hover:text-[#111114]'
                  }`}
                >
                  Демо-баланс
                </button>
                <button
                  type="button"
                  disabled={railBusy}
                  data-testid="rail-mode-handoff-btn"
                  onClick={() => {
                    if (!onChangeRailMode || railMode === 'SMART_HANDOFF') return;
                    setRailBusy(true);
                    void onChangeRailMode('SMART_HANDOFF').finally(() => setRailBusy(false));
                  }}
                  className={`h-[34px] rounded-[9px] text-[12px] font-semibold transition-all cursor-pointer ${
                    railMode === 'SMART_HANDOFF'
                      ? 'bg-[#111114] text-white shadow-sm'
                      : 'text-[#71717A] hover:text-[#111114]'
                  }`}
                >
                  Реальный банк
                </button>
              </div>
            </div>

            {/* 2. On-Device AI & All Local Models Hub */}
            {(() => {
              const visibleAiError =
                aiActionError ||
                (aiStatus?.download_state === 'error' ? aiStatus.download_error : null) ||
                (aiStatus?.llm_status === 'failed' ? aiStatus.llm_error : null);
              const isBusyDownloading =
                aiStatus?.download_state === 'downloading' ||
                aiStatus?.download_state === 'verifying' ||
                aiStatus?.download_state === 'extracting';
              const allCatalog = aiStatus?.all_models ?? [];
              const otherModels = allCatalog.filter((m) => m.kind && m.kind !== 'LLM');
              const installedCount = allCatalog.filter((m) => m.downloaded).length;
              const downloadPct =
                aiStatus && aiStatus.total_bytes > 0
                  ? Math.min(100, Math.round((aiStatus.downloaded_bytes / aiStatus.total_bytes) * 100))
                  : 0;
              const speedMbPerSec =
                aiStatus?.download_speed_bps && aiStatus.download_speed_bps > 0
                  ? `${(aiStatus.download_speed_bps / 1_048_576).toFixed(1)} МБ/с`
                  : '';

              return (
                <div
                  data-testid="settings-ondevice-ai"
                  className="rounded-[18px] bg-white p-3.5 ring-1 ring-[#EAEAEF]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Cpu className="h-4 w-4 text-[#111114] shrink-0" />
                      <div>
                        <p className="text-[14px] font-semibold text-[#111114]">
                          Центр моделей ИИ (Офлайн)
                        </p>
                        <p className="text-[11.5px] text-[#71717A]">
                          {aiStatus?.llm_status === 'ready'
                            ? `LLM активна: ${aiStatus.loaded_model_id ?? 'Qwen3.5'}`
                            : aiStatus?.llm_status === 'loading'
                              ? 'Загрузка LLM в память…'
                              : `Установлено модулей: ${installedCount}${allCatalog.length ? ` / ${allCatalog.length}` : ''}`}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                        aiStatus?.llm_status === 'ready'
                          ? 'bg-[#ECFDF5] text-[#059669]'
                          : 'bg-[#F4F4F6] text-[#52525B]'
                      }`}
                    >
                      {aiStatus?.llm_status === 'ready' ? 'Активна' : 'Офлайн'}
                    </span>
                  </div>

                  {aiStatus && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[#52525B]">
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#F4F4F6] px-2.5 py-1">
                        <Wifi className="h-3 w-3" />
                        {aiStatus.network_state === 'UNMETERED'
                          ? 'Wi-Fi'
                          : aiStatus.network_state === 'METERED'
                            ? 'Мобильная сеть'
                            : aiStatus.network_state === 'OFFLINE'
                              ? 'Нет сети'
                              : 'Сеть'}
                      </span>
                      {aiStatus.is_native_android && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#F4F4F6] px-2.5 py-1 tabular-nums">
                          <HardDrive className="h-3 w-3" />
                          {(aiStatus.storage_available_bytes / 1_073_741_824).toFixed(1)} ГБ своб.
                        </span>
                      )}
                      {aiStatus.is_native_android && (
                        <>
                          <span
                            className={`rounded-full px-2 py-0.5 font-medium ${
                              aiStatus.stt_ready ? 'bg-[#ECFDF5] text-[#059669]' : 'bg-[#F4F4F6]'
                            }`}
                          >
                            STT {aiStatus.stt_ready ? '✓' : aiStatus.stt_installed ? '•' : '—'}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 font-medium ${
                              aiStatus.vad_installed ? 'bg-[#ECFDF5] text-[#059669]' : 'bg-[#F4F4F6]'
                            }`}
                          >
                            VAD {aiStatus.vad_installed ? '✓' : '—'}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 font-medium ${
                              aiStatus.speaker_onnx_ready
                                ? 'bg-[#ECFDF5] text-[#059669]'
                                : 'bg-[#F4F4F6]'
                            }`}
                          >
                            Голос {aiStatus.speaker_onnx_ready ? '✓' : aiStatus.speaker_onnx_installed ? '•' : '—'}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 font-medium ${
                              aiStatus.ocr_ready ? 'bg-[#ECFDF5] text-[#059669]' : 'bg-[#F4F4F6]'
                            }`}
                          >
                            OCR {aiStatus.ocr_ready ? '✓' : aiStatus.ocr_installed ? '•' : '—'}
                          </span>
                        </>
                      )}
                    </div>
                  )}

                  {aiStatus?.is_native_android ? (
                    <div className="mt-3 space-y-3">
                      {aiStatus.network_state === 'METERED' && (
                        <label className="flex items-center gap-2 text-[11.5px] text-[#52525B] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={allowMeteredDownload}
                            onChange={(e) => setAllowMeteredDownload(e.target.checked)}
                            className="rounded border-[#D4D4D8]"
                          />
                          <span>Разрешить загрузку по мобильной сети (без Wi-Fi)</span>
                        </label>
                      )}

                      {isBusyDownloading && (
                        <div className="space-y-1 rounded-[12px] bg-[#F8F8FA] p-2.5 ring-1 ring-[#EAEAEF]">
                          <div className="flex items-center justify-between text-[11px] font-medium text-[#111114]">
                            <span>
                              {aiStatus.queue_total && aiStatus.queue_total > 1
                                ? `Модель ${aiStatus.queue_index ?? 1}/${aiStatus.queue_total}: `
                                : ''}
                              {aiStatus.download_model_id ?? ''}
                            </span>
                            <span className="tabular-nums">
                              {aiStatus.download_state === 'verifying'
                                ? 'SHA-256'
                                : aiStatus.download_state === 'extracting'
                                  ? 'Распаковка'
                                  : `${downloadPct}%`}
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-[#EAEAEF]">
                            <div
                              className="h-full rounded-full bg-[#111114] transition-all duration-200"
                              style={{
                                width: `${
                                  aiStatus.download_state === 'verifying' ||
                                  aiStatus.download_state === 'extracting'
                                    ? 100
                                    : downloadPct
                                }%`,
                              }}
                            />
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-[#71717A] tabular-nums">
                            <span>
                              {aiStatus.download_state === 'verifying'
                                ? 'Проверка SHA-256 контрольной суммы…'
                                : aiStatus.download_state === 'extracting'
                                  ? 'Распаковка архива модели…'
                                  : `${Math.round(aiStatus.downloaded_bytes / 1_048_576)} / ${Math.round(aiStatus.total_bytes / 1_048_576)} МБ`}
                            </span>
                            {speedMbPerSec ? <span>{speedMbPerSec}</span> : null}
                          </div>
                        </div>
                      )}

                      {/* Primary Batch & Diagnostic Actions */}
                      <div className="flex flex-wrap gap-2">
                        {isBusyDownloading ? (
                          <button
                            type="button"
                            onClick={() => void cancelAiModelDownloadApi().then(setAiStatus).catch(() => {})}
                            className="h-[36px] rounded-full bg-[#FEF2F2] px-3.5 text-[12px] font-medium text-[#DC2626] cursor-pointer"
                          >
                            Отменить установку
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={aiActionBusy}
                            data-testid="ai-install-all-btn"
                            onClick={() => {
                              setAiActionError(null);
                              setAiActionBusy(true);
                              void startModelBundleDownloadApi(allowMeteredDownload)
                                .then(setAiStatus)
                                .catch((e) =>
                                  setAiActionError(e instanceof Error ? e.message : 'Ошибка установки пакета'),
                                )
                                .finally(() => setAiActionBusy(false));
                            }}
                            className="inline-flex h-[36px] items-center gap-1.5 rounded-full bg-[#111114] px-3.5 text-[12px] font-medium text-white disabled:opacity-50 cursor-pointer"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Установить все модели</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={modelTestBusy}
                          data-testid="ai-test-all-btn"
                          onClick={() => {
                            setModelTestBusy(true);
                            setAiActionError(null);
                            void testModelsApi('ALL')
                              .then((res) => {
                                setModelTestResults(res.results);
                                setAiStatus(res.ai_status);
                              })
                              .catch((e) =>
                                setAiActionError(e instanceof Error ? e.message : 'Ошибка проверки моделей'),
                              )
                              .finally(() => setModelTestBusy(false));
                          }}
                          className="inline-flex h-[36px] items-center gap-1.5 rounded-full bg-[#F4F4F6] px-3.5 text-[12px] font-medium text-[#111114] disabled:opacity-50 cursor-pointer"
                        >
                          <FlaskConical className="h-3.5 w-3.5" />
                          <span>{modelTestBusy ? 'Тестирование…' : 'Проверить все'}</span>
                        </button>
                      </div>

                      {/* LLM Selection + Download/Load */}
                      <div className="rounded-[12px] bg-[#F8F8FA] p-2.5 ring-1 ring-[#EAEAEF] space-y-2">
                        <p className="text-[11.5px] font-semibold text-[#111114]">
                          Языковая модель (LLM)
                        </p>
                        {aiStatus.available_models.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {aiStatus.available_models.map((m) => {
                              const isSel = m.id === selectedModelId;
                              const sizeMb = Math.round(m.size_bytes / 1_048_576);
                              const shortTitle = m.id.includes('0.8b')
                                ? 'Qwen3.5 0.8B'
                                : m.id.includes('2b')
                                  ? 'Qwen3.5 2B'
                                  : m.id.includes('1.7b')
                                    ? 'Qwen3 1.7B'
                                    : m.id;
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() => setSelectedModelId(m.id)}
                                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                                    isSel
                                      ? 'bg-[#111114] text-white'
                                      : 'bg-white text-[#52525B] ring-1 ring-[#EAEAEF] hover:text-[#111114]'
                                  }`}
                                >
                                  {shortTitle} · {sizeMb} МБ{m.downloaded ? ' ✓' : ''}
                                </button>
                              );
                            })}
                          </div>
                        )}
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            disabled={aiActionBusy || isBusyDownloading}
                            data-testid="ai-download-btn"
                            onClick={() => {
                              setAiActionError(null);
                              setAiActionBusy(true);
                              void startAiModelDownloadApi({
                                model_id: selectedModelId,
                                allow_metered: allowMeteredDownload,
                              })
                                .then(setAiStatus)
                                .catch((e) =>
                                  setAiActionError(e instanceof Error ? e.message : 'Ошибка загрузки'),
                                )
                                .finally(() => setAiActionBusy(false));
                            }}
                            className="h-[32px] rounded-full bg-[#111114] px-3 text-[11.5px] font-medium text-white disabled:opacity-50 cursor-pointer"
                          >
                            {aiStatus.available_models.some((m) => m.id === selectedModelId && m.downloaded)
                              ? 'Проверить файл'
                              : 'Скачать выбранную LLM'}
                          </button>

                          {aiStatus.llm_status === 'ready' ? (
                            <button
                              type="button"
                              disabled={aiActionBusy}
                              onClick={() => {
                                setAiActionBusy(true);
                                void unloadAiModelApi()
                                  .then(setAiStatus)
                                  .catch(() => {})
                                  .finally(() => setAiActionBusy(false));
                              }}
                              className="h-[32px] rounded-full bg-white px-3 text-[11.5px] font-medium text-[#111114] ring-1 ring-[#EAEAEF] cursor-pointer"
                            >
                              Выгрузить RAM
                            </button>
                          ) : aiStatus.available_models.some((m) => m.id === selectedModelId && m.downloaded) ? (
                            <button
                              type="button"
                              disabled={aiActionBusy}
                              onClick={() => {
                                setAiActionError(null);
                                setAiActionBusy(true);
                                void loadAiModelApi({ model_id: selectedModelId, kind: 'LLM' })
                                  .then(setAiStatus)
                                  .catch((e) =>
                                    setAiActionError(e instanceof Error ? e.message : 'Ошибка запуска LLM'),
                                  )
                                  .finally(() => setAiActionBusy(false));
                              }}
                              className="h-[32px] rounded-full bg-white px-3 text-[11.5px] font-medium text-[#111114] ring-1 ring-[#EAEAEF] cursor-pointer"
                            >
                              Загрузить в RAM
                            </button>
                          ) : null}

                          {aiStatus.available_models.some((m) => m.id === selectedModelId && m.downloaded) && (
                            <button
                              type="button"
                              disabled={aiActionBusy}
                              aria-label="Удалить LLM"
                              onClick={() => {
                                setAiActionBusy(true);
                                void deleteModelApi(selectedModelId)
                                  .then(setAiStatus)
                                  .catch(() => {})
                                  .finally(() => setAiActionBusy(false));
                              }}
                              className="inline-flex h-[32px] items-center justify-center rounded-full bg-white px-2.5 text-[#DC2626] ring-1 ring-[#EAEAEF] cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Speech / VAD / Speaker / OCR Catalog List */}
                      {otherModels.length > 0 && (
                        <div className="space-y-1.5">
                          <p className="text-[11.5px] font-semibold text-[#111114]">
                            Речь, голос и зрение (ONNX)
                          </p>
                          <div className="divide-y divide-[#F1F1F4] rounded-[12px] bg-[#F8F8FA] px-2.5 ring-1 ring-[#EAEAEF]">
                            {otherModels.map((m) => {
                              const sizeLabel =
                                m.size_bytes >= 1_048_576
                                  ? `${(m.size_bytes / 1_048_576).toFixed(1)} МБ`
                                  : `${Math.round(m.size_bytes / 1024)} КБ`;
                              const kindLabel =
                                m.kind === 'STT'
                                  ? 'Речь STT'
                                  : m.kind === 'VAD'
                                    ? 'Детектор речи'
                                    : m.kind === 'SPEAKER_EMBEDDING'
                                      ? 'Голос CAM++'
                                      : m.kind === 'OCR_DET'
                                        ? 'Чек OCR Det'
                                        : m.kind === 'OCR_REC'
                                          ? 'Чек OCR Cyrillic'
                                          : m.kind;
                              return (
                                <div key={m.id} className="flex items-center justify-between gap-2 py-2">
                                  <div className="min-w-0 flex-1">
                                    <p className="truncate text-[11.5px] font-medium text-[#111114]">
                                      {kindLabel} · {sizeLabel}
                                    </p>
                                    <p className="truncate text-[10.5px] text-[#71717A]">
                                      {m.id} {m.loaded ? '· Активна' : m.downloaded ? '· Скачана' : '· Не скачана'}
                                    </p>
                                  </div>
                                  <div className="flex shrink-0 items-center gap-1">
                                    {!m.downloaded ? (
                                      <button
                                        type="button"
                                        disabled={aiActionBusy || isBusyDownloading}
                                        onClick={() => {
                                          setAiActionError(null);
                                          setAiActionBusy(true);
                                          void startAiModelDownloadApi({
                                            model_id: m.id,
                                            allow_metered: allowMeteredDownload,
                                          })
                                            .then(setAiStatus)
                                            .catch((e) =>
                                              setAiActionError(e instanceof Error ? e.message : 'Ошибка загрузки'),
                                            )
                                            .finally(() => setAiActionBusy(false));
                                        }}
                                        className="h-[28px] rounded-full bg-[#111114] px-2.5 text-[10.5px] font-medium text-white disabled:opacity-50 cursor-pointer"
                                      >
                                        Скачать
                                      </button>
                                    ) : (
                                      <>
                                        {!m.loaded && (
                                          <button
                                            type="button"
                                            disabled={aiActionBusy}
                                            onClick={() => {
                                              setAiActionError(null);
                                              setAiActionBusy(true);
                                              void loadAiModelApi({ model_id: m.id, kind: m.kind })
                                                .then(setAiStatus)
                                                .catch((e) =>
                                                  setAiActionError(
                                                    e instanceof Error ? e.message : 'Ошибка активации',
                                                  ),
                                                )
                                                .finally(() => setAiActionBusy(false));
                                            }}
                                            className="h-[28px] rounded-full bg-white px-2.5 text-[10.5px] font-medium text-[#111114] ring-1 ring-[#EAEAEF] cursor-pointer"
                                          >
                                            Вкл
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          disabled={aiActionBusy}
                                          aria-label={`Удалить ${m.id}`}
                                          onClick={() => {
                                            setAiActionBusy(true);
                                            void deleteModelApi(m.id)
                                              .then(setAiStatus)
                                              .catch(() => {})
                                              .finally(() => setAiActionBusy(false));
                                          }}
                                          className="inline-flex h-[28px] w-[28px] items-center justify-center rounded-full bg-white text-[#DC2626] ring-1 ring-[#EAEAEF] cursor-pointer"
                                        >
                                          <Trash2 className="h-3 w-3" />
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {modelTestResults && modelTestResults.length > 0 && (
                        <div className="rounded-[12px] bg-[#F8F8FA] p-2.5 ring-1 ring-[#EAEAEF] space-y-1">
                          <p className="text-[11px] font-semibold text-[#111114]">
                            Результаты диагностики:
                          </p>
                          {modelTestResults.map((r) => (
                            <div key={r.kind} className="flex items-start justify-between gap-2 text-[11px]">
                              <span className={r.ok ? 'text-[#059669] font-medium' : 'text-[#DC2626] font-medium'}>
                                {r.ok ? '✓' : '✕'} {r.kind}: {r.details}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="mt-2 text-[11.5px] text-[#71717A]">
                      Загрузка GGUF/ONNX-весов на устройство доступна в Android APK; на десктопе используйте облачный API ниже.
                    </p>
                  )}

                  {visibleAiError && (
                    <div className="mt-2.5 rounded-[12px] bg-[#FEF2F2] p-2.5 ring-1 ring-[#FECACA]">
                      <p className="text-[11.5px] font-medium text-[#DC2626]">{visibleAiError}</p>
                      {aiStatus?.is_native_android && aiStatus.network_state === 'METERED' && !allowMeteredDownload && (
                        <button
                          type="button"
                          onClick={() => {
                            setAllowMeteredDownload(true);
                            setAiActionError(null);
                            setAiActionBusy(true);
                            void startModelBundleDownloadApi(true)
                              .then(setAiStatus)
                              .catch((e) =>
                                setAiActionError(e instanceof Error ? e.message : 'Ошибка загрузки'),
                              )
                              .finally(() => setAiActionBusy(false));
                          }}
                          className="mt-1.5 h-[28px] rounded-full bg-[#DC2626] px-3 text-[11px] font-medium text-white cursor-pointer"
                        >
                          Разрешить и скачать по мобильной сети
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 2b. SMS & Push Notifications Capture Across All Apps */}
            <div
              data-testid="settings-notifications-capture"
              className="rounded-[18px] bg-white p-3.5 ring-1 ring-[#EAEAEF] space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bell className="h-4 w-4 text-[#111114] shrink-0" />
                  <div>
                    <p className="text-[14px] font-semibold text-[#111114]">
                      SMS и пуши из всех приложений
                    </p>
                    <p className="text-[11.5px] text-[#71717A]">
                      Банки, SMS, Telegram/WhatsApp-боты · без READ_SMS
                    </p>
                  </div>
                </div>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                    sysPerms?.notification_access_granted
                      ? 'bg-[#ECFDF5] text-[#059669]'
                      : 'bg-[#FEF3C7] text-[#B45309]'
                  }`}
                >
                  {sysPerms?.notification_access_granted ? 'Доступ есть' : 'Нужен доступ'}
                </span>
              </div>

              {sysPerms && (
                <>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <span
                      className={`rounded-full px-2.5 py-1 ${
                        sysPerms.battery_optimization_ignored
                          ? 'bg-[#ECFDF5] text-[#059669]'
                          : 'bg-[#F4F4F6] text-[#52525B]'
                      }`}
                    >
                      Фон: {sysPerms.battery_optimization_ignored ? 'Без ограничений ✓' : 'Ограничен'}
                    </span>
                    <span className="rounded-full bg-[#F4F4F6] px-2.5 py-1 text-[#52525B]">
                      Устройство: {sysPerms.oem_vendor}
                    </span>
                  </div>

                  {sysPerms.is_native_android && (
                    <>
                      <label className="flex items-center justify-between gap-2 rounded-[12px] bg-[#F8F8FA] px-3 py-2 text-[12px] text-[#111114] ring-1 ring-[#EAEAEF] cursor-pointer">
                        <span>Захватывать фин-уведомления из всех приложений</span>
                        <input
                          type="checkbox"
                          checked={sysPerms.capture_all_apps}
                          onChange={(e) => {
                            const nextVal = e.target.checked;
                            void setCaptureAllAppsApi(nextVal)
                              .then((res) => setSysPerms(res.permissions))
                              .catch(() => {});
                          }}
                          className="rounded border-[#D4D4D8]"
                        />
                      </label>

                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void openNotificationAccessApi()
                              .then((res) => setSysPerms(res.permissions))
                              .catch(() => {})
                          }
                          className="h-[32px] rounded-full bg-[#111114] px-3 text-[11.5px] font-medium text-white cursor-pointer"
                        >
                          Доступ к уведомлениям
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void openBatterySettingsApi()
                              .then((res) => setSysPerms(res.permissions))
                              .catch(() => {})
                          }
                          className="h-[32px] rounded-full bg-[#F4F4F6] px-3 text-[11.5px] font-medium text-[#111114] cursor-pointer"
                        >
                          Батарея
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void openAutostartSettingsApi()
                              .then((res) => setSysPerms(res.permissions))
                              .catch(() => {})
                          }
                          className="h-[32px] rounded-full bg-[#F4F4F6] px-3 text-[11.5px] font-medium text-[#111114] cursor-pointer"
                        >
                          Автозапуск OEM
                        </button>
                      </div>
                    </>
                  )}

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={notifBusy}
                      data-testid="notif-test-ingest-btn"
                      onClick={() => {
                        setNotifBusy(true);
                        setNotifNotice(null);
                        void testNotificationIngestApi()
                          .then((res) => {
                            setSysPerms(res.permissions);
                            onWalletStateSync?.(res.state);
                            setNotifNotice(res.summary_ru);
                          })
                          .catch((e) =>
                            setNotifNotice(e instanceof Error ? e.message : 'Ошибка теста SMS'),
                          )
                          .finally(() => setNotifBusy(false));
                      }}
                      className="h-[32px] rounded-full bg-[#F4F4F6] px-3 text-[11.5px] font-medium text-[#111114] cursor-pointer"
                    >
                      {notifBusy ? 'Проверка…' : 'Тест парсера SMS'}
                    </button>
                  </div>

                  {notifNotice && (
                    <p className="text-[11.5px] font-medium text-[#059669]">{notifNotice}</p>
                  )}

                  {sysPerms.recent_notifications.length > 0 && (
                    <div className="space-y-1 rounded-[12px] bg-[#F8F8FA] p-2.5 ring-1 ring-[#EAEAEF]">
                      <p className="text-[11px] font-semibold text-[#111114]">
                        Недавние перехваченные уведомления:
                      </p>
                      {sysPerms.recent_notifications.slice(0, 4).map((ev) => (
                        <div key={ev.id} className="text-[10.5px] text-[#52525B]">
                          <span className="font-semibold text-[#111114]">{ev.title}</span> ({ev.outcome}):{' '}
                          {ev.masked_text}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* 2c. Voice Biometrics (Speaker CAM++) */}
            <div
              data-testid="settings-speaker-biometrics"
              className="rounded-[18px] bg-white p-3.5 ring-1 ring-[#EAEAEF] space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Mic className="h-4 w-4 text-[#111114] shrink-0" />
                  <div>
                    <p className="text-[14px] font-semibold text-[#111114]">
                      Голос владельца (CAM++)
                    </p>
                    <p className="text-[11.5px] text-[#71717A]">
                      {speakerStatus?.enrolled
                        ? `Профиль создан (${speakerStatus.profile?.model_id ?? 'CAM++'})`
                        : 'Голосовой слепок не записан'}
                    </p>
                  </div>
                </div>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                    speakerStatus?.onnx_ready
                      ? 'bg-[#ECFDF5] text-[#059669]'
                      : 'bg-[#F4F4F6] text-[#52525B]'
                  }`}
                >
                  {speakerStatus?.onnx_ready ? 'ONNX CAM++' : 'Базовый'}
                </span>
              </div>

              {isNativeAndroid && (
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={speakerBusy}
                    onClick={() => {
                      setSpeakerBusy(true);
                      setSpeakerNotice('Скажите любую фразу (3 сек)…');
                      void enrollSpeakerSampleApi()
                        .then((res) => {
                          setSpeakerStatus(res.speaker);
                          setSpeakerSamplesCollected(res.samples_collected);
                          setSpeakerNotice(
                            `Записан образец ${res.samples_collected}/${res.samples_required} (${res.is_neural_onnx ? 'ONNX' : 'эвристика'})`,
                          );
                        })
                        .catch((e) =>
                          setSpeakerNotice(e instanceof Error ? e.message : 'Ошибка записи голоса'),
                        )
                        .finally(() => setSpeakerBusy(false));
                    }}
                    className="h-[32px] rounded-full bg-[#111114] px-3 text-[11.5px] font-medium text-white disabled:opacity-50 cursor-pointer"
                  >
                    Записать образец ({speakerSamplesCollected}/3)
                  </button>

                  {speakerSamplesCollected >= 2 && (
                    <button
                      type="button"
                      disabled={speakerBusy}
                      onClick={() => {
                        setSpeakerBusy(true);
                        void finishSpeakerEnrollApi()
                          .then((res) => {
                            setSpeakerStatus(res.speaker);
                            setSpeakerNotice('Голосовой профиль сохранён!');
                          })
                          .catch((e) =>
                            setSpeakerNotice(e instanceof Error ? e.message : 'Нужно больше образцов'),
                          )
                          .finally(() => setSpeakerBusy(false));
                      }}
                      className="h-[32px] rounded-full bg-[#ECFDF5] px-3 text-[11.5px] font-medium text-[#059669] cursor-pointer"
                    >
                      Сохранить профиль
                    </button>
                  )}

                  {speakerStatus?.enrolled && (
                    <>
                      <button
                        type="button"
                        disabled={speakerBusy}
                        onClick={() => {
                          setSpeakerBusy(true);
                          setSpeakerNotice('Говорите 3 секунды для проверки…');
                          void verifySpeakerVoiceApi()
                            .then((res) =>
                              setSpeakerNotice(
                                `Результат: ${res.decision} (сходство ${(res.score * 100).toFixed(0)}%)`,
                              ),
                            )
                            .catch((e) =>
                              setSpeakerNotice(e instanceof Error ? e.message : 'Ошибка проверки голоса'),
                            )
                            .finally(() => setSpeakerBusy(false));
                        }}
                        className="h-[32px] rounded-full bg-[#F4F4F6] px-3 text-[11.5px] font-medium text-[#111114] cursor-pointer"
                      >
                        Проверить голос
                      </button>
                      <button
                        type="button"
                        disabled={speakerBusy}
                        onClick={() => {
                          setSpeakerBusy(true);
                          void deleteSpeakerProfileApi()
                            .then((res) => {
                              setSpeakerStatus(res.speaker);
                              setSpeakerSamplesCollected(0);
                              setSpeakerNotice('Голосовой профиль удалён');
                            })
                            .catch(() => {})
                            .finally(() => setSpeakerBusy(false));
                        }}
                        className="h-[32px] rounded-full bg-[#FEF2F2] px-3 text-[11.5px] font-medium text-[#DC2626] cursor-pointer"
                      >
                        Сбросить
                      </button>
                    </>
                  )}
                </div>
              )}

              {speakerNotice && (
                <p className="text-[11.5px] font-medium text-[#52525B]">{speakerNotice}</p>
              )}
            </div>

            {/* 3. Optional Cloud AI Dev Fallback */}
            <div
              data-testid="settings-cloud-ai"
              className="rounded-[18px] bg-white p-3.5 ring-1 ring-[#EAEAEF]"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-[#111114] shrink-0" />
                  <div>
                    <p className="text-[14px] font-semibold text-[#111114]">
                      Облачный ИИ (Dev Fallback)
                    </p>
                    <p className="text-[11.5px] text-[#71717A]">
                      {aiStatus?.cloud_configured
                        ? `Настроен: ${aiStatus.cloud_key_masked}`
                        : 'Опциональный OpenAI-совместимый ключ для свободного чата'}
                    </p>
                  </div>
                </div>
              </div>

              <div className="mt-2.5 space-y-2">
                <input
                  type="password"
                  data-testid="cloud-ai-key-input"
                  value={cloudKeyInput}
                  onChange={(e) => setCloudKeyInput(e.target.value)}
                  placeholder="API Key (sk-... или Coarena)"
                  aria-label="API Key облачного ИИ"
                  className="h-[40px] w-full rounded-[12px] bg-[#F8F8FA] px-3 text-[12.5px] text-[#111114] ring-1 ring-[#EAEAEF] placeholder:text-[#9CA3AF] outline-none"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={cloudBaseUrlInput}
                    onChange={(e) => setCloudBaseUrlInput(e.target.value)}
                    placeholder="https://coarena.ai/api/v1"
                    aria-label="Cloud Base URL"
                    className="h-[36px] min-w-0 rounded-[10px] bg-[#F8F8FA] px-2.5 text-[11.5px] text-[#111114] ring-1 ring-[#EAEAEF] outline-none"
                  />
                  <input
                    type="text"
                    value={cloudModelInput}
                    onChange={(e) => setCloudModelInput(e.target.value)}
                    placeholder="gemini-3-8-flash"
                    aria-label="Cloud Model"
                    className="h-[36px] min-w-0 rounded-[10px] bg-[#F8F8FA] px-2.5 text-[11.5px] text-[#111114] ring-1 ring-[#EAEAEF] outline-none"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={aiActionBusy}
                    data-testid="cloud-ai-save-btn"
                    onClick={() => {
                      setAiActionError(null);
                      setCloudSavedNotice(null);
                      setAiActionBusy(true);
                      void saveCloudAiConfigApi({
                        ...(cloudKeyInput.trim() ? { api_key: cloudKeyInput.trim() } : {}),
                        base_url: cloudBaseUrlInput.trim(),
                        model: cloudModelInput.trim(),
                      })
                        .then((next) => {
                          setAiStatus(next);
                          setCloudKeyInput('');
                          setCloudSavedNotice('Настройки облачного ИИ сохранены');
                        })
                        .catch((e) =>
                          setAiActionError(e instanceof Error ? e.message : 'Ошибка сохранения ключа'),
                        )
                        .finally(() => setAiActionBusy(false));
                    }}
                    className="h-[36px] rounded-full bg-[#111114] px-4 text-[12px] font-medium text-white cursor-pointer"
                  >
                    Сохранить
                  </button>
                  {aiStatus?.cloud_configured && (
                    <button
                      type="button"
                      disabled={aiActionBusy}
                      onClick={() => {
                        setCloudSavedNotice(null);
                        setAiActionBusy(true);
                        void saveCloudAiConfigApi({ api_key: '' })
                          .then((next) => {
                            setAiStatus(next);
                            setCloudKeyInput('');
                            setCloudSavedNotice('Ключ удалён');
                          })
                          .catch(() => {})
                          .finally(() => setAiActionBusy(false));
                      }}
                      className="h-[36px] rounded-full bg-[#F4F4F6] px-3.5 text-[12px] font-medium text-[#52525B] cursor-pointer"
                    >
                      Очистить
                    </button>
                  )}
                </div>
                {cloudSavedNotice && (
                  <p className="text-[11.5px] font-medium text-[#059669]">{cloudSavedNotice}</p>
                )}
              </div>
            </div>

            {/* 4. System Status Rows */}
            <div className="divide-y divide-[#EAEAEF] rounded-[18px] bg-white px-3.5 ring-1 ring-[#EAEAEF]">
              <div className="flex items-center justify-between py-3">
                <div className="flex items-center gap-2.5">
                  <ShieldCheck className="h-4 w-4 text-[#059669]" />
                  <div>
                    <p className="text-[13.5px] font-medium text-[#111114]">ArgonCore SQLCipher</p>
                    <p className="text-[11.5px] text-[#71717A]">
                      {isNativeAndroid ? 'Android Keystore ECDSA P-256' : 'ECDSA P-256 · Локально'}
                    </p>
                  </div>
                </div>
                <span className="text-[12px] font-medium text-[#059669]">Активно</span>
              </div>

              <div className="flex items-center justify-between py-3">
                <div>
                  <p className="text-[13.5px] font-medium text-[#111114]">Передача балансов вовне</p>
                  <p className="text-[11.5px] text-[#71717A]">Контекст кошелька для облачного ИИ</p>
                </div>
                <span
                  className={`text-[12px] font-medium ${
                    privacyContextShared ? 'text-[#D97706]' : 'text-[#059669]'
                  }`}
                >
                  {privacyContextShared ? 'Вкл' : 'Скрыто'}
                </span>
              </div>

              <div className="flex items-center justify-between py-3">
                <div>
                  <p className="text-[13.5px] font-medium text-[#111114]">Подключённые карты</p>
                  <p className="text-[11.5px] text-[#71717A]">
                    {cards.map((c) => `${c.label} ••${c.last4}`).join(', ')}
                  </p>
                </div>
                <span className="text-[13px] font-semibold text-[#111114] tabular-nums">
                  {cards.length}
                </span>
              </div>

              <button
                type="button"
                onClick={handleToggleAudio}
                className="flex w-full items-center justify-between py-3 text-left cursor-pointer"
              >
                <div className="flex items-center gap-2.5">
                  {audioMuted ? (
                    <VolumeX className="h-4 w-4 text-[#71717A]" />
                  ) : (
                    <Volume2 className="h-4 w-4 text-[#111114]" />
                  )}
                  <div>
                    <p className="text-[13.5px] font-medium text-[#111114]">Тактильный звук 3D</p>
                    <p className="text-[11.5px] text-[#71717A]">Звук карт и монеты 1 тийин</p>
                  </div>
                </div>
                <span className="text-[12px] font-semibold text-[#111114]">
                  {audioMuted ? 'Выкл' : 'Вкл'}
                </span>
              </button>
            </div>
          </div>

          <div className="mt-6 flex flex-col gap-2.5">
            <button
              type="button"
              onClick={() => {
                setSubView(null);
                onOpenAddCard();
              }}
              className="flex h-[46px] w-full items-center justify-center gap-2 rounded-full bg-white text-[14px] font-medium text-[#111114] ring-1 ring-[#EAEAEF] transition-transform active:scale-[0.98] cursor-pointer"
            >
              <Plus className="h-4 w-4" strokeWidth={2} />
              <span>Добавить 3D-карту</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSubView(null);
                onReplayOnboarding();
              }}
              className="flex h-[48px] w-full items-center justify-center gap-2 rounded-full bg-[#111114] text-[14px] font-medium text-white transition-transform active:scale-[0.98] cursor-pointer"
            >
              <RotateCcw className="h-4 w-4" strokeWidth={2} />
              <span>Повторить онбординг</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
