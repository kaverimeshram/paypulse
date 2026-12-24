import crypto from 'node:crypto';
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import type { ChannelState } from './types.js';

export const DEMO_CONTRACT_ID =
  'CCPAYPULSE777SOROBANMPPCHANNELTESTNETDEMO000000000000000';
export const ESTIMATED_TX_FEE_USD = 0.00001; // ~100 stroops baseline Stellar inclusion fee

export type LiveChannelErrorCode =
  | 'MISSING_TRUSTLINE'
  | 'INSUFFICIENT_BALANCE'
  | 'SAME_PARTY'
  | 'LIVE_OPEN_FAILED';

export class LiveChannelError extends Error {
  readonly code: LiveChannelErrorCode;
  readonly asset: string;
  readonly buyerAddress: string;
  readonly requiredAmount: number;
  readonly availableAmount?: number;
  readonly canFallbackToSandbox: boolean;

  constructor(params: {
    code: LiveChannelErrorCode;
    message: string;
    asset: string;
    buyerAddress: string;
    requiredAmount: number;
    availableAmount?: number;
    canFallbackToSandbox?: boolean;
  }) {
    super(params.message);
    this.name = 'LiveChannelError';
    this.code = params.code;
    this.asset = params.asset;
    this.buyerAddress = params.buyerAddress;
    this.requiredAmount = params.requiredAmount;
    this.availableAmount = params.availableAmount;
    this.canFallbackToSandbox = params.canFallbackToSandbox ?? true;
  }
}

export function getStellarRpcUrl(): string {
  return process.env.STELLAR_RPC_URL?.trim() || 'https://soroban-testnet.stellar.org';
}

export function getHorizonUrl(): string {
  return process.env.HORIZON_URL?.trim() || 'https://horizon-testnet.stellar.org';
}

export function getNetworkPassphrase(): string {
  return process.env.STELLAR_NETWORK_PASSPHRASE?.trim() || Networks.TESTNET;
}

export function getContractId(): string {
  return (
    process.env.CONTRACT_ID?.trim() ||
    process.env.CHANNEL_CONTRACT_ID?.trim() ||
    DEMO_CONTRACT_ID
  );
}

export function getProviderSecretKey(): string | undefined {
  const val = process.env.PROVIDER_SECRET_KEY?.trim();
  return val ? val : undefined;
}

export function getBuyerSecretKey(): string | undefined {
  const val = process.env.BUYER_SECRET_KEY?.trim();
  return val ? val : undefined;
}

export function getConfiguredProviderPublicKey(): string | undefined {
  const explicit =
    process.env.PROVIDER_PUBLIC_KEY?.trim() || process.env.PROVIDER_ADDRESS?.trim();
  if (explicit) return explicit;
  const secret = getProviderSecretKey();
  if (secret) {
    try {
      return Keypair.fromSecret(secret).publicKey();
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function isLiveModeFlagSet(): boolean {
  const mode = process.env.STELLAR_MODE?.trim().toLowerCase();
  if (mode === 'live' || mode === 'testnet-live') return true;
  return process.env.PAYPULSE_ENABLE_LIVE_TX?.trim().toLowerCase() === 'true';
}

function isValidContractId(id: string): boolean {
  return /^C[A-Z2-7]{55}$/.test(id) && id !== DEMO_CONTRACT_ID;
}

function isValidSecretKey(secret: string | undefined): secret is string {
  if (!secret) return false;
  try {
    Keypair.fromSecret(secret);
    return true;
  } catch {
    return false;
  }
}

export function isLiveTestnetConfigured(): boolean {
  const contractId = getContractId();
  return (
    isLiveModeFlagSet() &&
    isValidContractId(contractId) &&
    isValidSecretKey(getProviderSecretKey()) &&
    isValidSecretKey(getBuyerSecretKey())
  );
}

export function getStellarMode(): 'testnet-live' | 'testnet-sandbox' {
  return isLiveTestnetConfigured() ? 'testnet-live' : 'testnet-sandbox';
}

export function buildExplorerTxUrl(txHash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
}

export function getLiveConfigDiagnostics(): {
  mode: 'testnet-live' | 'testnet-sandbox';
  liveRequested: boolean;
  missingOrInvalid: string[];
} {
  const liveRequested = isLiveModeFlagSet();
  const missingOrInvalid: string[] = [];
  if (!isValidContractId(getContractId())) missingOrInvalid.push('CONTRACT_ID');
  if (!isValidSecretKey(getProviderSecretKey())) missingOrInvalid.push('PROVIDER_SECRET_KEY');
  if (!isValidSecretKey(getBuyerSecretKey())) missingOrInvalid.push('BUYER_SECRET_KEY');

  return {
    mode: getStellarMode(),
    liveRequested,
    missingOrInvalid,
  };
}

/**
 * Generates a realistic 64-character lowercase hex Stellar transaction hash
 * deterministically bound to the final voucher payload in sandbox mode.
 */
export function deriveSandboxTxHash(params: {
  channelId: string;
  finalNonce: number;
  earnedStroops: string;
  signatureHex: string;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      `paypulse-testnet-tx:${params.channelId}:${params.finalNonce}:${params.earnedStroops}:${params.signatureHex}`,
      'utf8',
    )
    .digest('hex');
}

export function getSimulatedCurrentLedger(): number {
  const base = 1_482_900;
  const elapsedTicks = Math.floor((Date.now() % 1_000_000) / 5_000);
  return base + elapsedTicks;
}

export interface OnChainOpenResult {
  onChainChannelId: bigint;
  buyerAddress: string;
  providerAddress: string;
  contractId: string;
  expiryLedger: number;
  txHash: string;
  explorerUrl: string;
  ledgerSequence: number;
  mode: 'testnet-live';
}

export interface SettlementTxResult {
  txHash: string;
  explorerUrl: string;
  ledgerSequence: number;
  mode: 'testnet-live' | 'testnet-sandbox';
}

async function pollTransactionUntilSettled(
  server: rpc.Server,
  txHash: string,
  timeoutMs = 30_000,
): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const statusRes = await server.getTransaction(txHash);
    if (statusRes.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return statusRes;
    }
    if (statusRes.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(
        `Soroban Testnet transaction ${txHash} failed on-chain (status: FAILED).`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
  throw new Error(
    `Timed out waiting for Soroban Testnet transaction ${txHash} to confirm.`,
  );
}

async function invokeContractMethod(params: {
  server: rpc.Server;
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  signer: Keypair;
}): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
  const account = await params.server.getAccount(params.signer.publicKey());
  const contract = new Contract(params.contractId);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: getNetworkPassphrase(),
  })
    .addOperation(contract.call(params.method, ...params.args))
    .setTimeout(60)
    .build();

  const simulation = await params.server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(
      `Soroban simulation failed for ${params.method}: ${simulation.error}`,
    );
  }

  const preparedTx = rpc.assembleTransaction(tx, simulation).build();
  preparedTx.sign(params.signer);

  const sendResponse = await params.server.sendTransaction(preparedTx);
  if (sendResponse.status === 'ERROR') {
    throw new Error(
      `Soroban sendTransaction rejected ${params.method}: ${JSON.stringify(sendResponse.errorResult ?? sendResponse.diagnosticEvents ?? 'unknown error')}`,
    );
  }

  return pollTransactionUntilSettled(params.server, sendResponse.hash);
}

async function checkBuyerSacBalance(params: {
  server: rpc.Server;
  tokenAddress: string;
  buyerAddress: string;
  assetSymbol: string;
  depositStroops: bigint;
}): Promise<void> {
  const requiredAmount = Number(params.depositStroops) / 10_000_000;
  try {
    const account = await params.server.getAccount(params.buyerAddress);
    const tokenContract = new Contract(params.tokenAddress);
    const simTx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: getNetworkPassphrase(),
    })
      .addOperation(tokenContract.call('balance', new Address(params.buyerAddress).toScVal()))
      .setTimeout(30)
      .build();

    const sim = await params.server.simulateTransaction(simTx);
    if (rpc.Api.isSimulationError(sim)) {
      const errText = sim.error ?? '';
      if (/trustline|missing|not found|entry/i.test(errText)) {
        throw new LiveChannelError({
          code: 'MISSING_TRUSTLINE',
          asset: params.assetSymbol,
          buyerAddress: params.buyerAddress,
          requiredAmount,
          availableAmount: 0,
          message: `Buyer account ${params.buyerAddress} is missing a Stellar Testnet ${params.assetSymbol} trustline. Add the trustline and fund at least ${requiredAmount.toFixed(4)} ${params.assetSymbol}, or retry in Sandbox simulation.`,
        });
      }
      throw new LiveChannelError({
        code: 'LIVE_OPEN_FAILED',
        asset: params.assetSymbol,
        buyerAddress: params.buyerAddress,
        requiredAmount,
        message: `Could not verify ${params.assetSymbol} balance for ${params.buyerAddress} on Stellar Testnet (${errText.slice(0, 140)}). You can retry in Sandbox simulation.`,
      });
    }

    const retval = sim.result?.retval;
    if (retval) {
      const balanceBig = BigInt(scValToNative(retval) as bigint | number | string);
      const availableAmount = Number(balanceBig) / 10_000_000;
      if (balanceBig < params.depositStroops) {
        const isZeroTrustline = balanceBig === 0n;
        throw new LiveChannelError({
          code: isZeroTrustline ? 'MISSING_TRUSTLINE' : 'INSUFFICIENT_BALANCE',
          asset: params.assetSymbol,
          buyerAddress: params.buyerAddress,
          requiredAmount,
          availableAmount,
          message: isZeroTrustline
            ? `Buyer account ${params.buyerAddress} has 0 ${params.assetSymbol} on Stellar Testnet (missing trustline or unfunded). Fund it with at least ${requiredAmount.toFixed(4)} ${params.assetSymbol}, or retry in Sandbox simulation.`
            : `Insufficient ${params.assetSymbol} balance on ${params.buyerAddress}: available ${availableAmount.toFixed(6)} ${params.assetSymbol}, required ${requiredAmount.toFixed(6)} ${params.assetSymbol}. Fund the buyer account, lower the float, or retry in Sandbox simulation.`,
        });
      }
    }
  } catch (err) {
    if (err instanceof LiveChannelError) throw err;
    const raw = err instanceof Error ? err.message : String(err);
    throw new LiveChannelError({
      code: 'LIVE_OPEN_FAILED',
      asset: params.assetSymbol,
      buyerAddress: params.buyerAddress,
      requiredAmount,
      message: `Unable to reach Stellar Testnet for ${params.assetSymbol} balance check (${raw.slice(0, 140)}). Check network access or retry in Sandbox simulation.`,
    });
  }
}

function classifyLiveOpenError(
  err: unknown,
  assetSymbol: string,
  buyerAddress: string,
  depositStroops: bigint,
): LiveChannelError {
  if (err instanceof LiveChannelError) return err;
  const requiredAmount = Number(depositStroops) / 10_000_000;
  const raw = err instanceof Error ? err.message : String(err);

  if (/trustline|balance|insufficient|Error\(Contract,\s*#10\)|resulting balance/i.test(raw)) {
    return new LiveChannelError({
      code: /trustline/i.test(raw) ? 'MISSING_TRUSTLINE' : 'INSUFFICIENT_BALANCE',
      asset: assetSymbol,
      buyerAddress,
      requiredAmount,
      message: `Buyer account ${buyerAddress} lacks a funded Stellar Testnet ${assetSymbol} trustline/balance for ${requiredAmount.toFixed(4)} ${assetSymbol}. Fund the account or retry in Sandbox simulation.`,
    });
  }

  return new LiveChannelError({
    code: 'LIVE_OPEN_FAILED',
    asset: assetSymbol,
    buyerAddress,
    requiredAmount,
    message: `Live Testnet open_channel failed for ${assetSymbol} (${raw.slice(0, 180)}). Retry in Sandbox simulation to demo with real Ed25519 signatures.`,
  });
}

/**
 * Opens a real PaymentChannel on Stellar Testnet via `open_channel_with_key`.
 * Automatically returns `null` when running in `testnet-sandbox` mode so callers
 * cleanly fall back to in-memory simulation.
 */
export async function submitOpenChannelTransaction(params: {
  assetSymbol: string;
  tokenAddress: string;
  depositStroops: bigint;
  expiryOffsetLedgers: number;
  buyerVoucherPubKeyRaw: Buffer;
}): Promise<OnChainOpenResult | null> {
  if (!isLiveTestnetConfigured()) {
    return null;
  }

  const contractId = getContractId();
  const buyerKeypair = Keypair.fromSecret(getBuyerSecretKey()!);
  const providerKeypair = Keypair.fromSecret(getProviderSecretKey()!);
  const buyerAddress = buyerKeypair.publicKey();
  const providerAddress = getConfiguredProviderPublicKey() ?? providerKeypair.publicKey();

  if (buyerAddress === providerAddress) {
    throw new LiveChannelError({
      code: 'SAME_PARTY',
      asset: params.assetSymbol,
      buyerAddress,
      requiredAmount: Number(params.depositStroops) / 10_000_000,
      message:
        'BUYER_SECRET_KEY and PROVIDER_SECRET_KEY must represent different Stellar accounts (contract enforces buyer != provider).',
    });
  }

  if (params.buyerVoucherPubKeyRaw.length !== 32) {
    throw new Error(
      `Expected 32-byte Ed25519 buyer voucher public key, got ${params.buyerVoucherPubKeyRaw.length} bytes.`,
    );
  }

  const server = new rpc.Server(getStellarRpcUrl());

  // Pre-flight SEP-41 SAC trustline/balance check so judges get an actionable error
  // instead of a raw Soroban host trap.
  await checkBuyerSacBalance({
    server,
    tokenAddress: params.tokenAddress,
    buyerAddress,
    assetSymbol: params.assetSymbol,
    depositStroops: params.depositStroops,
  });

  try {
    const latestLedger = await server.getLatestLedger();
    const expiryLedger = latestLedger.sequence + Math.max(100, params.expiryOffsetLedgers);

    const txResult = await invokeContractMethod({
      server,
      contractId,
      method: 'open_channel_with_key',
      signer: buyerKeypair,
      args: [
        new Address(buyerAddress).toScVal(),
        new Address(providerAddress).toScVal(),
        new Address(params.tokenAddress).toScVal(),
        nativeToScVal(params.depositStroops, { type: 'i128' }),
        nativeToScVal(expiryLedger, { type: 'u32' }),
        nativeToScVal(params.buyerVoucherPubKeyRaw, { type: 'bytes' }),
      ],
    });

    if (!txResult.returnValue) {
      throw new Error(
        `open_channel_with_key succeeded (${txResult.txHash}) but returned no channel_id value.`,
      );
    }

    const rawChannelId = scValToNative(txResult.returnValue) as bigint | number | string;
    const onChainChannelId = BigInt(rawChannelId);

    return {
      onChainChannelId,
      buyerAddress,
      providerAddress,
      contractId,
      expiryLedger,
      txHash: txResult.txHash,
      explorerUrl: buildExplorerTxUrl(txResult.txHash),
      ledgerSequence: txResult.ledger,
      mode: 'testnet-live',
    };
  } catch (err) {
    throw classifyLiveOpenError(err, params.assetSymbol, buyerAddress, params.depositStroops);
  }
}

/**
 * Executes a single batched settlement on Stellar Testnet via `close_cooperative`.
 * When `STELLAR_MODE=live` and `CONTRACT_ID` + funded keys are configured, submits a
 * real Soroban transaction and returns the confirmed txHash & Stellar Expert URL.
 * Otherwise cleanly returns a deterministic `testnet-sandbox` settlement receipt.
 */
export async function submitSettlementTransaction(
  channel: ChannelState,
  finalNonce: number,
  earnedStroops: string,
  signatureHex: string,
): Promise<SettlementTxResult> {
  const mode = getStellarMode();

  if (mode === 'testnet-live' && channel.mode === 'testnet-live') {
    const providerKeypair = Keypair.fromSecret(getProviderSecretKey()!);
    const contractId = channel.contractId || getContractId();
    const server = new rpc.Server(getStellarRpcUrl());

    const sigBytes = Buffer.from(signatureHex.replace(/^0x/, ''), 'hex');
    if (sigBytes.length !== 64) {
      throw new Error(`Expected 64-byte Ed25519 signature, got ${sigBytes.length} bytes.`);
    }

    const txResult = await invokeContractMethod({
      server,
      contractId,
      method: 'close_cooperative',
      signer: providerKeypair,
      args: [
        nativeToScVal(BigInt(channel.onChainChannelId), { type: 'u64' }),
        nativeToScVal(BigInt(earnedStroops), { type: 'i128' }),
        nativeToScVal(BigInt(finalNonce), { type: 'u64' }),
        nativeToScVal(sigBytes, { type: 'bytes' }),
      ],
    });

    return {
      txHash: txResult.txHash,
      explorerUrl: buildExplorerTxUrl(txResult.txHash),
      ledgerSequence: txResult.ledger,
      mode: 'testnet-live',
    };
  }

  const txHash = deriveSandboxTxHash({
    channelId: channel.channelId,
    finalNonce,
    earnedStroops,
    signatureHex,
  });

  return {
    txHash,
    explorerUrl: buildExplorerTxUrl(txHash),
    ledgerSequence: Math.max(1_000_000, channel.expiryLedger - 820),
    mode: 'testnet-sandbox',
  };
}
