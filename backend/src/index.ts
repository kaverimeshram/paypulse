import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import { ASSET_SYMBOLS, ASSETS, VOUCHER_INTERVAL_TOKENS } from './assets.js';
import { ChannelStore } from './channelStore.js';
import { verifyVoucherSignature } from './crypto.js';
import { getLlmRuntimeInfo, streamCompletionTokens } from './demoLlm.js';
import {
  LiveChannelError,
  getContractId,
  getCurrentTestnetLedger,
  getLiveConfigDiagnostics,
  getNetworkPassphrase,
  getStellarMode,
  LiveChannelErrorCode,
} from './stellar.js';
import { getMppChannelWasmHash, getMppFactoryId } from './mpp.js';

const app = express();
const store = new ChannelStore();

const PORT = Number(process.env.PORT ?? '8787');
const CORS_ORIGIN = process.env.CORS_ORIGIN ?? '*';

app.use(
  cors({
    origin: CORS_ORIGIN === '*' ? true : CORS_ORIGIN.split(',').map((s) => s.trim()),
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-PayPulse-Token', 'X-PayPulse-Channel-Id'],
  }),
);
app.use(express.json({ limit: '64kb' }));

const MAX_PROMPT_CHARS = 4_000;

/** Reads the channel opener's bearer token from `Authorization: Bearer` or `X-PayPulse-Token`. */
function readAccessToken(req: Request): string | null {
  const auth = req.header('Authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  if (match) return match[1];
  const alt = req.header('X-PayPulse-Token');
  return alt ? alt.trim() : null;
}

/** Rejects the request unless it carries the access token issued when the channel was opened. */
function requireChannelAccess(req: Request, res: Response, channelId: string): boolean {
  if (!store.getChannel(channelId)) {
    res.status(404).json({ error: `Channel "${channelId}" not found` });
    return false;
  }
  if (!store.hasAccess(channelId, readAccessToken(req))) {
    res.status(401).json({
      error: 'Missing or invalid channel access token. Send the accessToken returned at open as "Authorization: Bearer <token>".',
    });
    return false;
  }
  return true;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function sendSseEvent(res: Response, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function handleLiveError(res: Response, err: unknown, fallbackMsg: string): void {
  if (err instanceof LiveChannelError) {
    res.status(400).json({
      error: err.message,
      code: err.code as LiveChannelErrorCode,
      asset: err.asset,
      buyerAddress: err.buyerAddress,
      requiredAmount: err.requiredAmount,
      availableAmount: err.availableAmount,
      canFallbackToSandbox: err.canFallbackToSandbox,
    });
    return;
  }
  const message = err instanceof Error ? err.message : fallbackMsg;
  res.status(400).json({ error: message });
}

app.get('/api/health', (_req: Request, res: Response) => {
  const diagnostics = getLiveConfigDiagnostics();
  const llm = getLlmRuntimeInfo();
  res.json({
    ok: true,
    service: 'paypulse-metering-proxy',
    network: 'stellar-testnet',
    networkPassphrase: getNetworkPassphrase(),
    mode: diagnostics.mode,
    liveConfigDiagnostics: diagnostics,
    contractId: getContractId(),
    providerAddress: store.getProviderAddress(),
    networkIdHex: store.getNetworkIdHex(),
    voucherIntervalTokens: VOUCHER_INTERVAL_TOKENS,
    realLlmEnabled: llm.llmSource === 'upstream',
    llmSource: llm.llmSource,
    llmModel: llm.llmModel,
    sellerName: process.env.PAYPULSE_SELLER_NAME?.trim() || null,
    nonCustodialSupported: true,
    protocols: ['paypulse', 'mpp'],
    mpp: {
      method: 'stellar',
      intent: 'channel',
      contract: 'stellar-experimental/one-way-channel',
      factoryId: getMppFactoryId(),
      channelWasmHash: getMppChannelWasmHash(),
    },
    assets: ASSET_SYMBOLS,
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/assets', (_req: Request, res: Response) => {
  const serialized = Object.values(ASSETS).map((a) => ({
    ...a,
    pricePerTokenStroops: a.pricePerTokenStroops.toString(),
  }));
  res.json({ assets: serialized });
});

app.get('/api/ledger', async (_req: Request, res: Response) => {
  const ledgerSequence = await getCurrentTestnetLedger();
  res.json({ ledgerSequence, mode: getStellarMode() });
});

const FriendbotSchema = z.object({
  address: z.string().regex(/^G[A-Z2-7]{55}$/, 'Valid Stellar G... public key required'),
});

app.post('/api/testnet/friendbot', async (req: Request, res: Response) => {
  const parsed = FriendbotSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid Stellar public address' });
    return;
  }
  try {
    const fbRes = await fetch(
      `https://friendbot.stellar.org/?addr=${encodeURIComponent(parsed.data.address)}`,
    );
    const bodyText = await fbRes.text();
    if (!fbRes.ok) {
      res.status(fbRes.status).json({
        error: `Friendbot funding failed (${fbRes.status}): ${bodyText.slice(0, 180)}`,
      });
      return;
    }
    res.json({ ok: true, address: parsed.data.address });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Unable to reach Stellar Testnet Friendbot',
    });
  }
});

const PrepareOpenSchema = z.object({
  asset: z.enum(['XLM', 'USDC']).default('XLM'),
  depositAmount: z.coerce.number().positive().max(1_000).default(0.5),
  buyerAddress: z.string().regex(/^G[A-Z2-7]{55}$/),
  buyerPublicKeyHex: z.string().regex(/^(0x)?[a-fA-F0-9]{64}$/),
  expiryOffsetLedgers: z.coerce.number().int().min(20).max(100_000).optional(),
  protocol: z.enum(['paypulse', 'mpp']).default('paypulse'),
});

app.post('/api/channel/prepare-open', async (req: Request, res: Response) => {
  const parsed = PrepareOpenSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid prepare-open request',
      details: parsed.error.flatten(),
    });
    return;
  }

  try {
    const prepared = await store.prepareOpenChannelAsync(parsed.data);
    res.json(prepared);
  } catch (err) {
    handleLiveError(res, err, 'Failed to prepare channel open transaction');
  }
});

const SubmitOpenSchema = z.object({
  draftId: z.string().min(4),
  signedXdr: z.string().min(20),
});

app.post('/api/channel/submit-open', async (req: Request, res: Response) => {
  const parsed = SubmitOpenSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid submit-open request',
      details: parsed.error.flatten(),
    });
    return;
  }

  try {
    const channel = await store.submitSignedOpenAsync(parsed.data);
    res.status(201).json({ channel });
  } catch (err) {
    handleLiveError(res, err, 'Failed to submit signed channel open transaction');
  }
});

const OpenChannelSchema = z.object({
  asset: z.enum(['XLM', 'USDC']).default('XLM'),
  depositAmount: z.coerce.number().positive().max(1_000).default(0.5),
  buyerAddress: z.string().min(10).max(64).optional(),
  buyerPublicKeyHex: z.string().regex(/^(0x)?[a-fA-F0-9]{64}$/).optional(),
  expiryOffsetLedgers: z.coerce.number().int().min(20).max(100_000).optional(),
  forceSandbox: z.boolean().optional(),
  protocol: z.enum(['paypulse', 'mpp']).default('paypulse'),
});

app.post('/api/channel/open', async (req: Request, res: Response) => {
  const parsed = OpenChannelSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid channel open request',
      details: parsed.error.flatten(),
    });
    return;
  }

  try {
    const channel = await store.openChannelAsync(parsed.data);
    res.status(201).json({ channel });
  } catch (err) {
    handleLiveError(res, err, 'Failed to open channel');
  }
});

app.get('/api/channel/:channelId', (req: Request, res: Response) => {
  const channelId = String(req.params.channelId ?? '');
  const channel = store.getChannel(channelId);
  if (!channel) {
    res.status(404).json({ error: `Channel "${channelId}" not found` });
    return;
  }
  res.json({ channel });
});

app.get('/api/channel/:channelId/challenge', (req: Request, res: Response) => {
  const channelId = String(req.params.channelId ?? '');
  try {
    const challenge = store.buildNextVoucherChallenge(channelId);
    res.json(challenge);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to build voucher challenge';
    res.status(message.includes('not found') ? 404 : 400).json({ error: message });
  }
});

const SubmitVoucherSchema = z.union([
  z.object({
    channelId: z.string().min(1),
    nonce: z.coerce.number().int().positive(),
    amountStroops: z.string().regex(/^\d+$/),
    signatureHex: z.string().regex(/^(0x)?[a-fA-F0-9]{128}$/),
    tokenCount: z.coerce.number().int().nonnegative().optional(),
  }),
  // MPP `stellar`/`channel` credential, as produced by @stellar/mpp's channel client.
  z
    .object({
      channelId: z.string().min(1),
      nonce: z.coerce.number().int().positive(),
      tokenCount: z.coerce.number().int().nonnegative().optional(),
      credential: z.object({
        payload: z.object({
          action: z.literal('voucher'),
          amount: z.string().regex(/^\d+$/),
          signature: z.string().regex(/^[a-fA-F0-9]{128}$/),
        }),
      }),
    })
    .transform((v) => ({
      channelId: v.channelId,
      nonce: v.nonce,
      tokenCount: v.tokenCount,
      amountStroops: v.credential.payload.amount,
      signatureHex: v.credential.payload.signature,
    })),
]);

app.post('/api/channel/voucher', (req: Request, res: Response) => {
  const parsed = SubmitVoucherSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid voucher submission',
      details: parsed.error.flatten(),
    });
    return;
  }

  try {
    const result = store.submitClientVoucher(parsed.data);
    res.json({
      ok: true,
      voucher: result.voucher,
      channel: result.channel,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Voucher rejected';
    res.status(message.includes('not found') ? 404 : 400).json({ error: message });
  }
});

/**
 * Metered SSE streaming endpoint.
 * Enforces backpressure in non-custodial mode: emits `voucher_required` every
 * `VOUCHER_INTERVAL_TOKENS` chunks and pauses until the client posts a valid
 * Ed25519 signature to `POST /api/channel/voucher`.
 */
const StreamSchema = z.object({
  channelId: z.string().min(1).max(128),
  prompt: z
    .string()
    .max(MAX_PROMPT_CHARS)
    .default('Explain how PayPulse streaming micropayments work on Stellar Soroban.'),
});

app.post('/api/stream', async (req: Request, res: Response) => {
  const parsed = StreamSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid stream request', details: parsed.error.flatten() });
    return;
  }
  const channelId = parsed.data.channelId.trim();
  const prompt = parsed.data.prompt.trim() || 'Explain how PayPulse streaming micropayments work on Stellar Soroban.';
  if (!requireChannelAccess(req, res, channelId)) return;

  const existing = store.getChannel(channelId)!;
  if (existing.status === 'settled' || existing.status === 'timeout') {
    res.status(409).json({ error: `Channel "${channelId}" is already ${existing.status}.` });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let abortController: AbortController;
  try {
    abortController = store.beginStream(channelId);
  } catch (err) {
    sendSseEvent(res, 'error', {
      message: err instanceof Error ? err.message : 'Unable to start stream',
    });
    res.end();
    return;
  }

  // Listen on the response: for POST requests `req` emits 'close' as soon as the body is read.
  const onClientClose = () => {
    if (!res.writableFinished && !abortController.signal.aborted) {
      abortController.abort('client-disconnected');
    }
  };
  res.on('close', onClientClose);

  sendSseEvent(res, 'meta', {
    channelId: existing.channelId,
    onChainChannelId: existing.onChainChannelId,
    asset: existing.asset,
    pricePerToken: existing.pricePerToken,
    voucherIntervalTokens: VOUCHER_INTERVAL_TOKENS,
    depositAmount: existing.depositAmount,
    buyerPublicKeyHex: existing.buyerPublicKeyHex,
    mode: existing.mode,
    protocol: existing.protocol,
    nonCustodial: existing.nonCustodial,
    llmSource: existing.llmSource,
    llmModel: existing.llmModel,
  });

  let stopReason: 'completed' | 'aborted' | 'exhausted' | 'voucher-timeout' = 'completed';

  try {
    for await (const event of streamCompletionTokens(prompt, abortController.signal)) {
      if (abortController.signal.aborted || res.writableEnded || res.destroyed) {
        stopReason = 'aborted';
        break;
      }

      if (event.type === 'usage') {
        store.recordUpstreamUsage(channelId, event.usage);
        sendSseEvent(res, 'usage', event.usage);
        continue;
      }

      if (event.delayMs > 0) {
        await sleep(event.delayMs, abortController.signal);
        if (abortController.signal.aborted || res.writableEnded || res.destroyed) {
          stopReason = 'aborted';
          break;
        }
      }

      const meter = store.recordToken(channelId);

      if (meter.exhausted && meter.tokenCount === existing.tokenCount) {
        stopReason = 'exhausted';
        if (meter.voucher) {
          sendSseEvent(res, 'voucher', meter.voucher);
        }
        break;
      }

      sendSseEvent(res, 'token', {
        token: event.text,
        tokenCount: meter.tokenCount,
        elapsedSeconds: meter.elapsedSeconds,
        cumulativeCost: meter.cumulativeCost,
        spentStroops: meter.spentStroops,
        remainingAmount: meter.remainingAmount,
        remainingStroops: meter.remainingStroops,
        asset: existing.asset,
      });

      if (meter.voucher) {
        sendSseEvent(res, 'voucher', meter.voucher);
      }

      if (meter.needsClientVoucher) {
        sendSseEvent(res, 'voucher_required', meter.needsClientVoucher);
        const acked = await store.waitForVoucherAck(
          channelId,
          BigInt(meter.needsClientVoucher.amountStroops),
          abortController.signal,
          8_000,
        );
        if (!acked) {
          stopReason = abortController.signal.aborted ? 'aborted' : 'voucher-timeout';
          break;
        }
      }

      if (meter.exhausted) {
        stopReason = 'exhausted';
        break;
      }
    }
  } catch (err) {
    if (abortController.signal.aborted) {
      stopReason = 'aborted';
    } else {
      sendSseEvent(res, 'error', {
        message: err instanceof Error ? err.message : 'Stream error',
      });
      stopReason = 'aborted';
    }
  } finally {
    res.off('close', onClientClose);
    const { state, finalVoucher } = store.finishStream(channelId, stopReason);

    if (finalVoucher && stopReason !== 'aborted') {
      sendSseEvent(res, 'voucher', finalVoucher);
    }

    if (stopReason === 'completed') {
      sendSseEvent(res, 'done', {
        reason: 'completed',
        channel: state,
      });
    } else {
      sendSseEvent(res, 'stopped', {
        reason: stopReason,
        channel: state,
      });
    }

    if (!res.writableEnded) {
      res.end();
    }
  }
});

/**
 * OpenAI-compatible metered gateway route returning a custom PayPulse HTTP 402
 * Payment Required challenge (not `@stellar/mpp` wire format) when invoked
 * without an active PayPulse channel.
 */
app.post('/v1/chat/completions', async (req: Request, res: Response) => {
  const headerChannelId = String(req.header('X-PayPulse-Channel-Id') ?? '').trim();
  const bodyChannelId =
    typeof req.body?.channelId === 'string' ? req.body.channelId.trim() : '';
  const channelId = headerChannelId || bodyChannelId;
  const channel = channelId ? store.getChannel(channelId) : null;
  const authorized = Boolean(channel) && store.hasAccess(channelId, readAccessToken(req));

  if (!channel || !authorized || channel.status === 'settled' || channel.status === 'timeout') {
    res
      .status(402)
      .set(
        'WWW-Authenticate',
        `PayPulse realm="paypulse", network="stellar-testnet", contract="${getContractId()}"`,
      )
      .json({
        error: {
          code: 'payment_required',
          message:
            'An open PayPulse channel is required. Open one via /api/channel/prepare-open + /api/channel/submit-open, then send X-PayPulse-Channel-Id plus "Authorization: Bearer <accessToken>".',
        },
        payment: {
          protocol: 'paypulse-v2',
          // Channels can also be opened on Stellar's reference one-way-channel (MPP channel mode).
          methods: [
            { protocol: 'paypulse', contractId: getContractId() },
            { protocol: 'mpp', method: 'stellar', intent: 'channel', factoryId: getMppFactoryId(), channelWasmHash: getMppChannelWasmHash() },
          ],
          network: 'stellar-testnet',
          networkPassphrase: getNetworkPassphrase(),
          contractId: getContractId(),
          providerAddress: store.getProviderAddress(),
          voucherIntervalTokens: VOUCHER_INTERVAL_TOKENS,
          assets: Object.values(ASSETS).map((a) => ({
            symbol: a.symbol,
            sacAddress: a.sacAddress,
            pricePerToken: a.pricePerToken,
            pricePerTokenStroops: a.pricePerTokenStroops.toString(),
          })),
          endpoints: {
            prepareOpen: '/api/channel/prepare-open',
            submitOpen: '/api/channel/submit-open',
            submitVoucher: '/api/channel/voucher',
            stream: 'POST /api/stream',
            settle: '/api/channel/settle',
          },
        },
      });
    return;
  }

  const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
  const lastUser = [...messages]
    .reverse()
    .find((m) => m && m.role === 'user' && typeof m.content === 'string');
  const prompt = String(lastUser?.content ?? 'Summarize PayPulse channel settlement.').slice(0, MAX_PROMPT_CHARS);

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let abortController: AbortController;
  try {
    abortController = store.beginStream(channelId);
  } catch (err) {
    res.write(`data: ${JSON.stringify({ error: err instanceof Error ? err.message : 'Stream error' })}\n\n`);
    res.end();
    return;
  }

  res.on('close', () => {
    if (!res.writableFinished && !abortController.signal.aborted) abortController.abort('client-disconnected');
  });

  let stopReason: 'completed' | 'aborted' | 'exhausted' | 'voucher-timeout' = 'completed';
  try {
    for await (const event of streamCompletionTokens(prompt, abortController.signal)) {
      if (abortController.signal.aborted || res.writableEnded) {
        stopReason = 'aborted';
        break;
      }
      if (event.type === 'usage') {
        store.recordUpstreamUsage(channelId, event.usage);
        res.write(
          `data: ${JSON.stringify({
            id: channel.channelId,
            object: 'chat.completion.chunk',
            choices: [],
            usage: {
              prompt_tokens: event.usage.promptTokens,
              completion_tokens: event.usage.completionTokens,
              total_tokens: event.usage.totalTokens,
            },
          })}\n\n`,
        );
        continue;
      }
      if (event.delayMs > 0) await sleep(event.delayMs, abortController.signal);
      const meter = store.recordToken(channelId);
      if (meter.exhausted && meter.tokenCount === channel.tokenCount) {
        stopReason = 'exhausted';
        break;
      }
      res.write(
        `data: ${JSON.stringify({
          id: channel.channelId,
          object: 'chat.completion.chunk',
          model: channel.llmModel,
          choices: [{ index: 0, delta: { content: event.text }, finish_reason: null }],
        })}\n\n`,
      );
      if (meter.needsClientVoucher) {
        const acked = await store.waitForVoucherAck(
          channelId,
          BigInt(meter.needsClientVoucher.amountStroops),
          abortController.signal,
          8_000,
        );
        if (!acked) {
          stopReason = abortController.signal.aborted ? 'aborted' : 'voucher-timeout';
          break;
        }
      }
      if (meter.exhausted) {
        stopReason = 'exhausted';
        break;
      }
    }
    res.write('data: [DONE]\n\n');
  } finally {
    store.finishStream(channelId, stopReason);
    if (!res.writableEnded) res.end();
  }
});

const ChannelIdSchema = z.object({
  channelId: z.string().min(1),
});

app.post('/api/channel/stop', (req: Request, res: Response) => {
  const parsed = ChannelIdSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Missing required field: channelId' });
    return;
  }

  if (!requireChannelAccess(req, res, parsed.data.channelId)) return;
  try {
    const result = store.stopChannel(parsed.data.channelId);
    res.json({
      ok: true,
      stopped: true,
      frozenVoucher: result.frozenVoucher,
      channel: result.channel,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to stop channel';
    res.status(404).json({ error: message });
  }
});

const SettleSchema = z.object({
  channelId: z.string().min(1),
  finalClientVoucher: z
    .object({
      nonce: z.coerce.number().int().positive(),
      amountStroops: z.string().regex(/^\d+$/),
      signatureHex: z.string().regex(/^(0x)?[a-fA-F0-9]{128}$/),
      tokenCount: z.coerce.number().int().nonnegative().optional(),
    })
    .optional(),
});

app.post('/api/channel/settle', async (req: Request, res: Response) => {
  const parsed = SettleSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid settlement request', details: parsed.error.flatten() });
    return;
  }

  if (!requireChannelAccess(req, res, parsed.data.channelId)) return;
  try {
    const receipt = await store.settleChannel(
      parsed.data.channelId,
      parsed.data.finalClientVoucher,
    );
    res.json({
      ok: true,
      receipt,
      channel: store.getChannel(parsed.data.channelId),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Settlement failed';
    const status = message.includes('not found') ? 404 : 400;
    res.status(status).json({ error: message });
  }
});

app.post('/api/channel/timeout', async (req: Request, res: Response) => {
  const parsed = ChannelIdSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Missing required field: channelId' });
    return;
  }

  if (!requireChannelAccess(req, res, parsed.data.channelId)) return;
  try {
    const result = await store.timeoutChannel(parsed.data.channelId);
    res.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Timeout recovery failed';
    res.status(message.includes('not found') ? 404 : 400).json({ error: message });
  }
});

const VerifyVoucherSchema = z.object({
  publicKeyHex: z.string().min(64),
  messageHex: z.string().min(2),
  signatureHex: z.string().min(128),
});

app.post('/api/voucher/verify', (req: Request, res: Response) => {
  const parsed = VerifyVoucherSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid verification payload', details: parsed.error.flatten() });
    return;
  }
  const verified = verifyVoucherSignature(parsed.data);
  res.json({ verified });
});

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIST = path.resolve(currentDir, '../../frontend/dist');
const hasFrontendBuild = fs.existsSync(path.join(FRONTEND_DIST, 'index.html'));

if (!process.env.VERCEL && hasFrontendBuild) {
  app.use(express.static(FRONTEND_DIST));
  app.get('*', (req: Request, res: Response, next) => {
    if (req.path.startsWith('/api')) {
      next();
      return;
    }
    res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
  });
}

app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    const diagnostics = getLiveConfigDiagnostics();
    const llm = getLlmRuntimeInfo();
    console.log(`\n⚡ PayPulse listening on http://localhost:${PORT}`);
    console.log(`   UI      : ${hasFrontendBuild ? `Serving frontend/dist at http://localhost:${PORT}` : 'Not built yet (run npm run build:frontend)'}`);
    console.log(`   API     : http://localhost:${PORT}/api/health`);
    console.log(`   Network : Stellar Testnet (${getStellarMode()})`);
    console.log(`   Contract: ${getContractId()}`);
    if (diagnostics.liveRequested && diagnostics.missingOrInvalid.length > 0) {
      console.log(
        `   Notice  : STELLAR_MODE=live requested, falling back to testnet-sandbox (missing/invalid: ${diagnostics.missingOrInvalid.join(', ')})`,
      );
    }
    console.log(`   Assets  : ${ASSET_SYMBOLS.join(', ')}`);
    console.log(`   LLM Mode: ${llm.llmSource === 'upstream' ? `Upstream OpenAI-compatible (${llm.llmModel})` : 'Simulator (no upstream LLM key)'}\n`);
  });
}

export default app;
