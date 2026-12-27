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
  Account,
  Address,
  Contract,
  Operation,
  Transaction,
  TransactionBuilder,
  hash,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

export type ChannelProtocol = 'paypulse' | 'mpp';

/** Reference build of stellar-experimental/one-way-channel @ 25dea1b (MPP channel mode). */
export const REFERENCE_CHANNEL_WASM_HASH = 'c904ebc0808081357869657a05b594f75c0b31304b074513fd4dd30666438b04';
export const TESTNET_MPP_FACTORY_ID = 'CDU6FQNPABNAAFKYZNZVRVNTWUOIDQXW52DN4LOMDOP3K62P3OSGXPX4';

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

/**
 * The MPP commitment: `{amount, channel, domain: "chancmmt", network}` as ScVal map XDR,
 * byte-identical to `prepare_commitment(amount)` on a one-way-channel. Built locally,
 * so no RPC simulation is needed per commitment while streaming.
 */
export function buildMppCommitment(params: {
  networkPassphrase: string;
  channelAddress: string;
  amount: bigint;
}): Uint8Array {
  const value = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('amount'), val: nativeToScVal(params.amount, { type: 'i128' }) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('channel'), val: new Address(params.channelAddress).toScVal() }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('domain'), val: xdr.ScVal.scvSymbol('chancmmt') }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('network'), val: xdr.ScVal.scvBytes(hash(params.networkPassphrase)) }),
  ]);
  return new Uint8Array(value.toXDR());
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
      protocol?: ChannelProtocol;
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
    const message =
      this.ctx.protocol === 'mpp'
        ? buildMppCommitment({
            networkPassphrase: this.ctx.networkPassphrase,
            channelAddress: this.ctx.contractId,
            amount,
          })
        : buildCommitmentMessage({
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

  /**
   * The closing commitment. When the buyer stops or settles mid-stream, the server may already have
   * counted chunks that were still in flight and never arrived. Sign for what was actually received
   * (capped at the server's ask), never more. Returns null when nothing new arrived since the last
   * signature, so there is nothing to sign.
   */
  approveFinal(
    challenge: CommitmentChallenge & { tokenCount: number },
  ): { message: Uint8Array; amount: bigint; nonce: number; tokenCount: number } | null {
    const asked = BigInt(challenge.amountStroops);
    const owed = asked > this.maxOwedStroops ? this.maxOwedStroops : asked;
    if (this.lastNonce > 0 && owed <= this.lastSignedStroops) return null;
    // A capped amount has different bytes than the server built, so they are rebuilt locally only.
    const approved = this.approve({
      ...challenge,
      amountStroops: owed.toString(),
      messageHex: owed === asked ? challenge.messageHex : undefined,
    });
    return { ...approved, tokenCount: Math.min(challenge.tokenCount, this.received) };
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

/**
 * MPP mode: checks the unsigned `factory.open(...)` before signing. The only
 * authorizations it may grant are factory.open -> new channel __constructor ->
 * one token transfer of exactly the deposit from the buyer into that channel.
 * Returns the channel address the transaction will create.
 */
export function assertMppOpenTransaction(params: {
  unsignedXdr: string;
  networkPassphrase: string;
  factoryId: string;
  buyerAddress: string;
  providerAddress: string;
  tokenAddress: string;
  depositStroops: bigint;
  voucherPublicKeyHex: string;
  maxFeeStroops?: bigint;
}): { tx: Transaction; channelAddress: string } {
  const tx = TransactionBuilder.fromXDR(params.unsignedXdr, params.networkPassphrase);
  if (!(tx instanceof Transaction)) throw new GuardError('Fee-bump transactions are not accepted.');
  if (tx.source !== params.buyerAddress) throw new GuardError('Transaction source is not the buyer.');
  const maxFee = params.maxFeeStroops ?? DEFAULT_MAX_OPEN_FEE_STROOPS;
  if (BigInt(tx.fee) > maxFee) throw new GuardError(`Fee ${tx.fee} stroops exceeds the ${maxFee} cap.`);
  if (tx.operations.length !== 1) throw new GuardError('Expected exactly one operation.');
  const op = tx.operations[0] as Operation.InvokeHostFunction;
  if (op.type !== 'invokeHostFunction' || unionName(op.func) !== 'hostFunctionTypeInvokeContract') {
    throw new GuardError('Transaction must be a single contract call.');
  }
  if (op.source && op.source !== params.buyerAddress) throw new GuardError('Operation source is not the buyer.');

  const call = readCall(field(op.func, 'invokeContract'));
  if (call.contract !== params.factoryId) throw new GuardError(`Transaction targets ${call.contract}, not the MPP factory.`);
  if (call.fn !== 'open') throw new GuardError(`Transaction calls ${call.fn}, expected open.`);
  const a = call.args;
  if (a.length !== 7) throw new GuardError(`Expected 7 arguments to open, got ${a.length}.`);
  const pk = bytesToHex(new Uint8Array(scValToNative(a[3]) as Uint8Array));
  if (addressOf(a[1]) !== params.tokenAddress) throw new GuardError('Token argument mismatch.');
  if (addressOf(a[2]) !== params.buyerAddress) throw new GuardError('Funder argument mismatch.');
  if (pk !== params.voucherPublicKeyHex.toLowerCase().replace(/^0x/, '')) throw new GuardError('Commitment key mismatch.');
  if (addressOf(a[4]) !== params.providerAddress) throw new GuardError('Recipient argument mismatch.');
  if (BigInt(scValToNative(a[5]) as bigint) !== params.depositStroops) throw new GuardError('Deposit argument mismatch.');
  if (Number(scValToNative(a[6])) < 100) throw new GuardError('Refund waiting period is too short.');

  const entries = (op.auth ?? []) as Loose[];
  if (entries.length !== 1) throw new GuardError(`Expected one authorization, got ${entries.length}.`);
  const root = field(entries[0], 'rootInvocation');
  const rootCall = contractCallOf(field(root, 'function'));
  if (!rootCall || rootCall.contract !== params.factoryId || rootCall.fn !== 'open') {
    throw new GuardError('Authorization root is not factory.open.');
  }
  const subs = (field(root, 'subInvocations') ?? []) as Loose[];
  const ctor = subs.length === 1 ? contractCallOf(field(subs[0], 'function')) : null;
  if (!ctor || ctor.fn !== '__constructor') throw new GuardError('Expected exactly the new channel constructor.');
  const channelAddress = ctor.contract;
  const transfers = (field(subs[0], 'subInvocations') ?? []) as Loose[];
  const t = transfers.length === 1 ? contractCallOf(field(transfers[0], 'function')) : null;
  const ok =
    t !== null &&
    t.contract === params.tokenAddress &&
    t.fn === 'transfer' &&
    t.args.length === 3 &&
    addressOf(t.args[0]) === params.buyerAddress &&
    addressOf(t.args[1]) === channelAddress &&
    BigInt(scValToNative(t.args[2]) as bigint) === params.depositStroops &&
    (field(transfers[0], 'subInvocations') ?? []).length === 0;
  if (!ok) throw new GuardError('Authorization moves funds other than the deposit into the new channel.');
  return { tx, channelAddress };
}

/**
 * MPP mode: reads the factory's `wasm_hash()` and refuses if it is not the reference
 * one-way-channel build, so the factory admin cannot swap in different channel code.
 */
export async function assertFactoryWasmHash(params: {
  rpcUrl: string;
  networkPassphrase: string;
  factoryId: string;
  expectedHash?: string;
}): Promise<void> {
  const server = new rpc.Server(params.rpcUrl);
  const sim = await server.simulateTransaction(
    new TransactionBuilder(new Account('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', '0'), {
      fee: '100',
      networkPassphrase: params.networkPassphrase,
    })
      .addOperation(new Contract(params.factoryId).call('wasm_hash'))
      .setTimeout(30)
      .build(),
  );
  if (rpc.Api.isSimulationError(sim) || !sim.result?.retval) {
    throw new GuardError('Could not read the MPP factory wasm hash.');
  }
  const got = bytesToHex(new Uint8Array(scValToNative(sim.result.retval) as Uint8Array));
  const expected = params.expectedHash ?? REFERENCE_CHANNEL_WASM_HASH;
  if (got !== expected) throw new GuardError(`Factory deploys channel code ${got}, expected reference ${expected}.`);
}
