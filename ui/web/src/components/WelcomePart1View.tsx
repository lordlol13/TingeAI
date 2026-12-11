import { useCallback, useEffect, useRef, useState } from 'react';
import { ActiveUzumField } from '../utils/uzumCardTextures';
import { detectCardProgressiveState } from '../utils/blankCardTextures';
import { FrozenCardPayload } from '../utils/cardMeshFactory';
import {
  addUserCardApi,
  deleteUserCardApi,
  fetchWalletState,
  isNativeAndroidBridge,
} from '../api/argonClient';
import {
  DevicePlatform,
  DockedCardScene3D,
  DockedCardSceneHandle,
  SplashStage,
} from './DockedCardScene3D';
import {
  WalletBackdropScene3D,
  WalletBackdropSceneHandle,
} from './WalletBackdropScene3D';
import { KeyboardFieldHint, NativeNumericKeyboard } from './NativeNumericKeyboard';
import {
  HeroCoinScreenAnchor,
  VoiceWaveVisualizerCanvas,
  VoiceWaveVisualizerHandle,
} from './VoiceWaveVisualizerCanvas';
import {
  CoinScratchOverlayCanvas,
  CoinScratchOverlayHandle,
} from './CoinScratchOverlayCanvas';
import { IrisApertureBackdropCanvas } from './IrisApertureBackdropCanvas';
import { LocalSetupStep4 } from './LocalSetupStep4';
import { DeviceShell, detectDevicePlatform } from './DeviceShell';
import { leatherFoley } from '../utils/leatherFoleyAudio';
import {
  startVoiceMonitor,
  VoiceMonitorSession,
} from '../utils/voiceInputMonitor';

const ONBOARDING_DONE_KEY = 'tiyin_onboarding_done';
const PIN_HASH_KEY = 'tiyin_pin_hash';

async function sha256Hex(input: string): Promise<string> {
  if (typeof window === 'undefined' || !window.crypto?.subtle) {
    return '';
  }
  const data = new TextEncoder().encode(`tiyin_salt_v1:${input}`);
  const hashBuffer = await window.crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const VOICE_ENROLLMENT_PHRASES = [
  '«Тийин, покажи мой баланс»',
  '«Тийин, переведи сто тысяч папе»',
  '«Тийин, сколько я потратил сегодня?»',
] as const;

const VOICE_KARAOKE_WORDS: readonly (readonly string[])[] = [
  ['«Тийин,', 'покажи', 'мой', 'баланс»'],
  ['«Тийин,', 'переведи', 'сто', 'тысяч', 'папе»'],
  ['«Тийин,', 'сколько', 'я', 'потратил', 'сегодня?»'],
];

const VOICE_PHRASE_SPEAK_MS = 1720;
const VOICE_PHRASE_HOLD_AFTER_WORDS_MS = 260;
const VOICE_MIN_HOLD_MS = 450;
const VOICE_AUTO_HOLD_FALLBACK_MS = 1800;
const VOICE_ANALYZE_PILL_MS = 420;
const VOICE_RECORDED_PILL_MS = 340;
const VOICE_PHRASE_SWAP_MS = 150;

const IOS_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif';
const ANDROID_FONT_STACK = '"Roboto", "Inter", sans-serif';

function digitsOnly(val: string, maxLen: number): string {
  return val.replace(/\D/g, '').slice(0, maxLen);
}

function formatExpiryValue(rawDigits: string): string {
  const d = digitsOnly(rawDigits, 4);
  if (d.length <= 2) return d;
  return `${d.slice(0, 2)}/${d.slice(2)}`;
}

const BANK_SHORT_NAMES: Record<string, string> = {
  uzum: 'Uzum',
  avo: 'AVO',
  monix: 'MONIX',
  tez: 'Tez',
  tbc: 'TBC',
  humo: 'HUMO',
  uzcard: 'UZCARD',
};

function formatBankShortName(card: FrozenCardPayload): string {
  if (card.bankId && BANK_SHORT_NAMES[card.bankId]) {
    return BANK_SHORT_NAMES[card.bankId];
  }
  return card.label || 'Карта';
}

export interface WelcomePart1ViewProps {
  initialMode?: 'onboarding' | 'add-card';
  onEnterMainWallet?: () => void;
}

export function WelcomePart1View({
  initialMode = 'onboarding',
  onEnterMainWallet,
}: WelcomePart1ViewProps = {}) {
  const sceneRef = useRef<DockedCardSceneHandle>(null);
  const walletSceneRef = useRef<WalletBackdropSceneHandle>(null);
  const numberInputRef = useRef<HTMLInputElement>(null);
  const expiryInputRef = useRef<HTMLInputElement>(null);
  const cvvInputRef = useRef<HTMLInputElement>(null);

  // Live card values live purely in refs so typing NEVER triggers React re-renders
  const cardNumberRef = useRef('');
  const expiryRef = useRef('');
  const cvvRef = useRef('');
  const activeFieldRef = useRef<ActiveUzumField>(null);
  const isFlippedRef = useRef(false);
  const keyboardOpenRef = useRef(false);
  const silentFocusRef = useRef(false);
  const cardSeqRef = useRef(0);

  // Minimal React UI state — updates ONLY on platform detection, keyboard toggle, phase shift, or wallet count changes
  const [platform] = useState<DevicePlatform>(detectDevicePlatform);
  const [keyboardOpenUi, setKeyboardOpenUi] = useState(false);
  const [subtitlePhase, setSubtitlePhase] = useState<KeyboardFieldHint>('number');
  const [isFlippedUi, setIsFlippedUi] = useState(false);
  const [isTypingActive, setIsTypingActive] = useState(false);
  const [onboardingComplete, setOnboardingComplete] = useState(false);
  const [splashStage, setSplashStage] = useState<SplashStage>(() =>
    initialMode === 'add-card' ? 'done' : 'flip',
  );
  const [addedCards, setAddedCards] = useState<FrozenCardPayload[]>([]);
  const [serverHasCards, setServerHasCards] = useState(false);
  const [cardSyncError, setCardSyncError] = useState<string | null>(null);
  const [isCardFlying, setIsCardFlying] = useState(false);
  const [isHeaderDimmed, setIsHeaderDimmed] = useState(false);
  const [isCardSubmitting, setIsCardSubmitting] = useState(false);
  const [isWalletSettled, setIsWalletSettled] = useState(false);
  const [inspectMode, setInspectMode] = useState(false);
  const [pulledInspectCard, setPulledInspectCard] = useState<FrozenCardPayload | null>(null);
  const [dragPastDelete, setDragPastDelete] = useState(false);
  const [hasInspectedWallet, setHasInspectedWallet] = useState(false);
  const [undoDeleteState, setUndoDeleteState] = useState<{
    payload: FrozenCardPayload;
    slotIndex: number;
  } | null>(null);
  // Step 3: Pure-White Monogram Tap-and-Hold Coin-Gold Liquid Blur Pulse + Release Status Pill
  const [voiceStepActive, setVoiceStepActive] = useState(false);
  const [voicePhraseIndex, setVoicePhraseIndex] = useState(0);
  const [voiceCompletedCount, setVoiceCompletedCount] = useState(0);
  const [isVoiceListening, setIsVoiceListening] = useState(false);
  const [voiceIlluminatedWords, setVoiceIlluminatedWords] = useState(0);
  const [voicePhraseExiting, setVoicePhraseExiting] = useState(false);
  const [voiceStatusPill, setVoiceStatusPill] = useState<'hidden' | 'analyzing' | 'recorded'>('hidden');
  const [aiDownloadPercent, setAiDownloadPercent] = useState(57);
  // Step 4: Native 2-Beat PIN (Scratch-Off 1 Tiyin Coin) & Permissions
  const [localSetupActive, setLocalSetupActive] = useState(false);
  const [isPinScratchActive, setIsPinScratchActive] = useState(false);
  const [setupPinCode, setSetupPinCode] = useState<string | null>(null);
  const [setupNotificationsEnabled, setSetupNotificationsEnabled] = useState(false);
  const [setupBackgroundEnabled, setSetupBackgroundEnabled] = useState(false);

  const argonCardIdMapRef = useRef<Map<string, string>>(new Map());
  const undoTimerRef = useRef<number | null>(null);
  const lastSpawnedCardIdRef = useRef<string | null>(null);
  const waveCanvasRef = useRef<VoiceWaveVisualizerHandle>(null);
  const scratchCanvasRef = useRef<CoinScratchOverlayHandle>(null);
  const coinAnchorRef = useRef<HeroCoinScreenAnchor>({ cx: 0, cy: 0, radiusPx: 54, valid: false });
  const voiceMonitorRef = useRef<VoiceMonitorSession | null>(null);
  const voiceSessionRef = useRef(0);
  const voiceAutoHoldTimerRef = useRef<number | null>(null);
  const voiceAnalyzeTimerRef = useRef<number | null>(null);
  const voiceRecordedTimerRef = useRef<number | null>(null);
  const voicePhraseSwapTimerRef = useRef<number | null>(null);
  const voiceSpeechAccMsRef = useRef(0);
  const voiceLastSampleMsRef = useRef(0);
  const voicePressDownAtRef = useRef(0);
  const voiceHoldActiveRef = useRef(false);
  const voicePointerIdRef = useRef<number | null>(null);
  const voiceProcessingRef = useRef(false);
  const voiceAutoCompletedThisPressRef = useRef(false);
  const voiceHandledPointerDownRef = useRef(false);
  const voiceStepActiveRef = useRef(false);
  const voicePhraseIndexRef = useRef(0);
  const voiceCompletedCountRef = useRef(0);
  const isVoiceListeningRef = useRef(false);
  const voiceIlluminatedWordsRef = useRef(0);

  voiceStepActiveRef.current = voiceStepActive;

  useEffect(() => {
    if (onboardingComplete) return;
    let cancelled = false;
    fetchWalletState()
      .then((state) => {
        if (!cancelled && state.cards.length > 0) {
          setServerHasCards(true);
        }
      })
      .catch(() => {
        // Server check is optional during offline onboarding
      });
    return () => {
      cancelled = true;
    };
  }, [onboardingComplete]);

  useEffect(() => {
    if (onboardingComplete || splashStage === 'done') return;
    const timer = window.setTimeout(() => {
      setSplashStage('done');
    }, 2200);
    return () => window.clearTimeout(timer);
  }, [onboardingComplete, splashStage]);

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);

  const clearVoiceTimers = useCallback(() => {
    if (voiceAutoHoldTimerRef.current !== null) {
      window.clearTimeout(voiceAutoHoldTimerRef.current);
      voiceAutoHoldTimerRef.current = null;
    }
    if (voiceAnalyzeTimerRef.current !== null) {
      window.clearTimeout(voiceAnalyzeTimerRef.current);
      voiceAnalyzeTimerRef.current = null;
    }
    if (voiceRecordedTimerRef.current !== null) {
      window.clearTimeout(voiceRecordedTimerRef.current);
      voiceRecordedTimerRef.current = null;
    }
    if (voicePhraseSwapTimerRef.current !== null) {
      window.clearTimeout(voicePhraseSwapTimerRef.current);
      voicePhraseSwapTimerRef.current = null;
    }
  }, []);

  const stopVoiceCapture = useCallback(() => {
    voiceSessionRef.current += 1;
    clearVoiceTimers();
    if (voiceMonitorRef.current) {
      voiceMonitorRef.current.stop();
      voiceMonitorRef.current = null;
    }
    voiceHoldActiveRef.current = false;
    voicePointerIdRef.current = null;
    voiceProcessingRef.current = false;
    voiceAutoCompletedThisPressRef.current = false;
    voiceHandledPointerDownRef.current = false;
    isVoiceListeningRef.current = false;
    voiceIlluminatedWordsRef.current = 0;
    sceneRef.current?.setVoiceListening(false);
    sceneRef.current?.setVoiceAmplitude(0);
    waveCanvasRef.current?.setListening(false);
    setIsVoiceListening(false);
    setVoiceIlluminatedWords(0);
    setVoicePhraseExiting(false);
    setVoiceStatusPill('hidden');
  }, [clearVoiceTimers]);

  useEffect(() => {
    return () => {
      clearUndoTimer();
      stopVoiceCapture();
    };
  }, [clearUndoTimer, stopVoiceCapture]);

  const hasWalletCards = addedCards.length >= 1;
  const isPostWalletStep = voiceStepActive || localSetupActive || onboardingComplete;
  // Smoothly clears (220ms) the exact instant the card flips back to front & keyboard slides down
  const isWalletBlurred =
    hasWalletCards &&
    !inspectMode &&
    !isPostWalletStep &&
    !isCardFlying &&
    (keyboardOpenUi || isFlippedUi || isTypingActive);

  useEffect(() => {
    walletSceneRef.current?.setDepthBlurred(isWalletBlurred);
  }, [isWalletBlurred]);

  useEffect(() => {
    sceneRef.current?.setCompactHeader(
      hasWalletCards || inspectMode || localSetupActive || onboardingComplete,
    );
  }, [hasWalletCards, inspectMode, localSetupActive, onboardingComplete]);

  useEffect(() => {
    sceneRef.current?.setInspectHidden(inspectMode || localSetupActive || onboardingComplete);
    walletSceneRef.current?.setInspectMode(inspectMode);
  }, [inspectMode, localSetupActive, onboardingComplete]);

  useEffect(() => {
    sceneRef.current?.setVoiceStage(voiceStepActive);
    walletSceneRef.current?.setDismissedOffscreen(isPostWalletStep);
  }, [voiceStepActive, isPostWalletStep]);

  useEffect(() => {
    sceneRef.current?.setPinScratchStage(isPinScratchActive);
  }, [isPinScratchActive]);

  // Smooth non-blocking background AI download progression (57% -> 100% across Step 3 & Step 4)
  useEffect(() => {
    if ((!voiceStepActive && !localSetupActive) || aiDownloadPercent >= 100) return;
    const id = window.setInterval(() => {
      setAiDownloadPercent((prev) => {
        if (prev >= 100) return 100;
        const step = prev < 86 ? 2 : 1;
        return Math.min(100, prev + step);
      });
    }, 280);
    return () => window.clearInterval(id);
  }, [voiceStepActive, localSetupActive, aiDownloadPercent]);

  const handleSplashStageChange = useCallback((next: SplashStage) => {
    setSplashStage(next);
  }, []);

  // Beat 5 (t = 0.92s): Restore header opacity to 1.0 & launch fresh blank card upward overlapping wallet rebound
  const handleFlightOverlapReady = useCallback((payload: FrozenCardPayload) => {
    setAddedCards((prev) => (prev.some((c) => c.id === payload.id) ? prev : [payload, ...prev]));
    setIsHeaderDimmed(false);
    if (lastSpawnedCardIdRef.current !== payload.id) {
      lastSpawnedCardIdRef.current = payload.id;
      sceneRef.current?.spawnNextBlankCard();
    }
  }, []);

  // Full flight completion (t = 1.05s): Clear flying flags; Continue CTA stays gated until isWalletSettled
  const handleCardSeatedInWallet = useCallback((payload: FrozenCardPayload) => {
    setAddedCards((prev) => (prev.some((c) => c.id === payload.id) ? prev : [payload, ...prev]));
    setIsHeaderDimmed(false);
    setIsCardFlying(false);
    setIsCardSubmitting(false);
    if (lastSpawnedCardIdRef.current !== payload.id) {
      lastSpawnedCardIdRef.current = payload.id;
      sceneRef.current?.spawnNextBlankCard();
    }
  }, []);

  const handleWalletSettledChange = useCallback((settled: boolean) => {
    setIsWalletSettled(settled);
  }, []);

  const enterInspectMode = useCallback(() => {
    leatherFoley.unlock();
    stopVoiceCapture();
    setHasInspectedWallet(true);
    setVoiceStepActive(false);
    setLocalSetupActive(false);
    setOnboardingComplete(false);
    setPulledInspectCard(null);
    setDragPastDelete(false);
    setInspectMode(true);
  }, [stopVoiceCapture]);

  const exitInspectMode = useCallback(() => {
    leatherFoley.unlock();
    setPulledInspectCard(null);
    setDragPastDelete(false);
    setInspectMode(false);
  }, []);

  const handleCardDeletedFromWallet = useCallback(
    (payload: FrozenCardPayload, originalIndex: number, remainingCount: number) => {
      setAddedCards((prev) => prev.filter((c) => c.id !== payload.id));
      setPulledInspectCard(null);
      setDragPastDelete(false);

      if (remainingCount === 0) {
        setInspectMode(false);
        setIsWalletSettled(false);
      }

      const argonId = argonCardIdMapRef.current.get(payload.id);
      if (argonId) {
        argonCardIdMapRef.current.delete(payload.id);
        void deleteUserCardApi(argonId).catch(() => {});
      }

      clearUndoTimer();
      setUndoDeleteState({ payload, slotIndex: originalIndex });
      undoTimerRef.current = window.setTimeout(() => {
        undoTimerRef.current = null;
        setUndoDeleteState(null);
      }, 3500);
    },
    [clearUndoTimer],
  );

  const handleCardRestoredToWallet = useCallback(
    (payload: FrozenCardPayload, restoredIndex: number) => {
      setAddedCards((prev) => {
        if (prev.some((c) => c.id === payload.id)) return prev;
        const copy = [...prev];
        const idx = Math.max(0, Math.min(restoredIndex, copy.length));
        copy.splice(idx, 0, payload);
        return copy;
      });
    },
    [],
  );

  const handleUndoDelete = useCallback(() => {
    if (!undoDeleteState) return;
    leatherFoley.unlock();
    const { payload, slotIndex } = undoDeleteState;
    clearUndoTimer();
    setUndoDeleteState(null);

    setAddedCards((prev) => {
      if (prev.some((c) => c.id === payload.id)) return prev;
      const copy = [...prev];
      const idx = Math.max(0, Math.min(slotIndex, copy.length));
      copy.splice(idx, 0, payload);
      return copy;
    });
    walletSceneRef.current?.flyBackUndoneCard(payload, slotIndex);
    void addUserCardApi({
      raw_pan: payload.cardNumber,
      initial_balance_tiyin: 0,
      is_default: false,
    })
      .then((res) => {
        argonCardIdMapRef.current.set(payload.id, res.card.id);
      })
      .catch(() => {});
  }, [clearUndoTimer, undoDeleteState]);

  const handleEnterVoiceStep = useCallback(() => {
    leatherFoley.unlock();
    stopVoiceCapture();
    setInspectMode(false);
    setPulledInspectCard(null);
    setDragPastDelete(false);
    setLocalSetupActive(false);
    setOnboardingComplete(false);
    setVoiceStepActive(true);
  }, [stopVoiceCapture]);

  const finishVoicePhraseCapture = useCallback(() => {
    if (!voiceStepActiveRef.current) return;
    if (voiceProcessingRef.current || !isVoiceListeningRef.current) return;

    clearVoiceTimers();
    if (voiceMonitorRef.current) {
      voiceMonitorRef.current.stop();
      voiceMonitorRef.current = null;
    }

    const sid = ++voiceSessionRef.current;
    voiceProcessingRef.current = true;
    voiceHoldActiveRef.current = false;
    voicePointerIdRef.current = null;
    isVoiceListeningRef.current = false;

    // 1. Immediately clear ambient background blur & collapse warm gold pulse back into the coin
    sceneRef.current?.setVoiceListening(false);
    sceneRef.current?.setVoiceAmplitude(0);
    waveCanvasRef.current?.setListening(false);
    setIsVoiceListening(false);

    // Illuminate full phrase cleanly as it enters analysis
    const curIdx = voicePhraseIndexRef.current;
    const totalWords = VOICE_KARAOKE_WORDS[curIdx]?.length ?? 4;
    voiceIlluminatedWordsRef.current = totalWords;
    setVoiceIlluminatedWords(totalWords);

    // 2. Morph/reveal compact status pill right beneath coin: "Анализ голоса…" (420ms)
    setVoiceStatusPill('analyzing');

    voiceAnalyzeTimerRef.current = window.setTimeout(() => {
      voiceAnalyzeTimerRef.current = null;
      if (voiceSessionRef.current !== sid) return;

      // 3. Snap cleanly to "✓ Записано" (340ms) + crisp 360° celebratory coin flip
      const nextCompleted = Math.min(VOICE_ENROLLMENT_PHRASES.length, curIdx + 1);
      voiceCompletedCountRef.current = nextCompleted;
      setVoiceCompletedCount(nextCompleted);
      setVoiceStatusPill('recorded');
      sceneRef.current?.triggerVoiceCelebrationFlip();
      waveCanvasRef.current?.triggerCelebrationBurst();
      leatherFoley.playCardSlide(true);

      voiceRecordedTimerRef.current = window.setTimeout(() => {
        voiceRecordedTimerRef.current = null;
        if (voiceSessionRef.current !== sid) return;

        // 4. Dismiss status pill & stagger-slide next phrase cleanly (resetting all hold/pointer refs)
        setVoiceStatusPill('hidden');

        if (nextCompleted < VOICE_ENROLLMENT_PHRASES.length) {
          setVoicePhraseExiting(true);
          voicePhraseSwapTimerRef.current = window.setTimeout(() => {
            voicePhraseSwapTimerRef.current = null;
            if (voiceSessionRef.current !== sid) return;
            voicePhraseIndexRef.current = nextCompleted;
            voiceIlluminatedWordsRef.current = 0;
            voiceSpeechAccMsRef.current = 0;
            voiceHoldActiveRef.current = false;
            voicePointerIdRef.current = null;
            voiceAutoCompletedThisPressRef.current = false;
            voiceProcessingRef.current = false;
            setVoicePhraseIndex(nextCompleted);
            setVoiceIlluminatedWords(0);
            setVoicePhraseExiting(false);
          }, VOICE_PHRASE_SWAP_MS);
        } else {
          // Phrase 3 completed: lock title to "Голос сохранён" & slide up solid black "Продолжить" pill
          voiceIlluminatedWordsRef.current = 0;
          voiceHoldActiveRef.current = false;
          voicePointerIdRef.current = null;
          voiceAutoCompletedThisPressRef.current = false;
          voiceProcessingRef.current = false;
          setVoiceIlluminatedWords(0);
          setVoicePhraseExiting(false);
        }
      }, VOICE_RECORDED_PILL_MS);
    }, VOICE_ANALYZE_PILL_MS);
  }, [clearVoiceTimers]);

  const beginVoicePhraseHold = useCallback(
    (scheduleAutoHoldFallback = false) => {
      if (!voiceStepActiveRef.current) return;
      if (voiceProcessingRef.current || isVoiceListeningRef.current) return;
      if (voiceCompletedCountRef.current >= VOICE_ENROLLMENT_PHRASES.length) return;

      leatherFoley.unlock();
      clearVoiceTimers();
      if (voiceMonitorRef.current) {
        voiceMonitorRef.current.stop();
        voiceMonitorRef.current = null;
      }

      const sid = ++voiceSessionRef.current;
      voiceHoldActiveRef.current = true;
      voiceAutoCompletedThisPressRef.current = false;
      voicePressDownAtRef.current = performance.now();
      voiceSpeechAccMsRef.current = 0;
      voiceLastSampleMsRef.current = performance.now();
      isVoiceListeningRef.current = true;
      voiceIlluminatedWordsRef.current = 0;

      sceneRef.current?.triggerVoiceCoinPress();
      sceneRef.current?.setVoiceListening(true);
      waveCanvasRef.current?.triggerTapRipple();
      waveCanvasRef.current?.setListening(true);
      setIsVoiceListening(true);
      setVoiceIlluminatedWords(0);
      setVoicePhraseExiting(false);
      setVoiceStatusPill('hidden');

      if (scheduleAutoHoldFallback) {
        voiceAutoHoldTimerRef.current = window.setTimeout(() => {
          voiceAutoHoldTimerRef.current = null;
          if (voiceSessionRef.current !== sid) return;
          voiceAutoCompletedThisPressRef.current = true;
          finishVoicePhraseCapture();
        }, VOICE_AUTO_HOLD_FALLBACK_MS);
      }

      void startVoiceMonitor(
        (frame) => {
          if (voiceSessionRef.current !== sid) return;
          // Zero per-frame React re-renders: drive 2D Warm Coin-Gold Liquid Blur Pulse & 3D coin directly via refs
          waveCanvasRef.current?.pushAudioFrame(frame);
          sceneRef.current?.setVoiceAmplitude(
            frame.amplitude,
            frame.low,
            frame.mid,
            frame.high,
            frame.isPeak,
          );

          const now = performance.now();
          const dtMs = Math.min(80, Math.max(0, now - voiceLastSampleMsRef.current));
          voiceLastSampleMsRef.current = now;

          const speechRate = frame.amplitude >= 0.08 ? 0.98 + frame.amplitude * 0.22 : 0.84;
          voiceSpeechAccMsRef.current += dtMs * speechRate;

          const curIdx = voicePhraseIndexRef.current;
          const totalWords = VOICE_KARAOKE_WORDS[curIdx]?.length ?? 4;
          const wordSpanMs = VOICE_PHRASE_SPEAK_MS - 140;
          const targetWords =
            voiceSpeechAccMsRef.current < 140
              ? 0
              : Math.min(
                  totalWords,
                  1 + Math.floor(((voiceSpeechAccMsRef.current - 140) / wordSpanMs) * totalWords),
                );

          if (targetWords > voiceIlluminatedWordsRef.current) {
            voiceIlluminatedWordsRef.current = targetWords;
            setVoiceIlluminatedWords(targetWords);
          }

          // Auto-complete cleanly once the entire phrase has finished while holding
          if (
            voiceSpeechAccMsRef.current >=
            VOICE_PHRASE_SPEAK_MS + VOICE_PHRASE_HOLD_AFTER_WORDS_MS
          ) {
            voiceAutoCompletedThisPressRef.current = true;
            finishVoicePhraseCapture();
          }
        },
        () => 'auto',
      ).then((session) => {
        if (voiceSessionRef.current !== sid) {
          session.stop();
          return;
        }
        voiceMonitorRef.current = session;
      });
    },
    [clearVoiceTimers, finishVoicePhraseCapture],
  );

  const handleHeroCoinPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (!voiceStepActiveRef.current) return;
      if (sceneRef.current && !sceneRef.current.hitTestHeroCoin(e.clientX, e.clientY)) {
        return;
      }
      voiceHandledPointerDownRef.current = true;

      if (voiceCompletedCountRef.current >= VOICE_ENROLLMENT_PHRASES.length) {
        leatherFoley.unlock();
        sceneRef.current?.triggerVoiceCoinPress();
        waveCanvasRef.current?.triggerCelebrationBurst();
        sceneRef.current?.triggerVoiceCelebrationFlip();
        return;
      }

      if (voiceProcessingRef.current || isVoiceListeningRef.current) return;

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture errors on synthetic pointers
      }
      voicePointerIdRef.current = e.pointerId;
      beginVoicePhraseHold(false);
    },
    [beginVoicePhraseHold],
  );

  const handleHeroCoinPointerUp = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (voicePointerIdRef.current !== null && e.pointerId !== voicePointerIdRef.current) {
        return;
      }
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors
      }
      voicePointerIdRef.current = null;
      window.setTimeout(() => {
        voiceHandledPointerDownRef.current = false;
      }, 0);

      if (
        voiceAutoCompletedThisPressRef.current ||
        !voiceHoldActiveRef.current ||
        !isVoiceListeningRef.current
      ) {
        voiceHoldActiveRef.current = false;
        return;
      }

      const heldMs = performance.now() - voicePressDownAtRef.current;
      if (heldMs >= VOICE_MIN_HOLD_MS) {
        finishVoicePhraseCapture();
      } else {
        // Brief-tap 1.8s auto-hold fallback so clicking quickly still flows cleanly through listening & pill morph
        const sid = voiceSessionRef.current;
        const remainingMs = Math.max(220, VOICE_AUTO_HOLD_FALLBACK_MS - heldMs);
        if (voiceAutoHoldTimerRef.current !== null) {
          window.clearTimeout(voiceAutoHoldTimerRef.current);
        }
        voiceAutoHoldTimerRef.current = window.setTimeout(() => {
          voiceAutoHoldTimerRef.current = null;
          if (voiceSessionRef.current !== sid) return;
          voiceAutoCompletedThisPressRef.current = true;
          finishVoicePhraseCapture();
        }, remainingMs);
      }
    },
    [finishVoicePhraseCapture],
  );

  const handleHeroCoinPointerCancel = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (voicePointerIdRef.current !== null && e.pointerId !== voicePointerIdRef.current) {
        return;
      }
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors
      }
      voicePointerIdRef.current = null;
      window.setTimeout(() => {
        voiceHandledPointerDownRef.current = false;
      }, 0);

      if (voiceAutoCompletedThisPressRef.current || !isVoiceListeningRef.current) {
        voiceHoldActiveRef.current = false;
        return;
      }
      if (performance.now() - voicePressDownAtRef.current >= VOICE_MIN_HOLD_MS) {
        finishVoicePhraseCapture();
      } else {
        stopVoiceCapture();
      }
    },
    [finishVoicePhraseCapture, stopVoiceCapture],
  );

  const handleHeroCoinClick = useCallback(() => {
    // Support keyboard Enter/Space activation with 1.8s auto-hold fallback without double-triggering pointerdown
    if (voiceHandledPointerDownRef.current) {
      voiceHandledPointerDownRef.current = false;
      return;
    }
    if (!voiceStepActiveRef.current) return;
    if (voiceCompletedCountRef.current >= VOICE_ENROLLMENT_PHRASES.length) {
      leatherFoley.unlock();
      sceneRef.current?.triggerVoiceCoinPress();
      waveCanvasRef.current?.triggerCelebrationBurst();
      sceneRef.current?.triggerVoiceCelebrationFlip();
      return;
    }
    if (voiceProcessingRef.current || isVoiceListeningRef.current) return;
    beginVoicePhraseHold(true);
  }, [beginVoicePhraseHold]);

  const handleVoiceContinueNext = useCallback(() => {
    leatherFoley.unlock();
    stopVoiceCapture();
    setInspectMode(false);
    setPulledInspectCard(null);
    setDragPastDelete(false);
    setOnboardingComplete(false);
    setVoiceStepActive(false);
    setLocalSetupActive(true);
  }, [stopVoiceCapture]);

  const handleFinishOnboarding = useCallback(() => {
    leatherFoley.unlock();
    sceneRef.current?.flipDockedCoin();
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(ONBOARDING_DONE_KEY, '1');
      if (setupPinCode && setupPinCode.length === 6) {
        void sha256Hex(setupPinCode).then((hex) => {
          if (hex) window.localStorage.setItem(PIN_HASH_KEY, hex);
        });
      }
    }
    setIsPinScratchActive(false);
    setLocalSetupActive(false);
    setOnboardingComplete(true);
    onEnterMainWallet?.();
  }, [onEnterMainWallet, setupPinCode]);

  const handleEnterExistingWallet = useCallback(() => {
    leatherFoley.unlock();
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(ONBOARDING_DONE_KEY, '1');
    }
    setInspectMode(false);
    setPulledInspectCard(null);
    setVoiceStepActive(false);
    setLocalSetupActive(false);
    setIsPinScratchActive(false);
    setSplashStage('done');
    setOnboardingComplete(true);
    onEnterMainWallet?.();
  }, [onEnterMainWallet]);

  const handlePinScratchDigit = useCallback((strokeIndex: number) => {
    const recoil = scratchCanvasRef.current?.scratchStep(strokeIndex) ?? {
      dirX: 0.9,
      dirY: -0.7,
    };
    sceneRef.current?.triggerPinScratchRecoil(recoil.dirX, recoil.dirY);
    leatherFoley.playFoilScratch(strokeIndex, false);
  }, []);

  const handlePinUnscratchToCount = useCallback((remainingCount: number) => {
    scratchCanvasRef.current?.unscratchToCount(remainingCount);
    sceneRef.current?.triggerPinScratchRecoil(-0.45, 0.35);
    leatherFoley.playCardSlide(false);
  }, []);

  const handlePinReveal = useCallback(() => {
    scratchCanvasRef.current?.triggerRevealSheen();
    sceneRef.current?.triggerPinRevealShine();
    leatherFoley.playBrassChime();
  }, []);

  const handlePinStageFlip = useCallback(() => {
    sceneRef.current?.triggerPinStageFlip(() => {
      // Mid-flip (90 deg edge-on): freshly re-coat the coin in 100% intact matte silver foil for Stage 2
      scratchCanvasRef.current?.reset();
    });
  }, []);

  const handlePinMismatchHollow = useCallback((onComplete: () => void) => {
    sceneRef.current?.triggerPinMismatchHollow(
      () => {
        // While coin is hidden inside the closing hollow: reset foil to 100% intact matte silver
        scratchCanvasRef.current?.reset();
      },
      onComplete,
    );
  }, []);

  const handlePinBiometricMegaScratch = useCallback((onAllCleared: () => void) => {
    scratchCanvasRef.current?.triggerMegaScratch((strokeIndex, dir) => {
      sceneRef.current?.triggerPinScratchRecoil(dir.dirX * 1.15, dir.dirY * 1.15);
      leatherFoley.playFoilScratch(strokeIndex, true);
    }, onAllCleared);
  }, []);

  const handleResetPinScratch = useCallback(() => {
    scratchCanvasRef.current?.reset();
  }, []);

  const handleSkipVoiceDemo = useCallback(() => {
    leatherFoley.unlock();
    stopVoiceCapture();
    setInspectMode(false);
    setPulledInspectCard(null);
    setDragPastDelete(false);
    setLocalSetupActive(false);
    setOnboardingComplete(false);
    setVoiceStepActive(true);
    voicePhraseIndexRef.current = VOICE_ENROLLMENT_PHRASES.length - 1;
    voiceCompletedCountRef.current = VOICE_ENROLLMENT_PHRASES.length;
    setVoicePhraseIndex(VOICE_ENROLLMENT_PHRASES.length - 1);
    setVoiceCompletedCount(VOICE_ENROLLMENT_PHRASES.length);
    setAiDownloadPercent(100);
    window.setTimeout(() => {
      waveCanvasRef.current?.triggerCelebrationBurst();
      sceneRef.current?.triggerVoiceCelebrationFlip();
    }, 240);
  }, [stopVoiceCapture]);

  // Monotonic session ID + single timer registry to guarantee zero timer collisions or double-resets
  const demoSessionIdRef = useRef(0);
  const timersRef = useRef<number[]>([]);

  const clearAllTimers = useCallback(() => {
    demoSessionIdRef.current += 1;
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
    sceneRef.current?.cancelPendingTransition();
  }, []);

  useEffect(() => {
    return () => {
      clearAllTimers();
    };
  }, [clearAllTimers]);

  const scheduleForSession = useCallback((sid: number, fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      if (demoSessionIdRef.current !== sid) return;
      fn();
    }, ms);
    timersRef.current.push(id);
    return id;
  }, []);

  const pushSceneValues = useCallback(() => {
    sceneRef.current?.syncValues(
      cardNumberRef.current,
      expiryRef.current,
      cvvRef.current,
      activeFieldRef.current,
    );
  }, []);

  const syncSubtitle = useCallback(() => {
    const next: KeyboardFieldHint =
      isFlippedRef.current || activeFieldRef.current === 'cvv'
        ? 'cvv'
        : activeFieldRef.current === 'expiry'
          ? 'expiry'
          : 'number';
    setSubtitlePhase((prev) => (prev === next ? prev : next));
  }, []);

  const setKeyboardOpen = useCallback(
    (open: boolean) => {
      if (open) {
        stopVoiceCapture();
        setInspectMode(false);
        setPulledInspectCard(null);
        setDragPastDelete(false);
        setVoiceStepActive(false);
        setLocalSetupActive(false);
        setOnboardingComplete(false);
      }
      if (keyboardOpenRef.current !== open) {
        keyboardOpenRef.current = open;
        setKeyboardOpenUi(open);
      }
      sceneRef.current?.setKeyboardOpen(open);
    },
    [stopVoiceCapture],
  );

  const setFlipped = useCallback(
    (flipped: boolean) => {
      if (flipped) {
        stopVoiceCapture();
        setInspectMode(false);
        setPulledInspectCard(null);
        setDragPastDelete(false);
        setVoiceStepActive(false);
        setLocalSetupActive(false);
        setOnboardingComplete(false);
      }
      if (isFlippedRef.current !== flipped) {
        isFlippedRef.current = flipped;
        setIsFlippedUi(flipped);
      }
      sceneRef.current?.setFlipped(flipped);
      syncSubtitle();
    },
    [stopVoiceCapture, syncSubtitle],
  );

  const setActiveField = useCallback(
    (field: ActiveUzumField) => {
      activeFieldRef.current = field;
      syncSubtitle();
      pushSceneValues();
    },
    [pushSceneValues, syncSubtitle],
  );

  const syncTypingFlag = useCallback(() => {
    const hasAnyInput =
      cardNumberRef.current.length > 0 ||
      expiryRef.current.length > 0 ||
      cvvRef.current.length > 0;
    setIsTypingActive((prev) => (prev === hasAnyInput ? prev : hasAnyInput));
  }, []);

  const clearAllCardValues = useCallback(() => {
    cardNumberRef.current = '';
    expiryRef.current = '';
    cvvRef.current = '';
    if (numberInputRef.current) numberInputRef.current.value = '';
    if (expiryInputRef.current) expiryInputRef.current.value = '';
    if (cvvInputRef.current) cvvInputRef.current.value = '';
    setIsTypingActive(false);
  }, []);

  const focusNumberField = useCallback(
    (openKeyboard = true) => {
      setFlipped(false);
      setActiveField('number');
      if (openKeyboard) setKeyboardOpen(true);
      if (!openKeyboard) silentFocusRef.current = true;
      numberInputRef.current?.focus({ preventScroll: true });
      if (!openKeyboard && typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
          silentFocusRef.current = false;
        });
      } else {
        silentFocusRef.current = false;
      }
    },
    [setActiveField, setFlipped, setKeyboardOpen],
  );

  const focusExpiryField = useCallback(
    (openKeyboard = true) => {
      setFlipped(false);
      setActiveField('expiry');
      if (openKeyboard) setKeyboardOpen(true);
      if (!openKeyboard) silentFocusRef.current = true;
      expiryInputRef.current?.focus({ preventScroll: true });
      if (!openKeyboard && typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
          silentFocusRef.current = false;
        });
      } else {
        silentFocusRef.current = false;
      }
    },
    [setActiveField, setFlipped, setKeyboardOpen],
  );

  const focusCvvField = useCallback(
    (openKeyboard = true) => {
      setFlipped(true);
      setActiveField('cvv');
      if (openKeyboard) setKeyboardOpen(true);
      if (!openKeyboard) silentFocusRef.current = true;
      cvvInputRef.current?.focus({ preventScroll: true });
      if (!openKeyboard && typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
          silentFocusRef.current = false;
        });
      } else {
        silentFocusRef.current = false;
      }
    },
    [setActiveField, setFlipped, setKeyboardOpen],
  );

  const dismissKeyboardImmediately = useCallback(() => {
    setKeyboardOpen(false);
    setFlipped(false);
    setActiveField(null);
    numberInputRef.current?.blur();
    expiryInputRef.current?.blur();
    cvvInputRef.current?.blur();
  }, [setActiveField, setFlipped, setKeyboardOpen]);

  const dismissKeyboard = useCallback(() => {
    if (isFlippedRef.current && keyboardOpenRef.current) {
      // Complete 180-deg flip back to front face FIRST while still lifted, THEN dismiss keyboard & dock
      const sid = demoSessionIdRef.current;
      setFlipped(false);
      setActiveField(null);
      numberInputRef.current?.blur();
      expiryInputRef.current?.blur();
      cvvInputRef.current?.blur();
      scheduleForSession(
        sid,
        () => {
          setKeyboardOpen(false);
        },
        340,
      );
      return;
    }
    dismissKeyboardImmediately();
  }, [dismissKeyboardImmediately, scheduleForSession, setActiveField, setFlipped, setKeyboardOpen]);

  // On initial rise-from-bottom completion, keep card docked flush at bottom with keypad CLOSED
  // so the wallet trust cue & "Войти в кошелёк →" pill remain visible immediately on startup.
  const handleAppearComplete = useCallback(() => {
    setActiveField('number');
    setKeyboardOpen(false);
  }, [setActiveField, setKeyboardOpen]);

  const applyNumberDigits = useCallback(
    (nextDigits: string) => {
      cardNumberRef.current = nextDigits;
      if (numberInputRef.current && numberInputRef.current.value !== nextDigits) {
        numberInputRef.current.value = nextDigits;
      }
      syncTypingFlag();
      if (!keyboardOpenRef.current && nextDigits.length > 0) {
        setKeyboardOpen(true);
      }
      pushSceneValues();
      sceneRef.current?.triggerMicroPress();
      if (nextDigits.length === 16) {
        focusExpiryField(true);
      }
    },
    [focusExpiryField, pushSceneValues, setKeyboardOpen, syncTypingFlag],
  );

  const applyExpiryDigits = useCallback(
    (nextDigits: string) => {
      expiryRef.current = nextDigits;
      const formatted = formatExpiryValue(nextDigits);
      if (expiryInputRef.current && expiryInputRef.current.value !== formatted) {
        expiryInputRef.current.value = formatted;
      }
      syncTypingFlag();
      if (!keyboardOpenRef.current && nextDigits.length > 0) {
        setKeyboardOpen(true);
      }
      pushSceneValues();
      sceneRef.current?.triggerMicroPress();
      if (nextDigits.length === 4) {
        focusCvvField(true);
      }
    },
    [focusCvvField, pushSceneValues, setKeyboardOpen, syncTypingFlag],
  );

  const triggerCompletedCardFlyToWallet = useCallback(
    (sid: number) => {
      const completedNumber = cardNumberRef.current;
      const completedExpiry = expiryRef.current;
      const completedCvv = cvvRef.current;
      const detected = detectCardProgressiveState(completedNumber);
      const payload: FrozenCardPayload = {
        id: `card-${++cardSeqRef.current}`,
        cardNumber: completedNumber,
        expiry: completedExpiry,
        cvv: completedCvv,
        bankId: detected.bankId,
        network: detected.network,
        label: detected.bankLabel ?? detected.networkLabel ?? 'Карта',
      };

      setIsCardSubmitting(true);
      setIsWalletSettled(false);

      // 1. Hold 380ms on completed back face so the 3rd CVV digit is clearly visible
      scheduleForSession(
        sid,
        () => {
          // 2. Simultaneously flip 180-deg back to front, slide keyboard down, and clear depth-of-field blur
          setFlipped(false);
          setKeyboardOpen(false);
          setActiveField(null);
          setIsTypingActive(false);
          numberInputRef.current?.blur();
          expiryInputRef.current?.blur();
          cvvInputRef.current?.blur();
        },
        380,
      );

      // 3. The instant front flip finishes (+420ms), hand off seamlessly from Top Canvas (z-30) to Bottom Wallet Canvas (z-10)!
      scheduleForSession(
        sid,
        () => {
          setIsCardFlying(true);
          setIsHeaderDimmed(true);
          const handoffPose = sceneRef.current?.prepareHandoffToWallet() ?? {
            pos: [0, -1.56, 0] as [number, number, number],
            rot: [0, 0, 0] as [number, number, number],
            scale: 1,
          };
          walletSceneRef.current?.flyCompletedCardToWallet(payload, handoffPose);
          clearAllCardValues();
        },
        380 + 420,
      );

      // 4. Persist card into ArgonCore in parallel
      void addUserCardApi({
        raw_pan: completedNumber,
        initial_balance_tiyin: 0,
        is_default: addedCards.length === 0,
      })
        .then((res) => {
          argonCardIdMapRef.current.set(payload.id, res.card.id);
          setServerHasCards(true);
          setCardSyncError(null);
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : 'Карта не прошла проверку ArgonCore';
          setCardSyncError(msg);
          window.setTimeout(() => setCardSyncError(null), 4000);
        });
    },
    [addedCards.length, clearAllCardValues, scheduleForSession, setActiveField, setFlipped, setKeyboardOpen],
  );

  const applyCvvDigits = useCallback(
    (nextDigits: string) => {
      cvvRef.current = nextDigits;
      if (cvvInputRef.current && cvvInputRef.current.value !== nextDigits) {
        cvvInputRef.current.value = nextDigits;
      }
      syncTypingFlag();
      pushSceneValues();
      sceneRef.current?.triggerMicroPress();
      if (nextDigits.length === 3) {
        triggerCompletedCardFlyToWallet(demoSessionIdRef.current);
      }
    },
    [pushSceneValues, syncTypingFlag, triggerCompletedCardFlyToWallet],
  );

  const handleNumberChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    clearAllTimers();
    applyNumberDigits(digitsOnly(e.target.value, 16));
  };

  const handleExpiryChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    clearAllTimers();
    applyExpiryDigits(digitsOnly(e.target.value, 4));
  };

  const handleCvvChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    clearAllTimers();
    applyCvvDigits(digitsOnly(e.target.value, 3));
  };

  const handleExpiryKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && expiryRef.current.length === 0) {
      e.preventDefault();
      focusNumberField(keyboardOpenRef.current);
    }
  };

  const handleCvvKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && cvvRef.current.length === 0) {
      e.preventDefault();
      focusExpiryField(keyboardOpenRef.current);
    }
  };

  // Interactive on-screen iOS & Android numeric keypad handlers
  const handleVirtualDigit = useCallback(
    (digit: string) => {
      leatherFoley.unlock();
      clearAllTimers();
      const field = activeFieldRef.current ?? (isFlippedRef.current ? 'cvv' : 'number');

      if (field === 'cvv') {
        if (cvvRef.current.length < 3) {
          applyCvvDigits(cvvRef.current + digit);
        }
      } else if (field === 'expiry') {
        if (expiryRef.current.length < 4) {
          applyExpiryDigits(expiryRef.current + digit);
        }
      } else {
        if (activeFieldRef.current !== 'number') {
          setActiveField('number');
        }
        if (cardNumberRef.current.length < 16) {
          applyNumberDigits(cardNumberRef.current + digit);
        }
      }
    },
    [applyCvvDigits, applyExpiryDigits, applyNumberDigits, clearAllTimers, setActiveField],
  );

  const handleVirtualBackspace = useCallback(() => {
    clearAllTimers();
    const field = activeFieldRef.current ?? (isFlippedRef.current ? 'cvv' : 'number');

    if (field === 'cvv') {
      if (cvvRef.current.length > 0) {
        applyCvvDigits(cvvRef.current.slice(0, -1));
      } else {
        focusExpiryField(true);
      }
    } else if (field === 'expiry') {
      if (expiryRef.current.length > 0) {
        applyExpiryDigits(expiryRef.current.slice(0, -1));
      } else {
        focusNumberField(true);
      }
    } else if (cardNumberRef.current.length > 0) {
      applyNumberDigits(cardNumberRef.current.slice(0, -1));
    }
  }, [
    applyCvvDigits,
    applyExpiryDigits,
    applyNumberDigits,
    clearAllTimers,
    focusExpiryField,
    focusNumberField,
  ]);

  const handleAndroidAction = useCallback(() => {
    clearAllTimers();
    const field = activeFieldRef.current;
    if (field === 'number' && cardNumberRef.current.length === 16) {
      focusExpiryField(true);
    } else if (field === 'expiry' && expiryRef.current.length === 4) {
      focusCvvField(true);
    } else {
      dismissKeyboard();
    }
  }, [clearAllTimers, dismissKeyboard, focusCvvField, focusExpiryField]);

  const handleReplayLaunch = useCallback(() => {
    leatherFoley.unlock();
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(ONBOARDING_DONE_KEY);
    }
    clearAllTimers();
    clearUndoTimer();
    stopVoiceCapture();
    setUndoDeleteState(null);
    setAddedCards([]);
    lastSpawnedCardIdRef.current = null;
    setIsCardFlying(false);
    setIsHeaderDimmed(false);
    setIsCardSubmitting(false);
    setIsWalletSettled(false);
    setInspectMode(false);
    setPulledInspectCard(null);
    setDragPastDelete(false);
    setHasInspectedWallet(false);
    setVoiceStepActive(false);
    setLocalSetupActive(false);
    setIsPinScratchActive(false);
    setOnboardingComplete(false);
    voicePhraseIndexRef.current = 0;
    voiceCompletedCountRef.current = 0;
    setVoicePhraseIndex(0);
    setVoiceCompletedCount(0);
    setAiDownloadPercent(57);
    waveCanvasRef.current?.reset();
    scratchCanvasRef.current?.reset();
    clearAllCardValues();
    isFlippedRef.current = false;
    setIsFlippedUi(false);
    keyboardOpenRef.current = false;
    setKeyboardOpenUi(false);
    activeFieldRef.current = null;
    setSubtitlePhase('number');
    numberInputRef.current?.blur();
    expiryInputRef.current?.blur();
    cvvInputRef.current?.blur();
    setSplashStage('flip');
    walletSceneRef.current?.clearWallet();
    sceneRef.current?.replayLaunch();
  }, [clearAllCardValues, clearAllTimers, clearUndoTimer, stopVoiceCapture]);

  const handleOpenAddCardFromSettings = useCallback(() => {
    leatherFoley.unlock();
    clearAllTimers();
    clearUndoTimer();
    stopVoiceCapture();
    setUndoDeleteState(null);
    setAddedCards([]);
    lastSpawnedCardIdRef.current = null;
    setIsCardFlying(false);
    setIsHeaderDimmed(false);
    setIsCardSubmitting(false);
    setIsWalletSettled(false);
    setInspectMode(false);
    setPulledInspectCard(null);
    setDragPastDelete(false);
    setVoiceStepActive(false);
    setLocalSetupActive(false);
    setIsPinScratchActive(false);
    clearAllCardValues();
    isFlippedRef.current = false;
    setIsFlippedUi(false);
    keyboardOpenRef.current = false;
    setKeyboardOpenUi(false);
    activeFieldRef.current = null;
    setSubtitlePhase('number');
    setSplashStage('done');
    setServerHasCards(true);
    setOnboardingComplete(false);
  }, [clearAllCardValues, clearAllTimers, clearUndoTimer, stopVoiceCapture]);

  const handleCoinTap = useCallback(() => {
    sceneRef.current?.flipDockedCoin();
  }, []);

  const handleFrontCardSurfaceClick = () => {
    leatherFoley.unlock();
    if (isFlippedRef.current) {
      focusExpiryField(true);
      return;
    }
    if (cardNumberRef.current.length < 16) {
      focusNumberField(true);
    } else if (expiryRef.current.length < 4) {
      focusExpiryField(true);
    } else {
      focusNumberField(true);
    }
  };

  const handleEmptyBackdropClick = () => {
    leatherFoley.unlock();
    if (keyboardOpenRef.current) {
      clearAllTimers();
      dismissKeyboard();
    } else if (isFlippedRef.current) {
      focusExpiryField(false);
    }
  };

  const subtitleText =
    subtitlePhase === 'cvv'
      ? 'Введите 3-значный код на обороте'
      : subtitlePhase === 'expiry'
        ? 'Введите срок действия'
        : 'Введите номер прямо на карте';

  const isIos = platform === 'ios';
  const isNativeAndroid = isNativeAndroidBridge();
  const kbLiftBottomClass = isIos ? 'bottom-[calc(34%+18px)]' : 'bottom-[calc(33%+18px)]';
  const headerReady = splashStage === 'header-ready' || splashStage === 'done';
  const isCalmResting =
    headerReady &&
    !inspectMode &&
    !isPostWalletStep &&
    !keyboardOpenUi &&
    !isFlippedUi &&
    !isCardFlying &&
    !isCardSubmitting &&
    !isTypingActive;
  const showEmptyTrustCue =
    isCalmResting && !hasWalletCards && undoDeleteState === null;
  const showContinuePill =
    isCalmResting && hasWalletCards && isWalletSettled;
  const showWalletTapHint = showContinuePill && !hasInspectedWallet;
  const showWalletTapHitbox = showContinuePill;
  const showPulledControls = inspectMode && pulledInspectCard !== null && !isPostWalletStep;
  const showInspectDonePill = inspectMode && pulledInspectCard === null && !isPostWalletStep;
  const showUndoPill =
    undoDeleteState !== null && !isPostWalletStep && !keyboardOpenUi && !isCardFlying;
  const isVoiceEnrolled = voiceCompletedCount >= VOICE_ENROLLMENT_PHRASES.length;
  const aiDownloadReady = aiDownloadPercent >= 100;
  const useCompactCoinTop = hasWalletCards || localSetupActive || onboardingComplete;

  return (
    <DeviceShell
      platform={platform}
      statusBarTone="dark"
      backgroundClassName={isPostWalletStep ? 'bg-[#FAFAFC]' : 'bg-[#FFFFFF]'}
      dataAttributes={{
        'data-splash-stage': splashStage,
        'data-wallet-count': addedCards.length,
        'data-card-flying': isCardFlying ? '1' : '0',
        'data-wallet-settled': isWalletSettled ? '1' : '0',
        'data-wallet-blurred': isWalletBlurred ? '1' : '0',
        'data-inspect-mode': inspectMode ? '1' : '0',
        'data-pulled-card': pulledInspectCard ? pulledInspectCard.id : '',
        'data-voice-step': voiceStepActive ? '1' : '0',
        'data-voice-completed': voiceCompletedCount,
        'data-voice-listening': isVoiceListening ? '1' : '0',
        'data-local-setup': localSetupActive ? '1' : '0',
        'data-keyboard-open': keyboardOpenUi ? '1' : '0',
        'data-onboarding-complete': onboardingComplete ? '1' : '0',
      }}
    >
      {/* Onboarding 3D WebGL & 2D Canvas Layers — unmounted automatically once in Main App to free GPU VRAM */}
      {!onboardingComplete && (
            <>
              {/* LAYER 1: Background Wallet WebGL Canvas (On-Demand 60 FPS + Direct 3D Inspect Raycasting) */}
              <WalletBackdropScene3D
                ref={walletSceneRef}
                initialPlatform={platform}
                inspectActive={inspectMode && !isPostWalletStep}
                onFlightOverlapReady={handleFlightOverlapReady}
                onCardSeatedInWallet={handleCardSeatedInWallet}
                onWalletSettledChange={handleWalletSettledChange}
                onPulledCardChange={setPulledInspectCard}
                onDragDeleteThresholdChange={setDragPastDelete}
                onCardDeleted={handleCardDeletedFromWallet}
                onCardRestored={handleCardRestoredToWallet}
              />

              {/* LAYER 2 (z-20): Zero-Cost Solid Translucent Scrim */}
              <div
                aria-hidden="true"
                data-testid="wallet-blur-veil"
                className={`absolute inset-0 z-20 pointer-events-none transition-opacity duration-[220ms] ease-out bg-white/35 ${
                  isWalletBlurred ? 'opacity-100' : 'opacity-0'
                }`}
              />

              {/* LAYER 2.5 (z-[25]): 60 FPS Audio-Reactive Wave Visualizer Directly Behind 3D Hero Coin */}
              <VoiceWaveVisualizerCanvas
                ref={waveCanvasRef}
                active={voiceStepActive}
                coinAnchorRef={coinAnchorRef}
              />

              {/* LAYER 2.6 (z-[26]): Precision 8-Blade Mechanical Iris Aperture & Obsidian Vault Pit */}
              <IrisApertureBackdropCanvas
                active={isPinScratchActive}
                coinAnchorRef={coinAnchorRef}
              />

              {/* LAYER 3 (z-30): Foreground Active Card & 1 Tiyin Coin WebGL Canvas */}
              <DockedCardScene3D
                ref={sceneRef}
                initialPlatform={platform}
                paused={onboardingComplete}
                coinAnchorRef={coinAnchorRef}
                onAppearComplete={handleAppearComplete}
                onSplashStageChange={handleSplashStageChange}
              />

              {/* LAYER 3.4 (z-[34]): HiDPI Silver-Platinum Scratch-Off Foil */}
              <CoinScratchOverlayCanvas
                ref={scratchCanvasRef}
                active={isPinScratchActive}
                coinAnchorRef={coinAnchorRef}
              />
            </>
          )}

          {/* Tap-to-Dismiss Background Layer Above the Card (Disabled in Inspect, Voice & Setup Modes) */}
          <div
            onClick={handleEmptyBackdropClick}
            className={`absolute inset-x-0 top-0 z-[32] transition-all duration-[280ms] ${
              keyboardOpenUi ? 'bottom-[62%]' : 'bottom-[31%]'
            } ${headerReady && !inspectMode && !isPostWalletStep ? 'pointer-events-auto' : 'pointer-events-none'}`}
          />

          {/* Interactive Invisible Tap Hitbox Aligned Pixel-Perfectly to the Docked 3D 1 Tiyin Header Coin */}
          {headerReady && !voiceStepActive && !isPinScratchActive && !onboardingComplete && (
            <button
              type="button"
              onClick={handleCoinTap}
              aria-label="Перевернуть монету 1 тийин"
              className={`absolute left-1/2 -translate-x-1/2 z-[40] h-12 w-12 rounded-full bg-transparent cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#C89E3A]/60 transition-[top] duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                isIos
                  ? keyboardOpenUi
                    ? useCompactCoinTop
                      ? 'top-[46px]'
                      : 'top-[52px]'
                    : useCompactCoinTop
                      ? 'top-[56px]'
                      : 'top-[62px]'
                  : keyboardOpenUi
                    ? useCompactCoinTop
                      ? 'top-[34px]'
                      : 'top-[40px]'
                    : useCompactCoinTop
                      ? 'top-[44px]'
                      : 'top-[50px]'
              }`}
            />
          )}

          {/* Crisp Russian Welcome Header — Symmetrical & Unclipped Typography (Hidden smoothly in Steps 3 & 4) */}
          <div
            onClick={inspectMode || isPostWalletStep ? undefined : handleEmptyBackdropClick}
            aria-hidden={!headerReady || isPostWalletStep}
            className={`relative z-[33] flex flex-col items-center px-5 text-center ${
              isIos
                ? hasWalletCards || inspectMode
                  ? keyboardOpenUi
                    ? 'pt-[99px]'
                    : 'pt-[109px]'
                  : keyboardOpenUi
                    ? 'pt-[108px]'
                    : 'pt-[118px]'
                : hasWalletCards || inspectMode
                  ? keyboardOpenUi
                    ? 'pt-[91px]'
                    : 'pt-[101px]'
                  : keyboardOpenUi
                    ? 'pt-[94px]'
                    : 'pt-[104px]'
            } ${
              headerReady && !isPostWalletStep
                ? `${isHeaderDimmed ? 'opacity-35' : 'opacity-100'} visible translate-y-0 transition-all duration-[240ms] ease-out ${inspectMode ? 'pointer-events-none' : 'pointer-events-auto'}`
                : 'opacity-0 invisible -translate-y-[6px] transition-all duration-[220ms] ease-out pointer-events-none'
            }`}
          >
            <h1 className="text-[18px] leading-[22px] font-semibold tracking-[-0.02em] text-[#111114]">
              {inspectMode
                ? pulledInspectCard
                  ? formatBankShortName(pulledInspectCard)
                  : `Ваши карты · ${addedCards.length}`
                : hasWalletCards
                  ? 'Добавьте ещё карту'
                  : 'Добавьте карту'}
            </h1>
            {(inspectMode || !hasWalletCards) && (
              <p className="mt-1 text-[12.5px] leading-[17px] font-medium tracking-[-0.01em] text-[#71717A] whitespace-nowrap">
                {inspectMode
                  ? pulledInspectCard
                    ? 'Нажмите на карту, чтобы перевернуть'
                    : 'Нажмите на карту для просмотра'
                  : subtitleText}
              </p>
            )}
          </div>

          {/* Empty-State On-Device Trust Cue + Optional Enter Existing Wallet CTA */}
          <div
            aria-hidden={!showEmptyTrustCue}
            data-testid="empty-trust-cue"
            className={`absolute inset-x-0 bottom-[calc(29%+16px)] z-[35] flex flex-col items-center gap-2 px-4 pointer-events-none transition-all duration-200 ease-out ${
              showEmptyTrustCue ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-[4px]'
            }`}
          >
            {serverHasCards && (
              <button
                type="button"
                data-testid="enter-existing-wallet-btn"
                tabIndex={showEmptyTrustCue ? 0 : -1}
                onClick={handleEnterExistingWallet}
                className={`h-[36px] rounded-full bg-[#111114] px-4 text-[12px] font-medium tracking-[-0.01em] text-white shadow-sm transition-all hover:bg-zinc-800 active:scale-[0.97] whitespace-nowrap cursor-pointer ${
                  showEmptyTrustCue ? 'pointer-events-auto' : 'pointer-events-none'
                }`}
              >
                Войти в кошелёк →
              </button>
            )}
            <div className="inline-flex items-center gap-1.5 rounded-full bg-[#F4F4F5] border border-[#E4E4E7] px-3 py-1.5 text-[11px] font-medium tracking-[-0.01em] text-[#71717A] whitespace-nowrap">
              <svg
                width="11"
                height="11"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
                className="shrink-0 text-[#71717A]"
              >
                <rect
                  x="3"
                  y="7"
                  width="10"
                  height="7"
                  rx="2"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
                <path
                  d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
              <span>Данные хранятся только на устройстве</span>
            </div>
          </div>

          {cardSyncError && (
            <div
              role="status"
              className="absolute inset-x-5 top-[88px] z-[55] flex justify-center pointer-events-none"
            >
              <div className="rounded-full bg-[#111114] px-4 py-2 text-[12px] font-medium text-white shadow-lg">
                {cardSyncError}
              </div>
            </div>
          )}

          {/* Interactive Hitbox Directly Over the Resting 3D Leather Wallet (Enters Spatial 3D Fan-Out Inspect Mode) */}
          {showWalletTapHitbox && (
            <button
              type="button"
              data-testid="wallet-tap-hitbox"
              aria-label="Открыть просмотр карт в кошельке"
              onClick={enterInspectMode}
              className="absolute left-1/2 -translate-x-1/2 top-[20%] bottom-[41%] w-[54%] z-[34] rounded-[28px] bg-transparent cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#111114]/25"
            />
          )}

          {/* Subtle Wallet Tap Hint — Shown ONLY until user opens 3D Inspect Mode once */}
          <div
            aria-hidden={!showWalletTapHint}
            data-testid="wallet-first-hint"
            className={`absolute inset-x-0 bottom-[36.8%] z-[33] flex justify-center pointer-events-none transition-all duration-200 ease-out ${
              showWalletTapHint ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-[3px]'
            }`}
          >
            <span className="text-[11px] font-medium tracking-[-0.01em] text-[#71717A] whitespace-nowrap">
              Нажмите на кошелёк для управления
            </span>
          </div>

          {/* Minimalist Monochrome Continue Pill — Hidden until flight AND wallet settle are 100% finished */}
          <div
            aria-hidden={!showContinuePill}
            className={`absolute inset-x-0 bottom-[30.4%] z-[35] flex justify-center pointer-events-none transition-all duration-200 ease-out ${
              showContinuePill ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-[6px]'
            }`}
          >
            <button
              type="button"
              data-testid="continue-wallet-btn"
              tabIndex={showContinuePill ? 0 : -1}
              onClick={handleEnterVoiceStep}
              className={`h-[44px] rounded-full bg-[#111114] px-6 text-[14px] font-medium tracking-[-0.01em] text-white shadow-sm transition-all hover:bg-zinc-800 active:scale-[0.97] whitespace-nowrap cursor-pointer ${
                showContinuePill ? 'pointer-events-auto' : 'pointer-events-none'
              }`}
            >
              Продолжить · {Math.max(1, addedCards.length)}
            </button>
          </div>

          {/* Spatial Inspect Mode: Pulled-Out Card Minimal Floating Swipe Cue (Zero Buttons/Pop-Ups!) */}
          <div
            aria-hidden={!showPulledControls}
            data-testid="pulled-card-controls"
            className={`absolute inset-x-0 bottom-[56px] z-[40] flex flex-col items-center px-5 pointer-events-none transition-all duration-200 ease-out ${
              showPulledControls ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-[8px]'
            }`}
          >
            <span
              data-testid="swipe-delete-cue"
              className={`text-[12.5px] font-medium tracking-[-0.01em] whitespace-nowrap transition-colors duration-150 ${
                dragPastDelete ? 'text-[#DC2626]' : 'text-[#71717A]'
              }`}
            >
              {dragPastDelete ? 'Отпустите, чтобы удалить' : 'Свайпните карту, чтобы удалить'}
            </span>
          </div>

          {/* Spatial Inspect Mode: Clean Bottom Floating "Готово" Pill */}
          <div
            aria-hidden={!showInspectDonePill}
            className={`absolute inset-x-0 bottom-[34px] z-[40] flex justify-center pointer-events-none transition-all duration-200 ease-out ${
              showInspectDonePill ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-[8px]'
            }`}
          >
            <button
              type="button"
              data-testid="inspect-done-btn"
              tabIndex={showInspectDonePill ? 0 : -1}
              onClick={exitInspectMode}
              className={`h-[40px] rounded-full bg-[#111114] px-6 text-[13.5px] font-medium tracking-[-0.01em] text-white shadow-sm transition-all hover:bg-zinc-800 active:scale-[0.97] whitespace-nowrap cursor-pointer ${
                showInspectDonePill ? 'pointer-events-auto' : 'pointer-events-none'
              }`}
            >
              Готово
            </button>
          </div>

          {/* Non-Blocking 3.5-Second "Fly-Back" Undo Pill (Zero Confirmation Pop-Ups!) */}
          <div
            aria-hidden={!showUndoPill}
            data-testid="undo-delete-pill-wrap"
            className={`absolute inset-x-0 z-[42] flex justify-center pointer-events-none transition-all duration-200 ease-out ${
              inspectMode
                ? showInspectDonePill
                  ? 'bottom-[84px]'
                  : 'bottom-[92px]'
                : hasWalletCards
                  ? 'bottom-[calc(30.4%+54px)]'
                  : 'bottom-[calc(29%+16px)]'
            } ${showUndoPill ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-[6px]'}`}
          >
            <button
              type="button"
              data-testid="undo-delete-btn"
              tabIndex={showUndoPill ? 0 : -1}
              onClick={handleUndoDelete}
              className={`h-[36px] rounded-full bg-[#111114] px-4 text-[12.5px] font-medium tracking-[-0.01em] text-white shadow-sm transition-all hover:bg-zinc-800 active:scale-[0.97] whitespace-nowrap cursor-pointer ${
                showUndoPill ? 'pointer-events-auto' : 'pointer-events-none'
              }`}
            >
              Вернуть · {undoDeleteState ? formatBankShortName(undoDeleteState.payload) : ''}
            </button>
          </div>

          {/* Direct-On-Card Invisible Interactive Hit Zones (Tracks Card Position Between Docked & Lifted!) */}
          <div
            onClick={handleFrontCardSurfaceClick}
            style={{ aspectRatio: '3.424 / 2.16' }}
            className={`absolute inset-x-0 mx-auto z-[34] transition-all duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
              keyboardOpenUi ? `${kbLiftBottomClass} w-[89%]` : 'bottom-0 w-full'
            } ${isFlippedUi || isCardFlying || inspectMode || isPostWalletStep ? 'pointer-events-none' : 'pointer-events-auto'}`}
          >
            {/* 16-Digit Card Number Direct Hit Zone (aligned to y = 58%) */}
            <input
              ref={numberInputRef}
              type="text"
              inputMode="numeric"
              name="tiyin_p1_pan_x9"
              autoComplete="new-password"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-lpignore="true"
              data-1p-ignore="true"
              aria-label="Номер карты"
              onFocus={() => {
                setFlipped(false);
                setActiveField('number');
                if (!silentFocusRef.current) {
                  setKeyboardOpen(true);
                }
              }}
              onClick={(e) => {
                e.stopPropagation();
                focusNumberField(true);
              }}
              onChange={handleNumberChange}
              className="absolute top-[48%] left-[4%] h-[20%] w-[92%] bg-transparent text-transparent caret-transparent outline-none selection:bg-transparent cursor-text"
            />

            {/* MM/YY Expiry Direct Hit Zone (aligned to x = 10%, y = 77%) */}
            <input
              ref={expiryInputRef}
              type="text"
              inputMode="numeric"
              name="tiyin_p1_exp_k2"
              autoComplete="new-password"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-lpignore="true"
              data-1p-ignore="true"
              aria-label="Срок действия"
              onFocus={() => {
                setFlipped(false);
                setActiveField('expiry');
                if (!silentFocusRef.current) {
                  setKeyboardOpen(true);
                }
              }}
              onClick={(e) => {
                e.stopPropagation();
                focusExpiryField(true);
              }}
              onKeyDown={handleExpiryKeyDown}
              onChange={handleExpiryChange}
              className="absolute top-[68%] left-[6%] h-[22%] w-[44%] bg-transparent text-transparent caret-transparent outline-none selection:bg-transparent cursor-text"
            />
          </div>

          {/* Back Face CVV Direct Hit Zone (Tracks Flipped Card Position Above Keyboard or Docked) */}
          <div
            onClick={() => focusCvvField(true)}
            style={{ aspectRatio: '3.424 / 2.16' }}
            className={`absolute inset-x-0 mx-auto z-[34] transition-all duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
              keyboardOpenUi ? `${kbLiftBottomClass} w-[89%]` : 'bottom-[3.5%] w-[94%]'
            } ${isFlippedUi && !isCardFlying && !inspectMode && !isPostWalletStep ? 'pointer-events-auto' : 'pointer-events-none'}`}
          >
            <input
              ref={cvvInputRef}
              type="text"
              inputMode="numeric"
              name="tiyin_p1_sec_q5"
              autoComplete="new-password"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-lpignore="true"
              data-1p-ignore="true"
              aria-label="CVV код"
              tabIndex={isFlippedUi ? 0 : -1}
              onFocus={() => {
                setFlipped(true);
                setActiveField('cvv');
                if (!silentFocusRef.current) {
                  setKeyboardOpen(true);
                }
              }}
              onClick={(e) => {
                e.stopPropagation();
                focusCvvField(true);
              }}
              onKeyDown={handleCvvKeyDown}
              onChange={handleCvvChange}
              className="absolute top-[33%] left-[52%] h-[22%] w-[26%] bg-transparent text-transparent caret-transparent outline-none selection:bg-transparent cursor-text"
            />
          </div>

          {/* Native Interactive OS Numeric Keyboard — unmounted once in Main App */}
          {!onboardingComplete && (
            <NativeNumericKeyboard
              platform={platform}
              open={keyboardOpenUi}
              instantHide={!headerReady}
              fieldHint={subtitlePhase}
              onDigit={handleVirtualDigit}
              onBackspace={handleVirtualBackspace}
              onDone={() => {
                clearAllTimers();
                dismissKeyboard();
              }}
              onAndroidAction={handleAndroidAction}
            />
          )}

          {/* Bottom Safe-Area System Gesture Bar (Desktop preview only) */}
          {!isNativeAndroid && (isIos ? (
            <div
              aria-hidden="true"
              className="hidden sm:block absolute bottom-[8px] left-1/2 -translate-x-1/2 z-[60] pointer-events-none w-[134px] h-[5px] rounded-full bg-black/20"
            />
          ) : (
            <div
              aria-hidden="true"
              className="hidden sm:block absolute bottom-[7px] left-1/2 -translate-x-1/2 z-[60] pointer-events-none w-[108px] h-[4px] rounded-full bg-black/25"
            />
          ))}

          {/* STEP 3: Pure-White Monogram Tap-and-Hold Coin-Gold Liquid Blur Pulse + Release Status Pill */}
          <div
            aria-hidden={!voiceStepActive}
            data-testid="voice-enrollment-stage"
            className={`absolute inset-0 z-[38] pointer-events-none transition-all duration-[280ms] ease-out ${
              voiceStepActive ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-[10px]'
            }`}
          >
            {/* Top Ambient Header & Coin-Gold Progress Bar — Softly Blurs into Calm White Ambient Layer While Held */}
            <div
              data-testid="voice-ambient-layer"
              className={`absolute inset-x-0 top-0 pointer-events-none transition-all duration-[300ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                isVoiceListening
                  ? 'blur-[10px] opacity-[0.24] scale-[0.97]'
                  : 'blur-0 opacity-100 scale-100'
              }`}
            >
              {/* 1. Monotonous Coin-Gold Animated Gradient Progress Line (57% -> 100%, ZERO End Cursor) */}
              <div
                className={`absolute inset-x-0 flex justify-center ${
                  isIos ? 'top-[62px]' : 'top-[48px]'
                }`}
              >
                <div className="w-[82%] mx-auto flex items-center gap-2.5">
                  <div
                    data-testid="ai-download-track"
                    className="flex-1 h-[4.5px] rounded-full bg-[#ECEEF2] overflow-hidden relative"
                  >
                    <div
                      data-testid="ai-download-bar"
                      style={{ width: `${aiDownloadPercent}%` }}
                      className="h-full rounded-full transition-[width] duration-300 ease-out voice-gradient-line-fill"
                    />
                  </div>
                  <span
                    data-testid="ai-download-percent"
                    className={`text-[11px] leading-none font-medium tabular-nums shrink-0 ${
                      aiDownloadReady
                        ? 'voice-percent-complete text-[#111114]'
                        : 'text-[#71717A]'
                    }`}
                  >
                    {aiDownloadPercent}%
                  </span>
                </div>
              </div>

              {/* 2. Top Title + 3 Minimal Thin Step Dashes */}
              <div
                className={`flex flex-col items-center px-6 text-center ${
                  isIos ? 'pt-[92px]' : 'pt-[76px]'
                }`}
              >
                <h1
                  data-testid="voice-step-title"
                  className="text-[17px] leading-[22px] font-semibold tracking-[-0.02em] text-[#111114]"
                >
                  {isVoiceEnrolled ? 'Голос сохранён' : 'Обучение голосу'}
                </h1>

                <div
                  aria-label={`Прогресс записи голоса: ${voiceCompletedCount} из 3`}
                  className="mt-2.5 flex items-center justify-center gap-1.5"
                >
                  {VOICE_ENROLLMENT_PHRASES.map((_, idx) => {
                    const isFilled =
                      idx < voiceCompletedCount || (!isVoiceEnrolled && idx === voicePhraseIndex);
                    return (
                      <span
                        key={idx}
                        className={`w-7 h-[3px] rounded-full transition-colors duration-300 ${
                          isFilled ? 'bg-[#111114]' : 'bg-[#E4E4E7]'
                        }`}
                      />
                    );
                  })}
                </div>
              </div>
            </div>

            {/* ===== 100% SHARP FOREGROUND FOCUS LAYER (Fixed Live Phrase + 3D Coin Hold + Compact Release Pill) ===== */}

            {/* 3. Fixed-Position Live Transcribed Text Directly Above the 1 Tiyin Coin */}
            <div
              aria-live="polite"
              data-testid="voice-prompt-phrase"
              className={`absolute inset-x-0 flex justify-center px-6 text-center transition-all duration-[300ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                isIos ? 'top-[24%]' : 'top-[22.5%]'
              } ${
                isVoiceEnrolled
                  ? 'opacity-0 -translate-y-3'
                  : voicePhraseExiting
                    ? 'opacity-0 -translate-y-3'
                    : 'opacity-100 translate-y-0'
              }`}
            >
              <p
                key={voicePhraseIndex}
                className="voice-karaoke-enter text-[20px] leading-[27px] font-medium tracking-[-0.02em] max-w-[314px] flex flex-wrap items-center justify-center gap-x-[5.5px] gap-y-0.5"
              >
                {(VOICE_KARAOKE_WORDS[voicePhraseIndex] ?? []).map((word, idx) => {
                  const isLit = idx < voiceIlluminatedWords;
                  return (
                    <span
                      key={`${voicePhraseIndex}-${idx}`}
                      className={`inline-block transition-all duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                        isLit
                          ? 'text-[#111114] translate-y-0'
                          : isVoiceListening
                            ? 'text-[#D4D4D8] translate-y-[4px]'
                            : 'text-[#D4D4D8] translate-y-0'
                      }`}
                    >
                      {word}
                    </span>
                  );
                })}
              </p>
            </div>

            {/* 4. Direct Tap-and-Hold Coin Trigger (3D 1 Tiyin Coin IS the Hold Button — Zero Mic Button) */}
            {voiceStepActive && (
              <button
                type="button"
                data-testid="voice-coin-trigger"
                onPointerDown={handleHeroCoinPointerDown}
                onPointerUp={handleHeroCoinPointerUp}
                onPointerCancel={handleHeroCoinPointerCancel}
                onClick={handleHeroCoinClick}
                aria-label={
                  isVoiceEnrolled
                    ? 'Голос сохранён'
                    : isVoiceListening
                      ? 'Слушаю голос — отпустите, чтобы завершить'
                      : 'Удерживайте монету и произнесите фразу'
                }
                className="pointer-events-auto touch-none select-none absolute left-1/2 top-[44.5%] -translate-x-1/2 -translate-y-1/2 h-[176px] w-[176px] rounded-full bg-transparent cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#C89E3A]/50"
              />
            )}

            {/* 5. Release → Compact Status Pill Morph Right Beneath the 1 Tiyin Coin */}
            <div
              aria-live="polite"
              className="absolute inset-x-0 top-[61.5%] flex justify-center px-6 pointer-events-none"
            >
              <div
                data-testid="voice-status-pill"
                className={`h-[34px] px-4 rounded-full bg-[#111114] text-white text-[12px] font-medium tracking-[-0.01em] inline-flex items-center gap-2 shadow-[0_6px_20px_rgba(17,17,20,0.14)] whitespace-nowrap transition-all duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  voiceStatusPill !== 'hidden'
                    ? 'opacity-100 scale-100 translate-y-0'
                    : 'opacity-0 scale-[0.86] translate-y-[6px]'
                }`}
              >
                {voiceStatusPill === 'recorded' ? (
                  <>
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 14 14"
                      fill="none"
                      aria-hidden="true"
                      className="shrink-0 text-[#F3DC8B]"
                    >
                      <path
                        d="M2.6 7.3L5.6 10.2L11.4 3.9"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <span>Записано</span>
                  </>
                ) : (
                  <>
                    <span aria-hidden="true" className="inline-flex items-center gap-[3px]">
                      <span
                        className="voice-pill-dot h-[4px] w-[4px] rounded-full bg-[#F3DC8B]"
                        style={{ animationDelay: '0ms' }}
                      />
                      <span
                        className="voice-pill-dot h-[4px] w-[4px] rounded-full bg-[#F3DC8B]"
                        style={{ animationDelay: '160ms' }}
                      />
                      <span
                        className="voice-pill-dot h-[4px] w-[4px] rounded-full bg-[#F3DC8B]"
                        style={{ animationDelay: '320ms' }}
                      />
                    </span>
                    <span>Анализ голоса…</span>
                  </>
                )}
              </div>
            </div>

            {/* 6. Single Sleek Solid Black "Продолжить" Pill + Subtle Skip Link */}
            <div className="absolute inset-x-0 bottom-[36px] flex flex-col items-center gap-2.5 px-6">
              <button
                type="button"
                data-testid="voice-continue-btn"
                tabIndex={voiceStepActive && isVoiceEnrolled && voiceStatusPill === 'hidden' ? 0 : -1}
                onClick={handleVoiceContinueNext}
                className={`h-[46px] rounded-full bg-[#111114] px-8 text-[14.5px] font-medium tracking-[-0.01em] text-white shadow-sm transition-all duration-[340ms] ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-zinc-800 active:scale-[0.97] whitespace-nowrap cursor-pointer ${
                  voiceStepActive && isVoiceEnrolled && voiceStatusPill === 'hidden'
                    ? 'opacity-100 translate-y-0 pointer-events-auto'
                    : 'opacity-0 translate-y-3 pointer-events-none'
                }`}
              >
                Продолжить
              </button>
              {voiceStepActive && !isVoiceEnrolled && !isVoiceListening && (
                <button
                  type="button"
                  data-testid="voice-skip-btn"
                  onClick={handleVoiceContinueNext}
                  className="pointer-events-auto text-[12.5px] font-medium text-[#71717A] transition-colors hover:text-[#111114] cursor-pointer"
                >
                  Пропустить настройку голоса
                </button>
              )}
            </div>
          </div>

          {/* STEP 4: Zero-Box Native 2-Beat PIN (Scratch-Off 1 Tiyin Coin) & Permissions */}
          {!onboardingComplete && (
            <LocalSetupStep4
              active={localSetupActive}
              completed={false}
              platform={platform}
              onPinCodeChange={setSetupPinCode}
              onPinBeatActiveChange={setIsPinScratchActive}
              onScratchDigit={handlePinScratchDigit}
              onUnscratchToCount={handlePinUnscratchToCount}
              onTriggerPinReveal={handlePinReveal}
              onTriggerPinStageFlip={handlePinStageFlip}
              onTriggerPinMismatchHollow={handlePinMismatchHollow}
              onTriggerBiometricMegaScratch={handlePinBiometricMegaScratch}
              onResetPinScratch={handleResetPinScratch}
              notificationsEnabled={setupNotificationsEnabled}
              onNotificationsEnabledChange={setSetupNotificationsEnabled}
              backgroundEnabled={setupBackgroundEnabled}
              onBackgroundEnabledChange={setSetupBackgroundEnabled}
              onFinishOnboarding={handleFinishOnboarding}
              onReplayOnboarding={handleReplayLaunch}
            />
          )}
    </DeviceShell>
  );
}
