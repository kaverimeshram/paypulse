#!/usr/bin/env tsx
/**
 * PayPulse Agent CLI — non-custodial Stellar payment channel client.
 *
 * The CLI keeps the buyer's Stellar account keypair and Ed25519 voucher signing keypair
 * strictly local (never sent to the proxy server):
 *   1. Prepares & locally signs `open_channel_with_key` XDR (auto-funding XLM via Friendbot if needed)
 *   2. Streams metered inference and locally signs rolling 115-byte PAYPULSE_V2 vouchers on demand
 *   3. Supports circuit-breaker `--max-tokens` cutoffs and atomic 1-tx settlement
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

interface CliOptions {
  url: string;
  asset: 'XLM' | 'USDC';
  deposit: number;
  prompt: string;
  maxTokens: number | null;
  buyerSecret: string | null;
  contractId: string | null;
  protocol: ChannelProtocol;
  fund: boolean;
  sandbox: boolean;
  json: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    url: process.env.PAYPULSE_API_URL ?? 'http://localhost:8787',
    asset: 'XLM',
    deposit: 0.5,
    prompt: 'Explain how autonomous AI agents use PayPulse over Stellar payment channels.',
    maxTokens: null,
    buyerSecret: process.env.PAYPULSE_BUYER_SECRET?.trim() || null,
    contractId: process.env.PAYPULSE_CONTRACT_ID?.trim() || null,
    protocol: 'paypulse',
    fund: true,
    sandbox: false,
    json: false,
  };

  let depositExplicit = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case '--url':
        if (next) {
          opts.url = next.replace(/\/$/, '');
          i += 1;
        }
        break;
      case '--asset':
        if (next && ['XLM', 'USDC'].includes(next.toUpperCase())) {
          opts.asset = next.toUpperCase() as CliOptions['asset'];
          if (!depositExplicit) {
            opts.deposit = opts.asset === 'USDC' ? 0.05 : 0.5;
          }
          i += 1;
        } else {
          throw new Error(`Invalid --asset value "${next}". Use XLM or USDC.`);
        }
        break;
      case '--deposit':
        if (next) {
          const num = Number(next);
          if (!Number.isFinite(num) || num <= 0) {
            throw new Error(`Invalid --deposit value "${next}". Must be > 0.`);
          }
          opts.deposit = num;
          depositExplicit = true;
          i += 1;
        }
        break;
      case '--prompt':
        if (next) {
          opts.prompt = next;
          i += 1;
        }
        break;
      case '--max-tokens':
        if (next) {
          const n = Number(next);
          if (!Number.isInteger(n) || n <= 0) {
            throw new Error(`Invalid --max-tokens value "${next}". Must be a positive integer.`);
          }
          opts.maxTokens = n;
          i += 1;
        }
        break;
      case '--buyer-secret':
        if (next) {
          opts.buyerSecret = next;
          i += 1;
        }
        break;
      case '--contract':
        if (next) {
          opts.contractId = next.trim();
          i += 1;
        }
        break;
      case '--protocol':
        if (next === 'mpp' || next === 'paypulse') {
          opts.protocol = next;
          i += 1;
        } else {
          throw new Error(`Invalid --protocol "${next}". Use paypulse or mpp.`);
        }
        break;
      case '--no-fund':
        opts.fund = false;
        break;
      case '--sandbox':
        opts.sandbox = true;
        break;
      case '--json':
        opts.json = true;
        break;
      case '--help':
      case '-h':
        console.log(`PayPulse Non-Custodial Agent CLI

Usage:
  npx tsx cli/paypulse-cli.ts [options]

Options:
  --url <url>             Backend metering proxy URL (default: http://localhost:8787)
  --asset <symbol>        XLM | USDC (default: XLM)
  --deposit <amount>      Escrow channel float in asset units (default: 0.5 XLM / 0.05 USDC)
  --prompt <text>         Prompt to stream from the inference proxy
  --max-tokens <n>        Trigger circuit breaker stop after n chunks
  --buyer-secret <S...>   Optional existing Stellar Testnet secret key (otherwise ephemeral)
  --contract <C...>       Pin the PayPulse contract ID (else taken from the server and printed)
  --protocol <p>          paypulse (shared PayPulse contract) | mpp (Stellar one-way-channel, MPP channel mode)
  --no-fund               Skip automatic Friendbot funding on fresh XLM keypairs
  --sandbox               Force off-chain sandbox simulation
  --json                  Emit final result as JSON for agent pipelines
  -h, --help              Show this help message
`);
        process.exit(0);
      default:
        break;
    }
  }
  return opts;
}

interface HealthResponse {
  mode: 'testnet-live' | 'testnet-sandbox';
  networkPassphrase: string;
  contractId: string;
  providerAddress: string;
  mpp?: { factoryId: string; channelWasmHash: string };
  llmSource: 'upstream' | 'simulator';
  llmModel: string;
}

interface OpenedChannel {
  channelId: string;
  onChainChannelId: string;
  asset: 'XLM' | 'USDC';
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

interface VoucherEvent {
  nonce: number;
  tokenCount: number;
  cumulativeCost: number;
  amountStroops: string;
  signatureHex: string;
  verified: boolean;
  signer: 'client' | 'server-test';
}

interface SettlementReceipt {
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

function generateVoucherKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const publicKeyHex = Buffer.from(spki.subarray(spki.length - 32)).toString('hex');
  return { publicKeyHex, privateKey };
}

function signBytes(privateKey: crypto.KeyObject, message: Uint8Array): string {
  return crypto.sign(null, Buffer.from(message), privateKey).toString('hex');
}

async function run(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const log = (...args: unknown[]) => {
    if (!opts.json) console.log(...args);
  };

  const healthRes = await fetch(`${opts.url}/api/health`);
  if (!healthRes.ok) {
    throw new Error(`GET /api/health failed (HTTP ${healthRes.status})`);
  }
  const health = (await healthRes.json()) as HealthResponse;

  // Pin everything the buyer relies on before talking money with the server.
  const contractId = opts.contractId ?? health.contractId;
  const mppFactoryId = process.env.PAYPULSE_MPP_FACTORY_ID?.trim() || TESTNET_MPP_FACTORY_ID;
  const rpcUrl = process.env.STELLAR_RPC_URL?.trim() || 'https://soroban-testnet.stellar.org';
  const providerAddress = health.providerAddress;
  const assetsRes = await fetch(`${opts.url}/api/assets`);
  const quoted = ((await assetsRes.json()) as { assets: Array<{ symbol: string; pricePerTokenStroops: string }> }).assets.find(
    (a) => a.symbol === opts.asset,
  );
  if (!quoted) throw new Error(`Server does not quote ${opts.asset}.`);
  const pricePerChunkStroops = BigInt(quoted.pricePerTokenStroops);

  const buyerStellarKp = opts.buyerSecret
    ? Keypair.fromSecret(opts.buyerSecret)
    : Keypair.random();
  const voucherKp = generateVoucherKeypair();
  const useLive = !opts.sandbox && health.mode === 'testnet-live';

  log(
    `\n⚡ PayPulse Non-Custodial CLI (${useLive ? 'Stellar Testnet Live' : 'Sandbox'}, ${health.llmSource}: ${health.llmModel})`,
  );
  log(`   Buyer Account : ${buyerStellarKp.publicKey()}`);
  log(`   Voucher Key   : ${voucherKp.publicKeyHex.slice(0, 16)}… (kept locally)`);
  if (opts.protocol === 'mpp') {
    log(`   Protocol      : MPP channel mode (one-way-channel via factory ${mppFactoryId})`);
  } else {
    log(`   Contract      : ${contractId}${opts.contractId ? ' (pinned)' : ' (from server; pin with --contract)'}`);
  }
  log(`   Quoted price  : ${pricePerChunkStroops} stroops per chunk, cap ${opts.deposit} ${opts.asset}`);

  let channel: OpenedChannel;
  let expectedChannel: string = contractId;

  if (useLive) {
    if (!opts.buyerSecret && opts.fund && opts.asset === 'XLM') {
      log('   Funding ephemeral Testnet buyer via Friendbot...');
      const fbRes = await fetch(`${opts.url}/api/testnet/friendbot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: buyerStellarKp.publicKey() }),
      });
      if (!fbRes.ok) {
        throw new Error(`Friendbot funding failed: ${await fbRes.text()}`);
      }
    }

    log(`   Preparing ${opts.asset} open_channel_with_key XDR (${opts.deposit} ${opts.asset})...`);
    const prepRes = await fetch(`${opts.url}/api/channel/prepare-open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        asset: opts.asset,
        depositAmount: opts.deposit,
        buyerAddress: buyerStellarKp.publicKey(),
        buyerPublicKeyHex: voucherKp.publicKeyHex,
        protocol: opts.protocol,
      }),
    });
    if (!prepRes.ok) {
      throw new Error(`POST /api/channel/prepare-open failed (HTTP ${prepRes.status}): ${await prepRes.text()}`);
    }
    const prepared = (await prepRes.json()) as {
      draftId: string;
      unsignedXdr: string;
      networkPassphrase: string;
    };

    // Refuse to sign unless the transaction does exactly what we asked for.
    const expect = {
      unsignedXdr: prepared.unsignedXdr,
      networkPassphrase: health.networkPassphrase,
      buyerAddress: buyerStellarKp.publicKey(),
      providerAddress,
      tokenAddress: TESTNET_SAC[opts.asset],
      depositStroops: BigInt(Math.round(opts.deposit * 10_000_000)),
      voucherPublicKeyHex: voucherKp.publicKeyHex,
    };
    let tx;
    if (opts.protocol === 'mpp') {
      await assertFactoryWasmHash({ rpcUrl, networkPassphrase: health.networkPassphrase, factoryId: mppFactoryId });
      const checked = assertMppOpenTransaction({ ...expect, factoryId: mppFactoryId });
      tx = checked.tx;
      expectedChannel = checked.channelAddress;
      log(`   Factory code   : reference one-way-channel wasm verified on-chain`);
    } else {
      tx = assertOpenTransaction({ ...expect, contractId });
    }
    tx.sign(buyerStellarKp);
    log('   Open transaction checked locally (contract, args, fee, authorizations).');

    log('   Submitting client-signed escrow transaction to Stellar Testnet...');
    const submitRes = await fetch(`${opts.url}/api/channel/submit-open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        draftId: prepared.draftId,
        signedXdr: tx.toXDR(),
      }),
    });
    if (!submitRes.ok) {
      throw new Error(`POST /api/channel/submit-open failed (HTTP ${submitRes.status}): ${await submitRes.text()}`);
    }
    channel = ((await submitRes.json()) as { channel: OpenedChannel }).channel;
  } else {
    const openRes = await fetch(`${opts.url}/api/channel/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        asset: opts.asset,
        depositAmount: opts.deposit,
        buyerAddress: buyerStellarKp.publicKey(),
        buyerPublicKeyHex: voucherKp.publicKeyHex,
        forceSandbox: true,
        protocol: opts.protocol,
      }),
    });
    if (!openRes.ok) {
      throw new Error(`POST /api/channel/open failed (HTTP ${openRes.status}): ${await openRes.text()}`);
    }
    channel = ((await openRes.json()) as { channel: OpenedChannel }).channel;
  }

  log(`   Channel       : ${channel.channelId} (on-chain #${channel.onChainChannelId}, ${channel.mode})`);
  if (channel.openTxHash) {
    log(`   Open Tx       : ${channel.openTxHash}`);
  }
  log(`   Expiry Ledger : #${channel.expiryLedger}\n`);

  if (useLive && channel.contractId !== expectedChannel) {
    throw new Error(`Server registered the channel on ${channel.contractId}, expected ${expectedChannel}.`);
  }
  if (opts.protocol === 'mpp') log(`   MPP channel    : ${channel.contractId}`);
  const guard = new SpendGuard({
    networkPassphrase: health.networkPassphrase,
    // The commitment binds the contract that holds the funds: the PayPulse contract, or the MPP channel.
    contractId: useLive ? expectedChannel : channel.contractId,
    onChainChannelId: BigInt(channel.onChainChannelId),
    depositStroops: BigInt(channel.depositStroops),
    pricePerChunkStroops,
    protocol: opts.protocol,
  });
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${channel.accessToken}`,
  };

  // 2. Stream over SSE; sign each commitment locally only after checking it against chunks received.
  const controller = new AbortController();
  const streamRes = await fetch(`${opts.url}/api/stream`, {
    method: 'POST',
    headers: { ...authHeaders, Accept: 'text/event-stream' },
    body: JSON.stringify({ channelId: channel.channelId, prompt: opts.prompt }),
    signal: controller.signal,
  });
  if (!streamRes.ok || !streamRes.body) {
    throw new Error(`GET /api/stream failed (HTTP ${streamRes.status})`);
  }

  let output = '';
  let lastTokenCount = 0;
  const vouchers: VoucherEvent[] = [];
  let hitMaxTokens = false;

  const reader = streamRes.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const signAndSubmitVoucher = async (challenge: {
    nextNonce: number;
    amountStroops: string;
    messageHex: string;
    tokenCount: number;
  }) => {
    const approved = guard.approve(challenge); // throws if the server over-asks
    const signatureHex = signBytes(voucherKp.privateKey, approved.message);
    const vRes = await fetch(`${opts.url}/api/channel/voucher`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        opts.protocol === 'mpp'
          ? {
              // MPP `stellar`/`channel` credential payload.
              channelId: channel.channelId,
              nonce: approved.nonce,
              tokenCount: challenge.tokenCount,
              credential: {
                payload: { action: 'voucher', amount: approved.amount.toString(), signature: signatureHex },
              },
            }
          : {
              channelId: channel.channelId,
              nonce: approved.nonce,
              amountStroops: approved.amount.toString(),
              signatureHex,
              tokenCount: challenge.tokenCount,
            },
      ),
    });
    if (!vRes.ok) {
      throw new Error(`POST /api/channel/voucher failed: ${await vRes.text()}`);
    }
    const { voucher } = (await vRes.json()) as { voucher: VoucherEvent };
    vouchers.push(voucher);
    if (!opts.json) {
      process.stdout.write(
        `\x1b[90m [client-voucher #${voucher.nonce} | ${voucher.cumulativeCost.toFixed(6)} ${opts.asset}]\x1b[0m`,
      );
    }
  };

  const parseSseBlock = async (block: string): Promise<boolean> => {
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const rawLine of block.split('\n')) {
      if (rawLine.startsWith('event:')) {
        eventName = rawLine.slice(6).trim();
      } else if (rawLine.startsWith('data:')) {
        dataLines.push(rawLine.slice(5).trim());
      }
    }
    if (dataLines.length === 0) return false;

    const data = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;

    if (eventName === 'token') {
      const token = String(data.token ?? '');
      lastTokenCount = Number(data.tokenCount ?? lastTokenCount);
      guard.noteChunk();
      output += token;
      if (!opts.json) process.stdout.write(token);

      if (opts.maxTokens !== null && lastTokenCount >= opts.maxTokens) {
        hitMaxTokens = true;
        return true;
      }
    } else if (eventName === 'voucher_required') {
      await signAndSubmitVoucher(
        data as unknown as {
          nextNonce: number;
          amountStroops: string;
          messageHex: string;
          tokenCount: number;
        },
      );
    } else if (eventName === 'done' || eventName === 'stopped') {
      return true;
    } else if (eventName === 'error') {
      throw new Error(String(data.message ?? 'SSE stream error'));
    }

    return false;
  };

  log('--- Live Stream ---');
  outer: while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIndex = buffer.indexOf('\n\n');
    while (sepIndex !== -1) {
      const block = buffer.slice(0, sepIndex).trim();
      buffer = buffer.slice(sepIndex + 2);
      if (block) {
        const shouldStop = await parseSseBlock(block);
        if (shouldStop) {
          controller.abort();
          break outer;
        }
      }
      sepIndex = buffer.indexOf('\n\n');
    }
  }
  log('\n--- End Stream ---\n');

  if (hitMaxTokens) {
    log(`🛑 Circuit breaker triggered at ${lastTokenCount} chunks. Calling POST /api/channel/stop...`);
    await fetch(`${opts.url}/api/channel/stop`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ channelId: channel.channelId }),
    });
  }

  // Sign any trailing un-vouchered chunks (e.g. final 1-4 chunks) locally before settling.
  const challengeRes = await fetch(`${opts.url}/api/channel/${channel.channelId}/challenge`);
  let finalClientVoucher:
    | { nonce: number; amountStroops: string; signatureHex: string; tokenCount: number }
    | undefined;
  if (challengeRes.ok) {
    const challenge = (await challengeRes.json()) as {
      nextNonce: number;
      amountStroops: string;
      messageHex: string;
      tokenCount: number;
    };
    const lastAcked = vouchers[vouchers.length - 1]?.tokenCount ?? 0;
    const lastSignedAmount = BigInt(vouchers[vouchers.length - 1]?.amountStroops ?? '0');
    if (
      vouchers.length === 0 ||
      BigInt(challenge.amountStroops) > lastSignedAmount ||
      challenge.tokenCount > lastAcked
    ) {
      const approved = guard.approve(challenge);
      finalClientVoucher = {
        nonce: approved.nonce,
        amountStroops: approved.amount.toString(),
        signatureHex: signBytes(voucherKp.privateKey, approved.message),
        tokenCount: challenge.tokenCount,
      };
    }
  }

  log('🔁 Settling channel in 1 atomic transaction...');
  const settleRes = await fetch(`${opts.url}/api/channel/settle`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      channelId: channel.channelId,
      finalClientVoucher,
    }),
  });
  if (!settleRes.ok) {
    throw new Error(`POST /api/channel/settle failed (HTTP ${settleRes.status}): ${await settleRes.text()}`);
  }
  const { receipt } = (await settleRes.json()) as { receipt: SettlementReceipt };

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          channelId: channel.channelId,
          output,
          vouchersCount: receipt.voucherCount,
          receipt,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log('\n✅ Settlement Receipt');
  console.log(`   Ratio         : ${receipt.settlementRatioLabel}`);
  console.log(`   Non-Custodial : ${receipt.nonCustodial}`);
  console.log(`   LLM Source    : ${receipt.llmSource} (${receipt.llmModel})`);
  console.log(`   Chunks        : ${receipt.tokensDelivered} delivered / ${receipt.acknowledgedTokens} signed`);
  if (receipt.upstreamUsage) {
    console.log(`   Provider Usage: ${receipt.upstreamUsage.completionTokens} completion tokens`);
  }
  console.log(`   Paid          : ${receipt.currencySign}${receipt.earnedAmount.toFixed(6)} ${receipt.asset}`);
  console.log(`   Refunded      : ${receipt.currencySign}${receipt.refundedAmount.toFixed(6)} ${receipt.asset}`);
  console.log(`   Voucher       : #${receipt.finalNonce} (Ed25519 verified: ${receipt.signatureVerified})`);
  if (receipt.openTxHash) {
    console.log(`   Open Tx       : ${receipt.openTxHash}`);
    console.log(`   Open Explorer : ${receipt.openExplorerUrl}`);
  }
  if (receipt.txHash) {
    console.log(`   Settle Tx     : ${receipt.txHash}`);
    console.log(`   Settle Expl.  : ${receipt.explorerUrl}`);
  } else {
    console.log(`   Receipt Digest: ${receipt.receiptDigest} (sandbox - off-chain only)`);
  }
  console.log('');
}

run().catch((err) => {
  console.error('PayPulse CLI error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
