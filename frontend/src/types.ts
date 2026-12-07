export type AssetSymbol = 'USDC' | 'EURC' | 'USDT0';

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
}

export interface ChannelState {
  channelId: string;
  onChainChannelId: string;
  asset: AssetSymbol;
  buyerAddress: string;
  buyerPublicKeyHex: string;
  providerAddress: string;
  tokenAddress: string;
  contractId: string;
  network: 'stellar-testnet';
  mode: 'testnet-sandbox' | 'testnet-live';
  depositAmount: number;
  depositStroops: string;
  spentAmount: number;
  spentStroops: string;
  remainingAmount: number;
  remainingStroops: string;
  tokenCount: number;
  elapsedSeconds: number;
  pricePerToken: number;
  expiryLedger: number;
  status: ChannelStatus;
  vouchers: SignedVoucher[];
  latestVoucher: SignedVoucher | null;
  frozenAt: string | null;
  settledAt: string | null;
  txHash: string | null;
  explorerUrl: string | null;
  createdAt: string;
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
  depositAmount: number;
  earnedAmount: number;
  earnedStroops: string;
  refundedAmount: number;
  refundedStroops: string;
  tokensDelivered: number;
  elapsedSeconds: number;
  voucherCount: number;
  finalNonce: number;
  finalSignatureHex: string;
  signatureVerified: boolean;
  settlementRatioLabel: string;
  estimatedSingleTxFeeUsd: number;
  estimatedNaiveFeesUsd: number;
  feeSavingsPercent: number;
  txHash: string;
  explorerUrl: string;
  ledgerSequence: number;
  settledAt: string;
}

export interface HealthInfo {
  ok: boolean;
  service: string;
  network: string;
  mode: 'testnet-sandbox' | 'testnet-live';
  contractId: string;
  providerAddress: string;
  voucherIntervalTokens: number;
  realLlmEnabled: boolean;
  assets: AssetSymbol[];
}
