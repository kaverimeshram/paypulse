import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
import { getLlmRuntimeInfo } from './demoLlm.js';
import {
  ESTIMATED_TX_FEE_UNITS,
  deriveReceiptDigest,
  getConfiguredProviderPublicKey,
  getContractId,
  getSimulatedCurrentLedger,
  getStellarMode,
  isLiveTestnetConfigured,
  prepareOpenChannelTransaction,
  submitOpenChannelTransaction,
  submitSettlementTransaction,
  submitSignedOpenChannelXdr,
  submitTimeoutTransaction,
} from './stellar.js';
import {
  buildMppChallenge,
  buildMppCommitment,
  closeMppChannel,
  getMppFactoryId,
  prepareMppOpenTransaction,
  submitSignedMppOpen,
} from './mpp.js';
import type {
  AssetSymbol,
  ChannelProtocol,
  BillingBasis,
  ChannelState,
  SettlementReceipt,
  SignedVoucher,
  UpstreamUsage,
} from './types.js';

interface InternalChannelRecord {
  state: ChannelState;
  buyerKeypair: Ed25519Keypair | null; // null in non-custodial mode
  networkId: Buffer;
  onChainChannelIdBig: bigint;
  depositStroopsBig: bigint;
  spentStroopsBig: bigint;
  acknowledgedStroopsBig: bigint;
  lastVoucherTokenCount: number;
  nonce: number;
  streamStartedAtMs: number | null;
  accumulatedElapsedMs: number;
  activeAbortController: AbortController | null;
  pendingAckResolvers: Array<() => void>;
  /** SHA-256 of the bearer token handed only to the channel opener. */
  accessTokenHash: string;
}

const DRAFT_TTL_MS = 10 * 60_000;
const MAX_PENDING_DRAFTS = 500;

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function newAccessToken(): { token: string; hash: string } {
  const token = `ppk_${crypto.randomBytes(24).toString('base64url')}`;
  return { token, hash: hashToken(token) };
}

interface PendingOpenDraft {
  draftId: string;
  protocol: ChannelProtocol;
  /** MPP mode only. */
  mpp: { factoryId: string; channelAddress: string; saltHex: string } | null;
  asset: AssetSymbol;
  buyerAddress: string;
  buyerPublicKeyHex: string;
  providerAddress: string;
  tokenAddress: string;
  contractId: string;
  depositStroopsBig: bigint;
  expiryLedger: number;
  pricePerToken: number;
  createdAtMs: number;
}

interface PersistedRecord {
  state: ChannelState;
  onChainChannelId: string;
  depositStroops: string;
  spentStroops: string;
  acknowledgedStroops: string;
  lastVoucherTokenCount: number;
  nonce: number;
  accumulatedElapsedMs: number;
  accessTokenHash?: string;
}

export type OpenedChannel = ChannelState & { accessToken: string };

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PERSIST_PATH = path.resolve(currentDir, '../data/channels.json');

export class ChannelStore {
  private readonly channels = new Map<string, InternalChannelRecord>();
  private readonly drafts = new Map<string, PendingOpenDraft>();
  private readonly providerKeypair: Ed25519Keypair;
  private readonly providerAddress: string;
  private readonly networkId: Buffer;
  private readonly networkPassphrase: string;
  private readonly persistPath: string | null;
  private nextOnChainId = 1n;

  constructor(options?: { persistPath?: string | null }) {
    this.networkPassphrase = process.env.STELLAR_NETWORK_PASSPHRASE ?? STELLAR_TESTNET_PASSPHRASE;
    this.networkId = computeNetworkId(this.networkPassphrase);
    const providerSeed = process.env.PROVIDER_ED25519_SEED_HEX;
    this.providerKeypair = providerSeed
      ? keypairFromSeedHex(providerSeed)
      : generateEd25519Keypair();
    this.providerAddress =
      getConfiguredProviderPublicKey() ??
      ed25519PublicKeyToStellarAddress(this.providerKeypair.publicKeyRaw);

    if (options && 'persistPath' in options) {
      this.persistPath = options.persistPath ?? null;
    } else if (process.env.PAYPULSE_DATA_DIR?.trim()) {
      this.persistPath = path.join(process.env.PAYPULSE_DATA_DIR.trim(), 'channels.json');
    } else {
      this.persistPath = DEFAULT_PERSIST_PATH;
    }

    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!this.persistPath || !fs.existsSync(this.persistPath)) return;
    try {
      const raw = fs.readFileSync(this.persistPath, 'utf8');
      const parsed = JSON.parse(raw) as {
        nextOnChainId?: string;
        records?: PersistedRecord[];
      };
      if (parsed.nextOnChainId) {
        this.nextOnChainId = BigInt(parsed.nextOnChainId);
      }
      for (const item of parsed.records ?? []) {
        // Any stream left in `streaming` across a process restart becomes `frozen` safely.
        if (item.state.status === 'streaming') {
          item.state.status = 'frozen';
          item.state.frozenAt = item.state.frozenAt ?? new Date().toISOString();
        }
        item.state.protocol = item.state.protocol ?? 'paypulse';
        item.state.factoryId = item.state.factoryId ?? null;
        this.channels.set(item.state.channelId, {
          state: item.state,
          buyerKeypair: null,
          networkId: this.networkId,
          onChainChannelIdBig: BigInt(item.onChainChannelId),
          depositStroopsBig: BigInt(item.depositStroops),
          spentStroopsBig: BigInt(item.spentStroops),
          acknowledgedStroopsBig: BigInt(item.acknowledgedStroops),
          lastVoucherTokenCount: item.lastVoucherTokenCount,
          nonce: item.nonce,
          streamStartedAtMs: null,
          accumulatedElapsedMs: item.accumulatedElapsedMs,
          activeAbortController: null,
          pendingAckResolvers: [],
          // Records written before access tokens existed cannot be used by anyone.
          accessTokenHash: item.accessTokenHash ?? '',
        });
      }
    } catch {
      // Do not fail startup on corrupt persistence file.
    }
  }

  private persistToDisk(): void {
    if (!this.persistPath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
      const records: PersistedRecord[] = [];
      for (const rec of this.channels.values()) {
        records.push({
          state: this.cloneState(rec.state),
          onChainChannelId: rec.onChainChannelIdBig.toString(),
          depositStroops: rec.depositStroopsBig.toString(),
          spentStroops: rec.spentStroopsBig.toString(),
          acknowledgedStroops: rec.acknowledgedStroopsBig.toString(),
          lastVoucherTokenCount: rec.lastVoucherTokenCount,
          nonce: rec.nonce,
          accumulatedElapsedMs: rec.accumulatedElapsedMs,
          accessTokenHash: rec.accessTokenHash,
        });
      }
      const tmp = `${this.persistPath}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify({ nextOnChainId: this.nextOnChainId.toString(), records }, null, 2),
        'utf8',
      );
      fs.renameSync(tmp, this.persistPath);
    } catch {
      // Best-effort persistence.
    }
  }

  private pruneDrafts(): void {
    const now = Date.now();
    for (const [id, d] of this.drafts) {
      if (now - d.createdAtMs > DRAFT_TTL_MS) this.drafts.delete(id);
    }
    while (this.drafts.size >= MAX_PENDING_DRAFTS) {
      const oldest = this.drafts.keys().next().value;
      if (oldest === undefined) break;
      this.drafts.delete(oldest);
    }
  }

  getProviderAddress(): string {
    return getConfiguredProviderPublicKey() ?? this.providerAddress;
  }

  getNetworkIdHex(): string {
    return this.networkId.toString('hex');
  }

  private parseBuyerPubKeyHex(hex: string): Buffer {
    const cleaned = hex.trim().replace(/^0x/, '');
    if (!/^[a-fA-F0-9]{64}$/.test(cleaned)) {
      throw new Error('buyerPublicKeyHex must be a 32-byte (64-char) hex Ed25519 public key.');
    }
    return Buffer.from(cleaned, 'hex');
  }

  /**
   * Step 1 of non-custodial live Testnet channel opening:
   * builds and simulates an unsigned `open_channel_with_key` XDR for the client to sign.
   */
  async prepareOpenChannelAsync(input: {
    asset?: string;
    depositAmount?: number;
    buyerAddress: string;
    buyerPublicKeyHex: string;
    expiryOffsetLedgers?: number;
    protocol?: ChannelProtocol;
  }): Promise<{
    draftId: string;
    protocol: ChannelProtocol;
    factoryId: string | null;
    channelAddress: string | null;
    unsignedXdr: string;
    buyerAddress: string;
    providerAddress: string;
    contractId: string;
    expiryLedger: number;
    networkPassphrase: string;
    asset: AssetSymbol;
    depositAmount: number;
    depositStroops: string;
  }> {
    const assetConfig = getAssetConfig(input.asset ?? 'XLM');
    const depositAmount = Number(input.depositAmount ?? (assetConfig.symbol === 'XLM' ? 0.5 : 0.05));
    if (!Number.isFinite(depositAmount) || depositAmount <= 0) {
      throw new Error('Deposit amount must be greater than zero.');
    }

    const depositStroopsBig = unitsToStroops(depositAmount);
    if (depositStroopsBig <= 0n) {
      throw new Error('Deposit amount is below 1 stroop precision.');
    }

    const buyerVoucherPubKeyRaw = this.parseBuyerPubKeyHex(input.buyerPublicKeyHex);
    const expiryOffset = Math.max(20, Math.floor(input.expiryOffsetLedgers ?? 1_000));

    const protocol: ChannelProtocol = input.protocol ?? 'paypulse';
    let mpp: PendingOpenDraft['mpp'] = null;
    let prepared: {
      unsignedXdr: string;
      buyerAddress: string;
      providerAddress: string;
      contractId: string;
      expiryLedger: number;
      networkPassphrase: string;
    };
    if (protocol === 'mpp') {
      const m = await prepareMppOpenTransaction({
        buyerAddress: input.buyerAddress,
        assetSymbol: assetConfig.symbol,
        tokenAddress: assetConfig.sacAddress,
        depositStroops: depositStroopsBig,
        buyerVoucherPubKeyRaw,
      });
      mpp = { factoryId: m.factoryId, channelAddress: m.channelAddress, saltHex: m.saltHex };
      prepared = { ...m, contractId: m.channelAddress };
    } else {
      prepared = await prepareOpenChannelTransaction({
        buyerAddress: input.buyerAddress,
        assetSymbol: assetConfig.symbol,
        tokenAddress: assetConfig.sacAddress,
        depositStroops: depositStroopsBig,
        expiryOffsetLedgers: expiryOffset,
        buyerVoucherPubKeyRaw,
      });
    }

    this.pruneDrafts();
    const draftId = `draft_${crypto.randomBytes(12).toString('hex')}`;
    this.drafts.set(draftId, {
      draftId,
      protocol,
      mpp,
      asset: assetConfig.symbol,
      buyerAddress: prepared.buyerAddress,
      buyerPublicKeyHex: buyerVoucherPubKeyRaw.toString('hex'),
      providerAddress: prepared.providerAddress,
      tokenAddress: assetConfig.sacAddress,
      contractId: prepared.contractId,
      depositStroopsBig,
      expiryLedger: prepared.expiryLedger,
      pricePerToken: assetConfig.pricePerToken,
      createdAtMs: Date.now(),
    });

    return {
      draftId,
      protocol,
      factoryId: mpp?.factoryId ?? null,
      channelAddress: mpp?.channelAddress ?? null,
      unsignedXdr: prepared.unsignedXdr,
      buyerAddress: prepared.buyerAddress,
      providerAddress: prepared.providerAddress,
      contractId: prepared.contractId,
      expiryLedger: prepared.expiryLedger,
      networkPassphrase: prepared.networkPassphrase,
      asset: assetConfig.symbol,
      depositAmount: stroopsToUnits(depositStroopsBig),
      depositStroops: depositStroopsBig.toString(),
    };
  }

  /**
   * Step 2 of non-custodial live Testnet channel opening:
   * submits the client-signed `open_channel_with_key` XDR to Soroban Testnet.
   */
  async submitSignedOpenAsync(input: {
    draftId: string;
    signedXdr: string;
  }): Promise<OpenedChannel> {
    this.pruneDrafts();
    const draft = this.drafts.get(input.draftId);
    if (!draft) {
      throw new Error(`Open channel draft "${input.draftId}" not found or expired.`);
    }

    let liveOpen: {
      onChainChannelId: bigint;
      buyerAddress: string;
      providerAddress: string;
      contractId: string;
      expiryLedger: number;
      txHash: string;
      explorerUrl: string;
    };
    if (draft.protocol === 'mpp' && draft.mpp) {
      const opened = await submitSignedMppOpen({
        signedXdr: input.signedXdr,
        draft: {
          buyerAddress: draft.buyerAddress,
          factoryId: draft.mpp.factoryId,
          saltHex: draft.mpp.saltHex,
          buyerPublicKeyHex: draft.buyerPublicKeyHex,
          depositStroops: draft.depositStroopsBig,
          channelAddress: draft.mpp.channelAddress,
        },
      });
      liveOpen = {
        onChainChannelId: 0n,
        buyerAddress: draft.buyerAddress,
        providerAddress: draft.providerAddress,
        contractId: opened.channelAddress,
        expiryLedger: draft.expiryLedger,
        txHash: opened.txHash,
        explorerUrl: opened.explorerUrl,
      };
    } else {
      liveOpen = await submitSignedOpenChannelXdr({
        signedXdr: input.signedXdr,
        assetSymbol: draft.asset,
        buyerAddress: draft.buyerAddress,
        providerAddress: draft.providerAddress,
        tokenAddress: draft.tokenAddress,
        contractId: draft.contractId,
        expiryLedger: draft.expiryLedger,
        depositStroops: draft.depositStroopsBig,
        buyerPublicKeyHex: draft.buyerPublicKeyHex,
      });
    }

    this.drafts.delete(input.draftId);
    const runtime = getLlmRuntimeInfo();
    const access = newAccessToken();
    const shortRand = crypto.randomBytes(4).toString('hex');
    const idPart = draft.protocol === 'mpp' ? `mpp_${liveOpen.contractId.slice(0, 6).toLowerCase()}` : liveOpen.onChainChannelId.toString();
    const channelId = `pp_${draft.asset.toLowerCase()}_${idPart}_${shortRand}`;

    const state: ChannelState = {
      channelId,
      protocol: draft.protocol,
      factoryId: draft.mpp?.factoryId ?? null,
      onChainChannelId: liveOpen.onChainChannelId.toString(),
      asset: draft.asset,
      buyerAddress: liveOpen.buyerAddress,
      buyerPublicKeyHex: draft.buyerPublicKeyHex,
      providerAddress: liveOpen.providerAddress,
      tokenAddress: draft.tokenAddress,
      contractId: liveOpen.contractId,
      network: 'stellar-testnet',
      mode: 'testnet-live',
      nonCustodial: true,
      depositAmount: stroopsToUnits(draft.depositStroopsBig),
      depositStroops: draft.depositStroopsBig.toString(),
      spentAmount: 0,
      spentStroops: '0',
      remainingAmount: stroopsToUnits(draft.depositStroopsBig),
      remainingStroops: draft.depositStroopsBig.toString(),
      tokenCount: 0,
      acknowledgedTokens: 0,
      elapsedSeconds: 0,
      pricePerToken: draft.pricePerToken,
      expiryLedger: liveOpen.expiryLedger,
      status: 'open',
      vouchers: [],
      latestVoucher: null,
      llmSource: runtime.llmSource,
      llmModel: runtime.llmModel,
      upstreamUsage: null,
      frozenAt: null,
      settledAt: null,
      openTxHash: liveOpen.txHash,
      openExplorerUrl: liveOpen.explorerUrl,
      txHash: null,
      explorerUrl: null,
      receiptDigest: null,
      createdAt: new Date().toISOString(),
    };

    this.channels.set(channelId, {
      state,
      buyerKeypair: null,
      networkId: this.networkId,
      onChainChannelIdBig: liveOpen.onChainChannelId,
      depositStroopsBig: draft.depositStroopsBig,
      spentStroopsBig: 0n,
      acknowledgedStroopsBig: 0n,
      lastVoucherTokenCount: 0,
      nonce: 0,
      streamStartedAtMs: null,
      accumulatedElapsedMs: 0,
      activeAbortController: null,
      pendingAckResolvers: [],
      accessTokenHash: access.hash,
    });

    this.persistToDisk();
    return { ...this.cloneState(state), accessToken: access.token };
  }

  /**
   * Opens a sandbox channel (optionally non-custodial when `buyerPublicKeyHex` is provided),
   * or falls back to legacy `BUYER_SECRET_KEY` live harness only when explicitly configured.
   */
  async openChannelAsync(input: {
    asset?: string;
    depositAmount?: number;
    buyerAddress?: string;
    buyerPublicKeyHex?: string;
    buyerSeedHex?: string;
    expiryOffsetLedgers?: number;
    forceSandbox?: boolean;
    protocol?: ChannelProtocol;
  }): Promise<OpenedChannel> {
    if (input.forceSandbox || !isLiveTestnetConfigured() || input.protocol === 'mpp') {
      // Live MPP channels are always opened client-side via prepare-open/submit-open.
      return this.openChannel({ ...input, forceSandbox: Boolean(input.forceSandbox) || input.protocol === 'mpp' });
    }

    const assetConfig = getAssetConfig(input.asset ?? 'XLM');
    const depositAmount = Number(input.depositAmount ?? (assetConfig.symbol === 'XLM' ? 0.5 : 0.05));
    if (!Number.isFinite(depositAmount) || depositAmount <= 0) {
      throw new Error('Deposit amount must be greater than zero.');
    }

    const depositStroopsBig = unitsToStroops(depositAmount);
    if (depositStroopsBig <= 0n) {
      throw new Error('Deposit amount is below 1 stroop precision.');
    }

    const buyerKeypair = input.buyerPublicKeyHex
      ? null
      : input.buyerSeedHex
        ? keypairFromSeedHex(input.buyerSeedHex)
        : generateEd25519Keypair();

    const buyerPublicKeyRaw = input.buyerPublicKeyHex
      ? this.parseBuyerPubKeyHex(input.buyerPublicKeyHex)
      : buyerKeypair!.publicKeyRaw;

    const expiryOffset = Math.max(20, Math.floor(input.expiryOffsetLedgers ?? 1_000));
    const liveOpen = await submitOpenChannelTransaction({
      assetSymbol: assetConfig.symbol,
      tokenAddress: assetConfig.sacAddress,
      depositStroops: depositStroopsBig,
      expiryOffsetLedgers: expiryOffset,
      buyerVoucherPubKeyRaw: buyerPublicKeyRaw,
    });

    if (!liveOpen) {
      if (!input.forceSandbox) {
        throw new Error(
          'Live Testnet open requires either client-signed XDR (/api/channel/prepare-open -> /api/channel/submit-open) or forceSandbox: true.',
        );
      }
      return this.openChannel(input);
    }

    const runtime = getLlmRuntimeInfo();
    const access = newAccessToken();
    const shortRand = crypto.randomBytes(4).toString('hex');
    const channelId = `pp_${assetConfig.symbol.toLowerCase()}_${liveOpen.onChainChannelId.toString()}_${shortRand}`;

    const state: ChannelState = {
      channelId,
      protocol: 'paypulse',
      factoryId: null,
      onChainChannelId: liveOpen.onChainChannelId.toString(),
      asset: assetConfig.symbol as AssetSymbol,
      buyerAddress: liveOpen.buyerAddress,
      buyerPublicKeyHex: buyerPublicKeyRaw.toString('hex'),
      providerAddress: liveOpen.providerAddress,
      tokenAddress: assetConfig.sacAddress,
      contractId: liveOpen.contractId,
      network: 'stellar-testnet',
      mode: 'testnet-live',
      nonCustodial: Boolean(input.buyerPublicKeyHex),
      depositAmount: stroopsToUnits(depositStroopsBig),
      depositStroops: depositStroopsBig.toString(),
      spentAmount: 0,
      spentStroops: '0',
      remainingAmount: stroopsToUnits(depositStroopsBig),
      remainingStroops: depositStroopsBig.toString(),
      tokenCount: 0,
      acknowledgedTokens: 0,
      elapsedSeconds: 0,
      pricePerToken: assetConfig.pricePerToken,
      expiryLedger: liveOpen.expiryLedger,
      status: 'open',
      vouchers: [],
      latestVoucher: null,
      llmSource: runtime.llmSource,
      llmModel: runtime.llmModel,
      upstreamUsage: null,
      frozenAt: null,
      settledAt: null,
      openTxHash: liveOpen.txHash,
      openExplorerUrl: liveOpen.explorerUrl,
      txHash: null,
      explorerUrl: null,
      receiptDigest: null,
      createdAt: new Date().toISOString(),
    };

    this.channels.set(channelId, {
      state,
      buyerKeypair,
      networkId: this.networkId,
      onChainChannelIdBig: liveOpen.onChainChannelId,
      depositStroopsBig,
      spentStroopsBig: 0n,
      acknowledgedStroopsBig: 0n,
      lastVoucherTokenCount: 0,
      nonce: 0,
      streamStartedAtMs: null,
      accumulatedElapsedMs: 0,
      activeAbortController: null,
      pendingAckResolvers: [],
      accessTokenHash: access.hash,
    });

    this.persistToDisk();
    return { ...this.cloneState(state), accessToken: access.token };
  }

  openChannel(input: {
    asset?: string;
    depositAmount?: number;
    buyerAddress?: string;
    buyerPublicKeyHex?: string;
    buyerSeedHex?: string;
    expiryOffsetLedgers?: number;
    forceSandbox?: boolean;
    protocol?: ChannelProtocol;
  }): OpenedChannel {
    const protocol: ChannelProtocol = input.protocol ?? 'paypulse';
    const assetConfig = getAssetConfig(input.asset ?? 'XLM');
    const depositAmount = Number(input.depositAmount ?? (assetConfig.symbol === 'XLM' ? 0.5 : 0.05));
    if (!Number.isFinite(depositAmount) || depositAmount <= 0) {
      throw new Error('Deposit amount must be greater than zero.');
    }

    const depositStroopsBig = unitsToStroops(depositAmount);
    if (depositStroopsBig <= 0n) {
      throw new Error('Deposit amount is below 1 stroop precision.');
    }

    const nonCustodial = Boolean(input.buyerPublicKeyHex);
    const buyerKeypair = nonCustodial
      ? null
      : input.buyerSeedHex
        ? keypairFromSeedHex(input.buyerSeedHex)
        : generateEd25519Keypair();

    const buyerPublicKeyRaw = nonCustodial
      ? this.parseBuyerPubKeyHex(input.buyerPublicKeyHex!)
      : buyerKeypair!.publicKeyRaw;

    const buyerAddress =
      input.buyerAddress?.trim() ||
      ed25519PublicKeyToStellarAddress(buyerPublicKeyRaw);

    const onChainChannelIdBig = this.nextOnChainId;
    this.nextOnChainId += 1n;

    const shortRand = crypto.randomBytes(4).toString('hex');
    const channelId = `pp_${assetConfig.symbol.toLowerCase()}_${onChainChannelIdBig.toString()}_${shortRand}`;
    const currentLedger = getSimulatedCurrentLedger();
    const expiryOffset = Math.max(20, Math.floor(input.expiryOffsetLedgers ?? 1_000));
    const runtime = getLlmRuntimeInfo();
    const access = newAccessToken();

    const state: ChannelState = {
      channelId,
      protocol,
      // Sandbox MPP channels use the factory address as a stand-in channel address.
      factoryId: protocol === 'mpp' ? getMppFactoryId() : null,
      onChainChannelId: onChainChannelIdBig.toString(),
      asset: assetConfig.symbol as AssetSymbol,
      buyerAddress,
      buyerPublicKeyHex: buyerPublicKeyRaw.toString('hex'),
      providerAddress: this.getProviderAddress(),
      tokenAddress: assetConfig.sacAddress,
      contractId: protocol === 'mpp' ? getMppFactoryId() : getContractId(),
      network: 'stellar-testnet',
      mode: input.forceSandbox ? 'testnet-sandbox' : getStellarMode(),
      nonCustodial,
      depositAmount: stroopsToUnits(depositStroopsBig),
      depositStroops: depositStroopsBig.toString(),
      spentAmount: 0,
      spentStroops: '0',
      remainingAmount: stroopsToUnits(depositStroopsBig),
      remainingStroops: depositStroopsBig.toString(),
      tokenCount: 0,
      acknowledgedTokens: 0,
      elapsedSeconds: 0,
      pricePerToken: assetConfig.pricePerToken,
      expiryLedger: currentLedger + expiryOffset,
      status: 'open',
      vouchers: [],
      latestVoucher: null,
      llmSource: runtime.llmSource,
      llmModel: runtime.llmModel,
      upstreamUsage: null,
      frozenAt: null,
      settledAt: null,
      openTxHash: null,
      openExplorerUrl: null,
      txHash: null,
      explorerUrl: null,
      receiptDigest: null,
      createdAt: new Date().toISOString(),
    };

    this.channels.set(channelId, {
      state,
      buyerKeypair,
      networkId: this.networkId,
      onChainChannelIdBig,
      depositStroopsBig,
      spentStroopsBig: 0n,
      acknowledgedStroopsBig: 0n,
      lastVoucherTokenCount: 0,
      nonce: 0,
      streamStartedAtMs: null,
      accumulatedElapsedMs: 0,
      activeAbortController: null,
      pendingAckResolvers: [],
      accessTokenHash: access.hash,
    });

    this.persistToDisk();
    return { ...this.cloneState(state), accessToken: access.token };
  }

  /** Constant-time check of the opener's bearer token for a channel. */
  hasAccess(channelId: string, token: string | undefined | null): boolean {
    const rec = this.channels.get(channelId);
    if (!rec || !rec.accessTokenHash || !token) return false;
    const a = Buffer.from(rec.accessTokenHash, 'hex');
    const b = Buffer.from(hashToken(token.trim()), 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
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
    this.persistToDisk();
    return controller;
  }

  recordUpstreamUsage(channelId: string, usage: UpstreamUsage): void {
    const rec = this.channels.get(channelId);
    if (!rec) return;
    rec.state.upstreamUsage = usage;

    // Reconcile billable stroops against upstream completion_tokens without dropping below
    // any already-signed rolling voucher commitment or exceeding channel deposit.
    const assetConfig = getAssetConfig(rec.state.asset);
    const cappedUsageStroops = this.billableFromUsage(rec, usage.completionTokens, assetConfig.pricePerTokenStroops);
    const reconciledStroops =
      cappedUsageStroops < rec.acknowledgedStroopsBig ? rec.acknowledgedStroopsBig : cappedUsageStroops;

    rec.spentStroopsBig = reconciledStroops;
    const remainingStroopsBig = rec.depositStroopsBig - reconciledStroops;
    rec.state.spentStroops = reconciledStroops.toString();
    rec.state.spentAmount = stroopsToUnits(reconciledStroops);
    rec.state.remainingStroops = remainingStroopsBig.toString();
    rec.state.remainingAmount = stroopsToUnits(remainingStroopsBig);
    this.persistToDisk();
  }

  /**
   * Records one streamed chunk. In non-custodial mode, does NOT sign on the client's behalf;
   * instead signals `needsClientVoucher` every `VOUCHER_INTERVAL_TOKENS` so the client submits
   * a locally signed PAYPULSE_V2 commitment.
   */
  recordToken(channelId: string): {
    tokenCount: number;
    elapsedSeconds: number;
    cumulativeCost: number;
    spentStroops: string;
    remainingAmount: number;
    remainingStroops: string;
    voucher: SignedVoucher | null;
    needsClientVoucher: {
      nextNonce: number;
      amountStroops: string;
      messageHex: string;
      tokenCount: number;
    } | null;
    exhausted: boolean;
  } {
    const rec = this.requireRecord(channelId);
    const assetConfig = getAssetConfig(rec.state.asset);
    const nextSpentStroops = rec.spentStroopsBig + assetConfig.pricePerTokenStroops;

    if (nextSpentStroops > rec.depositStroopsBig) {
      const voucher =
        !rec.state.nonCustodial && rec.state.tokenCount > rec.lastVoucherTokenCount
          ? this.emitServerTestVoucher(rec)
          : null;
      return {
        tokenCount: rec.state.tokenCount,
        elapsedSeconds: this.computeElapsedSeconds(rec),
        cumulativeCost: stroopsToUnits(rec.spentStroopsBig),
        spentStroops: rec.spentStroopsBig.toString(),
        remainingAmount: stroopsToUnits(rec.depositStroopsBig - rec.spentStroopsBig),
        remainingStroops: (rec.depositStroopsBig - rec.spentStroopsBig).toString(),
        voucher,
        needsClientVoucher: null,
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
    let needsClientVoucher: {
      nextNonce: number;
      amountStroops: string;
      messageHex: string;
      tokenCount: number;
    } | null = null;

    if (rec.state.tokenCount % VOUCHER_INTERVAL_TOKENS === 0) {
      if (rec.state.nonCustodial) {
        const nextNonce = rec.nonce + 1;
        const msg = this.commitmentBytes(rec, rec.spentStroopsBig, BigInt(nextNonce));
        needsClientVoucher = {
          nextNonce,
          amountStroops: rec.spentStroopsBig.toString(),
          messageHex: msg.toString('hex'),
          tokenCount: rec.state.tokenCount,
          ...this.mppChallengeFor(rec, nextNonce),
        };
      } else {
        voucher = this.emitServerTestVoucher(rec);
      }
    }

    const exhausted = remainingStroopsBig < assetConfig.pricePerTokenStroops;
    if (exhausted && rec.state.nonCustodial && !needsClientVoucher && rec.spentStroopsBig > rec.acknowledgedStroopsBig) {
      const nextNonce = rec.nonce + 1;
      const msg = this.commitmentBytes(rec, rec.spentStroopsBig, BigInt(nextNonce));
      needsClientVoucher = {
        nextNonce,
        amountStroops: rec.spentStroopsBig.toString(),
        messageHex: msg.toString('hex'),
        tokenCount: rec.state.tokenCount,
        ...this.mppChallengeFor(rec, nextNonce),
      };
    }

    return {
      tokenCount: rec.state.tokenCount,
      elapsedSeconds,
      cumulativeCost: rec.state.spentAmount,
      spentStroops: rec.state.spentStroops,
      remainingAmount: rec.state.remainingAmount,
      remainingStroops: rec.state.remainingStroops,
      voucher,
      needsClientVoucher,
      exhausted,
    };
  }

  /**
   * Builds the next valid canonical 115-byte commitment challenge for the client to sign
   * (e.g. for trailing chunks on Stop or 0-spend cooperative close).
   */
  buildNextVoucherChallenge(channelId: string): {
    nextNonce: number;
    amountStroops: string;
    messageHex: string;
    tokenCount: number;
  } {
    const rec = this.requireRecord(channelId);
    const nextNonce = rec.nonce + 1;
    const msg = this.commitmentBytes(rec, rec.spentStroopsBig, BigInt(nextNonce));
    return {
      nextNonce,
      amountStroops: rec.spentStroopsBig.toString(),
      messageHex: msg.toString('hex'),
      tokenCount: rec.state.tokenCount,
      ...this.mppChallengeFor(rec, nextNonce),
    };
  }

  /**
   * Verifies and records a buyer-signed PAYPULSE_V2 commitment sent by the client.
   */
  submitClientVoucher(input: {
    channelId: string;
    nonce: number;
    amountStroops: string;
    signatureHex: string;
    tokenCount?: number;
  }): { voucher: SignedVoucher; channel: ChannelState } {
    const rec = this.requireRecord(input.channelId);
    if (rec.state.status === 'settled' || rec.state.status === 'timeout') {
      throw new Error(`Channel "${input.channelId}" is already ${rec.state.status}.`);
    }

    const nonce = Number(input.nonce);
    if (!Number.isInteger(nonce) || nonce <= rec.nonce) {
      throw new Error(`Invalid nonce ${input.nonce}: expected > ${rec.nonce}.`);
    }

    const amountStroopsBig = BigInt(input.amountStroops);
    if (amountStroopsBig < 0n || amountStroopsBig > rec.depositStroopsBig) {
      throw new Error(`Voucher amount ${input.amountStroops} exceeds channel deposit ${rec.depositStroopsBig}.`);
    }
    if (amountStroopsBig < rec.acknowledgedStroopsBig) {
      throw new Error(`Voucher amount must be monotonic (>= ${rec.acknowledgedStroopsBig}).`);
    }

    const canonicalMessage = this.commitmentBytes(rec, amountStroopsBig, BigInt(nonce));
    const messageHex = canonicalMessage.toString('hex');
    const signatureHex = input.signatureHex.trim().replace(/^0x/, '');

    const verified = verifyVoucherSignature({
      publicKeyHex: rec.state.buyerPublicKeyHex,
      messageHex,
      signatureHex,
    });

    if (!verified) {
      throw new Error('Client Ed25519 voucher signature failed verification against bound buyerPublicKeyHex.');
    }

    const assetConfig = getAssetConfig(rec.state.asset);
    const coveredTokens =
      input.tokenCount !== undefined
        ? Math.min(rec.state.tokenCount, input.tokenCount)
        : Number(amountStroopsBig / assetConfig.pricePerTokenStroops);

    const deltaTokens = Math.max(0, coveredTokens - rec.lastVoucherTokenCount);
    rec.nonce = nonce;
    rec.acknowledgedStroopsBig = amountStroopsBig;
    rec.lastVoucherTokenCount = coveredTokens;
    rec.state.acknowledgedTokens = coveredTokens;

    const voucher: SignedVoucher = {
      nonce,
      channelId: rec.state.channelId,
      onChainChannelId: rec.state.onChainChannelId,
      asset: rec.state.asset,
      tokenCount: coveredTokens,
      cumulativeCost: stroopsToUnits(amountStroopsBig),
      amountStroops: amountStroopsBig.toString(),
      deltaTokens,
      timestamp: new Date().toISOString(),
      networkIdHex: rec.networkId.toString('hex'),
      messageHex,
      signatureHex,
      publicKeyHex: rec.state.buyerPublicKeyHex,
      verified: true,
      signer: 'client',
    };

    rec.state.vouchers.push(voucher);
    rec.state.latestVoucher = voucher;

    // Wake any SSE generator waiting for this voucher acknowledgment.
    const waiters = rec.pendingAckResolvers.splice(0, rec.pendingAckResolvers.length);
    for (const resolve of waiters) resolve();

    this.persistToDisk();
    return {
      voucher,
      channel: this.cloneState(rec.state),
    };
  }

  /**
   * Pauses SSE generation until `acknowledgedStroopsBig >= targetStroops` or timeout/abort.
   */
  waitForVoucherAck(
    channelId: string,
    targetStroops: bigint,
    signal: AbortSignal,
    timeoutMs = 8_000,
  ): Promise<boolean> {
    const rec = this.requireRecord(channelId);
    if (rec.acknowledgedStroopsBig >= targetStroops) return Promise.resolve(true);
    if (signal.aborted) return Promise.resolve(false);

    return new Promise((resolve) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      const check = () => {
        if (settled) return;
        if (rec.acknowledgedStroopsBig >= targetStroops) {
          settled = true;
          cleanup();
          resolve(true);
        } else if (signal.aborted) {
          settled = true;
          cleanup();
          resolve(false);
        }
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(false);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(rec.acknowledgedStroopsBig >= targetStroops);
      }, timeoutMs);

      signal.addEventListener('abort', onAbort, { once: true });
      rec.pendingAckResolvers.push(check);
    });
  }

  finishStream(
    channelId: string,
    reason: 'completed' | 'aborted' | 'exhausted' | 'voucher-timeout',
  ): {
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

    let finalVoucher: SignedVoucher | null = null;
    if (!rec.state.nonCustodial && rec.state.tokenCount > rec.lastVoucherTokenCount && rec.spentStroopsBig > 0n) {
      finalVoucher = this.emitServerTestVoucher(rec);
    }

    if (rec.state.status === 'streaming') {
      rec.state.status = reason === 'completed' ? 'open' : 'frozen';
      if (rec.state.status === 'frozen') {
        rec.state.frozenAt = new Date().toISOString();
      }
    }

    this.persistToDisk();
    return {
      state: this.cloneState(rec.state),
      finalVoucher,
    };
  }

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

    let frozenVoucher = rec.state.latestVoucher;
    if (!rec.state.nonCustodial && rec.state.tokenCount > rec.lastVoucherTokenCount && rec.spentStroopsBig > 0n) {
      frozenVoucher = this.emitServerTestVoucher(rec);
    }

    rec.state.status = 'frozen';
    rec.state.frozenAt = new Date().toISOString();
    this.persistToDisk();

    return {
      channel: this.cloneState(rec.state),
      frozenVoucher,
    };
  }

  /**
   * Single batched settlement (`POST /api/channel/settle`).
   * Accepts an optional final client-signed voucher (for trailing/zero-spend close in non-custodial mode).
   */
  async settleChannel(
    channelId: string,
    finalClientVoucher?: {
      nonce: number;
      amountStroops: string;
      signatureHex: string;
      tokenCount?: number;
    },
  ): Promise<SettlementReceipt> {
    const rec = this.requireRecord(channelId);
    if (rec.state.status === 'settled' && rec.state.receiptDigest) {
      return this.buildReceiptFromSettled(rec);
    }
    if (rec.state.status === 'timeout') {
      throw new Error(`Channel "${channelId}" was already closed via timeout.`);
    }

    if (rec.activeAbortController || rec.state.status === 'streaming') {
      this.stopChannel(channelId);
    }

    if (finalClientVoucher) {
      this.submitClientVoucher({
        channelId,
        nonce: finalClientVoucher.nonce,
        amountStroops: finalClientVoucher.amountStroops,
        signatureHex: finalClientVoucher.signatureHex,
        tokenCount: finalClientVoucher.tokenCount,
      });
    }

    let finalVoucher = rec.state.latestVoucher;
    if (!rec.state.nonCustodial) {
      if (!finalVoucher || rec.state.tokenCount > rec.lastVoucherTokenCount) {
        finalVoucher = this.emitServerTestVoucher(rec);
      }
    } else if (!finalVoucher) {
      throw new Error(
        'Non-custodial channel has no client-signed voucher yet. Provide finalClientVoucher to settle.',
      );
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
    const tx =
      rec.state.protocol === 'mpp' && rec.state.mode === 'testnet-live'
        ? {
            ...(await closeMppChannel({
              channelAddress: rec.state.contractId,
              amountStroops: earnedStroopsBig,
              signatureHex: finalVoucher.signatureHex,
            })),
            receiptDigest: deriveReceiptDigest({
              channelId: rec.state.channelId,
              finalNonce: finalVoucher.nonce,
              earnedStroops: earnedStroopsBig.toString(),
              signatureHex: finalVoucher.signatureHex,
            }),
          }
        : await submitSettlementTransaction(
            rec.state,
            finalVoucher.nonce,
            earnedStroopsBig.toString(),
            finalVoucher.signatureHex,
          );

    rec.state.status = 'settled';
    rec.state.settledAt = new Date().toISOString();
    rec.state.txHash = tx.txHash;
    rec.state.explorerUrl = tx.explorerUrl;
    rec.state.receiptDigest = tx.receiptDigest;
    rec.state.spentStroops = earnedStroopsBig.toString();
    rec.state.spentAmount = stroopsToUnits(earnedStroopsBig);
    rec.state.remainingStroops = refundedStroopsBig.toString();
    rec.state.remainingAmount = stroopsToUnits(refundedStroopsBig);
    this.persistToDisk();

    return this.buildReceiptFromSettled(rec, tx.ledgerSequence, signatureVerified);
  }

  async timeoutChannel(channelId: string): Promise<{
    channel: ChannelState;
    txHash: string | null;
    explorerUrl: string | null;
    ledgerSequence: number;
  }> {
    const rec = this.requireRecord(channelId);
    if (rec.state.status === 'settled') {
      throw new Error(`Channel "${channelId}" is already settled.`);
    }
    if (rec.state.status === 'timeout') {
      return {
        channel: this.cloneState(rec.state),
        txHash: rec.state.txHash,
        explorerUrl: rec.state.explorerUrl,
        ledgerSequence: rec.state.expiryLedger,
      };
    }

    if (rec.state.protocol === 'mpp' && rec.state.mode === 'testnet-live') {
      throw new Error(
        'MPP one-way-channels refund through the buyer: call close_start, wait refund_waiting_period ledgers, then refund (both need the buyer’s signature).',
      );
    }
    const result = await submitTimeoutTransaction(rec.state);
    rec.state.status = 'timeout';
    rec.state.txHash = result.txHash;
    rec.state.explorerUrl = result.explorerUrl;
    rec.state.spentStroops = '0';
    rec.state.spentAmount = 0;
    rec.state.remainingStroops = rec.depositStroopsBig.toString();
    rec.state.remainingAmount = stroopsToUnits(rec.depositStroopsBig);
    this.persistToDisk();

    return {
      channel: this.cloneState(rec.state),
      ...result,
    };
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
    const estimatedNaiveFeesUnits = Number((naiveCount * ESTIMATED_TX_FEE_UNITS).toFixed(6));
    const feeSavingsPercent =
      voucherCount > 1
        ? Number((((voucherCount - 1) / voucherCount) * 100).toFixed(1))
        : 0;

    let billingBasis: BillingBasis = 'streamed-chunks';
    if (rec.state.upstreamUsage) {
      const cappedTarget = this.billableFromUsage(
        rec,
        rec.state.upstreamUsage.completionTokens,
        assetConfig.pricePerTokenStroops,
      );
      const tokensBelowChunks = rec.state.upstreamUsage.completionTokens < rec.state.tokenCount;
      billingBasis =
        earnedStroopsBig !== cappedTarget
          ? 'rolling-voucher-floor'
          : tokensBelowChunks
            ? 'upstream-completion-tokens'
            : 'streamed-chunks';
    }

    return {
      channelId: rec.state.channelId,
      onChainChannelId: rec.state.onChainChannelId,
      asset: rec.state.asset,
      currencySign: assetConfig.currencySign,
      buyerAddress: rec.state.buyerAddress,
      providerAddress: rec.state.providerAddress,
      contractId: rec.state.contractId,
      mode: rec.state.mode,
      nonCustodial: rec.state.nonCustodial,
      depositAmount: rec.state.depositAmount,
      earnedAmount: stroopsToUnits(earnedStroopsBig),
      earnedStroops: earnedStroopsBig.toString(),
      refundedAmount: stroopsToUnits(refundedStroopsBig),
      refundedStroops: refundedStroopsBig.toString(),
      tokensDelivered: rec.state.tokenCount,
      acknowledgedTokens: rec.state.acknowledgedTokens,
      llmSource: rec.state.llmSource,
      llmModel: rec.state.llmModel,
      upstreamUsage: rec.state.upstreamUsage,
      billingBasis,
      elapsedSeconds: rec.state.elapsedSeconds,
      voucherCount,
      finalNonce: voucher?.nonce ?? 0,
      finalMessageHex: voucher?.messageHex ?? '',
      finalSignatureHex: voucher?.signatureHex ?? '',
      signatureVerified,
      settlementRatioLabel: `1 On-Chain Settlement vs. ${voucherCount} Off-Chain Micro-Voucher${voucherCount === 1 ? '' : 's'}`,
      estimatedSingleTxFeeUnits: ESTIMATED_TX_FEE_UNITS,
      estimatedNaiveFeesUnits,
      feeSavingsPercent,
      openTxHash: rec.state.openTxHash,
      openExplorerUrl: rec.state.openExplorerUrl,
      txHash: rec.state.txHash,
      explorerUrl: rec.state.explorerUrl,
      receiptDigest: rec.state.receiptDigest ?? '',
      ledgerSequence,
      settledAt: rec.state.settledAt ?? new Date().toISOString(),
    };
  }

  /**
   * Buyer-protective bill: the lower of chunks actually delivered and the
   * upstream model's reported completion tokens, capped at the deposit. The
   * client enforces the same cap, so reconciliation can only lower a bill.
   */
  private billableFromUsage(rec: InternalChannelRecord, completionTokens: number, price: bigint): bigint {
    const units = Math.min(rec.state.tokenCount, Math.max(0, Math.floor(completionTokens)));
    const stroops = BigInt(units) * price;
    return stroops > rec.depositStroopsBig ? rec.depositStroopsBig : stroops;
  }

  /** For MPP channels, the same request as an MPP `stellar`/`channel` challenge. */
  private mppChallengeFor(rec: InternalChannelRecord, nonce: number): { mpp?: ReturnType<typeof buildMppChallenge> } {
    if (rec.state.protocol !== 'mpp') return {};
    return {
      mpp: buildMppChallenge({
        channelAddress: rec.state.contractId,
        incrementStroops: rec.spentStroopsBig - rec.acknowledgedStroopsBig,
        cumulativeStroops: rec.spentStroopsBig,
        reference: `${rec.state.channelId}:${nonce}`,
      }),
    };
  }

  /** The bytes the buyer signs: PAYPULSE_V2 on the PayPulse contract, the MPP commitment on a one-way-channel. */
  private commitmentBytes(rec: InternalChannelRecord, amount: bigint, nonce: bigint): Buffer {
    if (rec.state.protocol === 'mpp') {
      return buildMppCommitment({
        networkPassphrase: this.networkPassphrase,
        channelAddress: rec.state.contractId,
        amount,
      });
    }
    return buildVoucherMessage({
      networkId: rec.networkId,
      contractId: rec.state.contractId,
      onChainChannelId: rec.onChainChannelIdBig,
      amountStroops: amount,
      nonce,
    });
  }

  private emitServerTestVoucher(rec: InternalChannelRecord): SignedVoucher {
    if (!rec.buyerKeypair) {
      throw new Error('Cannot server-sign voucher for a non-custodial channel.');
    }
    rec.nonce += 1;
    const deltaTokens = rec.state.tokenCount - rec.lastVoucherTokenCount;
    rec.lastVoucherTokenCount = rec.state.tokenCount;

    const message = this.commitmentBytes(rec, rec.spentStroopsBig, BigInt(rec.nonce));

    const signature = signVoucherPayload(rec.buyerKeypair.privateKey, message);
    const messageHex = message.toString('hex');
    const signatureHex = signature.toString('hex');

    const verified = verifyVoucherSignature({
      publicKeyHex: rec.buyerKeypair.publicKeyHex,
      messageHex,
      signatureHex,
    });

    rec.acknowledgedStroopsBig = rec.spentStroopsBig;
    rec.state.acknowledgedTokens = rec.state.tokenCount;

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
      signer: 'server-test',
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
      upstreamUsage: state.upstreamUsage ? { ...state.upstreamUsage } : null,
    };
  }
}
