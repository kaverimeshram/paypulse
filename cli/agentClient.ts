/**
 * PayPulse agent client: open a capped Stellar channel, stream an answer, sign a commitment
 * for each batch of chunks actually received, then settle once.
 *
 * Shared by the CLI (`paypulse-cli.ts`), the MCP server (`paypulse-mcp.ts`) and the local
 * OpenAI-compatible proxy (`paypulse-proxy.ts`). Keys never leave this process.
 */
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const backendRequire = createRequire(path.resolve(currentDir, '../backend/package.json'));
const { Keypair } = backendRequire('@stellar/stellar-sdk') as typeof import('@stellar/stellar-sdk');
import {
  SpendGuard,
  TESTNET_MPP_FACTORY_ID,
  TESTNET_SAC,
  assertFactoryWasmHash,
  assertMppOpenTransaction,
  assertOpenTransaction,
  type ChannelProtocol,
} from '../frontend/src/lib/paypulseClient.js';

export type AssetSymbol = 'XLM' | 'USDC';

export interface PaidCompletionOptions {
  url: string;
  prompt: string;
  asset: AssetSymbol;
  /** Most the agent will lock in the channel, in asset units. It can never pay more. */
  deposit: number;
  protocol: ChannelProtocol;
  /** Stop the stream (and stop paying) after this many chunks. */
  maxTokens: number | null;
  /** Funded Testnet account; otherwise a fresh one is created and funded via Friendbot. */
  buyerSecret: string | null;
  /** Pin the PayPulse contract; otherwise the server's is used (and reported). */
  contractId: string | null;
  mppFactoryId?: string;
  rpcUrl?: string;
  fund: boolean;
  sandbox: boolean;
}

export interface PaidCompletionHooks {
  log?: (line: string) => void;
  onToken?: (token: string) => void;
  onVoucher?: (voucher: VoucherEvent) => void;
}

export interface OpenedChannel {
  channelId: string;
  onChainChannelId: string;
  asset: AssetSymbol;
  depositAmount: number;
  buyerAddress: string;
  buyerPublicKeyHex: string;
  expiryLedger: number;
  mode: 'testnet-live' | 'testnet-sandbox';
  nonCustodial: boolean;
  openTxHash: string | null;
  openExplorerUrl: string | null;
  depositStroops: string;
  contractId: string;
  accessToken: string;
}

export interface VoucherEvent {
  nonce: number;
  tokenCount: number;
  cumulativeCost: number;
  amountStroops: string;
  signatureHex: string;
  verified: boolean;
  signer: 'client' | 'server-test';
}

export interface SettlementReceipt {
  channelId: string;
  onChainChannelId: string;
  asset: string;
  currencySign: string;
  nonCustodial: boolean;
  tokensDelivered: number;
  acknowledgedTokens: number;
  llmSource: string;
  llmModel: string;
  upstreamUsage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
  earnedAmount: number;
  refundedAmount: number;
  voucherCount: number;
  finalNonce: number;
  signatureVerified: boolean;
  settlementRatioLabel: string;
  openTxHash: string | null;
  openExplorerUrl: string | null;
  txHash: string | null;
  explorerUrl: string | null;
  receiptDigest: string;
}

export interface PaidCompletionResult {
  output: string;
  live: boolean;
  llmSource: string;
  llmModel: string;
  stoppedByCap: boolean;
  chunks: number;
  channel: OpenedChannel;
  receipt: SettlementReceipt;
}

interface HealthResponse {
  mode: 'testnet-live' | 'testnet-sandbox';
  networkPassphrase: string;
  contractId: string;
  providerAddress: string;
  llmSource: 'upstream' | 'simulator';
  llmModel: string;
}

interface Challenge {
  nextNonce: number;
  amountStroops: string;
  messageHex: string;
  tokenCount: number;
}

export function defaultDeposit(asset: AssetSymbol): number {
  return asset === 'USDC' ? 0.05 : 0.5;
}

function generateVoucherKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const publicKeyHex = Buffer.from(spki.subarray(spki.length - 32)).toString('hex');
  return { publicKeyHex, privateKey };
}

function signBytes(privateKey: crypto.KeyObject, message: Uint8Array): string {
  return crypto.sign(null, Buffer.from(message), privateKey).toString('hex');
}

async function postJson<T>(url: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`POST ${new URL(url).pathname} failed (HTTP ${res.status}): ${await res.text()}`);
  }
  return (await res.json()) as T;
}

export async function payForCompletion(
  opts: PaidCompletionOptions,
  hooks: PaidCompletionHooks = {},
): Promise<PaidCompletionResult> {
  const log = hooks.log ?? (() => {});
  const base = opts.url.replace(/\/$/, '');

  const healthRes = await fetch(`${base}/api/health`);
  if (!healthRes.ok) throw new Error(`GET /api/health failed (HTTP ${healthRes.status})`);
  const health = (await healthRes.json()) as HealthResponse;

  // Pin everything the buyer relies on before talking money with the server.
  const contractId = opts.contractId ?? health.contractId;
  const mppFactoryId = opts.mppFactoryId ?? TESTNET_MPP_FACTORY_ID;
  const rpcUrl = opts.rpcUrl ?? 'https://soroban-testnet.stellar.org';
  const assetsRes = await fetch(`${base}/api/assets`);
  const quoted = ((await assetsRes.json()) as { assets: Array<{ symbol: string; pricePerTokenStroops: string }> }).assets.find(
    (a) => a.symbol === opts.asset,
  );
  if (!quoted) throw new Error(`Server does not quote ${opts.asset}.`);
  const pricePerChunkStroops = BigInt(quoted.pricePerTokenStroops);

  const buyerKp = opts.buyerSecret ? Keypair.fromSecret(opts.buyerSecret) : Keypair.random();
  const voucherKp = generateVoucherKeypair();
  const useLive = !opts.sandbox && health.mode === 'testnet-live';

  log(`PayPulse (${useLive ? 'Stellar Testnet live' : 'sandbox'}, ${health.llmSource}: ${health.llmModel})`);
  log(`  Buyer account : ${buyerKp.publicKey()}`);
  log(`  Voucher key   : ${voucherKp.publicKeyHex.slice(0, 16)}… (kept locally)`);
  log(
    opts.protocol === 'mpp'
      ? `  Protocol      : MPP channel mode (one-way-channel via factory ${mppFactoryId})`
      : `  Contract      : ${contractId}${opts.contractId ? ' (pinned)' : ' (from server; pin with --contract)'}`,
  );
  log(`  Quoted price  : ${pricePerChunkStroops} stroops per chunk, cap ${opts.deposit} ${opts.asset}`);

  let channel: OpenedChannel;
  let expectedChannel: string = contractId;
  const depositStroops = BigInt(Math.round(opts.deposit * 10_000_000));

  if (useLive) {
    if (!opts.buyerSecret && opts.fund && opts.asset === 'XLM') {
      log('  Funding a fresh Testnet buyer via Friendbot...');
      await postJson(`${base}/api/testnet/friendbot`, { address: buyerKp.publicKey() });
    }
    const prepared = await postJson<{ draftId: string; unsignedXdr: string }>(`${base}/api/channel/prepare-open`, {
      asset: opts.asset,
      depositAmount: opts.deposit,
      buyerAddress: buyerKp.publicKey(),
      buyerPublicKeyHex: voucherKp.publicKeyHex,
      protocol: opts.protocol,
    });

    // Refuse to sign unless the transaction does exactly what we asked for.
    const expect = {
      unsignedXdr: prepared.unsignedXdr,
      networkPassphrase: health.networkPassphrase,
      buyerAddress: buyerKp.publicKey(),
      providerAddress: health.providerAddress,
      tokenAddress: TESTNET_SAC[opts.asset],
      depositStroops,
      voucherPublicKeyHex: voucherKp.publicKeyHex,
    };
    let tx;
    if (opts.protocol === 'mpp') {
      await assertFactoryWasmHash({ rpcUrl, networkPassphrase: health.networkPassphrase, factoryId: mppFactoryId });
      const checked = assertMppOpenTransaction({ ...expect, factoryId: mppFactoryId });
      tx = checked.tx;
      expectedChannel = checked.channelAddress;
      log('  Factory code  : reference one-way-channel wasm verified on-chain');
    } else {
      tx = assertOpenTransaction({ ...expect, contractId });
    }
    tx.sign(buyerKp);
    log('  Open tx checked locally (contract, args, fee, authorizations); submitting...');
    channel = (
      await postJson<{ channel: OpenedChannel }>(`${base}/api/channel/submit-open`, {
        draftId: prepared.draftId,
        signedXdr: tx.toXDR(),
      })
    ).channel;
    if (channel.contractId !== expectedChannel) {
      throw new Error(`Server registered the channel on ${channel.contractId}, expected ${expectedChannel}.`);
    }
  } else {
    channel = (
      await postJson<{ channel: OpenedChannel }>(`${base}/api/channel/open`, {
        asset: opts.asset,
        depositAmount: opts.deposit,
        buyerAddress: buyerKp.publicKey(),
        buyerPublicKeyHex: voucherKp.publicKeyHex,
        forceSandbox: true,
        protocol: opts.protocol,
      })
    ).channel;
  }

  log(`  Channel       : ${channel.channelId} (on-chain #${channel.onChainChannelId}, ${channel.mode})`);
  if (channel.openTxHash) log(`  Open tx       : ${channel.openTxHash}`);
  if (opts.protocol === 'mpp') log(`  MPP channel   : ${channel.contractId}`);

  const guard = new SpendGuard({
    networkPassphrase: health.networkPassphrase,
    // The commitment binds the contract that holds the funds: the PayPulse contract, or the MPP channel.
    contractId: useLive ? expectedChannel : channel.contractId,
    onChainChannelId: BigInt(channel.onChainChannelId),
    depositStroops: BigInt(channel.depositStroops),
    pricePerChunkStroops,
    protocol: opts.protocol,
  });
  const auth = { Authorization: `Bearer ${channel.accessToken}` };
  const vouchers: VoucherEvent[] = [];

  const signAndSubmit = async (challenge: Challenge) => {
    const approved = guard.approve(challenge); // throws if the server over-asks
    const signatureHex = signBytes(voucherKp.privateKey, approved.message);
    const body =
      opts.protocol === 'mpp'
        ? {
            channelId: channel.channelId,
            nonce: approved.nonce,
            tokenCount: challenge.tokenCount,
            credential: { payload: { action: 'voucher', amount: approved.amount.toString(), signature: signatureHex } },
          }
        : {
            channelId: channel.channelId,
            nonce: approved.nonce,
            amountStroops: approved.amount.toString(),
            signatureHex,
            tokenCount: challenge.tokenCount,
          };
    const { voucher } = await postJson<{ voucher: VoucherEvent }>(`${base}/api/channel/voucher`, body);
    vouchers.push(voucher);
    hooks.onVoucher?.(voucher);
  };

  // Stream over SSE; sign each commitment only after checking it against chunks received.
  const controller = new AbortController();
  const streamRes = await fetch(`${base}/api/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...auth },
    body: JSON.stringify({ channelId: channel.channelId, prompt: opts.prompt }),
    signal: controller.signal,
  });
  if (!streamRes.ok || !streamRes.body) throw new Error(`POST /api/stream failed (HTTP ${streamRes.status})`);

  let output = '';
  let lastTokenCount = 0;
  let stoppedByCap = false;

  const handleBlock = async (block: string): Promise<boolean> => {
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) return false;
    const data = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;

    if (eventName === 'token') {
      const token = String(data.token ?? '');
      lastTokenCount = Number(data.tokenCount ?? lastTokenCount);
      guard.noteChunk();
      output += token;
      hooks.onToken?.(token);
      if (opts.maxTokens !== null && lastTokenCount >= opts.maxTokens) {
        stoppedByCap = true;
        return true;
      }
    } else if (eventName === 'voucher_required') {
      await signAndSubmit(data as unknown as Challenge);
    } else if (eventName === 'done' || eventName === 'stopped') {
      return true;
    } else if (eventName === 'error') {
      throw new Error(String(data.message ?? 'SSE stream error'));
    }
    return false;
  };

  const reader = streamRes.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  outer: while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sep = buffer.indexOf('\n\n');
    while (sep !== -1) {
      const block = buffer.slice(0, sep).trim();
      buffer = buffer.slice(sep + 2);
      if (block && (await handleBlock(block))) {
        controller.abort();
        break outer;
      }
      sep = buffer.indexOf('\n\n');
    }
  }

  if (stoppedByCap) {
    log(`  Spend cap: stopping at ${lastTokenCount} chunks.`);
    await postJson(`${base}/api/channel/stop`, { channelId: channel.channelId }, auth).catch(() => undefined);
  }

  // Sign any trailing chunks (the last 1-4) before settling.
  let finalClientVoucher: { nonce: number; amountStroops: string; signatureHex: string; tokenCount: number } | undefined;
  const challengeRes = await fetch(`${base}/api/channel/${channel.channelId}/challenge`);
  if (challengeRes.ok) {
    const challenge = (await challengeRes.json()) as Challenge;
    const last = vouchers[vouchers.length - 1];
    if (!last || BigInt(challenge.amountStroops) > BigInt(last.amountStroops) || challenge.tokenCount > last.tokenCount) {
      const approved = guard.approve(challenge);
      finalClientVoucher = {
        nonce: approved.nonce,
        amountStroops: approved.amount.toString(),
        signatureHex: signBytes(voucherKp.privateKey, approved.message),
        tokenCount: challenge.tokenCount,
      };
    }
  }

  log('  Settling in one transaction...');
  const { receipt } = await postJson<{ receipt: SettlementReceipt }>(
    `${base}/api/channel/settle`,
    { channelId: channel.channelId, finalClientVoucher },
    auth,
  );

  return {
    output,
    live: useLive,
    llmSource: health.llmSource,
    llmModel: health.llmModel,
    stoppedByCap,
    chunks: lastTokenCount,
    channel,
    receipt,
  };
}

/** A short, human-readable receipt with explorer links. */
export function formatReceipt(r: PaidCompletionResult): string {
  const rc = r.receipt;
  const lines = [
    `Paid ${rc.currencySign}${rc.earnedAmount.toFixed(6)} ${rc.asset} for ${rc.acknowledgedTokens} chunks; refunded ${rc.currencySign}${rc.refundedAmount.toFixed(6)}.`,
    `Mode: ${r.live ? 'Stellar Testnet (on-chain)' : 'sandbox (off-chain simulation)'}; model: ${r.llmSource} ${r.llmModel}.`,
  ];
  if (r.stoppedByCap) lines.push(`Stopped early at the ${r.chunks}-chunk cap.`);
  if (rc.openExplorerUrl) lines.push(`Open tx: ${rc.openExplorerUrl}`);
  if (rc.explorerUrl) lines.push(`Settle tx: ${rc.explorerUrl}`);
  else lines.push(`Receipt digest: ${rc.receiptDigest} (sandbox, off-chain only)`);
  return lines.join('\n');
}

const MAX_PROMPT_CHARS = 4000;

export interface ChatMessage {
  role: string;
  content: string | Array<{ type?: string; text?: string }> | null;
}

/** The metering server takes one prompt; keep the most recent turns that fit. */
export function flattenMessages(messages: ChatMessage[]): string {
  const text = (c: ChatMessage['content']) =>
    typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text ?? '').join('') : '';
  const turns = messages.map((m) => ({ role: m.role, text: text(m.content).trim() })).filter((t) => t.text);
  if (turns.length === 1 && turns[0].role === 'user') return turns[0].text.slice(-MAX_PROMPT_CHARS);
  const kept: string[] = [];
  let used = 0;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const line = `${turns[i].role}: ${turns[i].text}`;
    if (used + line.length + 1 > MAX_PROMPT_CHARS) {
      if (kept.length === 0) kept.unshift(line.slice(-MAX_PROMPT_CHARS));
      break;
    }
    kept.unshift(line);
    used += line.length + 1;
  }
  return kept.join('\n');
}

