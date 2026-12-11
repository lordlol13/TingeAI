import { memo } from 'react';
import type { PaymentNetworkId } from '../../utils/blankCardTextures';

/**
 * Authentic inline vector SVG brand marks, payment network emblems, and
 * editorial focus icons (ZERO single-letter gray circles).
 */

export const PaymentNetworkSvg = memo(function PaymentNetworkSvg({
  network,
  dark = false,
  className = '',
}: {
  network: PaymentNetworkId;
  dark?: boolean;
  className?: string;
}) {
  if (network === 'visa') {
    return (
      <svg
        viewBox="0 0 795 261"
        aria-hidden="true"
        className={`h-[10px] w-auto ${className}`}
        fill={dark ? '#111114' : '#FFFFFF'}
      >
        <path
          fillRule="evenodd"
          d="M294.7 13.7L191.2 260.4L123.5 260.4L72.6 63.3C69.5 51.2 66.8 46.8 57.4 41.7C42.1 33.4 16.9 25.6 0 21.9L1.6 13.7L110.2 13.7C124.0 13.7 136.5 22.9 139.6 38.9L166.4 181.6L232.9 13.7L294.7 13.7Z"
        />
        <path d="M351.2 260.4L289.9 260.4L328.3 13.7L389.6 13.7L351.2 260.4Z" />
        <path d="M584.0 21.1C571.8 16.3 552.7 11.1 528.8 11.1C468.0 11.1 425.2 43.4 424.9 89.6C424.5 123.7 455.4 142.8 478.7 154.2C502.6 165.8 510.6 173.3 510.5 183.7C510.3 199.6 491.3 206.9 473.6 206.9C448.9 206.9 435.8 203.3 415.6 194.4L407.6 190.6L399.0 243.9C413.4 250.5 440.1 256.3 467.8 256.6C532.5 256.6 574.6 224.7 575.1 175.3C575.3 148.2 558.9 127.6 523.4 110.6C501.9 99.6 488.7 92.3 488.8 81.1C488.8 71.2 499.9 60.6 523.9 60.6C543.9 60.3 558.4 64.9 569.7 69.7L575.2 72.4L584.0 21.1Z" />
        <path
          fillRule="evenodd"
          d="M744.2 13.7L696.9 13.7C682.2 13.7 671.3 17.9 664.9 33.3L574.0 260.4L638.5 260.4C638.5 260.4 649.1 231.1 651.5 224.6C658.5 224.6 721.2 224.7 730.2 224.7C732.0 233.0 737.6 260.4 737.6 260.4L794.6 260.4L744.2 13.7ZM669.0 175.8C674.1 162.1 693.6 109.1 693.6 109.1C693.2 109.7 698.6 95.3 701.8 86.3L705.9 107.0C705.9 107.0 717.7 164.0 720.2 175.8L669.0 175.8Z"
        />
      </svg>
    );
  }

  if (network === 'mastercard') {
    return (
      <svg viewBox="0 0 36 22" aria-hidden="true" className={`h-[13px] w-auto ${className}`}>
        <circle cx="13" cy="11" r="9.5" fill="#EB001B" />
        <circle cx="23" cy="11" r="9.5" fill="#F79E1B" />
        <path
          d="M18 3.45A9.48 9.48 0 0 0 14.5 11c0 3.06 1.44 5.79 3.5 7.55A9.48 9.48 0 0 0 21.5 11c0-3.06-1.44-5.79-3.5-7.55Z"
          fill="#FF5F00"
        />
      </svg>
    );
  }

  if (network === 'uzcard') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" className={`h-[13px] w-[13px] ${className}`}>
        <path
          d="M3 2h5.2v10.4a3.8 3.8 0 0 0 7.6 0V11h5.2v1.4a9 9 0 0 1-18 0V2Z"
          fill={dark ? '#193B78' : '#FFFFFF'}
        />
        <path d="M15.8 2H21v4.4a4.4 4.4 0 0 1-5.2-4.4Z" fill="#EE7C11" />
      </svg>
    );
  }

  // HUMO feathered emblem
  return (
    <svg viewBox="0 0 28 20" aria-hidden="true" className={`h-[12px] w-auto ${className}`}>
      <path
        d="M11 2C6.8 4.4 5.2 10.6 7.4 16.4c.5 1.3 1.4 2.3 2.4 2.9-.9-2.2-1.2-4.7-1-7h7v5.2c0 1.4.8 2 2 2s2-.7 2-2V4.5C19.8 2.4 18.4 1.6 16.4 1.6c-.8 0-1.3.4-1 1 .4.7.4 1.4.4 2.4V9H9.2c0-2.6.5-5 1.8-7Z"
        fill="#E5C158"
      />
      <path
        d="M5.6 5.2C3 8.2 2.7 13.4 5 17.4c1 1.7 2.5 2.6 4.2 3-1.8-1.6-3-3.5-3.8-5.7-1.2-3.4-1-6.9.2-9.5Z"
        fill="#D4AF37"
      />
    </svg>
  );
});

export type MerchantBrandId =
  | 'korzinka'
  | 'yandex_go'
  | 'uztelecom'
  | 'evos'
  | 'salary_tiyin'
  | 'daycare'
  | 'travel_istanbul'
  | 'spend_pulse'
  | 'contact';

export const MerchantBrandIcon = memo(function MerchantBrandIcon({
  brand,
  initials,
  size = 36,
}: {
  brand: MerchantBrandId;
  initials?: string;
  size?: number;
}) {
  const dimStyle = { width: size, height: size };

  if (brand === 'korzinka') {
    return (
      <span
        style={dimStyle}
        aria-hidden="true"
        className="flex shrink-0 items-center justify-center rounded-full bg-[#E31E24] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]"
      >
        <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none">
          <path
            d="M7.6 9.5L10.2 5.4M16.4 9.5L13.8 5.4"
            stroke="#FFFFFF"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
          <path
            d="M4.6 9.6H19.4L17.9 17.3C17.65 18.45 16.65 19.2 15.48 19.2H8.52C7.35 19.2 6.35 18.45 6.1 17.3L4.6 9.6Z"
            fill="#FFFFFF"
          />
          <path
            d="M10.1 12.1V16.6M10.4 14.3L14 12.1M11.8 13.7L14.3 16.6"
            stroke="#E31E24"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  }

  if (brand === 'yandex_go') {
    return (
      <span
        style={dimStyle}
        aria-hidden="true"
        className="relative flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#111114]"
      >
        <svg viewBox="0 0 36 36" className="h-full w-full">
          {/* Diagonal split Yandex Go taxi yellow/black/white badge */}
          <rect width="36" height="36" fill="#FFCC00" />
          <path d="M0 19L36 11V36H0V19Z" fill="#141416" />
          <path d="M18 15L36 11V36H18V15Z" fill="#FFFFFF" />
          <rect x="0" y="0" width="36" height="17" fill="#FFCC00" />
          <path d="M0 17H18V36H0V17Z" fill="#141416" />
          <path d="M18 17H36V36H18V17Z" fill="#F4F4F5" />
          <circle cx="18" cy="18" r="17.5" fill="none" stroke="rgba(17,17,20,0.08)" strokeWidth="1" />
        </svg>
      </span>
    );
  }

  if (brand === 'uztelecom') {
    return (
      <span
        style={dimStyle}
        aria-hidden="true"
        className="flex shrink-0 items-center justify-center rounded-full bg-[#0095DA] shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]"
      >
        <svg viewBox="0 0 24 24" className="h-[19px] w-[19px]" fill="none">
          <path
            d="M4.5 14.8C6.7 11.4 9.2 10 12 10C14.8 10 17.3 11.4 19.5 14.8"
            stroke="#FFFFFF"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <path
            d="M7.6 17.2C9 15.3 10.5 14.5 12 14.5C13.5 14.5 15 15.3 16.4 17.2"
            stroke="#FFFFFF"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <path
            d="M7.2 8.2C8.8 6.8 10.4 6.2 12 6.2C13.6 6.2 15.2 6.8 16.8 8.2"
            stroke="#FFFFFF"
            strokeOpacity="0.65"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
          <circle cx="12" cy="18.5" r="1.5" fill="#FFFFFF" />
        </svg>
      </span>
    );
  }

  if (brand === 'evos') {
    return (
      <span
        style={dimStyle}
        aria-hidden="true"
        className="flex shrink-0 items-center justify-center rounded-full bg-[#00A651] shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]"
      >
        <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none">
          <path
            d="M7.2 7.2H16.8M7.2 12H15.4M7.2 16.8H16.8M7.2 7.2V16.8"
            stroke="#FFFFFF"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  }

  if (brand === 'salary_tiyin') {
    return (
      <span
        style={dimStyle}
        aria-hidden="true"
        className="flex shrink-0 items-center justify-center rounded-full bg-[#ECFDF5] ring-1 ring-[#059669]/15"
      >
        <svg viewBox="0 0 24 24" className="h-[17px] w-[17px]" fill="none">
          <path
            d="M16.5 7.5L7.5 16.5M7.5 16.5H14.5M7.5 16.5V9.5"
            stroke="#059669"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  }

  if (brand === 'daycare') {
    return (
      <span
        style={dimStyle}
        aria-hidden="true"
        className="flex shrink-0 items-center justify-center rounded-full bg-[#FEF6E4] ring-1 ring-[#D97706]/14"
      >
        <svg viewBox="0 0 24 24" className="h-[17px] w-[17px]" fill="none">
          <path
            d="M4.5 19.5H19.5M6.5 19.5V10.8L12 7L17.5 10.8V19.5"
            stroke="#C27803"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M10.2 19.5V15.4C10.2 14.5 11 13.8 12 13.8C13 13.8 13.8 14.5 13.8 15.4V19.5"
            stroke="#C27803"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <path
            d="M12 3.2L12.7 4.7L14.3 4.9L13.1 6L13.4 7.5L12 6.7L10.6 7.5L10.9 6L9.7 4.9L11.3 4.7L12 3.2Z"
            fill="#D97706"
          />
        </svg>
      </span>
    );
  }

  if (brand === 'travel_istanbul') {
    return (
      <span
        style={dimStyle}
        aria-hidden="true"
        className="flex shrink-0 items-center justify-center rounded-full bg-[#FBF4DE] ring-1 ring-[#D4AF37]/25"
      >
        <svg viewBox="0 0 24 24" className="h-[17px] w-[17px]" fill="none">
          <path
            d="M20.2 4.3L14.7 19.4L11.8 13.1L5.5 10.2L20.2 4.3Z"
            stroke="#B48A22"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M20.2 4.3L11.8 13.1" stroke="#B48A22" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </span>
    );
  }

  if (brand === 'spend_pulse') {
    return (
      <span
        style={dimStyle}
        aria-hidden="true"
        className="flex shrink-0 items-center justify-center rounded-full bg-[#F1F5F9] ring-1 ring-[#0F172A]/8"
      >
        <svg viewBox="0 0 24 24" className="h-[17px] w-[17px]" fill="none">
          <path
            d="M4.5 8.5L9.5 13.5L13 10L19.5 16.5M19.5 16.5H14.8M19.5 16.5V11.8"
            stroke="#0F172A"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  }

  // Refined monochrome contact initials on soft tinted slate (#F1F5F9 / #0F172A)
  return (
    <span
      style={dimStyle}
      aria-hidden="true"
      className="flex shrink-0 items-center justify-center rounded-full bg-[#F1F5F9] text-[12.5px] font-medium tracking-[-0.01em] text-[#0F172A] ring-1 ring-[#0F172A]/6"
    >
      {initials || 'П'}
    </span>
  );
});
