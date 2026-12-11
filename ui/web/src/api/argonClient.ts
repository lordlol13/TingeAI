import type { PaymentNetworkId, ProgressiveBankId } from '../utils/blankCardTextures.ts';
import type { MerchantBrandId } from '../components/main/BrandIcons.tsx';
import {
  MAIN_BANK_THEMES,
  type TransferRecipient,
  type WalletCardAccount,
  type WalletTransaction,
} from '../types/mainApp.ts';

export type ArgonCardNetwork = 'Uzcard' | 'Humo' | 'Visa' | 'Mastercard' | 'Unknown';

export interface ArgonCard {
  id: string;
  pan_masked: string;
  card_last4: string;
  network: ArgonCardNetwork;
  issuer_name: string | null;
  balance_tiyin: number;
  is_default: boolean;
}

export interface ArgonContact {
  id: string;
  display_name: string;
  card_pan_masked: string;
  card_token: string;
  network: ArgonCardNetwork;
  aliases_ru: string[];
}

export interface ArgonTransaction {
  id: string;
  card_last4: string;
  direction: string;
  amount_tiyin: number;
  currency: string;
  category: string;
  merchant_or_recipient: string;
  status: string;
  occurred_at: number;
}

export interface ArgonRecurringBill {
  id: string;
  title: string;
  category: string;
  recipient_display: string;
  recipient_token: string;
  expected_amount_tiyin: number;
  due_day_of_month: number;
  next_due_at: number;
  last_paid_at: number | null;
}

export interface ArgonWalletState {
  demo_mode: boolean;
  rail_mode?: 'DEMO' | 'SMART_HANDOFF';
  privacy_context_shared: boolean;
  total_balance_tiyin: number;
  cards: ArgonCard[];
  contacts: ArgonContact[];
  transactions: ArgonTransaction[];
  recurring_bills: ArgonRecurringBill[];
}

export interface ArgonAiModelInfo {
  id: string;
  filename: string;
  size_bytes: number;
  downloaded: boolean;
}

export interface ArgonAiStatus {
  is_native_android: boolean;
  llm_status: 'not_loaded' | 'loading' | 'ready' | 'failed';
  loaded_model_id: string | null;
  llm_error: string | null;
  recommended_model_id: string | null;
  available_models: ArgonAiModelInfo[];
  download_state: 'idle' | 'downloading' | 'verifying' | 'ready' | 'error';
  download_model_id: string | null;
  downloaded_bytes: number;
  total_bytes: number;
  download_error: string | null;
  network_state: 'UNMETERED' | 'METERED' | 'OFFLINE' | 'UNKNOWN';
  storage_available_bytes: number;
  storage_required_bytes: number;
  storage_sufficient: boolean;
  cloud_configured: boolean;
  cloud_base_url: string;
  cloud_model: string;
  cloud_key_masked: string;
}

export interface ArgonPendingTx {
  id: string;
  source_origin: string;
  source_card_id: string;
  recipient_contact_id: string | null;
  recipient_display: string;
  recipient_token: string;
  amount_tiyin: number;
  currency: string;
  requires_biometric: boolean;
  payload_hash: string;
  status: string;
  created_at: number;
  expires_at: number;
}

export interface ArgonContactCandidate {
  contact_id: string;
  display_name: string;
  card_pan_masked: string;
  network: ArgonCardNetwork;
}

export interface ArgonCommandResponse {
  kind:
    | 'PENDING_PAYMENT'
    | 'SPEND_REPORT'
    | 'DISAMBIGUATION'
    | 'BILL_SCHEDULE'
    | 'AI_REPLY'
    | 'NEEDS_CLARIFICATION';
  summary_ru: string;
  pending_tx?: ArgonPendingTx;
  category?: string;
  total_amount_tiyin?: number;
  alias?: string;
  candidates?: ArgonContactCandidate[];
  amount_tiyin?: number;
  request_id?: string | null;
  model?: string | null;
  a2ui_messages?: unknown[];
}

export interface ArgonA2UiActionResponse {
  ok?: boolean;
  kind?: string;
  summary_ru?: string;
  pending_tx?: ArgonPendingTx;
  bill?: ArgonRecurringBill;
  receipt?: {
    transaction_id: string;
    pending_tx_id: string;
    amount_tiyin: number;
    new_balance_tiyin: number;
    executed_at: number;
  };
  state?: ArgonWalletState;
  a2ui_messages?: unknown[];
}

export interface ArgonAnalyticsResponse {
  categories: Array<{
    category: string;
    total_amount_tiyin: number;
    tx_count: number;
  }>;
  total_income_tiyin: number;
  total_spend_tiyin: number;
  weekly_spend: Array<{
    id: string;
    label: string;
    amount_tiyin: number;
  }>;
}

export function tiyinToUzs(tiyin: number): number {
  return Math.round(tiyin / 100);
}

export function uzsToTiyin(uzs: number): number {
  return Math.round(uzs * 100);
}

export function mapArgonNetwork(network: ArgonCardNetwork): PaymentNetworkId {
  switch (network) {
    case 'Visa':
      return 'visa';
    case 'Mastercard':
      return 'mastercard';
    case 'Humo':
      return 'humo';
    case 'Uzcard':
      return 'uzcard';
    default:
      return 'visa';
  }
}

export function mapArgonBankId(
  issuerName: string | null | undefined,
  network: ArgonCardNetwork,
): ProgressiveBankId {
  const lower = (issuerName ?? '').toLowerCase();
  if (lower.includes('uzum')) return 'uzum';
  if (lower.includes('monix')) return 'monix';
  if (lower.includes('avo') || lower.includes('kapital')) return 'avo';
  if (lower.includes('tez')) return 'tez';
  if (lower.includes('tbc')) return 'tbc';
  if (lower.includes('humo')) return 'humo';
  if (lower.includes('uzcard')) return 'uzcard';

  if (network === 'Humo') return 'humo';
  if (network === 'Uzcard') return 'uzcard';
  if (network === 'Mastercard') return 'avo';
  return 'uzum';
}

export function cleanIssuerLabel(
  issuerName: string | null | undefined,
  bankId: ProgressiveBankId,
): string {
  const cleaned = (issuerName ?? '').replace(/\(TEST_DATA\)/gi, '').trim();
  if (cleaned.length > 0) return cleaned;
  return MAIN_BANK_THEMES[bankId].shortName;
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'T';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
}

export function mapArgonCardToWalletCard(card: ArgonCard): WalletCardAccount {
  const bankId = mapArgonBankId(card.issuer_name, card.network);
  const network = mapArgonNetwork(card.network);
  const label = cleanIssuerLabel(card.issuer_name, bankId);
  return {
    id: card.id,
    bankId,
    network,
    label,
    last4: card.card_last4,
    cardNumber: card.pan_masked,
    balanceUzs: tiyinToUzs(card.balance_tiyin),
    monthlyDeltaText: `${label} · •••• ${card.card_last4}`,
    isDefault: card.is_default,
  };
}

export function mapArgonContactToRecipient(contact: ArgonContact): TransferRecipient {
  return {
    id: contact.id,
    name: contact.display_name,
    initials: getInitials(contact.display_name),
    cardMask: contact.card_pan_masked,
    network: mapArgonNetwork(contact.network),
  };
}

function inferMerchantBrand(merchant: string, category: string, direction: string): MerchantBrandId {
  const lower = merchant.toLowerCase();
  const catLower = category.toLowerCase();
  if (lower.includes('korzinka')) return 'korzinka';
  if (lower.includes('яндекс') || lower.includes('yandex')) return 'yandex_go';
  if (lower.includes('uztelecom') || lower.includes('uzonline')) return 'uztelecom';
  if (lower.includes('evos')) return 'evos';
  if (lower.includes('детск') || lower.includes('сад') || catLower.includes('education')) {
    return 'daycare';
  }
  if (direction === 'INFLOW' && (lower.includes('пополн') || lower.includes('зарплат'))) {
    return 'salary_tiyin';
  }
  return 'contact';
}

function getLocalDayStartEpoch(epochSec: number): number {
  const d = new Date(epochSec * 1000);
  d.setHours(0, 0, 0, 0);
  return Math.floor(d.getTime() / 1000);
}

export function mapArgonTxToWalletTx(
  tx: ArgonTransaction,
  cards: WalletCardAccount[],
  nowEpochSec = Math.floor(Date.now() / 1000),
): WalletTransaction {
  const matchedCard = cards.find((c) => c.last4 === tx.card_last4) ?? cards[0];
  const isInflow = tx.direction.toUpperCase() === 'INFLOW';
  const amountUzs = tiyinToUzs(tx.amount_tiyin) * (isInflow ? 1 : -1);

  const txDayStart = getLocalDayStartEpoch(tx.occurred_at);
  const todayStart = getLocalDayStartEpoch(nowEpochSec);
  const diffDays = Math.round((todayStart - txDayStart) / 86_400);
  const group: WalletTransaction['group'] =
    diffDays <= 0 ? 'Сегодня' : diffDays === 1 ? 'Вчера' : 'Ранее';

  const dt = new Date(tx.occurred_at * 1000);
  const time = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(
    2,
    '0',
  )}`;

  const brand = inferMerchantBrand(tx.merchant_or_recipient, tx.category, tx.direction);
  return {
    id: tx.id,
    cardId: matchedCard?.id ?? tx.card_last4,
    group,
    merchant: tx.merchant_or_recipient,
    status: isInflow ? 'Получено' : 'Оплачено',
    time,
    amountUzs,
    brand,
    initials: brand === 'contact' ? getInitials(tx.merchant_or_recipient) : undefined,
    category: tx.category,
    occurredAt: tx.occurred_at,
  };
}

interface NativeAndroidBridge {
  request(reqId: string, method: string, path: string, bodyJson: string): void;
  onUiReady?: () => void;
  reportUiError?: (message: string) => void;
}

interface PendingNativeCall {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: number;
}

declare global {
  interface Window {
    __TIYIN_NATIVE__?: NativeAndroidBridge;
    __tiyinNativeResolve?: (reqId: string, status: number, bodyJson: string) => void;
    __tiyinNativeVoiceEvent?: (eventType: 'partial' | 'final' | 'error', text: string) => void;
    __tiyinNativeAiEvent?: (statusJson: string) => void;
    __tiyinHandleBack?: () => 'handled' | 'exit';
  }
}

const pendingNativeCalls = new Map<string, PendingNativeCall>();
let nativeReqSeq = 0;

if (typeof window !== 'undefined') {
  window.__tiyinNativeResolve = (reqId: string, status: number, bodyJson: string) => {
    const entry = pendingNativeCalls.get(reqId);
    if (!entry) return;
    pendingNativeCalls.delete(reqId);
    window.clearTimeout(entry.timer);

    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = bodyJson ? (JSON.parse(bodyJson) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }

    if (status < 200 || status >= 300) {
      const errMsg =
        parsed && typeof parsed.error === 'string' && parsed.error.trim().length > 0
          ? parsed.error
          : `Ошибка ядра (${status})`;
      entry.reject(new Error(errMsg));
      return;
    }
    entry.resolve(parsed);
  };
}

export function isNativeAndroidBridge(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.__TIYIN_NATIVE__?.request === 'function'
  );
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  if (isNativeAndroidBridge()) {
    const bridge = window.__TIYIN_NATIVE__!;
    const method = (init?.method ?? 'GET').toUpperCase();
    const bodyJson = typeof init?.body === 'string' ? init.body : '';
    const reqId = `nat-${++nativeReqSeq}-${Date.now()}`;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        pendingNativeCalls.delete(reqId);
        reject(new Error('Превышено время ожидания ответа ArgonCore'));
      }, 30_000);
      pendingNativeCalls.set(reqId, {
        resolve: resolve as (val: unknown) => void,
        reject,
        timer,
      });
      try {
        bridge.request(reqId, method, path, bodyJson);
      } catch (err) {
        pendingNativeCalls.delete(reqId);
        window.clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  const resp = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  let body: Record<string, unknown> | null = null;
  try {
    body = (await resp.json()) as Record<string, unknown>;
  } catch {
    body = null;
  }
  if (!resp.ok) {
    const errMsg =
      body && typeof body.error === 'string' && body.error.trim().length > 0
        ? body.error
        : `Ошибка сервера (${resp.status})`;
    throw new Error(errMsg);
  }
  return body as T;
}

export function fetchWalletState(): Promise<ArgonWalletState> {
  return apiRequest<ArgonWalletState>('/api/state', { method: 'GET' });
}

export function selectActiveCard(cardId: string): Promise<{
  active_card: ArgonCard;
  state: ArgonWalletState;
}> {
  return apiRequest('/api/select-card', {
    method: 'POST',
    body: JSON.stringify({ card_id: cardId }),
  });
}

export function addUserCardApi(payload: {
  raw_pan: string;
  initial_balance_tiyin?: number;
  is_default?: boolean;
}): Promise<{ card: ArgonCard; state: ArgonWalletState }> {
  return apiRequest('/api/cards', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function deleteUserCardApi(cardId: string): Promise<{ ok: boolean; state: ArgonWalletState }> {
  return apiRequest('/api/cards/delete', {
    method: 'POST',
    body: JSON.stringify({ card_id: cardId }),
  });
}

export function topUpCardApi(payload: {
  card_id: string;
  amount_tiyin: number;
  sender_display?: string;
}): Promise<{
  receipt: {
    transaction_id: string;
    amount_tiyin: number;
    new_balance_tiyin: number;
    executed_at: number;
  };
  state: ArgonWalletState;
}> {
  return apiRequest('/api/topup', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function executeTransferApi(payload: {
  source_card_id: string;
  contact_id: string;
  amount_tiyin: number;
  note?: string;
}): Promise<{
  receipt: {
    transaction_id: string;
    pending_tx_id: string;
    amount_tiyin: number;
    new_balance_tiyin: number;
    executed_at: number;
  };
  state: ArgonWalletState;
}> {
  return apiRequest('/api/transfer', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function addContactApi(payload: {
  display_name: string;
  raw_card_pan: string;
  aliases_ru?: string[];
}): Promise<{ contact: ArgonContact; state: ArgonWalletState }> {
  return apiRequest('/api/contacts', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function createBillApi(payload: {
  title: string;
  category?: string;
  recipient_display?: string;
  amount_tiyin: number;
  due_day_of_month: number;
}): Promise<{ bill: ArgonRecurringBill; state: ArgonWalletState }> {
  return apiRequest('/api/bills', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchAnalyticsApi(): Promise<ArgonAnalyticsResponse> {
  return apiRequest<ArgonAnalyticsResponse>('/api/analytics', { method: 'GET' });
}

export function sendCommandApi(payload: {
  source_card_id: string;
  command_ru: string;
}): Promise<ArgonCommandResponse> {
  return apiRequest<ArgonCommandResponse>('/api/command', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function sendA2UiActionApi(payload: {
  name: string;
  surfaceId?: string;
  sourceComponentId?: string;
  context: Record<string, unknown>;
}): Promise<ArgonA2UiActionResponse> {
  return apiRequest<ArgonA2UiActionResponse>('/api/a2ui/action', {
    method: 'POST',
    body: JSON.stringify({
      userAction: {
        name: payload.name,
        surfaceId: payload.surfaceId ?? 'assistant_proposal',
        sourceComponentId: payload.sourceComponentId ?? payload.name,
        timestamp: new Date().toISOString(),
        context: payload.context,
      },
    }),
  });
}

export function startNativeVoiceApi(): Promise<{ ok: boolean; mode: string; error?: string }> {
  return apiRequest<{ ok: boolean; mode: string; error?: string }>('/api/voice/start', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function stopNativeVoiceApi(): Promise<{ ok: boolean; transcript?: string }> {
  return apiRequest<{ ok: boolean; transcript?: string }>('/api/voice/stop', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function setRailModeApi(mode: 'DEMO' | 'SMART_HANDOFF'): Promise<{
  ok: boolean;
  rail_mode: 'DEMO' | 'SMART_HANDOFF';
  demo_mode: boolean;
  state: ArgonWalletState;
}> {
  return apiRequest('/api/rail-mode', {
    method: 'POST',
    body: JSON.stringify({ mode }),
  });
}

export function fetchAiStatusApi(): Promise<ArgonAiStatus> {
  return apiRequest<ArgonAiStatus>('/api/ai/status', { method: 'GET' });
}

export function startAiModelDownloadApi(payload: {
  model_id?: string;
  allow_metered?: boolean;
}): Promise<ArgonAiStatus> {
  return apiRequest<ArgonAiStatus>('/api/ai/download', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function cancelAiModelDownloadApi(): Promise<ArgonAiStatus> {
  return apiRequest<ArgonAiStatus>('/api/ai/download/cancel', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function loadAiModelApi(): Promise<ArgonAiStatus> {
  return apiRequest<ArgonAiStatus>('/api/ai/load', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function unloadAiModelApi(): Promise<ArgonAiStatus> {
  return apiRequest<ArgonAiStatus>('/api/ai/unload', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function saveCloudAiConfigApi(payload: {
  api_key?: string;
  base_url?: string;
  model?: string;
}): Promise<ArgonAiStatus> {
  return apiRequest<ArgonAiStatus>('/api/ai/cloud-config', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
