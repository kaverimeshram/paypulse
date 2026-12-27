/**
 * MPP-native channel mode.
 *
 * Uses Stellar's reference `stellar-experimental/one-way-channel` contract (the
 * contract behind `@stellar/mpp` channel mode), opened through its factory, with
 * the standard MPP commitment (`{domain: "chancmmt", network, channel, amount}`
 * as ScVal XDR) and the MPP `stellar`/`channel` credential payload
 * (`{action: "voucher", amount, signature}`), carried inside one SSE stream.
 */
import crypto from 'node:crypto';
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Transaction,
  TransactionBuilder,
  hash,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import {
  LiveChannelError,
  buildExplorerTxUrl,
  checkBuyerSacBalance,
  getConfiguredProviderPublicKey,
  getNetworkPassphrase,
  getProviderSecretKey,
  getStellarRpcUrl,
  invokeContractMethod,
  pollTransactionUntilSettled,
} from './stellar.js';

/** Factory for the reference one-way-channel, deployed on Testnet for PayPulse. */
export const DEPLOYED_MPP_FACTORY_ID = 'CDU6FQNPABNAAFKYZNZVRVNTWUOIDQXW52DN4LOMDOP3K62P3OSGXPX4';
/**
 * SHA-256 of `channel.wasm` built from stellar-experimental/one-way-channel @ 25dea1b.
 * Clients compare the factory's `wasm_hash()` to this before signing.
 */
export const REFERENCE_CHANNEL_WASM_HASH = 'c904ebc0808081357869657a05b594f75c0b31304b074513fd4dd30666438b04';
export const MPP_COMMITMENT_DOMAIN = 'chancmmt';
/** Ledgers the provider has to redeem after a buyer starts an on-chain exit (~1 day). */
export const DEFAULT_REFUND_WAITING_PERIOD = 17_280;

export function getMppFactoryId(): string {
  return process.env.MPP_FACTORY_ID?.trim() || DEPLOYED_MPP_FACTORY_ID;
}

export function getMppChannelWasmHash(): string {
  return process.env.MPP_CHANNEL_WASM_HASH?.trim() || REFERENCE_CHANNEL_WASM_HASH;
}

/** The exact bytes `prepare_commitment(amount)` returns on a one-way-channel. */
export function buildMppCommitment(params: {
  networkPassphrase: string;
  channelAddress: string;
  amount: bigint;
}): Buffer {
  const value = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('amount'), val: nativeToScVal(params.amount, { type: 'i128' }) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('channel'), val: new Address(params.channelAddress).toScVal() }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('domain'), val: xdr.ScVal.scvSymbol(MPP_COMMITMENT_DOMAIN) }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('network'),
      val: xdr.ScVal.scvBytes(Buffer.from(hash(params.networkPassphrase))),
    }),
  ]);
  return Buffer.from(value.toXDR());
}

/** MPP `stellar`/`channel` challenge, as `@stellar/mpp` issues it, sent inside the SSE stream. */
export function buildMppChallenge(params: {
  channelAddress: string;
  incrementStroops: bigint;
  cumulativeStroops: bigint;
  reference: string;
}) {
  return {
    method: 'stellar',
    intent: 'channel',
    request: {
      amount: params.incrementStroops.toString(),
      channel: params.channelAddress,
      methodDetails: {
        network: 'testnet',
        cumulativeAmount: params.cumulativeStroops.toString(),
        reference: params.reference,
      },
    },
  };
}

export interface PreparedMppOpen {
  unsignedXdr: string;
  buyerAddress: string;
  providerAddress: string;
  factoryId: string;
  channelAddress: string;
  saltHex: string;
  refundWaitingPeriod: number;
  networkPassphrase: string;
  expiryLedger: number;
}

/** Builds and simulates an unsigned `factory.open(...)` for the buyer to check and sign. */
export async function prepareMppOpenTransaction(params: {
  buyerAddress: string;
  assetSymbol: string;
  tokenAddress: string;
  depositStroops: bigint;
  buyerVoucherPubKeyRaw: Buffer;
  refundWaitingPeriod?: number;
}): Promise<PreparedMppOpen> {
  const providerAddress =
    getConfiguredProviderPublicKey() ?? Keypair.fromSecret(getProviderSecretKey()!).publicKey();
  const buyerAddress = params.buyerAddress.trim();
  if (buyerAddress === providerAddress) {
    throw new Error('Buyer address must differ from the provider address.');
  }
  const server = new rpc.Server(getStellarRpcUrl());
  await checkBuyerSacBalance({
    server,
    tokenAddress: params.tokenAddress,
    buyerAddress,
    assetSymbol: params.assetSymbol,
    depositStroops: params.depositStroops,
  });

  const factoryId = getMppFactoryId();
  const salt = crypto.randomBytes(32);
  const refundWaitingPeriod = params.refundWaitingPeriod ?? DEFAULT_REFUND_WAITING_PERIOD;
  const account = await server.getAccount(buyerAddress);
  const latest = await server.getLatestLedger();

  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: getNetworkPassphrase() })
    .addOperation(
      new Contract(factoryId).call(
        'open',
        nativeToScVal(salt, { type: 'bytes' }),
        new Address(params.tokenAddress).toScVal(),
        new Address(buyerAddress).toScVal(),
        nativeToScVal(params.buyerVoucherPubKeyRaw, { type: 'bytes' }),
        new Address(providerAddress).toScVal(),
        nativeToScVal(params.depositStroops, { type: 'i128' }),
        nativeToScVal(refundWaitingPeriod, { type: 'u32' }),
      ),
    )
    .setTimeout(180)
    .build();

  const simulation = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new LiveChannelError({
      code: 'LIVE_OPEN_FAILED',
      asset: params.assetSymbol,
      buyerAddress,
      requiredAmount: Number(params.depositStroops) / 10_000_000,
      message: `MPP channel open simulation failed: ${simulation.error.slice(0, 180)}`,
    });
  }
  const channelAddress = String(scValToNative(simulation.result!.retval));
  const prepared = rpc.assembleTransaction(tx, simulation).build();

  return {
    unsignedXdr: prepared.toXDR(),
    buyerAddress,
    providerAddress,
    factoryId,
    channelAddress,
    saltHex: salt.toString('hex'),
    refundWaitingPeriod,
    networkPassphrase: getNetworkPassphrase(),
    expiryLedger: latest.sequence + refundWaitingPeriod,
  };
}

/** Relays the buyer-signed `factory.open` after checking it is the draft, and returns the channel address. */
export async function submitSignedMppOpen(params: {
  signedXdr: string;
  draft: {
    buyerAddress: string;
    factoryId: string;
    saltHex: string;
    buyerPublicKeyHex: string;
    depositStroops: bigint;
    channelAddress: string;
  };
}): Promise<{ channelAddress: string; txHash: string; explorerUrl: string }> {
  const tx = TransactionBuilder.fromXDR(params.signedXdr, getNetworkPassphrase());
  if (!(tx instanceof Transaction)) throw new Error('Fee-bump transactions are not accepted.');
  if (tx.source !== params.draft.buyerAddress) throw new Error('Signed transaction source is not the buyer.');
  if (tx.operations.length !== 1) throw new Error('Expected exactly one operation.');
  const buyerKp = Keypair.fromPublicKey(params.draft.buyerAddress);
  if (!tx.signatures.some((sig) => buyerKp.verify(tx.hash(), sig.signature))) {
    throw new Error('Signed transaction lacks a valid buyer signature.');
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ic: any = (tx.operations[0] as any).func?.invokeContract;
  if (!ic || Address.fromScAddress(ic.contractAddress).toString() !== params.draft.factoryId) {
    throw new Error('Signed transaction does not call the MPP channel factory.');
  }
  if (String(ic.functionName) !== 'open') throw new Error('Signed transaction must call factory.open.');
  const args = ic.args as xdr.ScVal[];
  const salt = Buffer.from(scValToNative(args[0]) as Uint8Array).toString('hex');
  const pk = Buffer.from(scValToNative(args[3]) as Uint8Array).toString('hex');
  const amount = BigInt(scValToNative(args[5]) as bigint);
  if (salt !== params.draft.saltHex || pk !== params.draft.buyerPublicKeyHex || amount !== params.draft.depositStroops) {
    throw new Error('Signed factory.open arguments do not match the draft.');
  }

  const server = new rpc.Server(getStellarRpcUrl());
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR') {
    throw new Error(`MPP channel open rejected: ${JSON.stringify(sent.errorResult ?? 'unknown')}`);
  }
  const result = await pollTransactionUntilSettled(server, sent.hash);
  const channelAddress = result.returnValue ? String(scValToNative(result.returnValue)) : params.draft.channelAddress;
  if (channelAddress !== params.draft.channelAddress) {
    throw new Error(`Opened channel ${channelAddress} differs from simulated ${params.draft.channelAddress}.`);
  }
  return { channelAddress, txHash: result.txHash, explorerUrl: buildExplorerTxUrl(result.txHash) };
}

/** Provider closes the one-way-channel with the latest commitment; the contract refunds the rest. */
export async function closeMppChannel(params: {
  channelAddress: string;
  amountStroops: bigint;
  signatureHex: string;
}): Promise<{ txHash: string; explorerUrl: string; ledgerSequence: number }> {
  const sig = Buffer.from(params.signatureHex.replace(/^0x/, ''), 'hex');
  if (sig.length !== 64) throw new Error('Expected a 64-byte Ed25519 signature.');
  const result = await invokeContractMethod({
    server: new rpc.Server(getStellarRpcUrl()),
    contractId: params.channelAddress,
    method: 'close',
    signer: Keypair.fromSecret(getProviderSecretKey()!),
    args: [nativeToScVal(params.amountStroops, { type: 'i128' }), nativeToScVal(sig, { type: 'bytes' })],
  });
  return { txHash: result.txHash, explorerUrl: buildExplorerTxUrl(result.txHash), ledgerSequence: result.ledger };
}
