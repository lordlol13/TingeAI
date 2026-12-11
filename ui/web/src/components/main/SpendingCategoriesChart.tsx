import { memo, useMemo, useState } from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { ChevronRight } from 'lucide-react';
import { formatUzs, WalletTransaction } from '../../types/mainApp';

type SpendingPeriod = 'month' | 'quarter';

export interface SpendingCategoryDatum {
  id: 'groceries' | 'dining' | 'transport' | 'telecom' | 'transfers';
  name: string;
  hint: string;
  amountUzs: number;
  color: string;
}

export interface SpendingCategoriesChartProps {
  transactions: WalletTransaction[];
  onAskTiyinSpending: () => void;
}

const CATEGORY_META: readonly Omit<SpendingCategoryDatum, 'amountUzs'>[] = [
  {
    id: 'groceries',
    name: 'Продукты',
    hint: 'Korzinka, Makro',
    color: '#7C3AED',
  },
  {
    id: 'dining',
    name: 'Кафе и еда',
    hint: 'Evos, рестораны',
    color: '#D4AF37',
  },
  {
    id: 'transport',
    name: 'Транспорт',
    hint: 'Яндекс Go, такси',
    color: '#0EA5E9',
  },
  {
    id: 'telecom',
    name: 'Связь и дом',
    hint: 'Uztelecom, ЖКХ',
    color: '#10B981',
  },
  {
    id: 'transfers',
    name: 'Переводы',
    hint: 'Контакты и оплаты',
    color: '#F97316',
  },
];

function classifyTransactionCategory(tx: WalletTransaction): SpendingCategoryDatum['id'] {
  const cat = (tx.category ?? '').toUpperCase();
  const merchant = tx.merchant.toLowerCase();
  if (cat.includes('GROCER') || cat.includes('SUPERMARKET') || tx.brand === 'korzinka' || merchant.includes('korzinka')) {
    return 'groceries';
  }
  if (cat.includes('DINING') || cat.includes('CAFE') || cat.includes('RESTAURANT') || tx.brand === 'evos') {
    return 'dining';
  }
  if (cat.includes('TRANSPORT') || cat.includes('TAXI') || tx.brand === 'yandex_go') {
    return 'transport';
  }
  if (
    cat.includes('TELECOM') ||
    cat.includes('INTERNET') ||
    cat.includes('UTILIT') ||
    cat.includes('EDUCATION') ||
    tx.brand === 'uztelecom' ||
    tx.brand === 'daycare'
  ) {
    return 'telecom';
  }
  return 'transfers';
}

function formatCompactMillions(amountUzs: number): string {
  if (amountUzs >= 1_000_000) {
    const mln = amountUzs / 1_000_000;
    return `${mln.toFixed(mln >= 10 ? 1 : 2).replace('.', ',')} млн`;
  }
  return `${Math.round(amountUzs / 1000)} тыс`;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: SpendingCategoryDatum }>;
  totalUzs: number;
}

function CategoryTooltip({ active, payload, totalUzs }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0]?.payload;
  if (!item) return null;
  const pct = totalUzs > 0 ? Math.round((item.amountUzs / totalUzs) * 100) : 0;

  return (
    <div className="pointer-events-none rounded-[12px] border border-[#EAEAEF] bg-white/95 px-2.5 py-1.5 shadow-[0_8px_22px_rgba(17,17,20,0.12)] backdrop-blur-sm">
      <div className="flex items-center gap-1.5">
        <span
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ backgroundColor: item.color }}
        />
        <span className="text-[11.5px] font-semibold text-[#111114] whitespace-nowrap">
          {item.name} · {pct}%
        </span>
      </div>
      <p className="mt-0.5 text-[11px] font-medium text-[#52525B] tabular-nums whitespace-nowrap">
        {formatUzs(item.amountUzs)}
      </p>
    </div>
  );
}

/**
 * Interactive Recharts donut chart showing spending distribution by category on Кошелёк.
 * Dynamically incorporates live session payments and supports slice hover, tap selection,
 * and period switching (Декабрь / Квартал).
 */
export const SpendingCategoriesChart = memo(function SpendingCategoriesChart({
  transactions,
  onAskTiyinSpending,
}: SpendingCategoriesChartProps) {
  const [period, setPeriod] = useState<SpendingPeriod>('month');
  const [selectedId, setSelectedId] = useState<SpendingCategoryDatum['id'] | null>(null);
  const [hoveredId, setHoveredId] = useState<SpendingCategoryDatum['id'] | null>(null);

  const data = useMemo<SpendingCategoryDatum[]>(() => {
    const totals: Record<SpendingCategoryDatum['id'], number> = {
      groceries: 0,
      dining: 0,
      transport: 0,
      telecom: 0,
      transfers: 0,
    };
    const cutoffSec =
      Math.floor(Date.now() / 1000) - (period === 'month' ? 30 : 90) * 86_400;

    for (const tx of transactions) {
      if (tx.amountUzs >= 0) continue;
      if (tx.occurredAt && tx.occurredAt < cutoffSec) continue;
      const cat = classifyTransactionCategory(tx);
      totals[cat] += Math.abs(tx.amountUzs);
    }

    return CATEGORY_META.map((meta) => ({
      ...meta,
      amountUzs: totals[meta.id],
    })).filter((item) => item.amountUzs > 0);
  }, [period, transactions]);

  const totalUzs = useMemo(
    () => data.reduce((sum, item) => sum + item.amountUzs, 0),
    [data],
  );

  const activeId = hoveredId ?? selectedId;
  const activeItem = useMemo(
    () => (activeId ? data.find((d) => d.id === activeId) ?? null : null),
    [activeId, data],
  );

  const activePct =
    activeItem && totalUzs > 0
      ? Math.round((activeItem.amountUzs / totalUzs) * 100)
      : 100;

  const toggleSelect = (id: SpendingCategoryDatum['id']) => {
    setSelectedId((prev) => (prev === id ? null : id));
  };

  return (
    <section
      data-testid="wallet-spending-chart-card"
      aria-label="Распределение трат по категориям"
      style={{ animationDelay: '175ms' }}
      className="stagger-item-in mt-3 rounded-[22px] bg-white p-3.5 ring-1 ring-[#EAEAEF]"
    >
      {/* Header Row: Title + Functional Period Switcher */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-[14.5px] leading-[18px] font-semibold tracking-[-0.02em] text-[#111114]">
            Распределение трат
          </h3>
          <p className="mt-0.5 text-[11.5px] leading-[14px] text-[#71717A]">
            {period === 'month' ? 'За 30 дней' : 'За 90 дней'} ·{' '}
            {data.length > 0 ? `${data.length} катег.` : 'нет трат'}
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Период анализа трат"
          className="inline-flex items-center rounded-[10px] bg-[#F4F4F6] p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={period === 'month'}
            data-testid="spending-period-month"
            onClick={() => setPeriod('month')}
            className={`rounded-[8px] px-2.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              period === 'month'
                ? 'bg-white text-[#111114] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                : 'text-[#71717A] hover:text-[#111114]'
            }`}
          >
            Месяц
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={period === 'quarter'}
            data-testid="spending-period-quarter"
            onClick={() => setPeriod('quarter')}
            className={`rounded-[8px] px-2.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              period === 'quarter'
                ? 'bg-white text-[#111114] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                : 'text-[#71717A] hover:text-[#111114]'
            }`}
          >
            Квартал
          </button>
        </div>
      </div>

      {/* Main Split: Interactive Recharts Donut + Clickable Category Breakdown */}
      {data.length === 0 ? (
        <div className="mt-4 flex flex-col items-center justify-center py-6 text-center">
          <p className="text-[13.5px] font-medium text-[#111114]">Трат за период нет</p>
          <p className="mt-1 text-[12px] text-[#71717A]">
            Совершите перевод или оплату, чтобы увидеть структуру расходов
          </p>
        </div>
      ) : (
      <div className="mt-3 flex items-center gap-2.5">
        <div
          data-testid="spending-recharts-donut"
          className="relative h-[124px] w-[124px] shrink-0"
        >
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={data}
                dataKey="amountUzs"
                nameKey="name"
                cx="50%"
                cy="50%"
                innerRadius={38}
                outerRadius={56}
                paddingAngle={3}
                cornerRadius={5}
                stroke="none"
                isAnimationActive
                animationDuration={520}
                animationEasing="ease-out"
                onMouseLeave={() => setHoveredId(null)}
              >
                {data.map((entry) => {
                  const isFocused = activeId === null || activeId === entry.id;
                  const isExact = activeId === entry.id;
                  return (
                    <Cell
                      key={entry.id}
                      fill={entry.color}
                      fillOpacity={isFocused ? 1 : 0.28}
                      stroke={isExact ? entry.color : 'none'}
                      strokeWidth={isExact ? 2.5 : 0}
                      className="cursor-pointer outline-none transition-opacity duration-200"
                      onMouseEnter={() => setHoveredId(entry.id)}
                      onClick={() => toggleSelect(entry.id)}
                    />
                  );
                })}
              </Pie>
              <Tooltip
                content={<CategoryTooltip totalUzs={totalUzs} />}
                wrapperStyle={{ zIndex: 30, pointerEvents: 'none' }}
              />
            </PieChart>
          </ResponsiveContainer>

          {/* Centered Donut Readout */}
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-3 text-center">
            {activeItem ? (
              <>
                <span
                  data-testid="spending-center-value"
                  className="text-[17px] leading-none font-bold tracking-[-0.03em] text-[#111114] tabular-nums"
                >
                  {activePct}%
                </span>
                <span
                  data-testid="spending-center-label"
                  className="mt-1 max-w-[66px] truncate text-[10px] leading-tight font-medium text-[#71717A]"
                >
                  {activeItem.name}
                </span>
              </>
            ) : (
              <>
                <span
                  data-testid="spending-center-value"
                  className="text-[14.5px] leading-none font-bold tracking-[-0.03em] text-[#111114] tabular-nums"
                >
                  {formatCompactMillions(totalUzs)}
                </span>
                <span
                  data-testid="spending-center-label"
                  className="mt-1 text-[10px] leading-none font-medium text-[#71717A]"
                >
                  UZS всего
                </span>
              </>
            )}
          </div>
        </div>

        {/* Interactive Category Legend List */}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {data.map((item) => {
            const pct = totalUzs > 0 ? Math.round((item.amountUzs / totalUzs) * 100) : 0;
            const isSelected = selectedId === item.id;
            const isDimmed = activeId !== null && activeId !== item.id;

            return (
              <button
                key={item.id}
                type="button"
                data-testid={`spending-category-${item.id}`}
                aria-pressed={isSelected}
                onMouseEnter={() => setHoveredId(item.id)}
                onMouseLeave={() => setHoveredId(null)}
                onClick={() => toggleSelect(item.id)}
                className={`group flex w-full items-center justify-between gap-1.5 rounded-[10px] px-1.5 py-1.5 text-left transition-all duration-150 cursor-pointer ${
                  isSelected
                    ? 'bg-[#F4F4F7]'
                    : 'hover:bg-[#FAFAFC]'
                } ${isDimmed ? 'opacity-50' : 'opacity-100'}`}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className="h-[8px] w-[8px] shrink-0 rounded-full transition-transform duration-150 group-hover:scale-125"
                    style={{ backgroundColor: item.color }}
                  />
                  <span className="truncate text-[12px] leading-[15px] font-medium text-[#111114]">
                    {item.name}
                  </span>
                </div>
                <span className="shrink-0 text-[11.5px] leading-[15px] font-semibold text-[#52525B] tabular-nums">
                  {pct}%
                </span>
              </button>
            );
          })}
        </div>
      </div>
      )}

      {/* Interactive Footer Readout: Active Category Exact Amount or Total + Ask Tiyin */}
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-[#F1F1F4] pt-2.5">
        <div className="min-w-0">
          {activeItem ? (
            <div className="flex items-baseline gap-1.5">
              <span
                data-testid="spending-detail-amount"
                className="text-[13.5px] font-semibold tracking-[-0.02em] text-[#111114] tabular-nums whitespace-nowrap"
              >
                {formatUzs(activeItem.amountUzs)}
              </span>
              <span className="truncate text-[11px] text-[#71717A]">
                · {activeItem.hint}
              </span>
            </div>
          ) : (
            <div className="flex items-baseline gap-1.5">
              <span
                data-testid="spending-detail-amount"
                className="text-[13.5px] font-semibold tracking-[-0.02em] text-[#111114] tabular-nums whitespace-nowrap"
              >
                {formatUzs(totalUzs)}
              </span>
              <span className="truncate text-[11px] text-[#71717A]">
                · {period === 'month' ? 'за 30 дней' : 'за 90 дней'}
              </span>
            </div>
          )}
        </div>

        {selectedId ? (
          <button
            type="button"
            data-testid="spending-reset-filter"
            onClick={() => setSelectedId(null)}
            className="shrink-0 text-[11.5px] font-medium text-[#71717A] transition-colors hover:text-[#111114] whitespace-nowrap cursor-pointer"
          >
            Все траты
          </button>
        ) : (
          <button
            type="button"
            data-testid="spending-ask-tiyin"
            onClick={onAskTiyinSpending}
            className="inline-flex shrink-0 items-center gap-0.5 text-[11.5px] font-medium text-[#A67814] transition-colors hover:text-[#855E0B] whitespace-nowrap cursor-pointer"
          >
            <span>Разбор Tiyin</span>
            <ChevronRight className="h-3 w-3" strokeWidth={2.2} />
          </button>
        )}
      </div>
    </section>
  );
});
