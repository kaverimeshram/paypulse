/**
 * PayPulse buyer-side guard, shared by the browser console and `cli/paypulse-cli.ts`.
 *
 * The metering server is not trusted. Before the buyer signs anything:
 * - the open transaction is decoded and checked against what the buyer asked for
 *   (contract, function, buyer, provider, token, deposit, commitment key, fee,
 *   and every Soroban authorization it would grant);
 * - every commitment is rebuilt locally from the buyer's own state. The buyer
 *   never signs server-supplied bytes, never signs more than the chunks it has
 *   actually received at the price quoted at open, and never more than its deposit.
 */
import {
  Address,
  Operation,
  Transaction,
  TransactionBuilder,
  hash,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

export const COMMITMENT_PREFIX = 'PAYPULSE_V2';
export const COMMITMENT_LENGTH = 115;

/** Verified Stellar Testnet Soroban Asset Contracts. */
export const TESTNET_SAC: Record<'XLM' | 'USDC', string> = {
  XLM: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  USDC: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
};

/** Upper bound on the network fee a buyer will sign for an open (2 XLM). */
export const DEFAULT_MAX_OPEN_FEE_STROOPS = 20_000_000n;

export class GuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GuardError';
  }
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function u64BE(value: bigint): Uint8Array {
  if (value < 0n || value >= 1n << 64n) throw new GuardError(`u64 out of range: ${value}`);
  const out = new Uint8Array(8);
  let v = value;
  for (let i = 7; i >= 0; i -= 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function i128BE(value: bigint): Uint8Array {
  const out = new Uint8Array(16);
  let v = BigInt.asUintN(128, value);
  for (let i = 15; i >= 0; i -= 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The 115-byte payload the contract's `build_voucher_message` produces. */
export function buildCommitmentMessage(params: {
  networkPassphrase: string;
  contractId: string;
  onChainChannelId: bigint;
  cumulativeAmount: bigint;
  nonce: bigint;
}): Uint8Array {
  const msg = concatBytes([
    new TextEncoder().encode(COMMITMENT_PREFIX),
    new Uint8Array(hash(params.networkPassphrase)),
    new Uint8Array(new Address(params.contractId).toScVal().toXDR()),
    u64BE(params.onChainChannelId),
    i128BE(params.cumulativeAmount),
    u64BE(params.nonce),
  ]);
  if (msg.length !== COMMITMENT_LENGTH) {
    throw new GuardError(`Commitment must be ${COMMITMENT_LENGTH} bytes, got ${msg.length}`);
  }
  return msg;
}

export interface CommitmentChallenge {
  nextNonce: number;
  amountStroops: string;
  messageHex?: string;
}

/**
 * Tracks what the buyer has actually received and decides what it will sign.
 * Price and deposit are pinned when the channel opens and cannot change mid-stream.
 */
export class SpendGuard {
  private received = 0;
  private lastSignedStroops = 0n;
  private lastNonce = 0;

  constructor(
    private readonly ctx: {
      networkPassphrase: string;
      contractId: string;
      onChainChannelId: bigint;
      depositStroops: bigint;
      pricePerChunkStroops: bigint;
    },
  ) {
    if (ctx.pricePerChunkStroops <= 0n) throw new GuardError('Quoted price must be positive.');
  }

  /** Call once for every content chunk actually rendered/received. */
  noteChunk(): void {
    this.received += 1;
  }

  get chunksReceived(): number {
    return this.received;
  }

  /** The most this buyer will ever owe right now. */
  get maxOwedStroops(): bigint {
    const owed = BigInt(this.received) * this.ctx.pricePerChunkStroops;
    return owed > this.ctx.depositStroops ? this.ctx.depositStroops : owed;
  }

  /**
   * Validates a server challenge and returns the locally built bytes to sign.
   * Throws (and the buyer signs nothing) if the server asks for more than is owed.
   */
  approve(challenge: CommitmentChallenge): { message: Uint8Array; amount: bigint; nonce: number } {
    const amount = BigInt(challenge.amountStroops);
    const nonce = Number(challenge.nextNonce);
    if (!Number.isSafeInteger(nonce) || nonce <= this.lastNonce) {
      throw new GuardError(`Refusing commitment: nonce ${challenge.nextNonce} is not above ${this.lastNonce}.`);
    }
    if (amount < this.lastSignedStroops) {
      throw new GuardError(`Refusing commitment: ${amount} is below the last signed ${this.lastSignedStroops}.`);
    }
    if (amount > this.maxOwedStroops) {
      throw new GuardError(
        `Refusing commitment: server asked for ${amount} stroops but only ${this.received} chunks ` +
          `(${this.maxOwedStroops} stroops) were received.`,
      );
    }
    const message = buildCommitmentMessage({
      networkPassphrase: this.ctx.networkPassphrase,
      contractId: this.ctx.contractId,
      onChainChannelId: this.ctx.onChainChannelId,
      cumulativeAmount: amount,
      nonce: BigInt(nonce),
    });
    if (challenge.messageHex && challenge.messageHex.toLowerCase() !== bytesToHex(message)) {
      throw new GuardError('Refusing commitment: server-supplied bytes differ from the locally built message.');
    }
    this.lastSignedStroops = amount;
    this.lastNonce = nonce;
    return { message, amount, nonce };
  }
}

// stellar-sdk 17 decodes XDR into plain objects with properties, older
// versions expose accessor methods. Read either shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
function field(obj: Loose, key: string): Loose {
  const v = obj?.[key];
  return typeof v === 'function' ? v.call(obj) : v;
}
function unionName(obj: Loose): string {
  return String(obj?.type ?? obj?.switch?.()?.name ?? '');
}

interface ContractCall {
  contract: string;
  fn: string;
  args: xdr.ScVal[];
}

function readCall(ic: Loose): ContractCall {
  return {
    contract: Address.fromScAddress(field(ic, 'contractAddress')).toString(),
    fn: String(field(ic, 'functionName')),
    args: field(ic, 'args') ?? [],
  };
}

function contractCallOf(fn: Loose): ContractCall | null {
  return unionName(fn) === 'sorobanAuthorizedFunctionTypeContractFn' ? readCall(field(fn, 'contractFn')) : null;
}

function addressOf(val: xdr.ScVal): string {
  return String(scValToNative(val));
}

/**
 * Decodes the unsigned open transaction from the server and throws unless it
 * does exactly what the buyer asked for. Call before signing.
 */
export function assertOpenTransaction(params: {
  unsignedXdr: string;
  networkPassphrase: string;
  contractId: string;
  buyerAddress: string;
  providerAddress: string;
  tokenAddress: string;
  depositStroops: bigint;
  voucherPublicKeyHex: string;
  maxFeeStroops?: bigint;
}): Transaction {
  const tx = TransactionBuilder.fromXDR(params.unsignedXdr, params.networkPassphrase);
  if (!(tx instanceof Transaction)) throw new GuardError('Fee-bump transactions are not accepted.');
  if (tx.source !== params.buyerAddress) throw new GuardError(`Transaction source ${tx.source} is not the buyer.`);
  const maxFee = params.maxFeeStroops ?? DEFAULT_MAX_OPEN_FEE_STROOPS;
  if (BigInt(tx.fee) > maxFee) throw new GuardError(`Fee ${tx.fee} stroops exceeds the ${maxFee} cap.`);
  if (tx.operations.length !== 1) throw new GuardError(`Expected 1 operation, got ${tx.operations.length}.`);

  const op = tx.operations[0] as Operation.InvokeHostFunction;
  if (op.type !== 'invokeHostFunction' || unionName(op.func) !== 'hostFunctionTypeInvokeContract') {
    throw new GuardError('Transaction must be a single contract call.');
  }
  if (op.source && op.source !== params.buyerAddress) throw new GuardError('Operation source is not the buyer.');

  const call = readCall(field(op.func, 'invokeContract'));
  if (call.contract !== params.contractId) {
    throw new GuardError(`Transaction targets ${call.contract}, expected ${params.contractId}.`);
  }
  if (call.fn !== 'open_channel_with_key') {
    throw new GuardError(`Transaction calls ${call.fn}, expected open_channel_with_key.`);
  }
  const args = call.args;
  if (args.length !== 6) throw new GuardError(`Expected 6 arguments, got ${args.length}.`);
  if (addressOf(args[0]) !== params.buyerAddress) throw new GuardError('Buyer argument mismatch.');
  if (addressOf(args[1]) !== params.providerAddress) throw new GuardError('Provider argument mismatch.');
  if (addressOf(args[2]) !== params.tokenAddress) throw new GuardError('Token argument mismatch.');
  if (BigInt(scValToNative(args[3]) as bigint) !== params.depositStroops) throw new GuardError('Deposit argument mismatch.');
  const pk = bytesToHex(new Uint8Array(scValToNative(args[5]) as Uint8Array));
  if (pk !== params.voucherPublicKeyHex.toLowerCase().replace(/^0x/, '')) {
    throw new GuardError('Commitment key argument mismatch.');
  }

  // Every authorization the buyer grants must be this call, and its only
  // sub-call must move exactly the deposit from the buyer into the contract.
  for (const entry of (op.auth ?? []) as Loose[]) {
    const root = field(entry, 'rootInvocation');
    const rootCall = contractCallOf(field(root, 'function'));
    if (!rootCall || rootCall.contract !== params.contractId) {
      throw new GuardError('Transaction requests an authorization outside the PayPulse contract.');
    }
    if (rootCall.fn !== 'open_channel_with_key') {
      throw new GuardError('Transaction authorizes an unexpected contract function.');
    }
    for (const sub of (field(root, 'subInvocations') ?? []) as Loose[]) {
      const subCall = contractCallOf(field(sub, 'function'));
      if (!subCall) throw new GuardError('Unexpected non-contract sub-authorization.');
      const a = subCall.args;
      const ok =
        subCall.contract === params.tokenAddress &&
        subCall.fn === 'transfer' &&
        a.length === 3 &&
        addressOf(a[0]) === params.buyerAddress &&
        addressOf(a[1]) === params.contractId &&
        BigInt(scValToNative(a[2]) as bigint) === params.depositStroops &&
        (field(sub, 'subInvocations') ?? []).length === 0;
      if (!ok) throw new GuardError('Transaction authorizes a token movement other than the deposit.');
    }
  }
  return tx;
}
