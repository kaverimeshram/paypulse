import type {
  AssetMeta,
  AssetSymbol,
  ChannelState,
  HealthInfo,
  SettlementReceipt,
  SignedVoucher,
} from './types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');

function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

export async function fetchHealth(): Promise<HealthInfo> {
  const res = await fetch(apiUrl('/api/health'));
  if (!res.ok) throw new Error(`Health check failed (HTTP ${res.status})`);
  return res.json() as Promise<HealthInfo>;
}

export async function fetchAssets(): Promise<AssetMeta[]> {
  const res = await fetch(apiUrl('/api/assets'));
  if (!res.ok) throw new Error(`Failed to fetch assets (HTTP ${res.status})`);
  const data = (await res.json()) as { assets: AssetMeta[] };
  return data.assets;
}

export interface ApiErrorDetails {
  message: string;
  code?: string;
  asset?: string;
  buyerAddress?: string;
  requiredAmount?: number;
  availableAmount?: number;
  canFallbackToSandbox?: boolean;
}

export class ApiError extends Error {
  readonly code?: string;
  readonly asset?: string;
  readonly buyerAddress?: string;
  readonly requiredAmount?: number;
  readonly availableAmount?: number;
  readonly canFallbackToSandbox: boolean;

  constructor(details: ApiErrorDetails) {
    super(details.message);
    this.name = 'ApiError';
    this.code = details.code;
    this.asset = details.asset;
    this.buyerAddress = details.buyerAddress;
    this.requiredAmount = details.requiredAmount;
    this.availableAmount = details.availableAmount;
    this.canFallbackToSandbox = Boolean(details.canFallbackToSandbox);
  }
}

export async function openChannel(params: {
  asset: AssetSymbol;
  depositAmount: number;
  forceSandbox?: boolean;
}): Promise<ChannelState> {
  const res = await fetch(apiUrl('/api/channel/open'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = (await res.json()) as {
    channel?: ChannelState;
    error?: string;
    code?: string;
    asset?: string;
    buyerAddress?: string;
    requiredAmount?: number;
    availableAmount?: number;
    canFallbackToSandbox?: boolean;
  };
  if (!res.ok || !data.channel) {
    throw new ApiError({
      message: data.error ?? `Failed to open channel (HTTP ${res.status})`,
      code: data.code,
      asset: data.asset,
      buyerAddress: data.buyerAddress,
      requiredAmount: data.requiredAmount,
      availableAmount: data.availableAmount,
      canFallbackToSandbox: data.canFallbackToSandbox,
    });
  }
  return data.channel;
}

export function buildStreamUrl(params: {
  channelId: string;
  prompt: string;
  asset: AssetSymbol;
}): string {
  const qs = new URLSearchParams({
    channelId: params.channelId,
    prompt: params.prompt,
    asset: params.asset,
  });
  return apiUrl(`/api/stream?${qs.toString()}`);
}

export async function stopChannel(channelId: string): Promise<{
  stopped: boolean;
  frozenVoucher: SignedVoucher | null;
  channel: ChannelState;
}> {
  const res = await fetch(apiUrl('/api/channel/stop'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channelId }),
  });
  const data = (await res.json()) as {
    stopped?: boolean;
    frozenVoucher?: SignedVoucher | null;
    channel?: ChannelState;
    error?: string;
  };
  if (!res.ok || !data.channel) {
    throw new Error(data.error ?? `Failed to stop stream (HTTP ${res.status})`);
  }
  return {
    stopped: Boolean(data.stopped),
    frozenVoucher: data.frozenVoucher ?? null,
    channel: data.channel,
  };
}

export async function settleChannel(channelId: string): Promise<{
  receipt: SettlementReceipt;
  channel: ChannelState;
}> {
  const res = await fetch(apiUrl('/api/channel/settle'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channelId }),
  });
  const data = (await res.json()) as {
    receipt?: SettlementReceipt;
    channel?: ChannelState;
    error?: string;
  };
  if (!res.ok || !data.receipt || !data.channel) {
    throw new Error(data.error ?? `Settlement failed (HTTP ${res.status})`);
  }
  return { receipt: data.receipt, channel: data.channel };
}

export async function verifyVoucher(voucher: SignedVoucher): Promise<boolean> {
  const res = await fetch(apiUrl('/api/voucher/verify'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      publicKeyHex: voucher.publicKeyHex,
      messageHex: voucher.messageHex,
      signatureHex: voucher.signatureHex,
    }),
  });
  if (!res.ok) return false;
  const data = (await res.json()) as { verified?: boolean };
  return Boolean(data.verified);
}

export function formatMoney(amount: number, currencySign = '$', decimals = 6): string {
  return `${currencySign}${amount.toFixed(decimals)}`;
}

export function truncateMiddle(value: string, start = 6, end = 6): string {
  if (!value || value.length <= start + end + 3) return value;
  return `${value.slice(0, start)}…${value.slice(-end)}`;
}
