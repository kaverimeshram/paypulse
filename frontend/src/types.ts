export type AssetSymbol = 'XLM' | 'USDC';

export type ChannelStatus = 'open' | 'streaming' | 'frozen' | 'settled' | 'timeout';

export interface AssetMeta {
  symbol: AssetSymbol;
  name: string;
  currencySign: string;
  pricePerToken: number;
  pricePerTokenStroops: string;
  decimals: number;
  sacAddress: string;
  accentHex: string;
  description: string;
}

export interface SignedVoucher {
  nonce: number;
  channelId: string;
  onChainChannelId: string;
  asset: AssetSymbol;
  tokenCount: number;
  cumulativeCost: number;
  amountStroops: string;
  deltaTokens: number;
  timestamp: string;
  networkIdHex: string;
  messageHex: string;
  signatureHex: string;
  publicKeyHex: string;
  verified: boolean;
  signer: 'client' | 'server-test';
}

export interface UpstreamUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export type BillingBasis =
  | 'upstream-completion-tokens'
  | 'rolling-voucher-floor'
  | 'streamed-chunks';

/** `paypulse`: shared PayPulse contract. `mpp`: Stellar's reference one-way-channel (MPP channel mode). */
export type ChannelProtocol = 'paypulse' | 'mpp';

export interface ChannelState {
  channelId: string;
  protocol: ChannelProtocol;
  /** MPP mode: the one-way-channel factory that deployed `contractId`. */
  factoryId: string | null;
  onChainChannelId: string;
  asset: AssetSymbol;
  buyerAddress: string;
  buyerPublicKeyHex: string;
  providerAddress: string;
  tokenAddress: string;
  contractId: string;
  network: 'stellar-testnet';
  mode: 'testnet-sandbox' | 'testnet-live';
  nonCustodial: boolean;
  depositAmount: number;
  depositStroops: string;
  spentAmount: number;
  spentStroops: string;
  remainingAmount: number;
  remainingStroops: string;
  tokenCount: number;
  acknowledgedTokens: number;
  elapsedSeconds: number;
  pricePerToken: number;
  expiryLedger: number;
  status: ChannelStatus;
  vouchers: SignedVoucher[];
  latestVoucher: SignedVoucher | null;
  llmSource: 'upstream' | 'simulator';
  llmModel: string;
  upstreamUsage: UpstreamUsage | null;
  frozenAt: string | null;
  settledAt: string | null;
  openTxHash: string | null;
  openExplorerUrl: string | null;
  txHash: string | null;
  explorerUrl: string | null;
  receiptDigest: string | null;
  createdAt: string;
  /** Bearer token for this channel; only present in the open response. */
  accessToken?: string;
}

export interface SettlementReceipt {
  channelId: string;
  onChainChannelId: string;
  asset: AssetSymbol;
  currencySign: string;
  buyerAddress: string;
  providerAddress: string;
  contractId: string;
  mode: 'testnet-sandbox' | 'testnet-live';
  nonCustodial: boolean;
  depositAmount: number;
  earnedAmount: number;
  earnedStroops: string;
  refundedAmount: number;
  refundedStroops: string;
  tokensDelivered: number;
  acknowledgedTokens: number;
  llmSource: 'upstream' | 'simulator';
  llmModel: string;
  upstreamUsage: UpstreamUsage | null;
  billingBasis: BillingBasis;
  elapsedSeconds: number;
  voucherCount: number;
  finalNonce: number;
  finalMessageHex: string;
  finalSignatureHex: string;
  signatureVerified: boolean;
  settlementRatioLabel: string;
  estimatedSingleTxFeeUnits: number;
  estimatedNaiveFeesUnits: number;
  feeSavingsPercent: number;
  openTxHash: string | null;
  openExplorerUrl: string | null;
  txHash: string | null;
  explorerUrl: string | null;
  receiptDigest: string;
  ledgerSequence: number;
  settledAt: string;
}

export interface HealthInfo {
  ok: boolean;
  service: string;
  network: string;
  networkPassphrase: string;
  mode: 'testnet-sandbox' | 'testnet-live';
  contractId: string;
  providerAddress: string;
  voucherIntervalTokens: number;
  realLlmEnabled: boolean;
  llmSource: 'upstream' | 'simulator';
  llmModel: string;
  nonCustodialSupported: boolean;
  assets: AssetSymbol[];
}
