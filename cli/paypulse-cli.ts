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

import { defaultDeposit, payForCompletion, type AssetSymbol } from './agentClient.js';
import type { ChannelProtocol } from '../frontend/src/lib/paypulseClient.js';

interface CliOptions {
  url: string;
  asset: AssetSymbol;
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
            opts.deposit = defaultDeposit(opts.asset);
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

async function run(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const log = (line: string) => {
    if (!opts.json) console.log(line);
  };
  const result = await payForCompletion(
    {
      ...opts,
      mppFactoryId: process.env.PAYPULSE_MPP_FACTORY_ID?.trim() || undefined,
      rpcUrl: process.env.STELLAR_RPC_URL?.trim() || undefined,
    },
    {
      log,
      onToken: (token) => {
        if (!opts.json) process.stdout.write(token);
      },
      onVoucher: (v) => {
        if (!opts.json) {
          process.stdout.write(`\x1b[90m [client-voucher #${v.nonce} | ${v.cumulativeCost.toFixed(6)} ${opts.asset}]\x1b[0m`);
        }
      },
    },
  );
  const { receipt } = result;

  if (opts.json) {
    console.log(
      JSON.stringify({ channelId: result.channel.channelId, output: result.output, vouchersCount: receipt.voucherCount, receipt }, null, 2),
    );
    return;
  }

  console.log('\n\n✅ Settlement Receipt');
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
