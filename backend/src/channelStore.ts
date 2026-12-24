import crypto from 'node:crypto';
import {
  getAssetConfig,
  stroopsToUnits,
  unitsToStroops,
  VOUCHER_INTERVAL_TOKENS,
} from './assets.js';
import {
  buildVoucherMessage,
  computeNetworkId,
  ed25519PublicKeyToStellarAddress,
  generateEd25519Keypair,
  keypairFromSeedHex,
  signVoucherPayload,
  STELLAR_TESTNET_PASSPHRASE,
  verifyVoucherSignature,
  type Ed25519Keypair,
} from './crypto.js';
import {
  ESTIMATED_TX_FEE_USD,
  getConfiguredProviderPublicKey,
  getContractId,
  getSimulatedCurrentLedger,
  getStellarMode,
  isLiveTestnetConfigured,
  submitOpenChannelTransaction,
  submitSettlementTransaction,
} from './stellar.js';
import type {
  AssetSymbol,
  ChannelState,
  SettlementReceipt,
  SignedVoucher,
} from './types.js';

interface InternalChannelRecord {
  state: ChannelState;
  buyerKeypair: Ed25519Keypair;
  networkId: Buffer;
  onChainChannelIdBig: bigint;
  depositStroopsBig: bigint;
  spentStroopsBig: bigint;
  lastVoucherTokenCount: number;
  nonce: number;
  streamStartedAtMs: number | null;
  accumulatedElapsedMs: number;
  activeAbortController: AbortController | null;
}

export class ChannelStore {
  private readonly channels = new Map<string, InternalChannelRecord>();
  private readonly providerKeypair: Ed25519Keypair;
  private readonly providerAddress: string;
  private readonly networkId: Buffer;
  private nextOnChainId = 1n;

  constructor() {
    this.networkId = computeNetworkId(
      process.env.STELLAR_NETWORK_PASSPHRASE ?? STELLAR_TESTNET_PASSPHRASE,
    );
    const providerSeed = process.env.PROVIDER_ED25519_SEED_HEX;
    this.providerKeypair = providerSeed
      ? keypairFromSeedHex(providerSeed)
      : generateEd25519Keypair();
    this.providerAddress =
      getConfiguredProviderPublicKey() ??
      ed25519PublicKeyToStellarAddress(this.providerKeypair.publicKeyRaw);
  }

  getProviderAddress(): string {
    return getConfiguredProviderPublicKey() ?? this.providerAddress;
  }

  getNetworkIdHex(): string {
    return this.networkId.toString('hex');
  }

  /**
   * Opens a channel in `testnet-live` mode (submitting `open_channel_with_key`
   * to Soroban Testnet RPC) when configured, or falls back cleanly to
   * `testnet-sandbox` mode when env vars are absent.
   */
  async openChannelAsync(input: {
    asset?: string;
    depositAmount?: number;
    buyerAddress?: string;
    buyerSeedHex?: string;
    expiryOffsetLedgers?: number;
    forceSandbox?: boolean;
  }): Promise<ChannelState> {
    if (input.forceSandbox || !isLiveTestnetConfigured()) {
      return this.openChannel({ ...input, forceSandbox: Boolean(input.forceSandbox) });
    }

    const assetConfig = getAssetConfig(input.asset ?? 'USDC');
    const depositAmount = Number(input.depositAmount ?? 0.05);
    if (!Number.isFinite(depositAmount) || depositAmount <= 0) {
      throw new Error('Deposit amount must be greater than zero.');
    }

    const depositStroopsBig = unitsToStroops(depositAmount);
    if (depositStroopsBig <= 0n) {
      throw new Error('Deposit amount is below 1 stroop precision.');
    }

    const buyerKeypair = input.buyerSeedHex
      ? keypairFromSeedHex(input.buyerSeedHex)
      : generateEd25519Keypair();

    const expiryOffset = Math.max(100, Math.floor(input.expiryOffsetLedgers ?? 1_000));
    const liveOpen = await submitOpenChannelTransaction({
      assetSymbol: assetConfig.symbol,
      tokenAddress: assetConfig.sacAddress,
      depositStroops: depositStroopsBig,
      expiryOffsetLedgers: expiryOffset,
      buyerVoucherPubKeyRaw: buyerKeypair.publicKeyRaw,
    });

    if (!liveOpen) {
      return this.openChannel(input);
    }

    const shortRand = crypto.randomBytes(4).toString('hex');
    const channelId = `pp_${assetConfig.symbol.toLowerCase()}_${liveOpen.onChainChannelId.toString()}_${shortRand}`;

    const state: ChannelState = {
      channelId,
      onChainChannelId: liveOpen.onChainChannelId.toString(),
      asset: assetConfig.symbol as AssetSymbol,
      buyerAddress: liveOpen.buyerAddress,
      buyerPublicKeyHex: buyerKeypair.publicKeyHex,
      providerAddress: liveOpen.providerAddress,
      tokenAddress: assetConfig.sacAddress,
      contractId: liveOpen.contractId,
      network: 'stellar-testnet',
      mode: 'testnet-live',
      depositAmount: stroopsToUnits(depositStroopsBig),
      depositStroops: depositStroopsBig.toString(),
      spentAmount: 0,
      spentStroops: '0',
      remainingAmount: stroopsToUnits(depositStroopsBig),
      remainingStroops: depositStroopsBig.toString(),
      tokenCount: 0,
      elapsedSeconds: 0,
      pricePerToken: assetConfig.pricePerToken,
      expiryLedger: liveOpen.expiryLedger,
      status: 'open',
      vouchers: [],
      latestVoucher: null,
      frozenAt: null,
      settledAt: null,
      openTxHash: liveOpen.txHash,
      openExplorerUrl: liveOpen.explorerUrl,
      txHash: null,
      explorerUrl: null,
      createdAt: new Date().toISOString(),
    };

    this.channels.set(channelId, {
      state,
      buyerKeypair,
      networkId: this.networkId,
      onChainChannelIdBig: liveOpen.onChainChannelId,
      depositStroopsBig,
      spentStroopsBig: 0n,
      lastVoucherTokenCount: 0,
      nonce: 0,
      streamStartedAtMs: null,
      accumulatedElapsedMs: 0,
      activeAbortController: null,
    });

    return this.cloneState(state);
  }

  openChannel(input: {
    asset?: string;
    depositAmount?: number;
    buyerAddress?: string;
    buyerSeedHex?: string;
    expiryOffsetLedgers?: number;
    forceSandbox?: boolean;
  }): ChannelState {
    const assetConfig = getAssetConfig(input.asset ?? 'USDC');
    const depositAmount = Number(input.depositAmount ?? 0.05);
    if (!Number.isFinite(depositAmount) || depositAmount <= 0) {
      throw new Error('Deposit amount must be greater than zero.');
    }

    const depositStroopsBig = unitsToStroops(depositAmount);
    if (depositStroopsBig <= 0n) {
      throw new Error('Deposit amount is below 1 stroop precision.');
    }

    const buyerKeypair = input.buyerSeedHex
      ? keypairFromSeedHex(input.buyerSeedHex)
      : generateEd25519Keypair();

    const buyerAddress =
      input.buyerAddress?.trim() ||
      ed25519PublicKeyToStellarAddress(buyerKeypair.publicKeyRaw);

    const onChainChannelIdBig = this.nextOnChainId;
    this.nextOnChainId += 1n;

    const shortRand = crypto.randomBytes(4).toString('hex');
    const channelId = `pp_${assetConfig.symbol.toLowerCase()}_${onChainChannelIdBig.toString()}_${shortRand}`;
    const currentLedger = getSimulatedCurrentLedger();
    const expiryOffset = Math.max(100, Math.floor(input.expiryOffsetLedgers ?? 1_000));

    const state: ChannelState = {
      channelId,
      onChainChannelId: onChainChannelIdBig.toString(),
      asset: assetConfig.symbol as AssetSymbol,
      buyerAddress,
      buyerPublicKeyHex: buyerKeypair.publicKeyHex,
      providerAddress: this.getProviderAddress(),
      tokenAddress: assetConfig.sacAddress,
      contractId: getContractId(),
      network: 'stellar-testnet',
      mode: input.forceSandbox ? 'testnet-sandbox' : getStellarMode(),
      depositAmount: stroopsToUnits(depositStroopsBig),
      depositStroops: depositStroopsBig.toString(),
      spentAmount: 0,
      spentStroops: '0',
      remainingAmount: stroopsToUnits(depositStroopsBig),
      remainingStroops: depositStroopsBig.toString(),
      tokenCount: 0,
      elapsedSeconds: 0,
      pricePerToken: assetConfig.pricePerToken,
      expiryLedger: currentLedger + expiryOffset,
      status: 'open',
      vouchers: [],
      latestVoucher: null,
      frozenAt: null,
      settledAt: null,
      txHash: null,
      explorerUrl: null,
      createdAt: new Date().toISOString(),
    };

    this.channels.set(channelId, {
      state,
      buyerKeypair,
      networkId: this.networkId,
      onChainChannelIdBig,
      depositStroopsBig,
      spentStroopsBig: 0n,
      lastVoucherTokenCount: 0,
      nonce: 0,
      streamStartedAtMs: null,
      accumulatedElapsedMs: 0,
      activeAbortController: null,
    });

    return this.cloneState(state);
  }

  getChannel(channelId: string): ChannelState | null {
    const rec = this.channels.get(channelId);
    return rec ? this.cloneState(rec.state) : null;
  }

  private requireRecord(channelId: string): InternalChannelRecord {
    const rec = this.channels.get(channelId);
    if (!rec) {
      throw new Error(`Channel "${channelId}" not found.`);
    }
    return rec;
  }

  beginStream(channelId: string): AbortController {
    const rec = this.requireRecord(channelId);
    if (rec.state.status === 'settled' || rec.state.status === 'timeout') {
      throw new Error(`Channel "${channelId}" is already ${rec.state.status}.`);
    }
    if (rec.activeAbortController) {
      rec.activeAbortController.abort('replaced-by-new-stream');
    }
    const controller = new AbortController();
    rec.activeAbortController = controller;
    rec.streamStartedAtMs = Date.now();
    rec.state.status = 'streaming';
    rec.state.frozenAt = null;
    return controller;
  }

  recordToken(channelId: string): {
    tokenCount: number;
    elapsedSeconds: number;
    cumulativeCost: number;
    spentStroops: string;
    remainingAmount: number;
    remainingStroops: string;
    voucher: SignedVoucher | null;
    exhausted: boolean;
  } {
    const rec = this.requireRecord(channelId);
    const assetConfig = getAssetConfig(rec.state.asset);
    const nextSpentStroops = rec.spentStroopsBig + assetConfig.pricePerTokenStroops;

    if (nextSpentStroops > rec.depositStroopsBig) {
      // Float exhausted: emit final voucher for any un-vouchered delivered tokens before halting.
      const voucher =
        rec.state.tokenCount > rec.lastVoucherTokenCount ? this.emitVoucher(rec) : null;
      return {
        tokenCount: rec.state.tokenCount,
        elapsedSeconds: this.computeElapsedSeconds(rec),
        cumulativeCost: stroopsToUnits(rec.spentStroopsBig),
        spentStroops: rec.spentStroopsBig.toString(),
        remainingAmount: stroopsToUnits(rec.depositStroopsBig - rec.spentStroopsBig),
        remainingStroops: (rec.depositStroopsBig - rec.spentStroopsBig).toString(),
        voucher,
        exhausted: true,
      };
    }

    rec.spentStroopsBig = nextSpentStroops;
    rec.state.tokenCount += 1;

    const remainingStroopsBig = rec.depositStroopsBig - rec.spentStroopsBig;
    const elapsedSeconds = this.computeElapsedSeconds(rec);

    rec.state.spentStroops = rec.spentStroopsBig.toString();
    rec.state.spentAmount = stroopsToUnits(rec.spentStroopsBig);
    rec.state.remainingStroops = remainingStroopsBig.toString();
    rec.state.remainingAmount = stroopsToUnits(remainingStroopsBig);
    rec.state.elapsedSeconds = elapsedSeconds;

    let voucher: SignedVoucher | null = null;
    if (rec.state.tokenCount % VOUCHER_INTERVAL_TOKENS === 0) {
      voucher = this.emitVoucher(rec);
    }

    const exhausted = remainingStroopsBig < assetConfig.pricePerTokenStroops;

    return {
      tokenCount: rec.state.tokenCount,
      elapsedSeconds,
      cumulativeCost: rec.state.spentAmount,
      spentStroops: rec.state.spentStroops,
      remainingAmount: rec.state.remainingAmount,
      remainingStroops: rec.state.remainingStroops,
      voucher,
      exhausted,
    };
  }

  finishStream(channelId: string, reason: 'completed' | 'aborted' | 'exhausted'): {
    state: ChannelState;
    finalVoucher: SignedVoucher | null;
  } {
    const rec = this.requireRecord(channelId);
    if (rec.streamStartedAtMs !== null) {
      rec.accumulatedElapsedMs += Date.now() - rec.streamStartedAtMs;
      rec.streamStartedAtMs = null;
    }
    rec.state.elapsedSeconds = Number((rec.accumulatedElapsedMs / 1000).toFixed(2));
    rec.activeAbortController = null;

    // Always capture any trailing tokens (< VOUCHER_INTERVAL_TOKENS) into a final signed voucher.
    let finalVoucher: SignedVoucher | null = null;
    if (rec.state.tokenCount > rec.lastVoucherTokenCount && rec.spentStroopsBig > 0n) {
      finalVoucher = this.emitVoucher(rec);
    }

    if (rec.state.status === 'streaming') {
      rec.state.status = reason === 'completed' ? 'open' : 'frozen';
      if (rec.state.status === 'frozen') {
        rec.state.frozenAt = new Date().toISOString();
      }
    }

    return {
      state: this.cloneState(rec.state),
      finalVoucher,
    };
  }

  /**
   * Instant circuit breaker (`POST /api/channel/stop`).
   * Aborts the active SSE generator immediately, commits elapsed time, and freezes
   * the latest cryptographically signed micro-voucher.
   */
  stopChannel(channelId: string): {
    channel: ChannelState;
    frozenVoucher: SignedVoucher | null;
  } {
    const rec = this.requireRecord(channelId);

    if (rec.state.status === 'settled' || rec.state.status === 'timeout') {
      return {
        channel: this.cloneState(rec.state),
        frozenVoucher: rec.state.latestVoucher,
      };
    }

    if (rec.activeAbortController) {
      rec.activeAbortController.abort('circuit-breaker-stop');
      rec.activeAbortController = null;
    }

    if (rec.streamStartedAtMs !== null) {
      rec.accumulatedElapsedMs += Date.now() - rec.streamStartedAtMs;
      rec.streamStartedAtMs = null;
    }
    rec.state.elapsedSeconds = Number((rec.accumulatedElapsedMs / 1000).toFixed(2));

    // Freeze the latest voucher — if tokens were delivered since the last 5-token checkpoint,
    // seal them cleanly into the final frozen voucher so provider & buyer agree to the exact stroop.
    let frozenVoucher = rec.state.latestVoucher;
    if (rec.state.tokenCount > rec.lastVoucherTokenCount && rec.spentStroopsBig > 0n) {
      frozenVoucher = this.emitVoucher(rec);
    }

    rec.state.status = 'frozen';
    rec.state.frozenAt = new Date().toISOString();

    return {
      channel: this.cloneState(rec.state),
      frozenVoucher,
    };
  }

  /**
   * Single batched settlement (`POST /api/channel/settle`).
   * Verifies the highest-nonce Ed25519 voucher, computes earned vs. refunded balances,
   * and executes one atomic close transaction (sandbox or live Testnet hook).
   */
  async settleChannel(channelId: string): Promise<SettlementReceipt> {
    const rec = this.requireRecord(channelId);
    if (rec.state.status === 'settled' && rec.state.txHash && rec.state.explorerUrl) {
      return this.buildReceiptFromSettled(rec);
    }
    if (rec.state.status === 'timeout') {
      throw new Error(`Channel "${channelId}" was already closed via timeout.`);
    }

    // Ensure stream is halted before settlement.
    if (rec.activeAbortController || rec.state.status === 'streaming') {
      this.stopChannel(channelId);
    }

    // If channel had 0 tokens delivered, issue a valid zero-amount nonce=1 close voucher
    // so the buyer receives a clean 100% refund in a single transaction.
    let finalVoucher = rec.state.latestVoucher;
    if (!finalVoucher || rec.state.tokenCount > rec.lastVoucherTokenCount) {
      finalVoucher = this.emitVoucher(rec);
    }

    const signatureVerified = verifyVoucherSignature({
      publicKeyHex: finalVoucher.publicKeyHex,
      messageHex: finalVoucher.messageHex,
      signatureHex: finalVoucher.signatureHex,
    });

    if (!signatureVerified) {
      throw new Error('Refusing to settle: latest Ed25519 micro-voucher failed verification.');
    }

    const earnedStroopsBig = BigInt(finalVoucher.amountStroops);
    if (earnedStroopsBig > rec.depositStroopsBig) {
      throw new Error('Refusing to settle: voucher amount exceeds escrowed deposit.');
    }

    const refundedStroopsBig = rec.depositStroopsBig - earnedStroopsBig;
    const tx = await submitSettlementTransaction(
      rec.state,
      finalVoucher.nonce,
      earnedStroopsBig.toString(),
      finalVoucher.signatureHex,
    );

    rec.state.status = 'settled';
    rec.state.settledAt = new Date().toISOString();
    rec.state.txHash = tx.txHash;
    rec.state.explorerUrl = tx.explorerUrl;
    rec.state.spentStroops = earnedStroopsBig.toString();
    rec.state.spentAmount = stroopsToUnits(earnedStroopsBig);
    rec.state.remainingStroops = refundedStroopsBig.toString();
    rec.state.remainingAmount = stroopsToUnits(refundedStroopsBig);

    return this.buildReceiptFromSettled(rec, tx.ledgerSequence, signatureVerified);
  }

  private buildReceiptFromSettled(
    rec: InternalChannelRecord,
    ledgerSequence = Math.max(1_000_000, rec.state.expiryLedger - 820),
    signatureVerified = true,
  ): SettlementReceipt {
    const assetConfig = getAssetConfig(rec.state.asset);
    const voucher = rec.state.latestVoucher;
    const voucherCount = rec.state.vouchers.length;
    const earnedStroopsBig = BigInt(rec.state.spentStroops);
    const refundedStroopsBig = rec.depositStroopsBig - earnedStroopsBig;

    const naiveCount = Math.max(1, voucherCount);
    const estimatedNaiveFeesUsd = Number((naiveCount * ESTIMATED_TX_FEE_USD).toFixed(6));
    const feeSavingsPercent =
      voucherCount > 1
        ? Number((((voucherCount - 1) / voucherCount) * 100).toFixed(1))
        : 0;

    return {
      channelId: rec.state.channelId,
      onChainChannelId: rec.state.onChainChannelId,
      asset: rec.state.asset,
      currencySign: assetConfig.currencySign,
      buyerAddress: rec.state.buyerAddress,
      providerAddress: rec.state.providerAddress,
      contractId: rec.state.contractId,
      mode: rec.state.mode,
      depositAmount: rec.state.depositAmount,
      earnedAmount: stroopsToUnits(earnedStroopsBig),
      earnedStroops: earnedStroopsBig.toString(),
      refundedAmount: stroopsToUnits(refundedStroopsBig),
      refundedStroops: refundedStroopsBig.toString(),
      tokensDelivered: rec.state.tokenCount,
      elapsedSeconds: rec.state.elapsedSeconds,
      voucherCount,
      finalNonce: voucher?.nonce ?? 0,
      finalSignatureHex: voucher?.signatureHex ?? '',
      signatureVerified,
      settlementRatioLabel: `1 On-Chain Settlement vs. ${voucherCount} Off-Chain Micro-Voucher${voucherCount === 1 ? '' : 's'}`,
      estimatedSingleTxFeeUsd: ESTIMATED_TX_FEE_USD,
      estimatedNaiveFeesUsd,
      feeSavingsPercent,
      txHash: rec.state.txHash ?? '',
      explorerUrl: rec.state.explorerUrl ?? '',
      ledgerSequence,
      settledAt: rec.state.settledAt ?? new Date().toISOString(),
    };
  }

  private emitVoucher(rec: InternalChannelRecord): SignedVoucher {
    rec.nonce += 1;
    const deltaTokens = rec.state.tokenCount - rec.lastVoucherTokenCount;
    rec.lastVoucherTokenCount = rec.state.tokenCount;

    const message = buildVoucherMessage({
      networkId: rec.networkId,
      onChainChannelId: rec.onChainChannelIdBig,
      amountStroops: rec.spentStroopsBig,
      nonce: BigInt(rec.nonce),
    });

    const signature = signVoucherPayload(rec.buyerKeypair.privateKey, message);
    const messageHex = message.toString('hex');
    const signatureHex = signature.toString('hex');

    const verified = verifyVoucherSignature({
      publicKeyHex: rec.buyerKeypair.publicKeyHex,
      messageHex,
      signatureHex,
    });

    const voucher: SignedVoucher = {
      nonce: rec.nonce,
      channelId: rec.state.channelId,
      onChainChannelId: rec.state.onChainChannelId,
      asset: rec.state.asset,
      tokenCount: rec.state.tokenCount,
      cumulativeCost: stroopsToUnits(rec.spentStroopsBig),
      amountStroops: rec.spentStroopsBig.toString(),
      deltaTokens,
      timestamp: new Date().toISOString(),
      networkIdHex: rec.networkId.toString('hex'),
      messageHex,
      signatureHex,
      publicKeyHex: rec.buyerKeypair.publicKeyHex,
      verified,
    };

    rec.state.vouchers.push(voucher);
    rec.state.latestVoucher = voucher;
    return voucher;
  }

  private computeElapsedSeconds(rec: InternalChannelRecord): number {
    const activeMs = rec.streamStartedAtMs ? Date.now() - rec.streamStartedAtMs : 0;
    return Number(((rec.accumulatedElapsedMs + activeMs) / 1000).toFixed(2));
  }

  private cloneState(state: ChannelState): ChannelState {
    return {
      ...state,
      vouchers: [...state.vouchers],
      latestVoucher: state.latestVoucher ? { ...state.latestVoucher } : null,
    };
  }
}
