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
import { streamCompletionTokens } from './demoLlm.js';
import {
  LiveChannelError,
  getContractId,
  getLiveConfigDiagnostics,
  getStellarMode,
} from './stellar.js';

const app = express();
const store = new ChannelStore();

const PORT = Number(process.env.PORT ?? '8787');
const CORS_ORIGIN = process.env.CORS_ORIGIN ?? '*';

app.use(
  cors({
    origin: CORS_ORIGIN === '*' ? true : CORS_ORIGIN.split(',').map((s) => s.trim()),
    methods: ['GET', 'POST', 'OPTIONS'],
  }),
);
app.use(express.json());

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

app.get('/api/health', (_req: Request, res: Response) => {
  const diagnostics = getLiveConfigDiagnostics();
  res.json({
    ok: true,
    service: 'paypulse-metering-proxy',
    network: 'stellar-testnet',
    mode: diagnostics.mode,
    liveConfigDiagnostics: diagnostics,
    contractId: getContractId(),
    providerAddress: store.getProviderAddress(),
    networkIdHex: store.getNetworkIdHex(),
    voucherIntervalTokens: VOUCHER_INTERVAL_TOKENS,
    realLlmEnabled: Boolean(process.env.OPENAI_API_KEY),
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

const OpenChannelSchema = z.object({
  asset: z.enum(['USDC', 'EURC', 'USDT0']).default('USDC'),
  depositAmount: z.coerce.number().positive().max(1_000).default(0.05),
  buyerAddress: z.string().min(10).max(64).optional(),
  expiryOffsetLedgers: z.coerce.number().int().min(100).max(100_000).optional(),
  forceSandbox: z.boolean().optional(),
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
    if (err instanceof LiveChannelError) {
      res.status(400).json({
        error: err.message,
        code: err.code,
        asset: err.asset,
        buyerAddress: err.buyerAddress,
        requiredAmount: err.requiredAmount,
        availableAmount: err.availableAmount,
        canFallbackToSandbox: err.canFallbackToSandbox,
      });
      return;
    }
    const message = err instanceof Error ? err.message : 'Failed to open channel';
    res.status(400).json({ error: message });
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

/**
 * Server-Sent Events (SSE) metered AI streaming endpoint.
 * Query params: channelId, prompt, asset (USDC | EURC | USDT0)
 *
 * Emits:
 * - `meta`    : initial channel/stream parameters
 * - `token`   : { token, tokenCount, elapsedSeconds, cumulativeCost, spentStroops, remainingAmount, remainingStroops }
 * - `voucher` : SignedVoucher (cryptographically signed Ed25519 voucher every 5 tokens)
 * - `stopped` : fired immediately on circuit breaker or float exhaustion
 * - `done`    : fired on clean completion with final summary
 */
app.get('/api/stream', async (req: Request, res: Response) => {
  const channelId = String(req.query.channelId ?? '').trim();
  const prompt = String(
    req.query.prompt ?? 'Explain how PayPulse streaming micropayments work on Stellar Soroban.',
  ).trim();
  const requestedAsset = String(req.query.asset ?? 'USDC').toUpperCase();

  if (!channelId) {
    res.status(400).json({ error: 'Missing required query parameter: channelId' });
    return;
  }

  const existing = store.getChannel(channelId);
  if (!existing) {
    res.status(404).json({ error: `Channel "${channelId}" not found. Open a channel first.` });
    return;
  }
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

  const onClientClose = () => {
    if (!abortController.signal.aborted) {
      abortController.abort('client-disconnected');
    }
  };
  req.on('close', onClientClose);

  sendSseEvent(res, 'meta', {
    channelId: existing.channelId,
    onChainChannelId: existing.onChainChannelId,
    asset: existing.asset,
    requestedAsset,
    pricePerToken: existing.pricePerToken,
    voucherIntervalTokens: VOUCHER_INTERVAL_TOKENS,
    depositAmount: existing.depositAmount,
    buyerPublicKeyHex: existing.buyerPublicKeyHex,
    mode: existing.mode,
    realLlmEnabled: Boolean(process.env.OPENAI_API_KEY),
  });

  let stopReason: 'completed' | 'aborted' | 'exhausted' = 'completed';

  try {
    for await (const chunk of streamCompletionTokens(prompt, abortController.signal)) {
      if (abortController.signal.aborted || res.writableEnded || res.destroyed) {
        stopReason = 'aborted';
        break;
      }

      if (chunk.delayMs > 0) {
        await sleep(chunk.delayMs, abortController.signal);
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
        token: chunk.text,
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
    req.off('close', onClientClose);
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

const ChannelIdSchema = z.object({
  channelId: z.string().min(1),
});

app.post('/api/channel/stop', (req: Request, res: Response) => {
  const parsed = ChannelIdSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Missing required field: channelId' });
    return;
  }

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

app.post('/api/channel/settle', async (req: Request, res: Response) => {
  const parsed = ChannelIdSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Missing required field: channelId' });
    return;
  }

  try {
    const receipt = await store.settleChannel(parsed.data.channelId);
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

// Serve built frontend static assets from ../frontend/dist when running locally.
// On Vercel, static assets are served by Vercel's CDN from frontend/dist.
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
    console.log(`   LLM Mode: ${process.env.OPENAI_API_KEY ? 'Real OpenAI-compatible hook' : 'Realistic Demo Stream (60-120ms/token, no API key required)'}\n`);
  });
}

export default app;
