import type { ReactNode } from 'react';
import type { DevicePlatform } from './DockedCardScene3D';
import { isNativeAndroidBridge } from '../api/argonClient';

const IOS_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif';
const ANDROID_FONT_STACK = '"Roboto", "Inter", sans-serif';

export interface DeviceShellProps {
  platform: DevicePlatform;
  statusBarTone?: 'dark' | 'light';
  backgroundClassName?: string;
  dataAttributes?: Record<string, string | number | undefined>;
  children: ReactNode;
}

export function detectDevicePlatform(): DevicePlatform {
  return typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent)
    ? 'android'
    : 'ios';
}

/**
 * Shared edge-to-edge APK container on mobile/Android WebView and centered phone frame on desktop.
 * Keeps `TiyinMainApp` decoupled from the 3D WebGL onboarding bundle.
 */
export function DeviceShell({
  platform,
  statusBarTone = 'dark',
  backgroundClassName = 'bg-[#FAFAFC]',
  dataAttributes,
  children,
}: DeviceShellProps) {
  const isIos = platform === 'ios';
  const isNativeAndroid = isNativeAndroidBridge();
  const statusBarTextClass = statusBarTone === 'light' ? 'text-white' : 'text-[#111114]';

  return (
    <div className="h-dvh w-screen overflow-hidden bg-[#F2F2F4] flex items-center justify-center sm:px-4 select-none">
      <section
        aria-label="Tiyin Кошелёк"
        data-testid="device-frame"
        data-platform={platform}
        {...dataAttributes}
        style={{ fontFamily: isIos ? IOS_FONT_STACK : ANDROID_FONT_STACK }}
        className={`relative shrink-0 transition-[width,height,border-radius,padding] duration-300 ease-out ${
          isNativeAndroid
            ? 'h-dvh w-screen rounded-none p-0 bg-[#FAFAFC]'
            : isIos
              ? 'h-dvh w-screen rounded-none p-0 sm:h-[min(874px,94dvh)] sm:w-[min(402px,calc(94dvh*402/874))] sm:rounded-[56px] sm:bg-[#141416] sm:p-[7px] sm:shadow-2xl sm:ring-1 sm:ring-white/10'
              : 'h-dvh w-screen rounded-none p-0 sm:h-[min(915px,94dvh)] sm:w-[min(412px,calc(94dvh*412/915))] sm:rounded-[38px] sm:bg-[#16171A] sm:p-[6px] sm:shadow-2xl sm:ring-1 sm:ring-white/10'
        }`}
      >
        <div
          className={`w-full h-full relative overflow-hidden transition-[border-radius,background-color] duration-300 ease-out ${backgroundClassName} ${
            isNativeAndroid
              ? 'rounded-none'
              : isIos
                ? 'rounded-none sm:rounded-[49px]'
                : 'rounded-none sm:rounded-[32px]'
          }`}
        >
          {!isNativeAndroid &&
            (isIos ? (
              <div
                aria-hidden="true"
                className={`hidden sm:flex absolute inset-x-0 top-0 z-[60] pointer-events-none h-[54px] px-7 items-center justify-between transition-colors duration-300 ${statusBarTextClass}`}
              >
                <span className="text-[15px] font-semibold tracking-[-0.02em] tabular-nums leading-none">
                  9:41
                </span>

                <div className="absolute left-1/2 top-[11px] -translate-x-1/2 w-[118px] h-[34px] rounded-full bg-[#09090B] flex items-center justify-end pr-[11px]">
                  <div className="h-[11px] w-[11px] rounded-full bg-[#161B29] ring-1 ring-white/10" />
                </div>

                <div className="flex items-center gap-[5px]">
                  <svg width="17" height="12" viewBox="0 0 17 12" fill="currentColor">
                    <rect x="0.5" y="7.5" width="3" height="4" rx="1" />
                    <rect x="4.8" y="5.5" width="3" height="6" rx="1" />
                    <rect x="9.1" y="3.2" width="3" height="8.3" rx="1" />
                    <rect x="13.4" y="0.8" width="3" height="10.7" rx="1" />
                  </svg>
                  <svg width="16" height="12" viewBox="0 0 16 12" fill="none">
                    <path
                      d="M1.4 4.4C4.95 1.2 11.05 1.2 14.6 4.4"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      strokeLinecap="round"
                    />
                    <path
                      d="M4.0 7.1C6.2 5.15 9.8 5.15 12.0 7.1"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      strokeLinecap="round"
                    />
                    <circle cx="8" cy="10.2" r="1.3" fill="currentColor" />
                  </svg>
                  <svg width="26" height="13" viewBox="0 0 26 13" fill="none">
                    <rect
                      x="0.75"
                      y="1.25"
                      width="21.5"
                      height="10.5"
                      rx="3"
                      stroke="currentColor"
                      strokeWidth="1.2"
                      strokeOpacity="0.45"
                    />
                    <rect x="2.6" y="3.1" width="17.8" height="6.8" rx="1.6" fill="currentColor" />
                    <path
                      d="M23.5 4.6V8.4C24.3 8.1 24.8 7.35 24.8 6.5C24.8 5.65 24.3 4.9 23.5 4.6Z"
                      fill="currentColor"
                      fillOpacity="0.45"
                    />
                  </svg>
                </div>
              </div>
            ) : (
              <div
                aria-hidden="true"
                className={`hidden sm:flex absolute inset-x-0 top-0 z-[60] pointer-events-none h-[42px] px-6 items-center justify-between transition-colors duration-300 ${statusBarTextClass}`}
              >
                <span className="text-[13.5px] font-medium tracking-[-0.01em] tabular-nums leading-none">
                  12:30
                </span>

                <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[13px] h-[13px] rounded-full bg-[#09090B] ring-1 ring-white/15" />

                <div className="flex items-center gap-[6px]">
                  <span className="text-[10.5px] font-bold tracking-tight leading-none">5G</span>
                  <svg width="13" height="12" viewBox="0 0 13 12" fill="currentColor">
                    <path d="M12.2 1.2L1.2 11.4H12.2V1.2Z" />
                  </svg>
                  <svg width="15" height="12" viewBox="0 0 16 12" fill="none">
                    <path
                      d="M1.4 4.4C4.95 1.2 11.05 1.2 14.6 4.4"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      strokeLinecap="round"
                    />
                    <path
                      d="M4.0 7.1C6.2 5.15 9.8 5.15 12.0 7.1"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      strokeLinecap="round"
                    />
                    <circle cx="8" cy="10.2" r="1.3" fill="currentColor" />
                  </svg>
                  <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
                    <rect x="3" y="0.6" width="4" height="1.6" rx="0.6" />
                    <rect x="1.2" y="2.2" width="7.6" height="11.2" rx="1.6" />
                  </svg>
                </div>
              </div>
            ))}

          {children}
        </div>
      </section>
    </div>
  );
}
