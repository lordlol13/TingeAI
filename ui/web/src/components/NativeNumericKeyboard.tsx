import { memo } from 'react';
import { DevicePlatform } from './DockedCardScene3D';

export type KeyboardFieldHint = 'number' | 'expiry' | 'cvv';

const FIELD_HINT_LABEL: Record<KeyboardFieldHint, string> = {
  number: 'Номер карты',
  expiry: 'Срок действия',
  cvv: 'CVV',
};

const IOS_KEYS: readonly { digit: string; letters: string }[] = [
  { digit: '1', letters: '' },
  { digit: '2', letters: 'ABC' },
  { digit: '3', letters: 'DEF' },
  { digit: '4', letters: 'GHI' },
  { digit: '5', letters: 'JKL' },
  { digit: '6', letters: 'MNO' },
  { digit: '7', letters: 'PQRS' },
  { digit: '8', letters: 'TUV' },
  { digit: '9', letters: 'WXYZ' },
];

const ANDROID_TOP_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

export interface NativeNumericKeyboardProps {
  platform: DevicePlatform;
  open: boolean;
  instantHide?: boolean;
  fieldHint: KeyboardFieldHint;
  onDigit: (digit: string) => void;
  onBackspace: () => void;
  onDone: () => void;
  onAndroidAction: () => void;
}

export const NativeNumericKeyboard = memo(function NativeNumericKeyboard({
  platform,
  open,
  instantHide = false,
  fieldHint,
  onDigit,
  onBackspace,
  onDone,
  onAndroidAction,
}: NativeNumericKeyboardProps) {
  const hintLabel = FIELD_HINT_LABEL[fieldHint];
  const preventBlur = (e: React.MouseEvent) => e.preventDefault();

  if (platform === 'ios') {
    return (
      <div
        data-testid="native-keyboard"
        data-platform="ios"
        data-open={open ? '1' : '0'}
        aria-hidden={!open}
        className={`absolute inset-x-0 bottom-0 z-40 h-[34%] flex flex-col ${
          !open && instantHide
            ? 'transition-none translate-y-full invisible opacity-0 pointer-events-none'
            : `transition-transform duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                open ? 'translate-y-0 pointer-events-auto' : 'translate-y-full pointer-events-none'
              }`
        }`}
      >
        {/* Crisp Solid iOS Input Accessory Toolbar (Zero backdrop-filter over WebGL!) */}
        <div className="h-[40px] shrink-0 bg-[#F2F2F7] border-t border-black/10 px-4 flex items-center justify-between">
          <span className="text-[13px] font-medium text-[#6E6E73]">{hintLabel}</span>
          <button
            type="button"
            onMouseDown={preventBlur}
            onClick={onDone}
            className="text-[15px] font-semibold text-[#007AFF] active:opacity-55 cursor-pointer px-1 py-0.5"
          >
            Готово
          </button>
        </div>

        {/* Classic iOS Numeric Key Grid */}
        <div className="flex-1 bg-[#CFD3D9] px-[6px] pt-[7px] pb-[26px] grid grid-cols-3 grid-rows-4 gap-[6px]">
          {IOS_KEYS.map((k) => (
            <button
              key={k.digit}
              type="button"
              onMouseDown={preventBlur}
              onClick={() => onDigit(k.digit)}
              aria-label={`Цифра ${k.digit}`}
              className="rounded-[6px] bg-white shadow-[0_1px_0_rgba(0,0,0,0.30)] active:bg-[#DFE2E7] flex flex-col items-center justify-center cursor-pointer transition-colors"
            >
              <span className="text-[22px] font-normal leading-none text-[#000000]">
                {k.digit}
              </span>
              <span className="mt-[2px] h-[9px] text-[8.5px] font-bold tracking-[0.12em] text-[#000000]/80 leading-none">
                {k.letters}
              </span>
            </button>
          ))}

          {/* Bottom-left empty spacer matching native iOS Number Pad */}
          <div aria-hidden="true" />

          {/* Bottom-center 0 key */}
          <button
            type="button"
            onMouseDown={preventBlur}
            onClick={() => onDigit('0')}
            aria-label="Цифра 0"
            className="rounded-[6px] bg-white shadow-[0_1px_0_rgba(0,0,0,0.30)] active:bg-[#DFE2E7] flex items-center justify-center cursor-pointer transition-colors"
          >
            <span className="text-[22px] font-normal leading-none text-[#000000]">0</span>
          </button>

          {/* Bottom-right iOS Backspace Key */}
          <button
            type="button"
            onMouseDown={preventBlur}
            onClick={onBackspace}
            aria-label="Удалить"
            className="rounded-[6px] active:bg-black/10 flex items-center justify-center text-[#111114] cursor-pointer transition-colors"
          >
            <svg width="24" height="18" viewBox="0 0 24 18" fill="none">
              <path
                d="M8.4 2.2H20.4C21.5 2.2 22.4 3.1 22.4 4.2V13.8C22.4 14.9 21.5 15.8 20.4 15.8H8.4C7.8 15.8 7.2 15.5 6.8 15.0L2.2 9.6C1.9 9.25 1.9 8.75 2.2 8.4L6.8 3.0C7.2 2.5 7.8 2.2 8.4 2.2Z"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
              <path
                d="M12.2 6.4L17.4 11.6M17.4 6.4L12.2 11.6"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </div>
    );
  }

  // Android — Gboard Material You Numeric Pad
  return (
    <div
      data-testid="native-keyboard"
      data-platform="android"
      data-open={open ? '1' : '0'}
      aria-hidden={!open}
      className={`absolute inset-x-0 bottom-0 z-40 h-[33%] flex flex-col ${
        !open && instantHide
          ? 'transition-none translate-y-full invisible opacity-0 pointer-events-none'
          : `transition-transform duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
              open ? 'translate-y-0 pointer-events-auto' : 'translate-y-full pointer-events-none'
            }`
      }`}
    >
      {/* Subtle Material You Toolbar */}
      <div className="h-[38px] shrink-0 bg-[#F3F5F9] border-t border-black/6 px-4 flex items-center justify-between">
        <span className="text-[12.5px] font-medium text-[#5F6368]">{hintLabel}</span>
        <button
          type="button"
          onMouseDown={preventBlur}
          onClick={onDone}
          aria-label="Скрыть клавиатуру"
          className="h-7 w-7 rounded-full hover:bg-black/6 active:bg-black/12 flex items-center justify-center text-[#444746] cursor-pointer transition-colors"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path
              d="M3.5 6L8 10.5L12.5 6"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>

      {/* Material You Pill-Shaped Numeric Grid */}
      <div className="flex-1 bg-[#E9EEF6] px-[10px] pt-[8px] pb-[20px] grid grid-cols-3 grid-rows-4 gap-[7px]">
        {ANDROID_TOP_KEYS.map((digit) => (
          <button
            key={digit}
            type="button"
            onMouseDown={preventBlur}
            onClick={() => onDigit(digit)}
            aria-label={`Цифра ${digit}`}
            className="rounded-full bg-white shadow-[0_1px_1.5px_rgba(15,23,42,0.08)] active:bg-[#D3E3FD] flex items-center justify-center cursor-pointer transition-colors"
          >
            <span className="text-[22px] font-normal leading-none text-[#1F1F1F]">{digit}</span>
          </button>
        ))}

        {/* Bottom-left Soft Tonal-Blue Backspace */}
        <button
          type="button"
          onMouseDown={preventBlur}
          onClick={onBackspace}
          aria-label="Удалить"
          className="rounded-full bg-[#D3E3FD] active:bg-[#B8D2FA] flex items-center justify-center text-[#041E49] cursor-pointer transition-colors"
        >
          <svg width="22" height="17" viewBox="0 0 24 18" fill="none">
            <path
              d="M8.4 2.2H20.4C21.5 2.2 22.4 3.1 22.4 4.2V13.8C22.4 14.9 21.5 15.8 20.4 15.8H8.4C7.8 15.8 7.2 15.5 6.8 15.0L2.2 9.6C1.9 9.25 1.9 8.75 2.2 8.4L6.8 3.0C7.2 2.5 7.8 2.2 8.4 2.2Z"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinejoin="round"
            />
            <path
              d="M12.2 6.4L17.4 11.6M17.4 6.4L12.2 11.6"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          </svg>
        </button>

        {/* Bottom-center 0 Pill Key */}
        <button
          type="button"
          onMouseDown={preventBlur}
          onClick={() => onDigit('0')}
          aria-label="Цифра 0"
          className="rounded-full bg-white shadow-[0_1px_1.5px_rgba(15,23,42,0.08)] active:bg-[#D3E3FD] flex items-center justify-center cursor-pointer transition-colors"
        >
          <span className="text-[22px] font-normal leading-none text-[#1F1F1F]">0</span>
        </button>

        {/* Bottom-right Soft Tonal-Blue Done/Next Action Key */}
        <button
          type="button"
          onMouseDown={preventBlur}
          onClick={onAndroidAction}
          aria-label="Готово"
          className="rounded-full bg-[#D3E3FD] active:bg-[#B8D2FA] flex items-center justify-center text-[#041E49] cursor-pointer transition-colors"
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path
              d="M4.2 10.5L8.2 14.5L16.2 6.2"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
    </div>
  );
});
