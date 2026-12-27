import type { UpstreamUsage } from './types.js';

/**
 * Streaming token generator for PayPulse.
 *
 * Supports any OpenAI-compatible Chat Completions API (Groq, Google Gemini, OpenRouter,
 * OpenAI, Ollama) via OPENAI_API_KEY + OPENAI_BASE_URL + OPENAI_MODEL, and requests
 * `stream_options: { include_usage: true }` for provider-reported token reconciliation.
 *
 * Falls back cleanly to a deterministic local simulator when no API key is configured,
 * explicitly tagged as `llmSource: 'simulator'`.
 */

export type StreamEvent =
  | { type: 'delta'; text: string; delayMs: number }
  | { type: 'usage'; usage: UpstreamUsage };

export interface LlmRuntimeInfo {
  llmSource: 'upstream' | 'simulator';
  llmModel: string;
}

export function getLlmRuntimeInfo(): LlmRuntimeInfo {
  const hasKey = Boolean(process.env.OPENAI_API_KEY?.trim());
  if (hasKey) {
    return {
      llmSource: 'upstream',
      llmModel: process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
    };
  }
  return {
    llmSource: 'simulator',
    llmModel: 'paypulse-local-simulator',
  };
}

const CANNED_RESPONSES: Array<{ match: RegExp; text: string }> = [
  {
    match: /voucher|interval|nonce|signature|stellar|soroban|channel|payment|paypulse/i,
    text: `PayPulse turns Stellar Soroban payment channels into a non-custodial metering rail for streamed AI inference.

Instead of pre-buying $20 API credit packs—or submitting an on-chain transaction for every chunk—the buyer locks a bounded USDC or XLM float inside a Soroban PaymentChannel contract and keeps their Ed25519 voucher signing key on the client.

How each session reconciles off-chain usage with on-chain settlement:

1. Client-Signed Escrow — The buyer signs \`open_channel_with_key(buyer, provider, token, deposit, expiry, buyer_pubkey)\`, locking funds on Stellar Testnet and binding their 32-byte Ed25519 public key.
2. Backpressure-Gated Metering — As chunks stream every 60–120ms, the buyer signs rolling 115-byte \`PAYPULSE_V2\` vouchers every 5 chunks (\`PAYPULSE_V1 || network_id || channel_id || amount_stroops || nonce\`). If the client stops signing, the proxy halts delivery.
3. Instant Circuit Breaker — Pressing **Stop stream** aborts generation on the spot and seals the highest-nonce client voucher.
4. Atomic Settlement — \`close_cooperative\` verifies the highest-nonce Ed25519 signature via Soroban host crypto (\`env.crypto().ed25519_verify\`), pays the provider what was earned, and refunds every remaining stroop to the buyer in **1 transaction**.`,
  },
  {
    match: /code|rust|contract|typescript|api|implement|build|trace/i,
    text: `Here is the exact settlement pattern used by PayPulse's Soroban contract to guarantee atomic payout and refund safety:

\`\`\`rust
pub fn close_cooperative(
    env: Env,
    channel_id: u64,
    final_amount: i128,
    nonce: u64,
    buyer_sig: BytesN<64>,
) -> Result<(i128, i128), Error> {
    // 1. Validate open channel state, deposit cap, and monotonic nonce > channel.nonce.
    // 2. Verify buyer's Ed25519 signature over PAYPULSE_V2 || network_id || contract || id || amount || nonce.
    // 3. Apply state transition BEFORE external SAC transfers (CEI pattern).
    // 4. Transfer final_amount -> provider, and (deposit - final_amount) -> buyer.
}
\`\`\`

Why this architecture works cleanly for autonomous AI agents:
- **Zero-trust replay protection**: Each rolling micro-voucher strictly increments \`nonce\`, and \`network_id\` binds every signature to Stellar Testnet so vouchers cannot be replayed across networks.
- **7-decimal stroop accounting**: Stellar Asset Contracts natively use 7 decimal places (1 stroop = 0.0000001 units), allowing exact micro-accounting without rounding hacks.
- **Permissionless timeout recovery**: If the provider disappears before settling, \`close_timeout(channel_id)\` refunds 100% of the escrowed float back to the buyer after \`expiry_ledger\`.`,
  },
  {
    match: /agent|autonomous|cli|budget|economy|machine|future/i,
    text: `Autonomous agents hit a wall under human SaaS billing. A research agent calling specialist models for 200 tokens each should not manage credit cards, API subscriptions, or stranded prepaid balances.

With PayPulse over Stellar payment channels, an agent runs the full economic loop without trusting the proxy with its keys:

- **Inspect** the provider's \`HTTP 402\` challenge rate and supported Stellar assets (\`XLM\`, \`USDC\`).
- **Escrow** a bounded-risk channel float on-chain (for example, $0.05 USDC or 0.50 XLM).
- **Stream & Sign** rolling client-side Ed25519 commitments every 5 chunks as tokens arrive.
- **Reconcile** delivered chunks against provider usage metadata and the latest verified voucher.
- **Settle** once on-chain—turning N streaming commitments into **1 atomic Stellar transaction** with instant unspent refund.`,
  },
];

const DEFAULT_FALLBACK_BODY = `PayPulse is streaming this response in **Simulator Mode** (no upstream LLM API key configured) while enforcing real Ed25519 micro-voucher metering.

- **Client-Signed Authorization**: Every 5 streamed chunks require a fresh 115-byte \`PAYPULSE_V2\` commitment signed locally by the buyer's Ed25519 key.
- **Stream Cutoff Enforcement**: If voucher signatures stop arriving—or when you click **Stop stream**—delivery halts immediately so un-authorized chunks are never served.
- **Usage Reconciliation**: The final settlement receipt distinguishes simulator chunks from upstream provider-reported \`usage\` tokens when connected to Groq, Gemini, OpenRouter, or OpenAI.`;

function pickDemoResponse(prompt: string): string {
  const cleaned = prompt.trim();
  for (const candidate of CANNED_RESPONSES) {
    if (candidate.match.test(cleaned)) {
      return candidate.text;
    }
  }
  const snippet =
    cleaned.length > 0
      ? `Regarding "${cleaned.slice(0, 100)}${cleaned.length > 100 ? '…' : ''}":\n\n`
      : '';
  return `${snippet}${DEFAULT_FALLBACK_BODY}`;
}

export function tokenizeText(text: string): string[] {
  const matches = text.match(/(\s+|[A-Za-z0-9]+|[^\sA-Za-z0-9]+)/g);
  if (!matches) return [text];

  const tokens: string[] = [];
  for (let i = 0; i < matches.length; i += 1) {
    const part = matches[i];
    if (/^\s+$/.test(part) && i + 1 < matches.length && !part.includes('\n')) {
      tokens.push(part + matches[i + 1]);
      i += 1;
    } else {
      tokens.push(part);
    }
  }
  return tokens;
}

function nextTokenDelayMs(token: string): number {
  const base = 60 + Math.floor(Math.random() * 61);
  if (/[.!?]\s*$/.test(token)) return 115;
  if (token.includes('\n')) return 100;
  return base;
}

async function* streamFromOpenAI(
  prompt: string,
  signal: AbortSignal,
): AsyncGenerator<StreamEvent, void, unknown> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) return;

  const baseUrl = (process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini';
  const reasoningEffort =
    process.env.OPENAI_REASONING_EFFORT?.trim() || (/gpt-oss|o\d|reason/i.test(model) ? 'low' : '');

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: Number(process.env.OPENAI_MAX_TOKENS ?? '1024'),
      // Reasoning models (e.g. gpt-oss) can spend the whole budget on hidden
      // reasoning; keep it low so the buyer actually receives an answer.
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      messages: [
        {
          role: 'system',
          content:
            'You are an AI model served through PayPulse, a pay-per-token gateway on Stellar. Facts about PayPulse, ' +
            'if asked: the buyer locks a capped deposit in a Soroban payment channel; every few streamed chunks the ' +
            "buyer's client signs a cumulative Ed25519 commitment after checking it against the chunks it received; " +
            'if signing stops, the stream stops; at the end the provider redeems the latest commitment in one ' +
            'transaction that pays for chunks delivered and refunds the rest. Do not invent other PayPulse details; ' +
            'if you do not know, say so. Give concise, accurate answers.',
        },
        { role: 'user', content: prompt },
      ],
    }),
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Upstream LLM endpoint returned HTTP ${res.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') return;
      try {
        const parsed = JSON.parse(payload) as {
          choices?: Array<{ delta?: { content?: string } }>;
          usage?: {
            prompt_tokens?: number;
            completion_tokens?: number;
            total_tokens?: number;
          } | null;
          x_groq?: {
            usage?: {
              prompt_tokens?: number;
              completion_tokens?: number;
              total_tokens?: number;
            } | null;
          };
        };
        const delta = parsed.choices?.[0]?.delta?.content;
        if (delta) {
          yield { type: 'delta', text: delta, delayMs: 0 };
        }
        const rawUsage = parsed.usage ?? parsed.x_groq?.usage;
        if (rawUsage && typeof rawUsage.total_tokens === 'number') {
          yield {
            type: 'usage',
            usage: {
              promptTokens: Number(rawUsage.prompt_tokens ?? 0),
              completionTokens: Number(rawUsage.completion_tokens ?? 0),
              totalTokens: Number(rawUsage.total_tokens ?? 0),
            },
          };
        }
      } catch {
        // Ignore malformed SSE keepalive fragments.
      }
    }
  }
}

export async function* streamCompletionTokens(
  prompt: string,
  signal: AbortSignal,
): AsyncGenerator<StreamEvent, void, unknown> {
  if (process.env.OPENAI_API_KEY?.trim()) {
    yield* streamFromOpenAI(prompt, signal);
    return;
  }

  const fullText = pickDemoResponse(prompt);
  const tokens = tokenizeText(fullText);
  for (const token of tokens) {
    if (signal.aborted) return;
    yield {
      type: 'delta',
      text: token,
      delayMs: nextTokenDelayMs(token),
    };
  }
}
