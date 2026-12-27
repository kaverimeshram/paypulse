import type {
  AssetMeta,
  AssetSymbol,
  ChannelProtocol,
  ChannelState,
  HealthInfo,
  SettlementReceipt,
  SignedVoucher,
} from './types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');

export function apiUrl(path: string): string {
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

async function parseErrorResponse(res: Response, fallback: string): Promise<ApiError> {
  try {
    const data = (await res.json()) as {
      error?: string;
      code?: string;
      asset?: string;
      buyerAddress?: string;
      requiredAmount?: number;
      availableAmount?: number;
      canFallbackToSandbox?: boolean;
    };
    return new ApiError({
      message: data.error ?? `${fallback} (HTTP ${res.status})`,
      code: data.code,
      asset: data.asset,
      buyerAddress: data.buyerAddress,
      requiredAmount: data.requiredAmount,
      availableAmount: data.availableAmount,
      canFallbackToSandbox: data.canFallbackToSandbox,
    });
  } catch {
    return new ApiError({ message: `${fallback} (HTTP ${res.status})` });
  }
}

export async function fundViaFriendbot(address: string): Promise<void> {
  const res = await fetch(apiUrl('/api/testnet/friendbot'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address }),
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Friendbot funding failed');
  }
}

export async function prepareOpenChannel(params: {
  asset: AssetSymbol;
  depositAmount: number;
  buyerAddress: string;
  buyerPublicKeyHex: string;
  protocol: ChannelProtocol;
}): Promise<{
  draftId: string;
  unsignedXdr: string;
  networkPassphrase: string;
  expiryLedger: number;
}> {
  const res = await fetch(apiUrl('/api/channel/prepare-open'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Failed to prepare channel open');
  }
  return res.json() as Promise<{
    draftId: string;
    unsignedXdr: string;
    networkPassphrase: string;
    expiryLedger: number;
  }>;
}

export async function submitSignedOpen(params: {
  draftId: string;
  signedXdr: string;
}): Promise<ChannelState> {
  const res = await fetch(apiUrl('/api/channel/submit-open'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Failed to submit signed open transaction');
  }
  const data = (await res.json()) as { channel: ChannelState };
  return data.channel;
}

export async function openSandboxChannel(params: {
  asset: AssetSymbol;
  depositAmount: number;
  buyerAddress: string;
  buyerPublicKeyHex: string;
  protocol: ChannelProtocol;
}): Promise<ChannelState> {
  const res = await fetch(apiUrl('/api/channel/open'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...params, forceSandbox: true }),
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Failed to open sandbox channel');
  }
  const data = (await res.json()) as { channel: ChannelState };
  return data.channel;
}

function authJson(accessToken: string): Record<string, string> {
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` };
}

/** Opens the metered SSE stream. The prompt goes in the body, never the URL. */
export async function openStream(params: {
  channelId: string;
  prompt: string;
  accessToken: string;
  signal: AbortSignal;
}): Promise<Response> {
  return fetch(apiUrl('/api/stream'), {
    method: 'POST',
    headers: { ...authJson(params.accessToken), Accept: 'text/event-stream' },
    body: JSON.stringify({ channelId: params.channelId, prompt: params.prompt }),
    signal: params.signal,
  });
}

export async function submitClientVoucher(params: {
  channelId: string;
  nonce: number;
  amountStroops: string;
  signatureHex: string;
  tokenCount: number;
}): Promise<{ voucher: SignedVoucher; channel: ChannelState }> {
  const res = await fetch(apiUrl('/api/channel/voucher'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Failed to verify client voucher');
  }
  return res.json() as Promise<{ voucher: SignedVoucher; channel: ChannelState }>;
}

export async function fetchVoucherChallenge(channelId: string): Promise<{
  nextNonce: number;
  amountStroops: string;
  messageHex: string;
  tokenCount: number;
}> {
  const res = await fetch(apiUrl(`/api/channel/${encodeURIComponent(channelId)}/challenge`));
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Failed to fetch voucher challenge');
  }
  return res.json() as Promise<{
    nextNonce: number;
    amountStroops: string;
    messageHex: string;
    tokenCount: number;
  }>;
}

export async function stopChannel(channelId: string, accessToken: string): Promise<{
  stopped: boolean;
  frozenVoucher: SignedVoucher | null;
  channel: ChannelState;
}> {
  const res = await fetch(apiUrl('/api/channel/stop'), {
    method: 'POST',
    headers: authJson(accessToken),
    body: JSON.stringify({ channelId }),
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Failed to stop stream');
  }
  const data = (await res.json()) as {
    stopped?: boolean;
    frozenVoucher?: SignedVoucher | null;
    channel: ChannelState;
  };
  return {
    stopped: Boolean(data.stopped),
    frozenVoucher: data.frozenVoucher ?? null,
    channel: data.channel,
  };
}

export async function settleChannel(params: {
  channelId: string;
  accessToken: string;
  finalClientVoucher?: {
    nonce: number;
    amountStroops: string;
    signatureHex: string;
    tokenCount: number;
  };
}): Promise<{
  receipt: SettlementReceipt;
  channel: ChannelState;
}> {
  const { accessToken, ...body } = params;
  const res = await fetch(apiUrl('/api/channel/settle'), {
    method: 'POST',
    headers: authJson(accessToken),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Settlement failed');
  }
  return res.json() as Promise<{ receipt: SettlementReceipt; channel: ChannelState }>;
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

export function formatMoney(amount: number, currencySign: string, decimals = 5, assetSymbol?: string): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const formatted = `${currencySign}${safe.toFixed(decimals)}`;
  return currencySign || !assetSymbol ? formatted : `${formatted} ${assetSymbol}`;
}

export function truncateMiddle(value: string, head = 6, tail = 6): string {
  if (!value || value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}
