import crypto from 'node:crypto';
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import type { ChannelState } from './types.js';

export const DEPLOYED_TESTNET_CONTRACT_ID =
  'CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX';
export const ESTIMATED_TX_FEE_UNITS = 0.00001; // 100 stroops baseline Stellar inclusion fee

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
    DEPLOYED_TESTNET_CONTRACT_ID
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
  if (mode === 'sandbox' || mode === 'testnet-sandbox') return false;
  if (mode === 'live' || mode === 'testnet-live') return true;
  if (process.env.PAYPULSE_ENABLE_LIVE_TX?.trim().toLowerCase() === 'true') return true;
  // Auto-enable live Testnet when a valid provider secret is configured and sandbox wasn't forced.
  return isValidSecretKey(getProviderSecretKey()) && isValidContractId(getContractId());
}

function isValidContractId(id: string): boolean {
  return /^C[A-Z2-7]{55}$/.test(id);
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
    isValidSecretKey(getProviderSecretKey())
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
  const modeFlag = process.env.STELLAR_MODE?.trim().toLowerCase();
  const liveRequested =
    modeFlag === 'live' ||
    modeFlag === 'testnet-live' ||
    process.env.PAYPULSE_ENABLE_LIVE_TX?.trim().toLowerCase() === 'true';
  const missingOrInvalid: string[] = [];
  if (!isValidContractId(getContractId())) missingOrInvalid.push('CONTRACT_ID');
  if (!isValidSecretKey(getProviderSecretKey())) missingOrInvalid.push('PROVIDER_SECRET_KEY');

  return {
    mode: getStellarMode(),
    liveRequested,
    missingOrInvalid,
  };
}

/**
 * Deterministic 64-char SHA-256 digest of the verified off-chain settlement payload.
 * Never presented as an on-chain transaction hash.
 */
export function deriveReceiptDigest(params: {
  channelId: string;
  finalNonce: number;
  earnedStroops: string;
  signatureHex: string;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      `paypulse-receipt:${params.channelId}:${params.finalNonce}:${params.earnedStroops}:${params.signatureHex}`,
      'utf8',
    )
    .digest('hex');
}

export function getSimulatedCurrentLedger(): number {
  const base = 1_482_900;
  const elapsedTicks = Math.floor((Date.now() % 1_000_000) / 5_000);
  return base + elapsedTicks;
}

export interface PreparedOpenResult {
  unsignedXdr: string;
  buyerAddress: string;
  providerAddress: string;
  contractId: string;
  expiryLedger: number;
  networkPassphrase: string;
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
  txHash: string | null;
  explorerUrl: string | null;
  receiptDigest: string;
  ledgerSequence: number;
  mode: 'testnet-live' | 'testnet-sandbox';
}

export async function pollTransactionUntilSettled(
  server: rpc.Server,
  txHash: string,
  timeoutMs = 35_000,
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

export async function invokeContractMethod(params: {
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

export async function checkBuyerSacBalance(params: {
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
          message: `Buyer account ${params.buyerAddress} is missing a Stellar Testnet ${params.assetSymbol} trustline. Fund with XLM via Friendbot, add the ${params.assetSymbol} trustline, or switch to XLM for 1-click Friendbot funding.`,
        });
      }
      throw new LiveChannelError({
        code: 'LIVE_OPEN_FAILED',
        asset: params.assetSymbol,
        buyerAddress: params.buyerAddress,
        requiredAmount,
        message: `Could not verify ${params.assetSymbol} balance for ${params.buyerAddress} on Stellar Testnet (${errText.slice(0, 140)}).`,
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
            ? `Buyer account ${params.buyerAddress} has 0 ${params.assetSymbol} on Stellar Testnet. Fund it or use Testnet XLM with 1-click Friendbot.`
            : `Insufficient ${params.assetSymbol} balance on ${params.buyerAddress}: available ${availableAmount.toFixed(6)} ${params.assetSymbol}, required ${requiredAmount.toFixed(6)} ${params.assetSymbol}.`,
        });
      }
    }
  } catch (err) {
    if (err instanceof LiveChannelError) throw err;
    const raw = err instanceof Error ? err.message : String(err);
    if (/404|not found/i.test(raw)) {
      throw new LiveChannelError({
        code: 'INSUFFICIENT_BALANCE',
        asset: params.assetSymbol,
        buyerAddress: params.buyerAddress,
        requiredAmount,
        availableAmount: 0,
        message: `Buyer account ${params.buyerAddress} is not funded on Stellar Testnet yet. Fund it via Friendbot first.`,
      });
    }
    throw new LiveChannelError({
      code: 'LIVE_OPEN_FAILED',
      asset: params.assetSymbol,
      buyerAddress: params.buyerAddress,
      requiredAmount,
      message: `Unable to reach Stellar Testnet for ${params.assetSymbol} balance check (${raw.slice(0, 140)}).`,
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
      message: `Buyer account ${buyerAddress} lacks funded Stellar Testnet ${assetSymbol} balance for ${requiredAmount.toFixed(4)} ${assetSymbol}.`,
    });
  }

  return new LiveChannelError({
    code: 'LIVE_OPEN_FAILED',
    asset: assetSymbol,
    buyerAddress,
    requiredAmount,
    message: `Live Testnet open_channel_with_key failed for ${assetSymbol} (${raw.slice(0, 180)}).`,
  });
}

/**
 * Prepares an unsigned Soroban `open_channel_with_key` transaction XDR so the buyer
 * (browser or CLI) signs the escrow transaction locally without sharing their secret key.
 */
export async function prepareOpenChannelTransaction(params: {
  buyerAddress: string;
  assetSymbol: string;
  tokenAddress: string;
  depositStroops: bigint;
  expiryOffsetLedgers: number;
  buyerVoucherPubKeyRaw: Buffer;
}): Promise<PreparedOpenResult> {
  if (!isLiveTestnetConfigured()) {
    throw new Error('Live Stellar Testnet provider is not configured on this server.');
  }

  const contractId = getContractId();
  const providerKeypair = Keypair.fromSecret(getProviderSecretKey()!);
  const providerAddress = getConfiguredProviderPublicKey() ?? providerKeypair.publicKey();
  const buyerAddress = params.buyerAddress.trim();

  if (buyerAddress === providerAddress) {
    throw new LiveChannelError({
      code: 'SAME_PARTY',
      asset: params.assetSymbol,
      buyerAddress,
      requiredAmount: Number(params.depositStroops) / 10_000_000,
      message:
        'Buyer address must be different from provider address (contract enforces buyer != provider).',
    });
  }

  if (params.buyerVoucherPubKeyRaw.length !== 32) {
    throw new Error(
      `Expected 32-byte Ed25519 buyer voucher public key, got ${params.buyerVoucherPubKeyRaw.length} bytes.`,
    );
  }

  const server = new rpc.Server(getStellarRpcUrl());
  await checkBuyerSacBalance({
    server,
    tokenAddress: params.tokenAddress,
    buyerAddress,
    assetSymbol: params.assetSymbol,
    depositStroops: params.depositStroops,
  });

  try {
    const account = await server.getAccount(buyerAddress);
    const latestLedger = await server.getLatestLedger();
    const expiryLedger = latestLedger.sequence + Math.max(20, params.expiryOffsetLedgers);
    const contract = new Contract(contractId);

    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: getNetworkPassphrase(),
    })
      .addOperation(
        contract.call(
          'open_channel_with_key',
          new Address(buyerAddress).toScVal(),
          new Address(providerAddress).toScVal(),
          new Address(params.tokenAddress).toScVal(),
          nativeToScVal(params.depositStroops, { type: 'i128' }),
          nativeToScVal(expiryLedger, { type: 'u32' }),
          nativeToScVal(params.buyerVoucherPubKeyRaw, { type: 'bytes' }),
        ),
      )
      .setTimeout(180)
      .build();

    const simulation = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(simulation)) {
      throw new Error(`Soroban simulation failed for open_channel_with_key: ${simulation.error}`);
    }

    const preparedTx = rpc.assembleTransaction(tx, simulation).build();
    return {
      unsignedXdr: preparedTx.toXDR(),
      buyerAddress,
      providerAddress,
      contractId,
      expiryLedger,
      networkPassphrase: getNetworkPassphrase(),
    };
  } catch (err) {
    throw classifyLiveOpenError(err, params.assetSymbol, buyerAddress, params.depositStroops);
  }
}

/**
 * Verifies that a client-signed `open_channel_with_key` XDR strictly matches the
 * server-issued draft (contract, method, buyer, provider, token, deposit, expiry,
 * voucher pubkey, and valid buyer signature) before relaying to Soroban RPC.
 */
export function verifySignedOpenChannelXdr(params: {
  signedXdr: string;
  buyerAddress: string;
  providerAddress: string;
  tokenAddress: string;
  contractId: string;
  depositStroops: bigint;
  expiryLedger: number;
  buyerPublicKeyHex: string;
  networkPassphrase?: string;
}): Transaction {
  const passphrase = params.networkPassphrase ?? getNetworkPassphrase();
  const parsed = TransactionBuilder.fromXDR(params.signedXdr, passphrase);
  if (!(parsed instanceof Transaction)) {
    throw new Error('Expected a standard Transaction XDR (FeeBumpTransaction not accepted).');
  }
  if (parsed.source !== params.buyerAddress) {
    throw new Error(`Signed transaction source ${parsed.source} does not match buyer ${params.buyerAddress}.`);
  }
  if (parsed.operations.length !== 1) {
    throw new Error(`Expected exactly 1 Soroban operation, found ${parsed.operations.length}.`);
  }

  const txHash = parsed.hash();
  const buyerKp = Keypair.fromPublicKey(params.buyerAddress);
  const validSig = parsed.signatures.some((sig) => buyerKp.verify(txHash, sig.signature));
  if (!validSig) {
    throw new Error('Signed transaction lacks a valid signature from the buyer Stellar account.');
  }

  const op = parsed.operations[0] as {
    type?: string;
    func?: {
      type?: string;
      invokeContract?: {
        contractAddress: xdr.ScAddress;
        functionName: { bytes: Uint8Array };
        args: xdr.ScVal[];
      };
    };
  };

  if (op.type !== 'invokeHostFunction' || op.func?.type !== 'hostFunctionTypeInvokeContract' || !op.func.invokeContract) {
    throw new Error('Signed transaction must invoke a Soroban contract function.');
  }

  const ic = op.func.invokeContract;
  const targetContract = Address.fromScAddress(ic.contractAddress).toString();
  if (targetContract !== params.contractId) {
    throw new Error(`Signed transaction targets contract ${targetContract}, expected ${params.contractId}.`);
  }

  const fnName = Buffer.from(ic.functionName.bytes).toString('utf8');
  if (fnName !== 'open_channel_with_key') {
    throw new Error(`Signed transaction calls ${fnName}, expected open_channel_with_key.`);
  }

  if (ic.args.length !== 6) {
    throw new Error(`Expected 6 arguments for open_channel_with_key, got ${ic.args.length}.`);
  }

  const argBuyer = String(scValToNative(ic.args[0]));
  const argProvider = String(scValToNative(ic.args[1]));
  const argToken = String(scValToNative(ic.args[2]));
  const argDeposit = BigInt(scValToNative(ic.args[3]) as bigint | number | string);
  const argExpiry = Number(scValToNative(ic.args[4]));
  const argPubKeyHex = Buffer.from(scValToNative(ic.args[5]) as Uint8Array).toString('hex').toLowerCase();

  if (argBuyer !== params.buyerAddress) {
    throw new Error(`Signed XDR buyer ${argBuyer} does not match draft ${params.buyerAddress}.`);
  }
  if (argProvider !== params.providerAddress) {
    throw new Error(`Signed XDR provider ${argProvider} does not match draft ${params.providerAddress}.`);
  }
  if (argToken !== params.tokenAddress) {
    throw new Error(`Signed XDR token ${argToken} does not match draft ${params.tokenAddress}.`);
  }
  if (argDeposit !== params.depositStroops) {
    throw new Error(`Signed XDR deposit ${argDeposit} does not match draft ${params.depositStroops}.`);
  }
  if (argExpiry !== params.expiryLedger) {
    throw new Error(`Signed XDR expiryLedger ${argExpiry} does not match draft ${params.expiryLedger}.`);
  }
  if (argPubKeyHex !== params.buyerPublicKeyHex.toLowerCase()) {
    throw new Error('Signed XDR buyer_pubkey does not match draft buyerPublicKeyHex.');
  }

  return parsed;
}

/**
 * Submits a client-signed `open_channel_with_key` XDR to Stellar Testnet RPC after
 * verifying every argument against the server draft, then parses the on-chain `channel_id`.
 */
export async function submitSignedOpenChannelXdr(params: {
  signedXdr: string;
  assetSymbol: string;
  buyerAddress: string;
  providerAddress: string;
  tokenAddress: string;
  contractId: string;
  expiryLedger: number;
  depositStroops: bigint;
  buyerPublicKeyHex: string;
}): Promise<OnChainOpenResult> {
  const tx = verifySignedOpenChannelXdr({
    signedXdr: params.signedXdr,
    buyerAddress: params.buyerAddress,
    providerAddress: params.providerAddress,
    tokenAddress: params.tokenAddress,
    contractId: params.contractId,
    depositStroops: params.depositStroops,
    expiryLedger: params.expiryLedger,
    buyerPublicKeyHex: params.buyerPublicKeyHex,
  });

  const server = new rpc.Server(getStellarRpcUrl());
  try {
    const sendResponse = await server.sendTransaction(tx);
    if (sendResponse.status === 'ERROR') {
      throw new Error(
        `Soroban sendTransaction rejected open_channel_with_key: ${JSON.stringify(sendResponse.errorResult ?? sendResponse.diagnosticEvents ?? 'unknown error')}`,
      );
    }

    const txResult = await pollTransactionUntilSettled(server, sendResponse.hash);
    if (!txResult.returnValue) {
      throw new Error(
        `open_channel_with_key succeeded (${txResult.txHash}) but returned no channel_id value.`,
      );
    }

    const rawChannelId = scValToNative(txResult.returnValue) as bigint | number | string;
    const onChainChannelId = BigInt(rawChannelId);

    return {
      onChainChannelId,
      buyerAddress: params.buyerAddress,
      providerAddress: params.providerAddress,
      contractId: params.contractId,
      expiryLedger: params.expiryLedger,
      txHash: txResult.txHash,
      explorerUrl: buildExplorerTxUrl(txResult.txHash),
      ledgerSequence: txResult.ledger,
      mode: 'testnet-live',
    };
  } catch (err) {
    throw classifyLiveOpenError(err, params.assetSymbol, params.buyerAddress, params.depositStroops);
  }
}

/**
 * Legacy server-assisted channel open (only used if BUYER_SECRET_KEY is explicitly
 * provided for automated test harnesses when no signedXdr is passed).
 */
export async function submitOpenChannelTransaction(params: {
  assetSymbol: string;
  tokenAddress: string;
  depositStroops: bigint;
  expiryOffsetLedgers: number;
  buyerVoucherPubKeyRaw: Buffer;
}): Promise<OnChainOpenResult | null> {
  const buyerSecret = getBuyerSecretKey();
  if (!isLiveTestnetConfigured() || !isValidSecretKey(buyerSecret)) {
    return null;
  }

  const buyerKeypair = Keypair.fromSecret(buyerSecret);
  const prepared = await prepareOpenChannelTransaction({
    buyerAddress: buyerKeypair.publicKey(),
    assetSymbol: params.assetSymbol,
    tokenAddress: params.tokenAddress,
    depositStroops: params.depositStroops,
    expiryOffsetLedgers: params.expiryOffsetLedgers,
    buyerVoucherPubKeyRaw: params.buyerVoucherPubKeyRaw,
  });

  const tx = TransactionBuilder.fromXDR(prepared.unsignedXdr, prepared.networkPassphrase);
  tx.sign(buyerKeypair);

  return submitSignedOpenChannelXdr({
    signedXdr: tx.toXDR(),
    assetSymbol: params.assetSymbol,
    buyerAddress: prepared.buyerAddress,
    providerAddress: prepared.providerAddress,
    tokenAddress: params.tokenAddress,
    contractId: prepared.contractId,
    expiryLedger: prepared.expiryLedger,
    depositStroops: params.depositStroops,
    buyerPublicKeyHex: params.buyerVoucherPubKeyRaw.toString('hex'),
  });
}

/**
 * Executes a single batched settlement on Stellar Testnet via `close_cooperative`.
 */
export async function submitSettlementTransaction(
  channel: ChannelState,
  finalNonce: number,
  earnedStroops: string,
  signatureHex: string,
): Promise<SettlementTxResult> {
  const receiptDigest = deriveReceiptDigest({
    channelId: channel.channelId,
    finalNonce,
    earnedStroops,
    signatureHex,
  });

  if (getStellarMode() === 'testnet-live' && channel.mode === 'testnet-live') {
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
      receiptDigest,
      ledgerSequence: txResult.ledger,
      mode: 'testnet-live',
    };
  }

  return {
    txHash: null,
    explorerUrl: null,
    receiptDigest,
    ledgerSequence: Math.max(1_000_000, channel.expiryLedger - 820),
    mode: 'testnet-sandbox',
  };
}

/**
 * Submits permissionless `close_timeout(channel_id)` once expiryLedger has passed,
 * returning 100% of escrowed funds back to `channel.buyer`.
 */
export async function submitTimeoutTransaction(channel: ChannelState): Promise<{
  txHash: string | null;
  explorerUrl: string | null;
  ledgerSequence: number;
}> {
  if (getStellarMode() === 'testnet-live' && channel.mode === 'testnet-live') {
    const providerKeypair = Keypair.fromSecret(getProviderSecretKey()!);
    const contractId = channel.contractId || getContractId();
    const server = new rpc.Server(getStellarRpcUrl());

    const txResult = await invokeContractMethod({
      server,
      contractId,
      method: 'close_timeout',
      signer: providerKeypair,
      args: [nativeToScVal(BigInt(channel.onChainChannelId), { type: 'u64' })],
    });

    return {
      txHash: txResult.txHash,
      explorerUrl: buildExplorerTxUrl(txResult.txHash),
      ledgerSequence: txResult.ledger,
    };
  }

  return {
    txHash: null,
    explorerUrl: null,
    ledgerSequence: channel.expiryLedger,
  };
}

export async function getCurrentTestnetLedger(): Promise<number> {
  if (!isLiveTestnetConfigured()) {
    return getSimulatedCurrentLedger();
  }
  try {
    const server = new rpc.Server(getStellarRpcUrl());
    const latest = await server.getLatestLedger();
    return latest.sequence;
  } catch {
    return getSimulatedCurrentLedger();
  }
}
