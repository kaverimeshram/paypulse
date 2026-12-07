#!/usr/bin/env tsx
/**
 * PayPulse Agent CLI — open a Stellar MPP payment channel, stream metered AI tokens,
 * trigger optional circuit-breaker cutoffs, verify rolling Ed25519 micro-vouchers,
 * and settle atomically in a single command.
 *
 * Example:
 *   npx tsx cli/paypulse-cli.ts --asset USDC --deposit 0.05 --prompt "Explain Soroban MPP channels"
 *   npx tsx cli/paypulse-cli.ts --asset EURC --deposit 0.02 --max-tokens 40 --json
 */

export {};

interface CliOptions {
  url: string;
  asset: 'USDC' | 'EURC' | 'USDT0';
  deposit: number;
  prompt: string;
  maxTokens: number | null;
  json: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    url: process.env.PAYPULSE_API_URL ?? 'http://localhost:8787',
    asset: 'USDC',
    deposit: 0.05,
    prompt: 'Explain how autonomous AI agents use PayPulse over Stellar MPP channels.',
    maxTokens: null,
    json: false,
  };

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
        if (next && ['USDC', 'EURC', 'USDT0'].includes(next.toUpperCase())) {
          opts.asset = next.toUpperCase() as CliOptions['asset'];
          i += 1;
        } else {
          throw new Error(`Invalid --asset value "${next}". Use USDC, EURC, or USDT0.`);
        }
        break;
      case '--deposit':
        if (next) {
          const num = Number(next);
          if (!Number.isFinite(num) || num <= 0) {
            throw new Error(`Invalid --deposit value "${next}". Must be > 0.`);
          }
          opts.deposit = num;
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
      case '--json':
        opts.json = true;
        break;
      case '--help':
      case '-h':
        console.log(`PayPulse Agent CLI

Usage:
  npx tsx cli/paypulse-cli.ts [options]

Options:
  --url <url>           Backend metering proxy URL (default: http://localhost:8787)
  --asset <symbol>      USDC | EURC | USDT0 (default: USDC)
  --deposit <amount>    Escrow channel float in asset units (default: 0.05)
  --prompt <text>       Prompt to stream from the inference proxy
  --max-tokens <n>      Trigger circuit breaker stop after n tokens
  --json                Emit final result as JSON for agent pipelines
  -h, --help            Show this help message
`);
        process.exit(0);
      default:
        break;
    }
  }
  return opts;
}

interface OpenedChannel {
  channelId: string;
  onChainChannelId: string;
  asset: string;
  depositAmount: number;
  buyerAddress: string;
  buyerPublicKeyHex: string;
  expiryLedger: number;
  mode: string;
}

interface VoucherEvent {
  nonce: number;
  tokenCount: number;
  cumulativeCost: number;
  amountStroops: string;
  signatureHex: string;
  verified: boolean;
}

interface SettlementReceipt {
  channelId: string;
  asset: string;
  currencySign: string;
  tokensDelivered: number;
  earnedAmount: number;
  refundedAmount: number;
  voucherCount: number;
  finalNonce: number;
  signatureVerified: boolean;
  settlementRatioLabel: string;
  txHash: string;
  explorerUrl: string;
}

async function run(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const log = (...args: unknown[]) => {
    if (!opts.json) console.log(...args);
  };

  // 1. Open payment channel
  log(`\n⚡ Opening ${opts.asset} channel (float: ${opts.deposit}) on ${opts.url}...`);
  const openRes = await fetch(`${opts.url}/api/channel/open`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      asset: opts.asset,
      depositAmount: opts.deposit,
    }),
  });
  if (!openRes.ok) {
    throw new Error(`POST /api/channel/open failed (HTTP ${openRes.status}): ${await openRes.text()}`);
  }
  const { channel } = (await openRes.json()) as { channel: OpenedChannel };
  log(`   Channel : ${channel.channelId} (on-chain #${channel.onChainChannelId}, ${channel.mode})`);
  log(`   Buyer   : ${channel.buyerAddress}`);
  log(`   Expiry  : ledger #${channel.expiryLedger}\n`);

  // 2. Stream tokens via SSE
  const qs = new URLSearchParams({
    channelId: channel.channelId,
    prompt: opts.prompt,
    asset: opts.asset,
  });

  const controller = new AbortController();
  const streamRes = await fetch(`${opts.url}/api/stream?${qs.toString()}`, {
    headers: { Accept: 'text/event-stream' },
    signal: controller.signal,
  });
  if (!streamRes.ok || !streamRes.body) {
    throw new Error(`GET /api/stream failed (HTTP ${streamRes.status})`);
  }

  let output = '';
  let lastTokenCount = 0;
  let lastCost = 0;
  const vouchers: VoucherEvent[] = [];
  let hitMaxTokens = false;

  const reader = streamRes.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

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
      lastCost = Number(data.cumulativeCost ?? lastCost);
      output += token;
      if (!opts.json) process.stdout.write(token);

      if (opts.maxTokens !== null && lastTokenCount >= opts.maxTokens) {
        hitMaxTokens = true;
        return true;
      }
    } else if (eventName === 'voucher') {
      const v = data as unknown as VoucherEvent;
      vouchers.push(v);
      if (!opts.json) {
        process.stdout.write(
          `\x1b[90m [voucher #${v.nonce} | ${v.cumulativeCost.toFixed(6)} ${opts.asset} | ${v.verified ? 'ok' : 'FAIL'}]\x1b[0m`,
        );
      }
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

  // 3. Engage circuit breaker if --max-tokens stopped the stream early
  if (hitMaxTokens) {
    log(`🛑 Circuit breaker triggered at ${lastTokenCount} tokens. Calling POST /api/channel/stop...`);
    await fetch(`${opts.url}/api/channel/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId: channel.channelId }),
    });
  }

  // 4. Execute single batched on-chain settlement
  log('🔁 Settling channel in 1 atomic transaction...');
  const settleRes = await fetch(`${opts.url}/api/channel/settle`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channelId: channel.channelId }),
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
          vouchersCount: vouchers.length,
          receipt,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log('\n✅ Settlement Receipt');
  console.log(`   Ratio    : ${receipt.settlementRatioLabel}`);
  console.log(`   Tokens   : ${receipt.tokensDelivered}`);
  console.log(`   Paid     : ${receipt.currencySign}${receipt.earnedAmount.toFixed(6)} ${receipt.asset}`);
  console.log(`   Refunded : ${receipt.currencySign}${receipt.refundedAmount.toFixed(6)} ${receipt.asset}`);
  console.log(`   Voucher  : #${receipt.finalNonce} (Ed25519 verified: ${receipt.signatureVerified})`);
  console.log(`   Tx Hash  : ${receipt.txHash}`);
  console.log(`   Explorer : ${receipt.explorerUrl}\n`);
}

run().catch((err) => {
  console.error('PayPulse CLI error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
