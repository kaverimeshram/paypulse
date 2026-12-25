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

/**
 * Opens a real PaymentChannel on Stellar Testnet via `open_channel_with_key`.
 * Automatically returns `null` when running in `testnet-sandbox` mode so callers
 * cleanly fall back to in-memory simulation.
 */
export async function submitOpenChannelTransaction(params: {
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
    throw new Error(
      'BUYER_SECRET_KEY and PROVIDER_SECRET_KEY must represent different Stellar accounts (contract enforces buyer != provider).',
    );
  }

  if (params.buyerVoucherPubKeyRaw.length !== 32) {
    throw new Error(
      `Expected 32-byte Ed25519 buyer voucher public key, got ${params.buyerVoucherPubKeyRaw.length} bytes.`,
    );
  }

  const server = new rpc.Server(getStellarRpcUrl());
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
