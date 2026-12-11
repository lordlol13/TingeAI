import type { FrozenCardPayload } from '../utils/cardMeshFactory';
import type { PaymentNetworkId, ProgressiveBankId } from '../utils/blankCardTextures';
import type { MerchantBrandId } from '../components/main/BrandIcons';

export type MainAppScreen = 'wallet' | 'transactions' | 'transfer' | 'analytics' | 'chat';

export interface AuroraPalette {
  /** Base 3-stop header backdrop colors smoothly interpolated via @property on card switch */
  baseTop: string;
  baseMid: string;
  baseBottom: string;
  /** Ambient crown highlight */
  ambientGlow: string;
  /** 4 elongated aurora ribbons, each dynamically cross-blending between primary (a) and shifted (b) hues */
  ribbons: readonly [
    readonly [string, string],
    readonly [string, string],
    readonly [string, string],
    readonly [string, string],
  ];
}

export interface MainBankTheme {
  bankId: ProgressiveBankId;
  shortName: string;
  fullName: string;
  /** Rich living vertical header gradient for Кошелёк */
  headerGradient: string;
  /** Structured chromatic aurora palette for smooth organic ribbons & color morphing */
  auroraPalette: AuroraPalette;
  /** Ultra-subtle top tint over pure #FAFAFC for История */
  historyTopTint: string;
  headerTone: 'light' | 'dark';
}

export const MAIN_BANK_THEMES: Record<ProgressiveBankId, MainBankTheme> = {
  uzum: {
    bankId: 'uzum',
    shortName: 'Uzum',
    fullName: 'Uzum Bank',
    headerGradient: 'linear-gradient(180deg, #3B0764 0%, #5B21B6 48%, #7C3AED 100%)',
    auroraPalette: {
      baseTop: '#29054A',
      baseMid: '#581C87',
      baseBottom: '#7C3AED',
      ambientGlow: 'rgba(196, 181, 253, 0.36)',
      ribbons: [
        ['rgba(216, 180, 254, 0.78)', 'rgba(99, 102, 241, 0.76)'],
        ['rgba(244, 114, 182, 0.66)', 'rgba(168, 85, 247, 0.72)'],
        ['rgba(56, 189, 248, 0.56)', 'rgba(192, 132, 252, 0.68)'],
        ['rgba(134, 239, 172, 0.44)', 'rgba(232, 121, 249, 0.58)'],
      ],
    },
    historyTopTint:
      'linear-gradient(180deg, rgba(124, 58, 237, 0.08) 0%, rgba(250, 250, 252, 0) 240px)',
    headerTone: 'light',
  },
  monix: {
    bankId: 'monix',
    shortName: 'MONIX',
    fullName: 'MONIX',
    headerGradient: 'linear-gradient(180deg, #064E3B 0%, #047857 50%, #10B981 100%)',
    auroraPalette: {
      baseTop: '#033528',
      baseMid: '#047857',
      baseBottom: '#10B981',
      ambientGlow: 'rgba(167, 243, 208, 0.34)',
      ribbons: [
        ['rgba(110, 231, 183, 0.74)', 'rgba(34, 211, 238, 0.68)'],
        ['rgba(52, 211, 153, 0.64)', 'rgba(56, 189, 248, 0.62)'],
        ['rgba(190, 242, 100, 0.46)', 'rgba(45, 212, 191, 0.68)'],
        ['rgba(20, 184, 166, 0.62)', 'rgba(167, 243, 208, 0.54)'],
      ],
    },
    historyTopTint:
      'linear-gradient(180deg, rgba(16, 185, 129, 0.08) 0%, rgba(250, 250, 252, 0) 240px)',
    headerTone: 'light',
  },
  avo: {
    bankId: 'avo',
    shortName: 'AVO',
    fullName: 'AVO Platinum',
    headerGradient: 'linear-gradient(180deg, #18181B 0%, #23224A 52%, #312E81 100%)',
    auroraPalette: {
      baseTop: '#121216',
      baseMid: '#23224A',
      baseBottom: '#312E81',
      ambientGlow: 'rgba(165, 180, 252, 0.30)',
      ribbons: [
        ['rgba(129, 140, 248, 0.68)', 'rgba(192, 132, 252, 0.62)'],
        ['rgba(250, 204, 21, 0.48)', 'rgba(56, 189, 248, 0.48)'],
        ['rgba(99, 102, 241, 0.62)', 'rgba(243, 220, 139, 0.42)'],
        ['rgba(165, 180, 252, 0.52)', 'rgba(234, 179, 8, 0.44)'],
      ],
    },
    historyTopTint:
      'linear-gradient(180deg, rgba(49, 46, 129, 0.07) 0%, rgba(250, 250, 252, 0) 240px)',
    headerTone: 'light',
  },
  tez: {
    bankId: 'tez',
    shortName: 'Tez',
    fullName: 'Tez',
    headerGradient: 'linear-gradient(180deg, #09090B 0%, #18181B 52%, #27272A 100%)',
    auroraPalette: {
      baseTop: '#08080A',
      baseMid: '#17171B',
      baseBottom: '#27272A',
      ambientGlow: 'rgba(45, 212, 191, 0.26)',
      ribbons: [
        ['rgba(45, 212, 191, 0.50)', 'rgba(56, 189, 248, 0.46)'],
        ['rgba(161, 161, 170, 0.42)', 'rgba(212, 175, 55, 0.36)'],
        ['rgba(20, 184, 166, 0.44)', 'rgba(129, 140, 248, 0.38)'],
        ['rgba(212, 175, 55, 0.36)', 'rgba(52, 211, 153, 0.40)'],
      ],
    },
    historyTopTint:
      'linear-gradient(180deg, rgba(17, 17, 20, 0.05) 0%, rgba(250, 250, 252, 0) 240px)',
    headerTone: 'light',
  },
  tbc: {
    bankId: 'tbc',
    shortName: 'TBC',
    fullName: 'TBC Bank',
    headerGradient: 'linear-gradient(180deg, #1C1917 0%, #37332F 52%, #57534E 100%)',
    auroraPalette: {
      baseTop: '#1A1715',
      baseMid: '#37332F',
      baseBottom: '#57534E',
      ambientGlow: 'rgba(231, 229, 228, 0.26)',
      ribbons: [
        ['rgba(231, 229, 228, 0.46)', 'rgba(253, 230, 138, 0.42)'],
        ['rgba(251, 191, 36, 0.38)', 'rgba(125, 211, 252, 0.36)'],
        ['rgba(168, 162, 158, 0.44)', 'rgba(251, 146, 60, 0.36)'],
        ['rgba(56, 189, 248, 0.36)', 'rgba(214, 211, 209, 0.42)'],
      ],
    },
    historyTopTint:
      'linear-gradient(180deg, rgba(87, 83, 78, 0.07) 0%, rgba(250, 250, 252, 0) 240px)',
    headerTone: 'light',
  },
  humo: {
    bankId: 'humo',
    shortName: 'HUMO',
    fullName: 'HUMO Classic',
    headerGradient: 'linear-gradient(180deg, #1E293B 0%, #334155 52%, #475569 100%)',
    auroraPalette: {
      baseTop: '#172033',
      baseMid: '#304057',
      baseBottom: '#475569',
      ambientGlow: 'rgba(243, 220, 139, 0.30)',
      ribbons: [
        ['rgba(243, 220, 139, 0.56)', 'rgba(56, 189, 248, 0.44)'],
        ['rgba(148, 163, 184, 0.50)', 'rgba(217, 119, 6, 0.42)'],
        ['rgba(96, 165, 250, 0.46)', 'rgba(243, 220, 139, 0.44)'],
        ['rgba(251, 191, 36, 0.40)', 'rgba(125, 211, 252, 0.44)'],
      ],
    },
    historyTopTint:
      'linear-gradient(180deg, rgba(71, 85, 105, 0.07) 0%, rgba(250, 250, 252, 0) 240px)',
    headerTone: 'light',
  },
  uzcard: {
    bankId: 'uzcard',
    shortName: 'UZCARD',
    fullName: 'UZCARD Classic',
    headerGradient: 'linear-gradient(180deg, #0F234A 0%, #163783 52%, #1D4ED8 100%)',
    auroraPalette: {
      baseTop: '#0C1D3F',
      baseMid: '#163783',
      baseBottom: '#1D4ED8',
      ambientGlow: 'rgba(147, 197, 253, 0.34)',
      ribbons: [
        ['rgba(96, 165, 250, 0.72)', 'rgba(34, 211, 238, 0.64)'],
        ['rgba(251, 146, 60, 0.54)', 'rgba(251, 191, 36, 0.48)'],
        ['rgba(147, 197, 253, 0.56)', 'rgba(129, 140, 248, 0.58)'],
        ['rgba(56, 189, 248, 0.54)', 'rgba(249, 115, 22, 0.46)'],
      ],
    },
    historyTopTint:
      'linear-gradient(180deg, rgba(29, 78, 216, 0.07) 0%, rgba(250, 250, 252, 0) 240px)',
    headerTone: 'light',
  },
};

export interface WalletCardAccount {
  id: string;
  bankId: ProgressiveBankId;
  network: PaymentNetworkId;
  label: string;
  last4: string;
  cardNumber: string;
  balanceUzs: number;
  monthlyDeltaText: string;
  isDefault?: boolean;
}

export interface TransferRecipient {
  id: string;
  name: string;
  initials: string;
  cardMask: string;
  network?: PaymentNetworkId;
}

export interface WalletTransaction {
  id: string;
  cardId: string;
  group: 'Сегодня' | 'Вчера' | 'Ранее';
  merchant: string;
  status: 'Получено' | 'Оплачено';
  time: string;
  amountUzs: number; // positive = received, negative = paid
  brand: MerchantBrandId;
  initials?: string;
  category?: string;
  occurredAt?: number;
}

export interface SavingsGoalItem {
  id: string;
  title: string;
  subtitle: string;
  savedUzs: number;
  targetUzs: number;
  iconType: 'travel' | 'reserve' | 'laptop' | 'edu';
}

export const DEFAULT_RECIPIENTS: readonly TransferRecipient[] = [
  {
    id: 'papa',
    name: 'Папа',
    initials: 'П',
    cardMask: '8600 •••• 1720',
  },
  {
    id: 'mama',
    name: 'Мама',
    initials: 'М',
    cardMask: '9860 •••• 4419',
  },
  {
    id: 'arenda',
    name: 'Аренда',
    initials: 'А',
    cardMask: '8600 •••• 9031',
  },
  {
    id: 'aziz',
    name: 'Азиз',
    initials: 'АЗ',
    cardMask: '4890 •••• 6104',
  },
];

export const SAVINGS_GOALS: readonly SavingsGoalItem[] = [
  {
    id: 'istanbul',
    title: 'Отпуск в Стамбул',
    subtitle: '68% от 10 000 000',
    savedUzs: 6_800_000,
    targetUzs: 10_000_000,
    iconType: 'travel',
  },
  {
    id: 'reserve',
    title: 'Резервный фонд',
    subtitle: 'Накопительный · ••3443',
    savedUzs: 4_200_000,
    targetUzs: 6_000_000,
    iconType: 'reserve',
  },
  {
    id: 'laptop',
    title: 'Новый ноутбук',
    subtitle: 'Накопительный · ••0428',
    savedUzs: 2_500_000,
    targetUzs: 4_500_000,
    iconType: 'laptop',
  },
  {
    id: 'edu',
    title: 'Курсы английского',
    subtitle: 'Автокопилка',
    savedUzs: 1_350_000,
    targetUzs: 2_000_000,
    iconType: 'edu',
  },
];

const DEFAULT_BALANCES_BY_BANK: Record<ProgressiveBankId, { balance: number; delta: string }> = {
  uzum: { balance: 14_850_000, delta: '+2.46% за месяц' },
  monix: { balance: 6_420_000, delta: '+4.18% за месяц' },
  avo: { balance: 9_150_000, delta: '+1.85% за месяц' },
  tez: { balance: 4_780_000, delta: '+3.10% за месяц' },
  tbc: { balance: 11_300_000, delta: '+2.92% за месяц' },
  humo: { balance: 5_240_000, delta: '+1.40% за месяц' },
  uzcard: { balance: 7_960_000, delta: '+2.05% за месяц' },
};

const FALLBACK_STARTER_CARDS: readonly WalletCardAccount[] = [
  {
    id: 'starter-uzum',
    bankId: 'uzum',
    network: 'visa',
    label: 'Uzum',
    last4: '4821',
    cardNumber: '4890105528414821',
    balanceUzs: 14_850_000,
    monthlyDeltaText: '+2.46% за месяц',
  },
  {
    id: 'starter-monix',
    bankId: 'monix',
    network: 'visa',
    label: 'MONIX',
    last4: '5518',
    cardNumber: '4278208419205518',
    balanceUzs: 6_420_000,
    monthlyDeltaText: '+4.18% за месяц',
  },
  {
    id: 'starter-avo',
    bankId: 'avo',
    network: 'mastercard',
    label: 'AVO',
    last4: '2714',
    cardNumber: '5440816309482714',
    balanceUzs: 9_150_000,
    monthlyDeltaText: '+1.85% за месяц',
  },
];

export function buildWalletAccountsFromOnboarding(
  addedCards: FrozenCardPayload[],
): WalletCardAccount[] {
  if (addedCards.length === 0) {
    return FALLBACK_STARTER_CARDS.map((c) => ({ ...c }));
  }

  const mapped: WalletCardAccount[] = addedCards.map((card, index) => {
    const bankId: ProgressiveBankId = card.bankId ?? 'uzum';
    const network: PaymentNetworkId =
      card.network ?? (bankId === 'avo' ? 'mastercard' : bankId === 'uzcard' ? 'uzcard' : 'visa');
    const defaults = DEFAULT_BALANCES_BY_BANK[bankId];
    const cleanDigits = card.cardNumber.replace(/\D/g, '');
    const last4 = cleanDigits.slice(-4) || '4821';
    return {
      id: card.id,
      bankId,
      network,
      label: MAIN_BANK_THEMES[bankId].shortName,
      last4,
      cardNumber: cleanDigits || '4890105528414821',
      balanceUzs: index === 0 ? 14_850_000 : defaults.balance,
      monthlyDeltaText: defaults.delta,
    };
  });

  // Always show a tactile 3-card peeking stack by filling remaining banks from starter cards
  for (const fallback of FALLBACK_STARTER_CARDS) {
    if (mapped.length >= 3) break;
    if (!mapped.some((c) => c.bankId === fallback.bankId)) {
      mapped.push({ ...fallback });
    }
  }

  return mapped;
}

export function buildSeedTransactions(cards: WalletCardAccount[]): WalletTransaction[] {
  const firstId = cards[0]?.id ?? 'starter-uzum';
  const secondId = cards[1]?.id ?? firstId;
  const thirdId = cards[2]?.id ?? firstId;

  return [
    {
      id: 'tx-1',
      cardId: firstId,
      group: 'Сегодня',
      merchant: 'Перевод: Папа',
      status: 'Получено',
      time: '14:20',
      amountUzs: 1_500_000,
      brand: 'contact',
      initials: 'П',
    },
    {
      id: 'tx-2',
      cardId: firstId,
      group: 'Сегодня',
      merchant: 'Korzinka',
      status: 'Оплачено',
      time: '11:45',
      amountUzs: -284_500,
      brand: 'korzinka',
    },
    {
      id: 'tx-3',
      cardId: secondId,
      group: 'Сегодня',
      merchant: 'Яндекс Go',
      status: 'Оплачено',
      time: '09:12',
      amountUzs: -42_000,
      brand: 'yandex_go',
    },
    {
      id: 'tx-4',
      cardId: firstId,
      group: 'Вчера',
      merchant: 'Зарплата · Tiyin',
      status: 'Получено',
      time: '18:00',
      amountUzs: 8_400_000,
      brand: 'salary_tiyin',
    },
    {
      id: 'tx-5',
      cardId: thirdId,
      group: 'Вчера',
      merchant: 'Uztelecom',
      status: 'Оплачено',
      time: '15:30',
      amountUzs: -149_000,
      brand: 'uztelecom',
    },
    {
      id: 'tx-6',
      cardId: secondId,
      group: 'Вчера',
      merchant: 'Evos · Ташкент',
      status: 'Оплачено',
      time: '13:08',
      amountUzs: -86_000,
      brand: 'evos',
    },
  ];
}

export function formatUzs(amount: number, showPlus = false): string {
  const abs = Math.abs(Math.round(amount));
  const formatted = abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  if (amount < 0) return `−${formatted} UZS`;
  if (showPlus && amount > 0) return `+${formatted} UZS`;
  return `${formatted} UZS`;
}

export function formatUzsNumberOnly(amount: number): string {
  const abs = Math.abs(Math.round(amount));
  return abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}
