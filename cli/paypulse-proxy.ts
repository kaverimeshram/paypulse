#!/usr/bin/env tsx
/**
 * PayPulse local proxy: an OpenAI-compatible endpoint on localhost that pays per token.
 *
 * Point the OpenAI SDK (or any OpenAI-compatible client) at
 * `http://localhost:8788/v1` (any api key). Each request opens a capped Stellar channel,
 * streams the answer while signing commitments for chunks received, and settles once.
 * The agent's code does not change; its spend cap lives here, outside the model.
 *
 * Env: PAYPULSE_API_URL, PAYPULSE_PROXY_PORT (8788), PAYPULSE_ASSET, PAYPULSE_MAX_SPEND_PER_CALL,
 *      PAYPULSE_SESSION_BUDGET, PAYPULSE_PROTOCOL, PAYPULSE_BUYER_SECRET, PAYPULSE_CONTRACT_ID.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { defaultDeposit, flattenMessages, payForCompletion, type ChatMessage, type AssetSymbol, type PaidCompletionResult } from './agentClient.js';
import type { ChannelProtocol } from '../frontend/src/lib/paypulseClient.js';

const env = process.env;
const apiUrl = (env.PAYPULSE_API_URL ?? 'http://localhost:8787').replace(/\/$/, '');
const port = Number(env.PAYPULSE_PROXY_PORT ?? 8788);
const asset: AssetSymbol = env.PAYPULSE_ASSET?.toUpperCase() === 'USDC' ? 'USDC' : 'XLM';
const perCallCap = Number(env.PAYPULSE_MAX_SPEND_PER_CALL ?? defaultDeposit(asset));
const sessionBudget = Number(env.PAYPULSE_SESSION_BUDGET ?? perCallCap * 10);
const protocol: ChannelProtocol = env.PAYPULSE_PROTOCOL === 'mpp' ? 'mpp' : 'paypulse';
let spent = 0;

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 256_000) reject(new Error('Request body too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function receiptField(r: PaidCompletionResult) {
  const rc = r.receipt;
  return {
    live: r.live,
    asset: rc.asset,
    paid: rc.earnedAmount,
    refunded: rc.refundedAmount,
    chunks_paid: rc.acknowledgedTokens,
    stopped_by_cap: r.stoppedByCap,
    open_tx: rc.openExplorerUrl,
    settle_tx: rc.explorerUrl,
    receipt_digest: rc.receiptDigest,
    session_spent: spent,
    session_budget: sessionBudget,
  };
}

async function chat(req: http.IncomingMessage, res: http.ServerResponse) {
  let body: { messages?: ChatMessage[]; stream?: boolean; max_tokens?: number; model?: string };
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    json(res, 400, { error: { message: 'Invalid JSON body', type: 'invalid_request_error' } });
    return;
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    json(res, 400, { error: { message: '`messages` is required', type: 'invalid_request_error' } });
    return;
  }
  const deposit = Math.min(perCallCap, sessionBudget - spent);
  if (!(deposit > 0)) {
    json(res, 402, {
      error: { message: `PayPulse session budget of ${sessionBudget} ${asset} is used up.`, type: 'insufficient_quota' },
    });
    return;
  }

  const id = `chatcmpl-pp-${crypto.randomBytes(6).toString('hex')}`;
  const created = Math.floor(Date.now() / 1000);
  const model = body.model || 'paypulse';
  const stream = body.stream === true;
  const chunk = (delta: Record<string, unknown>, finish: string | null) => ({
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  if (stream) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: '' }, null))}\n\n`);
  }

  try {
    const result = await payForCompletion(
      {
        url: apiUrl,
        prompt: flattenMessages(body.messages),
        asset,
        deposit: Math.round(deposit * 10_000_000) / 10_000_000,
        protocol,
        maxTokens: Number.isInteger(body.max_tokens) && Number(body.max_tokens) > 0 ? Number(body.max_tokens) : null,
        buyerSecret: env.PAYPULSE_BUYER_SECRET?.trim() || null,
        contractId: env.PAYPULSE_CONTRACT_ID?.trim() || null,
        mppFactoryId: env.PAYPULSE_MPP_FACTORY_ID?.trim() || undefined,
        fund: true,
        sandbox: false,
      },
      {
        log: (l) => process.stderr.write(`${l}\n`),
        onToken: (t) => {
          if (stream) res.write(`data: ${JSON.stringify(chunk({ content: t }, null))}\n\n`);
        },
      },
    );
    spent += result.receipt.earnedAmount;
    const finish = result.stoppedByCap ? 'length' : 'stop';
    const usage = {
      prompt_tokens: result.receipt.upstreamUsage?.promptTokens ?? 0,
      completion_tokens: result.receipt.acknowledgedTokens,
      total_tokens: (result.receipt.upstreamUsage?.promptTokens ?? 0) + result.receipt.acknowledgedTokens,
    };
    process.stderr.write(
      `  paid ${result.receipt.earnedAmount} ${asset} (session ${spent.toFixed(7)}/${sessionBudget}) ${result.receipt.explorerUrl ?? ''}\n`,
    );
    if (stream) {
      res.write(`data: ${JSON.stringify({ ...chunk({}, finish), usage, paypulse: receiptField(result) })}\n\n`);
      res.end('data: [DONE]\n\n');
    } else {
      json(res, 200, {
        id,
        object: 'chat.completion',
        created,
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: result.output }, finish_reason: finish }],
        usage,
        paypulse: receiptField(result),
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`  error: ${message}\n`);
    if (stream) {
      res.write(`data: ${JSON.stringify({ error: { message, type: 'paypulse_error' } })}\n\n`);
      res.end('data: [DONE]\n\n');
    } else {
      json(res, 502, { error: { message, type: 'paypulse_error' } });
    }
  }
}

const server = http.createServer((req, res) => {
  const url = (req.url ?? '').split('?')[0].replace(/\/$/, '');
  if (req.method === 'POST' && url === '/v1/chat/completions') {
    void chat(req, res);
  } else if (req.method === 'GET' && url === '/v1/models') {
    json(res, 200, { object: 'list', data: [{ id: 'paypulse', object: 'model', owned_by: 'paypulse' }] });
  } else {
    json(res, 404, { error: { message: 'Use POST /v1/chat/completions', type: 'not_found' } });
  }
});

server.listen(port, '127.0.0.1', () => {
  process.stderr.write(
    `PayPulse proxy on http://127.0.0.1:${port}/v1 -> ${apiUrl} (${asset}, per-call cap ${perCallCap}, session budget ${sessionBudget}, ${protocol})\n`,
  );
});
