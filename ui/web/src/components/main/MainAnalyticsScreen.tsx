import { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  Clock,
} from 'lucide-react';
import { Bar, BarChart, Cell, ResponsiveContainer, XAxis } from 'recharts';
import type { DevicePlatform } from '../DockedCardScene3D';
import { type ArgonAnalyticsResponse, tiyinToUzs } from '../../api/argonClient';
import {
  formatUzs,
  MAIN_BANK_THEMES,
  type WalletCardAccount,
  type WalletTransaction,
} from '../../types/mainApp';
import { RealBankCardThumb } from './BankCardArtwork';
import { PaymentNetworkSvg } from './BrandIcons';
import { SpendingCategoriesChart } from './SpendingCategoriesChart';

export interface MainAnalyticsScreenProps {
  platform: DevicePlatform;
  isNativeAndroid?: boolean;
  cards: WalletCardAccount[];
  activeCardIndex: number;
  transactions: WalletTransaction[];
  analytics: ArgonAnalyticsResponse | null;
  visitKey?: number;
  onBack: () => void;
  onOpenTransactions: () => void;
  onAskTiyinSpending: () => void;
}

export function MainAnalyticsScreen({
  platform,
  isNativeAndroid = false,
  cards,
  activeCardIndex,
  transactions,
  analytics,
  visitKey = 0,
  onBack,
  onOpenTransactions,
  onAskTiyinSpending,
}: MainAnalyticsScreenProps) {
  const isIos = platform === 'ios';
  const topInsetClass = isNativeAndroid
    ? 'pt-4'
    : isIos
      ? 'pt-4 sm:pt-[54px]'
      : 'pt-4 sm:pt-[42px]';
  const activeCard = cards[activeCardIndex] ?? cards[0];
  const theme = MAIN_BANK_THEMES[activeCard.bankId];

  const [selectedCardFilter, setSelectedCardFilter] = useState<'all' | string>('all');
  const [activeWeekIdx, setActiveWeekIdx] = useState<number>(3);

  const selectedCardObj =
    selectedCardFilter === 'all'
      ? activeCard
      : cards.find((c) => c.id === selectedCardFilter) ?? activeCard;

  const handleCycleCardFilter = () => {
    if (selectedCardFilter === 'all') {
      setSelectedCardFilter(cards[0]?.id ?? 'all');
      return;
    }
    const idx = cards.findIndex((c) => c.id === selectedCardFilter);
    if (idx === -1 || idx === cards.length - 1) {
      setSelectedCardFilter('all');
    } else {
      setSelectedCardFilter(cards[idx + 1].id);
    }
  };

  const filteredTransactions = useMemo(() => {
    if (selectedCardFilter === 'all') return transactions;
    return transactions.filter((tx) => tx.cardId === selectedCardFilter);
  }, [selectedCardFilter, transactions]);

  const { totalIncomeUzs, totalSpendUzs, incomeCount, spendCount, weeklySeries } = useMemo(() => {
    let income = 0;
    let spend = 0;
    let inCount = 0;
    let outCount = 0;
    const buckets = [0, 0, 0, 0];
    const nowSec = Math.floor(Date.now() / 1000);
    const weekSecs = 7 * 86_400;

    for (const tx of filteredTransactions) {
      if (tx.amountUzs > 0) {
        income += tx.amountUzs;
        inCount += 1;
      } else if (tx.amountUzs < 0) {
        const abs = Math.abs(tx.amountUzs);
        spend += abs;
        outCount += 1;
        const age = Math.max(0, nowSec - (tx.occurredAt ?? nowSec));
        const bucketFromNow = Math.floor(age / weekSecs);
        if (bucketFromNow < 4) {
          buckets[3 - bucketFromNow] += abs;
        }
      }
    }

    if (selectedCardFilter === 'all' && analytics && filteredTransactions.length === 0) {
      return {
        totalIncomeUzs: tiyinToUzs(analytics.total_income_tiyin),
        totalSpendUzs: tiyinToUzs(analytics.total_spend_tiyin),
        incomeCount: 0,
        spendCount: 0,
        weeklySeries: analytics.weekly_spend.map((w) => ({
          id: w.id,
          label: w.label,
          amountUzs: tiyinToUzs(w.amount_tiyin),
        })),
      };
    }

    return {
      totalIncomeUzs: income,
      totalSpendUzs: spend,
      incomeCount: inCount,
      spendCount: outCount,
      weeklySeries: [
        { id: 'w1', label: '1 нед', amountUzs: buckets[0] },
        { id: 'w2', label: '2 нед', amountUzs: buckets[1] },
        { id: 'w3', label: '3 нед', amountUzs: buckets[2] },
        { id: 'w4', label: '4 нед', amountUzs: buckets[3] },
      ],
    };
  }, [analytics, filteredTransactions, selectedCardFilter]);

  const focusedWeek = weeklySeries[activeWeekIdx] ?? weeklySeries[3];

  return (
    <div
      data-testid="main-analytics-screen"
      style={{ backgroundImage: theme.historyTopTint }}
      className="flex h-full w-full flex-col bg-[#FAFAFC]"
    >
      {/* Top Bar */}
      <div className={`flex shrink-0 items-center justify-between px-4 ${topInsetClass}`}>
        <button
          type="button"
          data-testid="analytics-back-btn"
          aria-label="Назад в кошелёк"
          onClick={onBack}
          className="flex h-9 w-9 items-center justify-center rounded-full text-[#111114] transition-colors hover:bg-black/5 active:scale-95 cursor-pointer"
        >
          <ChevronLeft className="h-[21px] w-[21px]" strokeWidth={2} />
        </button>

        <h1 className="text-[15.5px] font-semibold tracking-[-0.02em] text-[#111114]">
          Аналитика
        </h1>

        <button
          type="button"
          data-testid="analytics-open-history-btn"
          aria-label="Открыть историю операций"
          onClick={onOpenTransactions}
          className="flex h-9 w-9 items-center justify-center rounded-full text-[#111114] transition-colors hover:bg-black/5 active:scale-95 cursor-pointer"
        >
          <Clock className="h-[17px] w-[17px]" strokeWidth={2} />
        </button>
      </div>

      {/* Black Card-Selector Pill */}
      <div className="mt-2.5 flex shrink-0 justify-center px-5">
        <button
          type="button"
          data-testid="analytics-card-selector"
          onClick={handleCycleCardFilter}
          className="inline-flex h-[34px] items-center gap-2 rounded-full bg-[#111114] pl-1.5 pr-3 text-white shadow-[0_6px_16px_rgba(17,17,20,0.14)] transition-transform active:scale-[0.97] cursor-pointer"
        >
          <RealBankCardThumb bankId={selectedCardObj.bankId} size="pill" />
          <PaymentNetworkSvg network={selectedCardObj.network} />
          <span className="text-[12px] font-medium tracking-[-0.01em] tabular-nums">
            {selectedCardFilter === 'all' ? 'Все карты' : `•••• ${selectedCardObj.last4}`}
          </span>
          <ChevronDown className="h-3.5 w-3.5 text-white/70" strokeWidth={2.2} />
        </button>
      </div>

      {/* Scrollable Analytics Content */}
      <div
        key={`analytics-visit-${visitKey}`}
        data-testid="analytics-scroll-container"
        className="mt-3.5 flex-1 overflow-y-auto px-5 pb-[106px] no-scrollbar"
      >
        <div className="grid grid-cols-2 gap-2.5">
          <div
            data-testid="analytics-income-tile"
            style={{ animationDelay: '20ms' }}
            className="stagger-item-in rounded-[20px] bg-white p-3.5 ring-1 ring-[#EAEAEF]"
          >
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-[#71717A]">Доходы</span>
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#ECFDF5] text-[#059669]">
                <ArrowDownLeft className="h-3.5 w-3.5" strokeWidth={2.2} />
              </span>
            </div>
            <p className="mt-2 text-[15px] leading-[19px] font-semibold tracking-[-0.02em] text-[#059669] tabular-nums">
              +{formatUzs(totalIncomeUzs)}
            </p>
            <p className="mt-1 text-[11px] leading-none text-[#71717A]">
              {incomeCount} поступл.
            </p>
          </div>

          <div
            data-testid="analytics-spend-tile"
            style={{ animationDelay: '65ms' }}
            className="stagger-item-in rounded-[20px] bg-white p-3.5 ring-1 ring-[#EAEAEF]"
          >
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-[#71717A]">Расходы</span>
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#F4F4F6] text-[#111114]">
                <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={2.2} />
              </span>
            </div>
            <p className="mt-2 text-[15px] leading-[19px] font-semibold tracking-[-0.02em] text-[#111114] tabular-nums">
              {formatUzs(totalSpendUzs)}
            </p>
            <p className="mt-1 text-[11px] leading-none font-medium text-[#71717A]">
              {spendCount} операц.
            </p>
          </div>
        </div>

        <SpendingCategoriesChart
          transactions={filteredTransactions}
          onAskTiyinSpending={onAskTiyinSpending}
        />

        <section
          data-testid="analytics-weekly-card"
          aria-label="Динамика трат по неделям"
          style={{ animationDelay: '220ms' }}
          className="stagger-item-in mt-3 rounded-[22px] bg-white p-3.5 ring-1 ring-[#EAEAEF]"
        >
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <h3 className="text-[14.5px] leading-[18px] font-semibold tracking-[-0.02em] text-[#111114]">
                Динамика по неделям
              </h3>
              <p className="mt-0.5 text-[11.5px] leading-[14px] text-[#71717A]">
                {focusedWeek.label} · 28 дней
              </p>
            </div>
            <span
              data-testid="analytics-weekly-value"
              className="text-[13.5px] font-semibold tracking-[-0.02em] text-[#111114] tabular-nums"
            >
              {formatUzs(focusedWeek.amountUzs)}
            </span>
          </div>

          <div className="mt-3 h-[92px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={weeklySeries}
                margin={{ top: 4, right: 2, left: 2, bottom: 0 }}
                barCategoryGap="24%"
              >
                <XAxis
                  dataKey="label"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: '#71717A', fontSize: 11, fontWeight: 500 }}
                  dy={4}
                />
                <Bar
                  dataKey="amountUzs"
                  radius={[8, 8, 8, 8]}
                  isAnimationActive
                  animationDuration={480}
                >
                  {weeklySeries.map((entry, idx) => (
                    <Cell
                      key={entry.id}
                      fill={idx === activeWeekIdx ? '#111114' : '#E4E4EA'}
                      className="cursor-pointer transition-colors duration-200"
                      onClick={() => setActiveWeekIdx(idx)}
                      onMouseEnter={() => setActiveWeekIdx(idx)}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>
    </div>
  );
}
