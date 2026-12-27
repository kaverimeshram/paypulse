#!/usr/bin/env tsx
/**
 * PayPulse MCP server (stdio). Gives any MCP client (Claude Code, Claude Desktop, Cursor, ...)
 * a tool that buys an LLM answer per token from a capped Stellar payment channel.
 *
 * Spend policy is enforced here, outside the model: a per-call cap and a session budget the
 * model cannot raise. Keys stay in this process. No dependencies beyond the repo's own.
 *
 *   claude mcp add paypulse -- npx --prefix /path/to/paypulse/backend tsx /path/to/paypulse/cli/paypulse-mcp.ts
 *
 * Env: PAYPULSE_API_URL, PAYPULSE_ASSET (XLM|USDC), PAYPULSE_MAX_SPEND_PER_CALL,
 *      PAYPULSE_SESSION_BUDGET, PAYPULSE_PROTOCOL (paypulse|mpp), PAYPULSE_BUYER_SECRET,
 *      PAYPULSE_CONTRACT_ID.
 */
import readline from 'node:readline';
import { defaultDeposit, formatReceipt, payForCompletion, type AssetSymbol } from './agentClient.js';
import type { ChannelProtocol } from '../frontend/src/lib/paypulseClient.js';

const PROTOCOL_VERSION = '2025-06-18';
const env = process.env;
const apiUrl = (env.PAYPULSE_API_URL ?? 'http://localhost:8787').replace(/\/$/, '');
const asset: AssetSymbol = env.PAYPULSE_ASSET?.toUpperCase() === 'USDC' ? 'USDC' : 'XLM';
const perCallCap = Number(env.PAYPULSE_MAX_SPEND_PER_CALL ?? defaultDeposit(asset));
const sessionBudget = Number(env.PAYPULSE_SESSION_BUDGET ?? perCallCap * 10);
const protocol: ChannelProtocol = env.PAYPULSE_PROTOCOL === 'mpp' ? 'mpp' : 'paypulse';
let spent = 0;

const log = (line: string) => process.stderr.write(`[paypulse-mcp] ${line}\n`);

const tools = [
  {
    name: 'paypulse_ask',
    description:
      `Ask an LLM and pay per token from a capped Stellar Testnet payment channel (${asset}). ` +
      `Opens a channel, streams the answer while signing a commitment for each 5 chunks received, ` +
      `then settles once: pays for what was delivered and refunds the rest. Returns the answer and the on-chain receipt. ` +
      `Per-call cap ${perCallCap} ${asset}; session budget ${sessionBudget} ${asset}.`,
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'The question or task for the model (max 4000 characters).' },
        max_spend: {
          type: 'number',
          description: `Most to lock for this call, in ${asset}. Clamped to the per-call cap and remaining budget.`,
        },
        max_chunks: { type: 'integer', description: 'Stop streaming (and paying) after this many chunks.' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'paypulse_budget',
    description: 'Show the PayPulse server mode, price per chunk, and how much of this session budget is left.',
    inputSchema: { type: 'object', properties: {} },
  },
];

type Json = Record<string, unknown>;

async function callTool(name: string, args: Json): Promise<{ text: string; isError?: boolean }> {
  if (name === 'paypulse_budget') {
    const [health, assets] = await Promise.all([
      fetch(`${apiUrl}/api/health`).then((r) => r.json() as Promise<Json>),
      fetch(`${apiUrl}/api/assets`).then((r) => r.json() as Promise<{ assets: Json[] }>),
    ]);
    const quote = assets.assets.find((a) => a.symbol === asset);
    return {
      text: [
        `Server: ${apiUrl} (${health.mode}, model ${health.llmSource}: ${health.llmModel})`,
        `Price: ${quote?.pricePerTokenStroops} stroops of ${asset} per chunk`,
        `Spent this session: ${spent.toFixed(7)} / ${sessionBudget} ${asset}; per-call cap ${perCallCap} ${asset}`,
      ].join('\n'),
    };
  }
  if (name !== 'paypulse_ask') return { text: `Unknown tool ${name}`, isError: true };

  const prompt = String(args.prompt ?? '').trim();
  if (!prompt) return { text: 'prompt is required', isError: true };
  if (prompt.length > 4000) return { text: 'prompt is longer than 4000 characters', isError: true };
  const remaining = sessionBudget - spent;
  const requested = Number(args.max_spend ?? perCallCap);
  const deposit = Math.min(Number.isFinite(requested) && requested > 0 ? requested : perCallCap, perCallCap, remaining);
  if (!(deposit > 0)) {
    return { text: `Session budget of ${sessionBudget} ${asset} is used up. Restart the server to reset it.`, isError: true };
  }
  const maxChunks = Number.isInteger(args.max_chunks) && Number(args.max_chunks) > 0 ? Number(args.max_chunks) : null;

  const result = await payForCompletion(
    {
      url: apiUrl,
      prompt,
      asset,
      deposit: Math.round(deposit * 10_000_000) / 10_000_000,
      protocol,
      maxTokens: maxChunks,
      buyerSecret: env.PAYPULSE_BUYER_SECRET?.trim() || null,
      contractId: env.PAYPULSE_CONTRACT_ID?.trim() || null,
      mppFactoryId: env.PAYPULSE_MPP_FACTORY_ID?.trim() || undefined,
      fund: true,
      sandbox: false,
    },
    { log },
  );
  spent += result.receipt.earnedAmount;
  return { text: `${result.output.trim()}\n\n---\n${formatReceipt(result)}` };
}

function send(msg: Json) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
}

async function handle(req: Json) {
  const { id, method } = req;
  const params = (req.params ?? {}) as Json;
  const isRequest = id !== undefined && id !== null;
  try {
    switch (method) {
      case 'initialize':
        send({
          id,
          result: {
            protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: 'paypulse', version: '0.1.0' },
          },
        });
        return;
      case 'ping':
        send({ id, result: {} });
        return;
      case 'tools/list':
        send({ id, result: { tools } });
        return;
      case 'tools/call': {
        const out = await callTool(String(params.name), (params.arguments ?? {}) as Json);
        send({ id, result: { content: [{ type: 'text', text: out.text }], isError: out.isError ?? false } });
        return;
      }
      default:
        if (isRequest) send({ id, error: { code: -32601, message: `Method not found: ${String(method)}` } });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log(`error: ${message}`);
    if (method === 'tools/call') {
      send({ id, result: { content: [{ type: 'text', text: `PayPulse error: ${message}` }], isError: true } });
    } else if (isRequest) {
      send({ id, error: { code: -32603, message } });
    }
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg: Json;
  try {
    msg = JSON.parse(line) as Json;
  } catch {
    send({ id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  void handle(msg);
});
log(`ready: ${apiUrl}, ${asset}, per-call cap ${perCallCap}, session budget ${sessionBudget}, protocol ${protocol}`);
