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

/**
 * A real model is used when a key is set, or with no key when the base URL is on this machine
 * (Ollama, vLLM, llama.cpp) or `OPENAI_ALLOW_NO_KEY=true`. A hosted URL with no key falls back to
 * the labelled simulator, so the zero-config sandbox keeps working.
 */
export function isUpstreamConfigured(): boolean {
  if (process.env.OPENAI_API_KEY?.trim()) return true;
  const base = process.env.OPENAI_BASE_URL?.trim();
  if (!base) return false;
  if (process.env.OPENAI_ALLOW_NO_KEY?.trim().toLowerCase() === 'true') return true;
  try {
    const host = new URL(base).hostname.replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '::1' || /^127\./.test(host) || host === 'host.docker.internal';
  } catch {
    return false;
  }
}

const PAYPULSE_SYSTEM_PROMPT =
  'You are an AI model served through PayPulse, a pay-per-token gateway on Stellar. Facts about PayPulse, ' +
  'if asked: the buyer locks a capped deposit in a Soroban payment channel; every few streamed chunks the ' +
  "buyer's client signs a cumulative Ed25519 commitment after checking it against the chunks it received; " +
  'if signing stops, the stream stops; at the end the provider redeems the latest commitment in one ' +
  'transaction that pays for chunks delivered and refunds the rest. Do not invent other PayPulse details; ' +
  'if you do not know, say so. Give concise, accurate answers.';

/** `PAYPULSE_SYSTEM_PROMPT` overrides the default; set it to `none` to send no system message. */
function systemPrompt(): string | null {
  const custom = process.env.PAYPULSE_SYSTEM_PROMPT?.trim();
  if (!custom) return PAYPULSE_SYSTEM_PROMPT;
  return custom.toLowerCase() === 'none' ? null : custom;
}

export function getLlmRuntimeInfo(): LlmRuntimeInfo {
  if (isUpstreamConfigured()) {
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

/**
 * Simulator text used only when no upstream LLM key is configured. It never
 * pretends to answer the question: it says no model is connected, echoes the
 * prompt, and streams enough text to exercise metering and settlement.
 */
function pickDemoResponse(prompt: string): string {
  const cleaned = prompt.trim().replace(/\s+/g, ' ');
  const quoted = cleaned ? `"${cleaned.slice(0, 160)}${cleaned.length > 160 ? '…' : ''}"` : 'your prompt';
  return `No AI model is connected to this server, so this is placeholder text, not an answer to ${quoted}.

To get real answers, the operator sets OPENAI_API_KEY (a free Groq key works) and restarts the server.

The payment flow below is still real: every 5 chunks your client signs a commitment for exactly the chunks it received, the stream pauses until it does, and Settle pays for these chunks and refunds the rest of your deposit.`;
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
  if (!isUpstreamConfigured()) return;

  const baseUrl = (process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini';
  const reasoningEffort =
    process.env.OPENAI_REASONING_EFFORT?.trim() || (/gpt-oss|o\d|reason/i.test(model) ? 'low' : '');

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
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
        ...(systemPrompt() ? [{ role: 'system', content: systemPrompt() }] : []),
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
  if (isUpstreamConfigured()) {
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
