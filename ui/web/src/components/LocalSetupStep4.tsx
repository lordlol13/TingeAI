import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  isNativeAndroidBridge,
  openBatterySettingsApi,
  openNotificationAccessApi,
  setCaptureAllAppsApi,
} from '../api/argonClient';
import { leatherFoley } from '../utils/leatherFoleyAudio';
import type { DevicePlatform } from './DockedCardScene3D';

export interface LocalSetupStep4Props {
  active: boolean;
  completed: boolean;
  platform: DevicePlatform;
  onPinCodeChange: (pin: string) => void;
  onPinBeatActiveChange: (isPinBeatActive: boolean) => void;
  onScratchDigit: (strokeIndex: number) => void;
  onUnscratchToCount: (remainingCount: number) => void;
  onTriggerPinReveal: () => void;
  onTriggerPinStageFlip: () => void;
  onTriggerPinMismatchHollow: (onComplete: () => void) => void;
  onTriggerBiometricMegaScratch: (onAllCleared: () => void) => void;
  onResetPinScratch: () => void;
  notificationsEnabled: boolean;
  onNotificationsEnabledChange: (enabled: boolean) => void;
  backgroundEnabled: boolean;
  onBackgroundEnabledChange: (enabled: boolean) => void;
  onFinishOnboarding: () => void;
  onReplayOnboarding: () => void;
}

const KEYPAD_ROWS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
] as const;

interface NativeToggleProps {
  checked: boolean;
  isIos: boolean;
  label: string;
  onChange: (next: boolean) => void;
  testId: string;
}

function NativeToggle({ checked, isIos, label, onChange, testId }: NativeToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex shrink-0 items-center rounded-full p-[2px] transition-colors duration-200 ease-out cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#111114]/30 ${
        isIos ? 'h-[28px] w-[48px]' : 'h-[26px] w-[46px]'
      } ${checked ? 'bg-[#111114]' : 'bg-[#E4E4E7]'}`}
    >
      <span
        aria-hidden="true"
        className={`rounded-full bg-white shadow-[0_1px_3px_rgba(15,23,42,0.22)] transition-transform duration-[260ms] ease-[cubic-bezier(0.34,1.56,0.64,1)] ${
          isIos
            ? `h-[24px] w-[24px] ${checked ? 'translate-x-[20px]' : 'translate-x-0'}`
            : `h-[22px] w-[22px] ${checked ? 'translate-x-[20px]' : 'translate-x-0'}`
        }`}
      />
    </button>
  );
}

export const LocalSetupStep4 = memo(function LocalSetupStep4({
  active,
  completed,
  platform,
  onPinCodeChange,
  onPinBeatActiveChange,
  onScratchDigit,
  onUnscratchToCount,
  onTriggerPinReveal,
  onTriggerPinStageFlip,
  onTriggerPinMismatchHollow,
  onTriggerBiometricMegaScratch,
  onResetPinScratch,
  notificationsEnabled,
  onNotificationsEnabledChange,
  backgroundEnabled,
  onBackgroundEnabledChange,
  onFinishOnboarding,
  onReplayOnboarding,
}: LocalSetupStep4Props) {
  const isIos = platform === 'ios';

  const [beat, setBeat] = useState<'pin' | 'permissions'>('pin');
  const [pinStage, setPinStage] = useState<1 | 2>(1);
  const [firstPin, setFirstPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [mismatchError, setMismatchError] = useState(false);
  const [activeBioPulse, setActiveBioPulse] = useState<'none' | 'fingerprint' | 'faceid'>('none');
  const [pinExiting, setPinExiting] = useState(false);

  const prevActiveRef = useRef(false);
  const strokeFinishTimerRef = useRef<number | null>(null);
  const stageHoldTimerRef = useRef<number | null>(null);
  const flipUnlockTimerRef = useRef<number | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const exitTimerRef = useRef<number | null>(null);
  const lockedRef = useRef(false);
  const pinStageRef = useRef<1 | 2>(1);
  const firstPinRef = useRef('');
  const confirmPinRef = useRef('');
  const mismatchSessionRef = useRef(0);

  const clearTimers = useCallback(() => {
    mismatchSessionRef.current += 1;
    if (strokeFinishTimerRef.current !== null) {
      window.clearTimeout(strokeFinishTimerRef.current);
      strokeFinishTimerRef.current = null;
    }
    if (stageHoldTimerRef.current !== null) {
      window.clearTimeout(stageHoldTimerRef.current);
      stageHoldTimerRef.current = null;
    }
    if (flipUnlockTimerRef.current !== null) {
      window.clearTimeout(flipUnlockTimerRef.current);
      flipUnlockTimerRef.current = null;
    }
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
  }, []);

  // Reset cleanly to Beat 4A Stage 1 whenever Step 4 opens
  useEffect(() => {
    if (active && !prevActiveRef.current) {
      clearTimers();
      lockedRef.current = false;
      pinStageRef.current = 1;
      firstPinRef.current = '';
      confirmPinRef.current = '';
      setBeat('pin');
      setPinStage(1);
      setFirstPin('');
      setConfirmPin('');
      setMismatchError(false);
      setActiveBioPulse('none');
      setPinExiting(false);
      onResetPinScratch();
    } else if (!active && prevActiveRef.current) {
      clearTimers();
      lockedRef.current = false;
    }
    prevActiveRef.current = active;
  }, [active, clearTimers, onResetPinScratch]);

  // Sync hero scratch-off 3D coin stage & silver foil canvas with Beat 4A lifecycle
  const isBeat4A = active && beat === 'pin';
  const isBeat4B = active && beat === 'permissions';

  useEffect(() => {
    onPinBeatActiveChange(isBeat4A);
  }, [isBeat4A, onPinBeatActiveChange]);

  useEffect(() => {
    return () => {
      clearTimers();
      onPinBeatActiveChange(false);
    };
  }, [clearTimers, onPinBeatActiveChange]);

  const finishCoinRevealAndTransition = useCallback(() => {
    // 1. Trigger golden specular sheen sweep, micro-hop (1.0 -> 1.08 -> 1.0) & warm brass chime
    onTriggerPinReveal();

    // 2. Hold 320ms to admire the gleaming uncovered gold coin, then smoothly transition into Beat 4B
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      setPinExiting(true);
      // Immediately start gliding coin back up to compact 44px header as Beat 4A exits
      onPinBeatActiveChange(false);

      exitTimerRef.current = window.setTimeout(() => {
        exitTimerRef.current = null;
        setBeat('permissions');
        setPinExiting(false);
        setActiveBioPulse('none');
        setMismatchError(false);
        lockedRef.current = false;
      }, 220);
    }, 320);
  }, [onPinBeatActiveChange, onTriggerPinReveal]);

  const handleDigitPress = useCallback(
    (digit: string) => {
      if (!active || beat !== 'pin' || lockedRef.current) return;
      leatherFoley.unlock();

      if (pinStageRef.current === 1) {
        // ===== STAGE 1: Create 4-digit PIN ("Задайте код-пароль") =====
        const cur = firstPinRef.current;
        if (cur.length >= 4) return;
        const strokeIndex = cur.length; // 0..3
        const next = cur + digit;
        firstPinRef.current = next;
        setFirstPin(next);
        onScratchDigit(strokeIndex);

        if (next.length === 4) {
          lockedRef.current = true;
          clearTimers();

          // Wait for the 4th double-stroke (~235ms) to finish uncovering 100% of the gold coin
          strokeFinishTimerRef.current = window.setTimeout(() => {
            strokeFinishTimerRef.current = null;
            onTriggerPinReveal();

            // Hold gleaming uncovered gold coin for 260ms, then 180-deg Y-flip (340ms) with mid-flip silver re-coat
            stageHoldTimerRef.current = window.setTimeout(() => {
              stageHoldTimerRef.current = null;
              pinStageRef.current = 2;
              confirmPinRef.current = '';
              setPinStage(2);
              setConfirmPin('');
              onTriggerPinStageFlip();

              // Unlock keypad smoothly right after the 340ms 180-deg Y-flip finishes
              flipUnlockTimerRef.current = window.setTimeout(() => {
                flipUnlockTimerRef.current = null;
                lockedRef.current = false;
              }, 345);
            }, 260);
          }, 235);
        }
        return;
      }

      // ===== STAGE 2: Confirm 4-digit PIN ("Повторите код-пароль") =====
      const curConfirm = confirmPinRef.current;
      if (curConfirm.length >= 4) return;
      const idx = curConfirm.length;
      const expectedDigit = firstPinRef.current[idx];

      if (digit === expectedDigit) {
        // Digit matches -> scratch off next 25% with falling metallic shavings
        const nextConfirm = curConfirm + digit;
        confirmPinRef.current = nextConfirm;
        setConfirmPin(nextConfirm);
        onScratchDigit(idx);

        if (nextConfirm.length === 4) {
          lockedRef.current = true;
          clearTimers();
          onPinCodeChange(nextConfirm);
          // Wait for 4th stroke (~235ms) to clear completely, then fire golden sheen + micro-hop -> Beat 4B
          strokeFinishTimerRef.current = window.setTimeout(() => {
            strokeFinishTimerRef.current = null;
            finishCoinRevealAndTransition();
          }, 235);
        }
      } else {
        // WRONG DIGIT -> Immediately lock keypad (~850ms) and trigger "Fall Into the Hollow" Reset!
        lockedRef.current = true;
        clearTimers();
        const sid = mismatchSessionRef.current;
        setMismatchError(true);

        onTriggerPinMismatchHollow(() => {
          if (mismatchSessionRef.current !== sid) return;
          firstPinRef.current = '';
          confirmPinRef.current = '';
          pinStageRef.current = 1;
          setFirstPin('');
          setConfirmPin('');
          setPinStage(1);
          setMismatchError(false);
          lockedRef.current = false;
        });
      }
    },
    [
      active,
      beat,
      clearTimers,
      finishCoinRevealAndTransition,
      onPinCodeChange,
      onScratchDigit,
      onTriggerPinMismatchHollow,
      onTriggerPinReveal,
      onTriggerPinStageFlip,
    ],
  );

  const handleBackspacePress = useCallback(() => {
    if (!active || beat !== 'pin' || lockedRef.current) return;
    if (pinStageRef.current === 1) {
      const cur = firstPinRef.current;
      if (cur.length === 0) return;
      leatherFoley.unlock();
      const next = cur.slice(0, -1);
      firstPinRef.current = next;
      setFirstPin(next);
      onUnscratchToCount(next.length);
    } else {
      const cur = confirmPinRef.current;
      if (cur.length === 0) return;
      leatherFoley.unlock();
      const next = cur.slice(0, -1);
      confirmPinRef.current = next;
      setConfirmPin(next);
      onUnscratchToCount(next.length);
    }
  }, [active, beat, onUnscratchToCount]);

  const handleBiometricPress = useCallback(
    (kind: 'fingerprint' | 'faceid') => {
      if (!active || beat !== 'pin' || lockedRef.current) return;
      lockedRef.current = true;
      clearTimers();
      leatherFoley.unlock();

      setMismatchError(false);
      setActiveBioPulse(kind);
      onPinCodeChange(`biometric:${kind}`);

      // Automatic rapid 4-stroke Biometric Mega-Scratch flurry (~420ms), advancing straight to Beat 4B without Stage 2
      onTriggerBiometricMegaScratch(() => {
        finishCoinRevealAndTransition();
      });
    },
    [
      active,
      beat,
      clearTimers,
      finishCoinRevealAndTransition,
      onPinCodeChange,
      onTriggerBiometricMegaScratch,
    ],
  );

  // Support physical keyboard typing during Beat 4A for effortless desktop testing
  useEffect(() => {
    if (!active || beat !== 'pin') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (lockedRef.current) return;
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        handleDigitPress(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleBackspacePress();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, beat, handleBackspacePress, handleDigitPress]);

  const activePinLength = pinStage === 1 ? firstPin.length : confirmPin.length;

  return (
    <>
      {/* STEP 4: Zero-Box Native 2-Beat Flow on Pure #FAFAFC White */}
      <div
        aria-hidden={!active}
        data-testid="local-setup-stage"
        data-setup-beat={beat}
        data-pin-stage={pinStage}
        data-pin-count={activePinLength}
        data-pin-mismatch={mismatchError ? '1' : '0'}
        className={`absolute inset-0 z-[38] transition-opacity duration-[260ms] ease-out ${
          active ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* ===== BEAT 4A: 2-Stage Scratch-Off 1 Tiyin Coin + Fall Into the Hollow Reset + Biometrics ===== */}
        <div
          aria-hidden={!isBeat4A}
          data-testid="setup-beat-pin"
          className={`absolute inset-0 flex flex-col justify-between transition-all duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isBeat4A && !pinExiting
              ? 'opacity-100 translate-y-0 pointer-events-auto'
              : isBeat4A && pinExiting
                ? 'opacity-0 translate-y-5 pointer-events-none'
                : 'opacity-0 -translate-y-2 pointer-events-none'
          }`}
        >
          {/* Centered Crossfading Title + 2 Minimal Stage Dashes + Quiet Red Mismatch Micro-Caption */}
          <div
            className={`flex flex-col items-center px-6 text-center ${
              isIos ? 'pt-[82px]' : 'pt-[68px]'
            }`}
          >
            <div className="relative h-[26px] w-full flex items-center justify-center">
              <h1
                data-testid="setup-pin-title"
                aria-hidden={pinStage !== 1}
                className={`absolute inset-x-0 text-[20px] leading-[26px] font-semibold tracking-[-0.02em] text-[#111114] transition-all duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  pinStage === 1
                    ? 'opacity-100 translate-y-0'
                    : 'opacity-0 -translate-y-1.5 pointer-events-none'
                }`}
              >
                Задайте код-пароль
              </h1>
              <h1
                data-testid="setup-pin-confirm-title"
                aria-hidden={pinStage !== 2}
                className={`absolute inset-x-0 text-[20px] leading-[26px] font-semibold tracking-[-0.02em] text-[#111114] transition-all duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  pinStage === 2
                    ? 'opacity-100 translate-y-0'
                    : 'opacity-0 translate-y-1.5 pointer-events-none'
                }`}
              >
                Повторите код-пароль
              </h1>
            </div>

            {/* 2 Subtle Stage Indicator Dashes (Stage 1 ✓ Gold -> Stage 2 Active) */}
            <div
              data-testid="setup-pin-stage-indicator"
              aria-label={`Шаг ${pinStage} из 2`}
              className="mt-2 flex items-center justify-center gap-1.5"
            >
              <span
                className={`h-[2.5px] w-6 rounded-full transition-colors duration-[260ms] ${
                  pinStage === 2 ? 'bg-[#D4AF37]' : 'bg-[#111114]'
                }`}
              />
              <span
                className={`h-[2.5px] w-6 rounded-full transition-colors duration-[260ms] ${
                  pinStage === 2 ? 'bg-[#111114]' : 'bg-[#E4E4E7]'
                }`}
              />
            </div>

            {/* Quiet Non-Blocking Red Micro-Caption on Stage 2 Wrong Digit (Reserved Height -> Zero Layout Shift) */}
            <div className="mt-1.5 h-[16px] flex items-center justify-center">
              <p
                data-testid="setup-pin-mismatch-caption"
                aria-live="polite"
                className={`text-[12px] leading-[16px] font-medium tracking-[-0.01em] text-[#DC2626] transition-all duration-[200ms] ease-out ${
                  mismatchError
                    ? 'opacity-100 translate-y-0'
                    : 'opacity-0 -translate-y-1 pointer-events-none'
                }`}
              >
                Коды не совпали
              </p>
            </div>
          </div>

          {/* Spacious, Completely Borderless Native 3x4 Numeric Keypad + Fingerprint (Bottom-Left) & Face ID Pill Below 0 */}
          <div className={`px-7 ${isIos ? 'pb-[clamp(24px,3.6dvh,38px)]' : 'pb-[clamp(20px,3.2dvh,34px)]'}`}>
            <div className="mx-auto grid max-w-[288px] grid-cols-3 gap-x-5 gap-y-[clamp(4px,1.0dvh,10px)]">
              {KEYPAD_ROWS.flat().map((digit) => (
                <button
                  key={digit}
                  type="button"
                  data-testid={`setup-pin-key-${digit}`}
                  tabIndex={isBeat4A ? 0 : -1}
                  onClick={() => handleDigitPress(digit)}
                  className="mx-auto flex h-[clamp(52px,7.2dvh,64px)] w-[clamp(52px,7.2dvh,64px)] items-center justify-center rounded-full bg-transparent text-[26px] leading-none font-normal tabular-nums text-[#111114] transition-all duration-150 hover:bg-[#F4F4F5]/75 active:scale-[0.94] active:bg-[#F4F4F5] cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#111114]/20"
                >
                  {digit}
                </button>
              ))}

              {/* Row 4 Left: Fingerprint (Отпечаток) — Triggers 420ms Biometric Mega-Scratch Directly to Beat 4B */}
              <button
                type="button"
                data-testid="setup-fingerprint-btn"
                tabIndex={isBeat4A ? 0 : -1}
                onClick={() => handleBiometricPress('fingerprint')}
                aria-label="Подтвердить отпечатком пальца"
                className={`mx-auto flex h-[clamp(52px,7.2dvh,64px)] w-[clamp(52px,7.2dvh,64px)] items-center justify-center rounded-full bg-transparent transition-all duration-150 hover:bg-[#F4F4F5]/75 active:scale-[0.94] active:bg-[#F4F4F5] cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#D4AF37]/40 ${
                  activeBioPulse === 'fingerprint'
                    ? 'bio-gold-shimmer text-[#D4AF37]'
                    : 'text-[#111114]'
                }`}
              >
                <svg width="27" height="27" viewBox="0 0 28 28" fill="none" aria-hidden="true">
                  <path
                    d="M8.2 7.2C9.85 5.8 11.85 5 14 5C16.15 5 18.15 5.8 19.8 7.2"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                  />
                  <path
                    d="M6.2 12.6C6.45 9.85 9.75 8.1 14 8.1C18.25 8.1 21.55 9.85 21.8 12.6C21.95 14.3 21.6 16.6 20.6 18.8"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                  />
                  <path
                    d="M9.4 13.4C9.55 11.7 11.45 10.9 14 10.9C16.55 10.9 18.5 11.95 18.55 14.2C18.6 16.5 17.85 19.2 16.4 21.5"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                  />
                  <path
                    d="M12.3 14.2C12.35 13.65 13.05 13.4 14 13.4C15.05 13.4 15.6 14 15.55 15.1C15.45 17.4 14.55 20.1 12.8 22.3"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                  />
                  <path
                    d="M7.1 17.3C7.75 19.2 8.75 20.7 10.1 22"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                  />
                  <path
                    d="M9.6 16.4C10.1 18.1 10.85 19.5 11.75 20.6"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                  />
                </svg>
              </button>

              {/* Row 4 Center: 0 */}
              <button
                type="button"
                data-testid="setup-pin-key-0"
                tabIndex={isBeat4A ? 0 : -1}
                onClick={() => handleDigitPress('0')}
                className="mx-auto flex h-[clamp(52px,7.2dvh,64px)] w-[clamp(52px,7.2dvh,64px)] items-center justify-center rounded-full bg-transparent text-[26px] leading-none font-normal tabular-nums text-[#111114] transition-all duration-150 hover:bg-[#F4F4F5]/75 active:scale-[0.94] active:bg-[#F4F4F5] cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#111114]/20"
              >
                0
              </button>

              {/* Row 4 Right: Backspace (Smoothly Re-Coats Most Recent Scratched Band) */}
              <button
                type="button"
                data-testid="setup-pin-backspace"
                tabIndex={isBeat4A ? 0 : -1}
                onClick={handleBackspacePress}
                aria-label="Удалить цифру"
                className={`mx-auto flex h-[clamp(52px,7.2dvh,64px)] w-[clamp(52px,7.2dvh,64px)] items-center justify-center rounded-full bg-transparent transition-all duration-150 hover:bg-[#F4F4F5]/75 active:scale-[0.94] active:bg-[#F4F4F5] cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#111114]/20 ${
                  activePinLength > 0 ? 'text-[#111114]' : 'text-[#A1A1AA]'
                }`}
              >
                <svg width="24" height="18" viewBox="0 0 24 18" fill="none" aria-hidden="true">
                  <path
                    d="M8.1 2H20.6C21.65 2 22.5 2.85 22.5 3.9V14.1C22.5 15.15 21.65 16 20.6 16H8.1C7.48 16 6.9 15.7 6.54 15.2L1.92 9.75C1.56 9.32 1.56 8.68 1.92 8.25L6.54 2.8C6.9 2.3 7.48 2 8.1 2Z"
                    stroke="currentColor"
                    strokeWidth="1.65"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M11.6 6.2L17.2 11.8M17.2 6.2L11.6 11.8"
                    stroke="currentColor"
                    strokeWidth="1.65"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>

            {/* Sleek Minimal Inline Monochrome Face ID Pill Directly Below the 0 Row (1-Tap Testable on Both iOS & Android) */}
            <div className="mt-2.5 flex justify-center">
              <button
                type="button"
                data-testid="setup-faceid-btn"
                tabIndex={isBeat4A ? 0 : -1}
                onClick={() => handleBiometricPress('faceid')}
                aria-label="Подтвердить с помощью Face ID"
                className={`inline-flex h-[34px] items-center gap-2 rounded-full bg-[#F4F4F5]/90 px-4 text-[12.5px] font-medium tracking-[-0.01em] transition-all duration-150 hover:bg-[#ECECEF] active:scale-[0.96] cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#D4AF37]/40 ${
                  activeBioPulse === 'faceid'
                    ? 'bio-gold-shimmer text-[#D4AF37] bg-[#FDF8E8]'
                    : 'text-[#111114]'
                }`}
              >
                <svg width="16" height="16" viewBox="0 0 28 28" fill="none" aria-hidden="true">
                  <path
                    d="M4.5 9.5V6.8C4.5 5.53 5.53 4.5 6.8 4.5H9.5M18.5 4.5H21.2C22.47 4.5 23.5 5.53 23.5 6.8V9.5M23.5 18.5V21.2C23.5 22.47 22.47 23.5 21.2 23.5H18.5M9.5 23.5H6.8C5.53 23.5 4.5 22.47 4.5 21.2V18.5"
                    stroke="currentColor"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                  />
                  <path
                    d="M10.2 10.6V12.5M17.8 10.6V12.5M14 10.6V14.6C14 15.1 13.65 15.4 13.1 15.4H12.7"
                    stroke="currentColor"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M10.4 18.2C11.35 19.25 12.6 19.75 14 19.75C15.4 19.75 16.65 19.25 17.6 18.2"
                    stroke="currentColor"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                  />
                </svg>
                <span>Face ID</span>
              </button>
            </div>
          </div>
        </div>

        {/* ===== BEAT 4B: Minimal Borderless Permissions (Zero Boxes, Hairline Dividers Only) ===== */}
        <div
          aria-hidden={!isBeat4B}
          data-testid="setup-beat-permissions"
          className={`absolute inset-0 flex flex-col justify-between transition-all duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isBeat4B
              ? 'opacity-100 translate-y-0 pointer-events-auto'
              : 'opacity-0 translate-y-4 pointer-events-none'
          }`}
        >
          <div>
            {/* Crisp Left-Aligned Editorial Header */}
            <div className={`px-6 ${isIos ? 'pt-[126px]' : 'pt-[114px]'}`}>
              <h1
                data-testid="setup-permissions-title"
                className="text-[22px] leading-[28px] font-semibold tracking-[-0.02em] text-[#111114]"
              >
                Доступы
              </h1>
              <p className="mt-1 text-[13px] leading-[18px] font-normal text-[#71717A]">
                Чтобы автоматически видеть переводы
              </p>
            </div>

            {/* ONLY 2 Spacious, Completely Borderless Rows Separated by a Single 1px #EFEFF2 Hairline */}
            <div className="mt-8 px-6">
              {/* Row 1: Уведомления банков */}
              <div className="flex items-center justify-between gap-4 py-4">
                <div className="min-w-0">
                  <p className="text-[15px] leading-[20px] font-medium tracking-[-0.01em] text-[#111114]">
                    Уведомления банков
                  </p>
                  <p className="mt-0.5 text-[12.5px] leading-[17px] text-[#71717A]">
                    Чтение SMS и пушей Uzum, Payme, Click
                  </p>
                </div>
                <NativeToggle
                  checked={notificationsEnabled}
                  isIos={isIos}
                  label="Уведомления банков"
                  onChange={(next) => {
                    leatherFoley.unlock();
                    onNotificationsEnabledChange(next);
                    if (isNativeAndroidBridge()) {
                      void setCaptureAllAppsApi(next).catch(() => {});
                      if (next) {
                        void openNotificationAccessApi().catch(() => {});
                      }
                    }
                  }}
                  testId="toggle-notifications"
                />
              </div>

              <div className="h-px w-full bg-[#EFEFF2]" />

              {/* Row 2: Работа в фоне */}
              <div className="flex items-center justify-between gap-4 py-4">
                <div className="min-w-0">
                  <p className="text-[15px] leading-[20px] font-medium tracking-[-0.01em] text-[#111114]">
                    Работа в фоне
                  </p>
                  <p className="mt-0.5 text-[12.5px] leading-[17px] text-[#71717A]">
                    Чтобы система не останавливала синхронизацию
                  </p>
                </div>
                <NativeToggle
                  checked={backgroundEnabled}
                  isIos={isIos}
                  label="Работа в фоне"
                  onChange={(next) => {
                    leatherFoley.unlock();
                    onBackgroundEnabledChange(next);
                    if (isNativeAndroidBridge() && next) {
                      void openBatterySettingsApi().catch(() => {});
                    }
                  }}
                  testId="toggle-background"
                />
              </div>
            </div>
          </div>

          {/* Single Sleek Solid Black Bottom CTA Pill */}
          <div className="px-6 pb-8">
            <button
              type="button"
              data-testid="setup-start-work-btn"
              tabIndex={isBeat4B ? 0 : -1}
              onClick={onFinishOnboarding}
              className="h-[50px] w-full rounded-full bg-[#111114] text-[15px] font-medium tracking-[-0.01em] text-white transition-all hover:bg-zinc-800 active:scale-[0.98] whitespace-nowrap cursor-pointer"
            >
              Начать работу
            </button>
          </div>
        </div>
      </div>

      {/* Minimal Step 5 Placeholder Completion State ("Tiyin готов" + "Повторить") */}
      <div
        aria-hidden={!completed}
        data-testid="onboarding-complete-stage"
        className={`absolute inset-0 z-[38] flex flex-col items-center justify-center px-7 text-center transition-all duration-[300ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
          completed
            ? 'opacity-100 translate-y-0 pointer-events-auto'
            : 'opacity-0 translate-y-3 pointer-events-none'
        }`}
      >
        <h1
          data-testid="onboarding-complete-title"
          className="text-[22px] leading-[28px] font-semibold tracking-[-0.02em] text-[#111114]"
        >
          Tiyin готов
        </h1>

        <button
          type="button"
          data-testid="replay-onboarding-btn"
          tabIndex={completed ? 0 : -1}
          onClick={onReplayOnboarding}
          className="mt-6 h-[44px] rounded-full bg-[#111114] px-7 text-[14px] font-medium tracking-[-0.01em] text-white transition-all hover:bg-zinc-800 active:scale-[0.97] whitespace-nowrap cursor-pointer"
        >
          Повторить
        </button>
      </div>
    </>
  );
});
