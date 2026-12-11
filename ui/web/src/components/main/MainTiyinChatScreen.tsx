import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Mic,
  Plus,
  QrCode,
  RotateCcw,
  Settings,
  X,
} from 'lucide-react';
import type { DevicePlatform } from '../DockedCardScene3D';
import {
  type ArgonContactCandidate,
  type ArgonPendingTx,
  type ArgonWalletState,
  fetchChatFeedApi,
  sendA2UiActionApi,
  sendCommandApi,
  startNativeQrScanApi,
  tiyinToUzs,
} from '../../api/argonClient';
import {
  formatUzs,
  MAIN_BANK_THEMES,
  type WalletCardAccount,
} from '../../types/mainApp';
import { RealBankCardThumb, RealTiyinCoinImg } from './BankCardArtwork';
import { HoldToConfirmButton } from './HoldToConfirmButton';

export type ChatQuickTrigger = 'daycare' | 'goals' | 'spending' | 'voice_papa' | null;

export interface MainTiyinChatScreenProps {
  platform: DevicePlatform;
  isNativeAndroid?: boolean;
  cards: WalletCardAccount[];
  activeCardIndex: number;
  initialTrigger: ChatQuickTrigger;
  initialVoiceCommand?: string | null;
  onConsumeTrigger: () => void;
  onConsumeVoiceCommand?: () => void;
  onWalletStateSync: (state: ArgonWalletState) => void;
  onBack: () => void;
}

interface BillScheduleContext {
  title: string;
  category: string;
  recipient_display: string;
  recipient_token: string;
  amount_tiyin: number;
  due_day_of_month: number;
}

type ChatMessage =
  | {
      id: string;
      role: 'user';
      text: string;
    }
  | {
      id: string;
      role: 'assistant';
      kind: 'text';
      text: string;
      badge?: string;
      isError?: boolean;
    }
  | {
      id: string;
      role: 'assistant';
      kind: 'pending_payment';
      introText: string;
      pendingTx: ArgonPendingTx;
      status: 'pending' | 'confirmed' | 'cancelled';
      errorText?: string;
    }
  | {
      id: string;
      role: 'assistant';
      kind: 'disambiguation';
      introText: string;
      amountTiyin: number;
      candidates: ArgonContactCandidate[];
      sourceCardId: string;
      resolved: boolean;
    }
  | {
      id: string;
      role: 'assistant';
      kind: 'bill_schedule';
      introText: string;
      billCtx: BillScheduleContext;
      status: 'pending' | 'confirmed' | 'cancelled';
      errorText?: string;
    };

const QUICK_PROMPTS = [
  { id: 'send_papa', label: '«Скинь 50 000 сум папе»', raw: 'Скинь 50000 сум папе' },
  { id: 'spend_month', label: '«Сколько я потратил за месяц?»', raw: 'Сколько я потратил за месяц?' },
  {
    id: 'schedule_bill',
    label: '«Напомни про интернет 15 числа»',
    raw: 'Напомни платить за интернет 150000 сум 15 числа',
  },
] as const;

interface SpeechRecInstance {
  lang: string;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechRecCtor(): (new () => SpeechRecInstance) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: new () => SpeechRecInstance;
    webkitSpeechRecognition?: new () => SpeechRecInstance;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function extractBillContextFromA2Ui(
  a2uiMessages: unknown[] | undefined,
  summaryRu: string,
): BillScheduleContext {
  const ctx: BillScheduleContext = {
    title: 'Регулярный платёж',
    category: 'OTHER',
    recipient_display: 'Регулярный платёж',
    recipient_token: 'bill_token:other',
    amount_tiyin: 0,
    due_day_of_month: 1,
  };

  if (!Array.isArray(a2uiMessages)) return ctx;

  for (const msg of a2uiMessages) {
    if (!msg || typeof msg !== 'object') continue;
    const su = (msg as { surfaceUpdate?: { components?: unknown[] } }).surfaceUpdate;
    if (!su || !Array.isArray(su.components)) continue;
    for (const comp of su.components) {
      if (!comp || typeof comp !== 'object') continue;
      const c = comp as { id?: string; component?: { Button?: { action?: { context?: unknown[] } } } };
      if (c.id !== 'confirm_bill_btn') continue;
      const items = c.component?.Button?.action?.context;
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const entry = item as {
          key?: string;
          value?: { literalString?: string; literalNumber?: number };
        };
        if (entry.key === 'title' && entry.value?.literalString) {
          ctx.title = entry.value.literalString;
        } else if (entry.key === 'category' && entry.value?.literalString) {
          ctx.category = entry.value.literalString;
        } else if (entry.key === 'recipient_display' && entry.value?.literalString) {
          ctx.recipient_display = entry.value.literalString;
        } else if (entry.key === 'recipient_token' && entry.value?.literalString) {
          ctx.recipient_token = entry.value.literalString;
        } else if (entry.key === 'amount_tiyin' && typeof entry.value?.literalNumber === 'number') {
          ctx.amount_tiyin = entry.value.literalNumber;
        } else if (
          entry.key === 'due_day_of_month' &&
          typeof entry.value?.literalNumber === 'number'
        ) {
          ctx.due_day_of_month = entry.value.literalNumber;
        }
      }
    }
  }

  if (ctx.amount_tiyin <= 0) {
    const match = summaryRu.replace(/\s/g, '').match(/(\d{4,})/);
    if (match) ctx.amount_tiyin = Number(match[1]) * 100;
  }
  return ctx;
}

export function MainTiyinChatScreen({
  platform,
  isNativeAndroid = false,
  cards,
  activeCardIndex,
  initialTrigger,
  initialVoiceCommand = null,
  onConsumeTrigger,
  onConsumeVoiceCommand,
  onWalletStateSync,
  onBack,
}: MainTiyinChatScreenProps) {
  const isIos = platform === 'ios';
  const topInsetClass = isNativeAndroid
    ? 'pt-4'
    : isIos
      ? 'pt-4 sm:pt-[54px]'
      : 'pt-4 sm:pt-[42px]';

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isThinking, setIsThinking] = useState(false);
  const [inputText, setInputText] = useState('');
  const [showClearPill, setShowClearPill] = useState(false);
  const [usedChips, setUsedChips] = useState<string[]>([]);
  const [isMicListening, setIsMicListening] = useState(false);

  const seqRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const speechRecRef = useRef<SpeechRecInstance | null>(null);

  const nextId = () => `msg-${++seqRef.current}`;

  const scrollToBottom = useCallback(() => {
    window.requestAnimationFrame(() => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    });
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, isThinking, scrollToBottom]);

  useEffect(() => {
    return () => {
      if (speechRecRef.current) {
        try {
          speechRecRef.current.stop();
        } catch {
          // Ignore
        }
      }
    };
  }, []);

  const activeCard = cards[activeCardIndex] ?? cards[0];

  const dispatchCommand = useCallback(
    async (commandText: string) => {
      const trimmed = commandText.trim();
      if (!trimmed || !activeCard) return;

      setShowClearPill(false);
      setMessages((prev) => [...prev, { id: nextId(), role: 'user', text: trimmed }]);
      setIsThinking(true);

      try {
        const res = await sendCommandApi({
          source_card_id: activeCard.id,
          command_ru: trimmed,
        });
        setIsThinking(false);

        if (res.kind === 'PENDING_PAYMENT' && res.pending_tx) {
          const pendingTx = res.pending_tx;
          setMessages((prev) => [
            ...prev,
            {
              id: nextId(),
              role: 'assistant',
              kind: 'pending_payment',
              introText: res.summary_ru,
              pendingTx,
              status: 'pending',
            },
          ]);
          return;
        }

        if (res.kind === 'DISAMBIGUATION' && Array.isArray(res.candidates)) {
          setMessages((prev) => [
            ...prev,
            {
              id: nextId(),
              role: 'assistant',
              kind: 'disambiguation',
              introText: res.summary_ru,
              amountTiyin: res.amount_tiyin ?? 0,
              candidates: res.candidates ?? [],
              sourceCardId: activeCard.id,
              resolved: false,
            },
          ]);
          return;
        }

        if (res.kind === 'BILL_SCHEDULE') {
          const billCtx = extractBillContextFromA2Ui(res.a2ui_messages, res.summary_ru);
          setMessages((prev) => [
            ...prev,
            {
              id: nextId(),
              role: 'assistant',
              kind: 'bill_schedule',
              introText: res.summary_ru,
              billCtx,
              status: 'pending',
            },
          ]);
          return;
        }

        const badge =
          res.kind === 'SPEND_REPORT' && typeof res.total_amount_tiyin === 'number'
            ? formatUzs(tiyinToUzs(res.total_amount_tiyin))
            : undefined;

        setMessages((prev) => [
          ...prev,
          {
            id: nextId(),
            role: 'assistant',
            kind: 'text',
            text: res.summary_ru,
            badge,
          },
        ]);
      } catch (err) {
        setIsThinking(false);
        setMessages((prev) => [
          ...prev,
          {
            id: nextId(),
            role: 'assistant',
            kind: 'text',
            text: err instanceof Error ? err.message : 'Не удалось обработать команду',
            isError: true,
          },
        ]);
      }
    },
    [activeCard],
  );

  useEffect(() => {
    if (!initialTrigger) return;
    onConsumeTrigger();
    if (initialTrigger === 'voice_papa') {
      setUsedChips((prev) => (prev.includes('send_papa') ? prev : [...prev, 'send_papa']));
      void dispatchCommand('Скинь 50000 сум папе');
    } else if (initialTrigger === 'daycare') {
      void dispatchCommand('Оплати детский сад 1200000 сум');
    } else if (initialTrigger === 'goals') {
      void dispatchCommand('Напомни платить за интернет 150000 сум 15 числа');
    } else if (initialTrigger === 'spending') {
      void dispatchCommand('Сколько я потратил за месяц?');
    }
  }, [dispatchCommand, initialTrigger, onConsumeTrigger]);

  useEffect(() => {
    if (!initialVoiceCommand) return;
    onConsumeVoiceCommand?.();
    void dispatchCommand(initialVoiceCommand);
  }, [dispatchCommand, initialVoiceCommand, onConsumeVoiceCommand]);

  useEffect(() => {
    let cancelled = false;
    fetchChatFeedApi()
      .then((res) => {
        if (cancelled || !Array.isArray(res.items) || res.items.length === 0) return;
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const additions: ChatMessage[] = res.items
            .slice(0, 3)
            .filter((item) => item.body_text && !existingIds.has(`feed-${item.id}`))
            .map((item) => ({
              id: `feed-${item.id}`,
              role: 'assistant' as const,
              kind: 'text' as const,
              text: item.body_text,
              badge: 'Напоминание',
            }));
          return additions.length > 0 ? [...prev, ...additions] : prev;
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleScanQrInChat = async () => {
    if (isThinking) return;
    try {
      const scan = await startNativeQrScanApi(activeCard?.id);
      if (scan.cancelled || !scan.ok) return;
      const summary = scan.summary_ru || scan.raw_text || scan.raw_qr || 'QR распознан';
      if (scan.raw_text && scan.raw_text.trim().length > 0) {
        void dispatchCommand(scan.raw_text.trim());
      } else {
        void dispatchCommand(summary);
      }
    } catch {
      // Ignore canceled or transient camera errors
    }
  };

  const handleSubmitText = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed || isThinking) return;
    setInputText('');
    void dispatchCommand(trimmed);
  };

  const handleToggleMic = () => {
    if (isThinking) return;
    if (isMicListening && speechRecRef.current) {
      try {
        speechRecRef.current.stop();
      } catch {
        // Ignore
      }
      setIsMicListening(false);
      return;
    }

    const Ctor = getSpeechRecCtor();
    if (!Ctor) {
      void dispatchCommand('Скинь 50000 сум папе');
      return;
    }

    try {
      const rec = new Ctor();
      rec.lang = 'ru-RU';
      rec.interimResults = false;
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript?.trim();
        if (transcript) {
          void dispatchCommand(transcript);
        }
      };
      rec.onerror = () => setIsMicListening(false);
      rec.onend = () => {
        setIsMicListening(false);
        speechRecRef.current = null;
      };
      speechRecRef.current = rec;
      setIsMicListening(true);
      rec.start();
    } catch {
      setIsMicListening(false);
      void dispatchCommand('Скинь 50000 сум папе');
    }
  };

  const handleConfirmPendingPayment = async (msgId: string, pendingTx: ArgonPendingTx) => {
    try {
      const resp = await sendA2UiActionApi({
        name: 'confirm_payment',
        sourceComponentId: 'confirm_btn',
        context: {
          pending_tx_id: pendingTx.id,
          payload_hash: pendingTx.payload_hash,
        },
      });
      if (resp.state) {
        onWalletStateSync(resp.state);
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId && m.role === 'assistant' && m.kind === 'pending_payment'
            ? { ...m, status: 'confirmed', errorText: undefined }
            : m,
        ),
      );
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId && m.role === 'assistant' && m.kind === 'pending_payment'
            ? {
                ...m,
                errorText: err instanceof Error ? err.message : 'Ошибка подтверждения',
              }
            : m,
        ),
      );
    }
  };

  const handleCancelPendingPayment = async (msgId: string, pendingTxId: string) => {
    try {
      await sendA2UiActionApi({
        name: 'cancel_payment',
        sourceComponentId: 'cancel_btn',
        context: { pending_tx_id: pendingTxId },
      });
    } catch {
      // Mark cancelled in UI regardless if already expired
    }
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId && m.role === 'assistant' && m.kind === 'pending_payment'
          ? { ...m, status: 'cancelled' }
          : m,
      ),
    );
  };

  const handleSelectCandidate = async (
    msgId: string,
    cand: ArgonContactCandidate,
    amountTiyin: number,
    sourceCardId: string,
  ) => {
    try {
      const resp = await sendA2UiActionApi({
        name: 'select_contact',
        sourceComponentId: 'candidate_btn',
        context: {
          contact_id: cand.contact_id,
          source_card_id: sourceCardId,
          amount_tiyin: amountTiyin,
          display_name: cand.display_name,
        },
      });
      setMessages((prev) => [
        ...prev.map((m) =>
          m.id === msgId && m.role === 'assistant' && m.kind === 'disambiguation'
            ? { ...m, resolved: true }
            : m,
        ),
        ...(resp.pending_tx
          ? [
              {
                id: nextId(),
                role: 'assistant' as const,
                kind: 'pending_payment' as const,
                introText: resp.summary_ru ?? `Подтвердите перевод для ${cand.display_name}`,
                pendingTx: resp.pending_tx,
                status: 'pending' as const,
              },
            ]
          : []),
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: nextId(),
          role: 'assistant',
          kind: 'text',
          text: err instanceof Error ? err.message : 'Не удалось выбрать контакт',
          isError: true,
        },
      ]);
    }
  };

  const handleConfirmBill = async (msgId: string, billCtx: BillScheduleContext) => {
    try {
      const resp = await sendA2UiActionApi({
        name: 'confirm_bill_schedule',
        sourceComponentId: 'confirm_bill_btn',
        context: {
          title: billCtx.title,
          category: billCtx.category,
          recipient_display: billCtx.recipient_display,
          recipient_token: billCtx.recipient_token,
          amount_tiyin: billCtx.amount_tiyin,
          due_day_of_month: billCtx.due_day_of_month,
        },
      });
      if (resp.state) {
        onWalletStateSync(resp.state);
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId && m.role === 'assistant' && m.kind === 'bill_schedule'
            ? { ...m, status: 'confirmed', errorText: undefined }
            : m,
        ),
      );
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId && m.role === 'assistant' && m.kind === 'bill_schedule'
            ? {
                ...m,
                errorText: err instanceof Error ? err.message : 'Не удалось сохранить напоминание',
              }
            : m,
        ),
      );
    }
  };

  const handleCancelBill = (msgId: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId && m.role === 'assistant' && m.kind === 'bill_schedule'
          ? { ...m, status: 'cancelled' }
          : m,
      ),
    );
  };

  return (
    <div
      data-testid="main-tiyin-chat-screen"
      className="relative flex h-full w-full flex-col bg-[#FFFFFF] overflow-hidden"
    >
      {/* Top Bar */}
      <div
        className={`flex shrink-0 items-center justify-between border-b border-[#F1F1F4] px-4 pb-2.5 ${topInsetClass}`}
      >
        <button
          type="button"
          data-testid="chat-back-btn"
          aria-label="Назад"
          onClick={onBack}
          className="flex h-9 w-9 items-center justify-center rounded-full text-[#111114] transition-colors hover:bg-black/5 active:scale-95 cursor-pointer"
        >
          <ChevronLeft className="h-[21px] w-[21px]" strokeWidth={2} />
        </button>

        <h1 className="text-[15.5px] font-semibold tracking-[-0.02em] text-[#111114]">
          Tiyin
        </h1>

        <button
          type="button"
          data-testid="chat-settings-btn"
          aria-label="Параметры диалога"
          onClick={() => setShowClearPill((prev) => !prev)}
          className="flex h-9 w-9 items-center justify-center rounded-full text-[#111114] transition-colors hover:bg-black/5 active:scale-95 cursor-pointer"
        >
          <Settings className="h-[18px] w-[18px]" strokeWidth={1.85} />
        </button>
      </div>

      {showClearPill && (
        <div className="flex items-center justify-between border-b border-[#F1F1F4] bg-[#FAFAFC] px-5 py-2">
          <span className="text-[12px] text-[#71717A]">Локальное ядро ArgonCore + A2UI</span>
          <button
            type="button"
            onClick={() => {
              setMessages([]);
              setIsThinking(false);
              setShowClearPill(false);
              setUsedChips([]);
            }}
            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#111114] hover:opacity-75 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Очистить чат</span>
          </button>
        </div>
      )}

      {/* Main Message Canvas */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-5 pt-4 pb-3">
        {messages.length === 0 && !isThinking ? (
          <div
            data-testid="chat-empty-greeting"
            className="flex h-full flex-col items-center justify-center pb-10 text-center"
          >
            <RealTiyinCoinImg size={56} />
            <h2 className="mt-4 text-[20px] leading-[26px] font-semibold tracking-[-0.02em] text-[#111114]">
              Добрый день
            </h2>
            <p className="mt-1.5 max-w-[244px] text-[13px] leading-[18px] text-[#71717A]">
              Спросите о расходах, счетах или переведите средства
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {messages.map((msg) => {
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="chat-bubble-pop flex justify-end">
                    <div className="max-w-[82%] rounded-[18px] rounded-br-[6px] bg-[#F2F2F4] px-3.5 py-2.5 text-[13.5px] leading-[18px] text-[#111114]">
                      {msg.text}
                    </div>
                  </div>
                );
              }

              if (msg.kind === 'text') {
                return (
                  <div key={msg.id} className="chat-bubble-pop flex flex-col items-start">
                    <span className="mb-1 text-[11px] font-medium text-[#8A8A93]">Tiyin</span>
                    <p
                      className={`text-[13.5px] leading-[19.5px] ${
                        msg.isError ? 'font-medium text-[#DC2626]' : 'text-[#111114]'
                      }`}
                    >
                      {msg.text}
                    </p>
                    {msg.badge && (
                      <span className="mt-2 inline-flex rounded-full bg-[#FAFAFC] px-3 py-1 text-[12px] font-semibold text-[#111114] ring-1 ring-[#EAEAEF] tabular-nums">
                        {msg.badge}
                      </span>
                    )}
                  </div>
                );
              }

              if (msg.kind === 'pending_payment') {
                const sourceCard =
                  cards.find((c) => c.id === msg.pendingTx.source_card_id) ?? cards[0];
                const sourceTheme = MAIN_BANK_THEMES[sourceCard.bankId];
                const amountUzs = tiyinToUzs(msg.pendingTx.amount_tiyin);

                return (
                  <div
                    key={msg.id}
                    data-testid="chat-inline-transfer-card"
                    className="chat-bubble-pop flex flex-col items-start"
                  >
                    <span className="mb-1 text-[11px] font-medium text-[#8A8A93]">Tiyin</span>
                    <p className="text-[13.5px] leading-[19.5px] text-[#111114]">
                      {msg.introText}
                    </p>

                    <div className="mt-3 w-full rounded-[20px] bg-[#FAFAFC] p-4 ring-1 ring-[#EAEAEF]">
                      {msg.status === 'confirmed' ? (
                        <div
                          data-testid="chat-transfer-confirmed"
                          className="spring-check-pop flex flex-col items-center py-2 text-center"
                        >
                          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#111114] text-white">
                            <Check className="h-5 w-5" strokeWidth={2.5} />
                          </span>
                          <p className="mt-2.5 text-[15px] font-semibold tracking-[-0.015em] text-[#111114]">
                            Перевод выполнен
                          </p>
                          <p className="mt-0.5 text-[12.5px] text-[#71717A] tabular-nums">
                            {formatUzs(amountUzs)} → {msg.pendingTx.recipient_display}
                          </p>
                        </div>
                      ) : msg.status === 'cancelled' ? (
                        <div className="flex items-center justify-center gap-2 py-2 text-[13px] text-[#71717A]">
                          <X className="h-4 w-4" />
                          <span>Платёж отменён</span>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-center justify-between">
                            <p className="text-[12px] font-medium text-[#71717A]">
                              Подтверждение перевода
                            </p>
                            <button
                              type="button"
                              data-testid="chat-cancel-transfer-btn"
                              onClick={() => void handleCancelPendingPayment(msg.id, msg.pendingTx.id)}
                              className="text-[11.5px] font-medium text-[#71717A] hover:text-[#111114] cursor-pointer"
                            >
                              Отмена
                            </button>
                          </div>
                          <p className="mt-0.5 text-[13px] font-medium text-[#111114]">
                            {msg.pendingTx.recipient_display}
                          </p>
                          <p className="mt-1.5 text-[26px] leading-[30px] font-semibold tracking-[-0.03em] text-[#111114] tabular-nums">
                            {formatUzs(amountUzs)}
                          </p>

                          <div
                            data-testid="chat-source-card-row"
                            className="mt-3 flex h-[56px] w-full items-center justify-between rounded-[14px] bg-white px-3 ring-1 ring-[#EAEAEF]"
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <RealBankCardThumb bankId={sourceCard.bankId} size="row" />
                              <div className="min-w-0 text-left">
                                <p className="truncate text-[13px] leading-[16px] font-semibold text-[#111114]">
                                  {sourceCard.label || sourceTheme.fullName} · {sourceCard.last4}
                                </p>
                                <p className="mt-0.5 text-[11.5px] leading-[14px] text-[#71717A] tabular-nums">
                                  Баланс: {formatUzs(sourceCard.balanceUzs)}
                                </p>
                              </div>
                            </div>
                            <ChevronRight className="h-4 w-4 shrink-0 text-[#9CA3AF]" strokeWidth={2} />
                          </div>

                          {msg.errorText && (
                            <p className="mt-2 text-[12px] font-medium text-[#DC2626]">
                              {msg.errorText}
                            </p>
                          )}

                          <HoldToConfirmButton
                            data-testid="chat-confirm-transfer-btn"
                            label="Подтвердить"
                            holdHint="Удерживайте..."
                            completedLabel="Перевод выполнен"
                            onConfirm={() => void handleConfirmPendingPayment(msg.id, msg.pendingTx)}
                            heightClass="h-[44px]"
                            className="mt-3"
                          />
                        </>
                      )}
                    </div>
                  </div>
                );
              }

              if (msg.kind === 'disambiguation') {
                return (
                  <div
                    key={msg.id}
                    data-testid="chat-disambiguation-card"
                    className="chat-bubble-pop flex flex-col items-start"
                  >
                    <span className="mb-1 text-[11px] font-medium text-[#8A8A93]">Tiyin</span>
                    <p className="text-[13.5px] leading-[19.5px] text-[#111114]">
                      {msg.introText}
                    </p>
                    <div className="mt-2.5 flex w-full flex-col gap-2">
                      {msg.candidates.map((cand) => (
                        <button
                          key={cand.contact_id}
                          type="button"
                          disabled={msg.resolved}
                          onClick={() =>
                            void handleSelectCandidate(
                              msg.id,
                              cand,
                              msg.amountTiyin,
                              msg.sourceCardId,
                            )
                          }
                          className="flex h-[46px] w-full items-center justify-between rounded-[14px] bg-[#FAFAFC] px-3.5 text-left ring-1 ring-[#EAEAEF] transition-colors hover:bg-[#F4F4F6] disabled:opacity-50 cursor-pointer"
                        >
                          <span className="text-[13px] font-semibold text-[#111114]">
                            {cand.display_name}
                          </span>
                          <span className="text-[11.5px] text-[#71717A] tabular-nums">
                            {cand.card_pan_masked}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              }

              // bill_schedule
              const billAmountUzs = tiyinToUzs(msg.billCtx.amount_tiyin);
              return (
                <div
                  key={msg.id}
                  data-testid="chat-recurring-widget"
                  className="chat-bubble-pop flex flex-col items-start"
                >
                  <span className="mb-1 text-[11px] font-medium text-[#8A8A93]">Tiyin</span>
                  <p className="text-[13.5px] leading-[19.5px] text-[#111114]">{msg.introText}</p>

                  <div className="mt-3 w-full rounded-[20px] bg-[#FAFAFC] p-4 ring-1 ring-[#EAEAEF]">
                    {msg.status === 'confirmed' ? (
                      <div
                        data-testid="chat-recurring-confirmed"
                        className="spring-check-pop flex flex-col items-center py-2 text-center"
                      >
                        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#111114] text-white">
                          <Check className="h-5 w-5" strokeWidth={2.5} />
                        </span>
                        <p className="mt-2.5 text-[15px] font-semibold text-[#111114]">
                          Автоплатёж сохранён
                        </p>
                        <p className="mt-1 text-[12px] text-[#71717A] tabular-nums">
                          {msg.billCtx.title} · {msg.billCtx.due_day_of_month}-го числа ·{' '}
                          {formatUzs(billAmountUzs)}
                        </p>
                      </div>
                    ) : msg.status === 'cancelled' ? (
                      <div className="flex items-center justify-center gap-2 py-2 text-[13px] text-[#71717A]">
                        <X className="h-4 w-4" />
                        <span>Отменено</span>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center justify-between">
                          <p className="text-[12px] text-[#71717A]">Напоминание о счёте</p>
                          <button
                            type="button"
                            onClick={() => handleCancelBill(msg.id)}
                            className="text-[11.5px] font-medium text-[#71717A] hover:text-[#111114] cursor-pointer"
                          >
                            Отмена
                          </button>
                        </div>
                        <p className="mt-1 text-[14px] font-semibold text-[#111114]">
                          {msg.billCtx.title} · {msg.billCtx.due_day_of_month}-го числа
                        </p>
                        <p className="mt-1 text-[24px] leading-[28px] font-semibold text-[#111114] tabular-nums">
                          {formatUzs(billAmountUzs)}
                        </p>
                        {msg.errorText && (
                          <p className="mt-2 text-[12px] font-medium text-[#DC2626]">
                            {msg.errorText}
                          </p>
                        )}
                        <HoldToConfirmButton
                          data-testid="chat-recurring-confirm-btn"
                          label="Сохранить"
                          holdHint="Удерживайте..."
                          completedLabel="Автоплатёж сохранён"
                          onConfirm={() => void handleConfirmBill(msg.id, msg.billCtx)}
                          heightClass="h-[44px]"
                          className="mt-3"
                        />
                      </>
                    )}
                  </div>
                </div>
              );
            })}

            {isThinking && (
              <div
                data-testid="chat-thinking-indicator"
                className="chat-bubble-pop flex items-center gap-2.5 py-1"
              >
                <RealTiyinCoinImg size={20} spinning />
                <span className="text-[13px] font-medium text-[#71717A]">Думаю...</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 1-Tap Quick-Prompt Chips Above Composer */}
      <div
        className={`no-scrollbar flex shrink-0 items-center overflow-x-auto px-4 transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          usedChips.length >= QUICK_PROMPTS.length
            ? 'h-0 pb-0 pt-0 opacity-0 pointer-events-none'
            : 'gap-1.5 pb-2 pt-1 opacity-100'
        }`}
      >
        {QUICK_PROMPTS.map((chip) => {
          const isUsed = usedChips.includes(chip.id);
          return (
            <button
              key={chip.id}
              type="button"
              data-testid={`chat-chip-${chip.id}`}
              disabled={isThinking || isUsed}
              aria-hidden={isUsed}
              tabIndex={isUsed ? -1 : 0}
              onClick={() => {
                setUsedChips((prev) => (prev.includes(chip.id) ? prev : [...prev, chip.id]));
                void dispatchCommand(chip.raw);
              }}
              className={`shrink-0 overflow-hidden whitespace-nowrap rounded-full text-[11.5px] font-medium transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                isUsed
                  ? 'max-w-0 scale-90 border-0 px-0 py-0 opacity-0 pointer-events-none'
                  : 'max-w-[290px] scale-100 border border-[#E4E4E7] bg-[#FAFAFC] px-3 py-1.5 text-[#111114] opacity-100 hover:bg-[#111114] hover:border-[#111114] hover:text-white active:scale-[0.97] disabled:opacity-50 cursor-pointer'
              }`}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      {/* Rounded Bottom Composer Pill */}
      <form onSubmit={handleSubmitText} className="shrink-0 bg-white px-4 pb-[22px] pt-1">
        <div className="flex h-[46px] items-center gap-2 rounded-full border border-[#E4E4E7] bg-white px-2.5 shadow-[0_2px_10px_rgba(17,17,20,0.04)]">
          <button
            type="button"
            aria-label="Сводка трат"
            onClick={() => void dispatchCommand('Сколько я потратил за месяц?')}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#71717A] transition-colors hover:bg-[#F4F4F5] hover:text-[#111114] cursor-pointer"
          >
            <Plus className="h-[17px] w-[17px]" strokeWidth={1.9} />
          </button>

          {isNativeAndroid && (
            <button
              type="button"
              data-testid="chat-qr-scan-btn"
              aria-label="Сканировать QR или чек"
              onClick={() => void handleScanQrInChat()}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#71717A] transition-colors hover:bg-[#F4F4F5] hover:text-[#111114] cursor-pointer"
            >
              <QrCode className="h-[16px] w-[16px]" strokeWidth={1.9} />
            </button>
          )}

          <input
            type="text"
            data-testid="chat-composer-input"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder={isMicListening ? 'Слушаю голос…' : 'Спросите Tiyin...'}
            aria-label="Спросите Tiyin"
            className="w-full bg-transparent text-[13.5px] text-[#111114] placeholder:text-[#9CA3AF] outline-none"
          />

          {inputText.trim().length > 0 ? (
            <button
              type="submit"
              data-testid="chat-send-btn"
              aria-label="Отправить сообщение"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#111114] text-white transition-transform active:scale-95 cursor-pointer"
            >
              <ArrowUp className="h-4 w-4" strokeWidth={2.2} />
            </button>
          ) : (
            <button
              type="button"
              data-testid="chat-mic-btn"
              aria-label="Голосовая команда"
              onClick={handleToggleMic}
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors cursor-pointer ${
                isMicListening
                  ? 'bg-[#111114] text-[#F3DC8B]'
                  : 'text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#111114]'
              }`}
            >
              <Mic className="h-[17px] w-[17px]" strokeWidth={1.9} />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
