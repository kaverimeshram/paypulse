/**
 * Realistic token-by-token streaming LLM generator for PayPulse.
 *
 * Works completely offline / zero API key required out of the box.
 * If OPENAI_API_KEY is set in the environment, optionally streams real tokens
 * from any OpenAI-compatible Chat Completions endpoint (OPENAI_BASE_URL / OPENAI_MODEL).
 */

export interface TokenChunk {
  text: string;
  delayMs: number;
}

const CANNED_RESPONSES: Array<{ match: RegExp; text: string }> = [
  {
    match: /stellar|soroban|mpp|channel|payment|voucher|micropayment|paypulse/i,
    text: `PayPulse turns Stellar Soroban payment channels into a real-time metering rail for AI inference.

Instead of asking a user to pre-buy a $20 API credit pack—or paying an on-chain fee for every single token—a buyer locks a small stablecoin float (USDC, EURC, or USDT0) in a unidirectional Soroban PaymentChannel contract with a single deposit transaction.

Here is how the MPP streaming lifecycle settles cryptographically:

1. Escrow & Key Binding — \`open_channel(buyer, provider, token, amount, expiry_ledger)\` locks the float on Stellar Testnet and binds the buyer's 32-byte Ed25519 voucher signing key.
2. Off-Chain Metering Loop — As the inference proxy streams tokens every 60–120ms, it tracks cumulative token cost (~$0.00002/token) and emits a signed 75-byte Ed25519 micro-voucher every 5 tokens: \`PAYPULSE_V1 || network_id || channel_id || amount_stroops || nonce\`.
3. Instant Circuit Breaker — Pressing **Kill Stream** aborts token generation immediately and freezes the highest-nonce voucher with zero further spend.
4. Batched Final Settlement — \`close_cooperative(channel_id, final_amount, nonce, buyer_sig)\` verifies the latest Ed25519 signature via Soroban host crypto (\`env.crypto().ed25519_verify\`), pays the provider exactly what was earned, and refunds every unused stroop back to the buyer in **one atomic transaction**.

If a provider ever goes offline before settling, \`close_timeout(channel_id)\` guarantees the buyer can reclaim 100% of their escrowed balance after \`expiry_ledger\` passes.`,
  },
  {
    match: /code|rust|contract|typescript|api|implement|build/i,
    text: `Here is the exact settlement pattern used by PayPulse's Soroban contract to guarantee atomic payout and refund safety:

\`\`\`rust
pub fn close_cooperative(
    env: Env,
    channel_id: u64,
    final_amount: i128,
    nonce: u64,
    buyer_sig: BytesN<64>,
) -> Result<(i128, i128), Error> {
    // 1. Validate channel state, deposit bound, and monotonic nonce.
    // 2. Verify Ed25519 signature over PAYPULSE_V1 || network_id || id || amount || nonce.
    // 3. Apply state transition BEFORE external SAC transfers (CEI pattern).
    // 4. Transfer final_amount -> provider, and (deposit - final_amount) -> buyer.
}
\`\`\`

Why this architecture works cleanly for autonomous AI agents:
- **Zero-trust replay protection**: Each rolling micro-voucher strictly increments \`nonce\`, and \`network_id\` binds every signature to Stellar Testnet so vouchers cannot be replayed across networks.
- **Sub-cent granularity**: Stellar Asset Contracts natively use 7 decimal places (1 stroop = 0.0000001 units), allowing exact accounting down to fractional thousandths of a cent.
- **Deterministic failure recovery**: If streaming aborts mid-sentence at token #85, the buyer only pays for the latest verified voucher and reclaims the rest instantly upon cooperative close.`,
  },
  {
    match: /agent|autonomous|cli|economy|machine|future|moonshot/i,
    text: `Machine-to-machine AI commerce breaks down under subscription billing. An autonomous research agent querying five specialist models for 300 tokens each should not sign up for five SaaS dashboards, hold five API keys, and float $100 in unused credits.

With PayPulse over Stellar MPP channels, an AI agent executes the entire economic loop in a single command:

- **Discover** the provider's price per token and supported stablecoins (\`USDC\`, \`EURC\`, \`USDT0\`).
- **Open** a bounded-risk escrow channel (for example, $0.05 max exposure).
- **Stream** tokens in real time while rolling Ed25519 micro-vouchers increment monotonically every 5 tokens.
- **Verify** every single voucher locally against the buyer's public key before releasing the next batch.
- **Settle** once at the end—turning dozens or hundreds of streaming micro-payments into exactly **1 on-chain transaction** with near-zero Stellar network fees.

Every unused micro-cent flows right back into the agent's wallet the instant the stream stops, ready for its very next inference call.`,
  },
];

const DEFAULT_FALLBACK_INTRO =
  `Streaming a pay-per-token response over your active Stellar MPP payment channel. `;

const DEFAULT_FALLBACK_BODY = `Your prompt is being processed token by token while the metering proxy signs rolling Ed25519 micro-vouchers every 5 tokens against your escrowed stablecoin float.

Key properties active on this stream right now:
- **True Streaming Metering**: Each emitted token advances \`tokenCount\`, \`elapsedSeconds\`, and \`cumulativeCost\` at roughly $0.00002 per token in real time.
- **Rolling Cryptographic Authorization**: Every 5th token generates a fresh 75-byte canonical payload signed with the buyer's Ed25519 key and verified before it enters the audit feed.
- **Instant Cost Containment**: Hit **Kill Stream** at any moment to freeze metering on the spot—you never pay for a single token past your cutoff.
- **Atomic 1-Tx Settlement**: Clicking **Settle Channel (1 Tx)** submits only the final highest-nonce voucher to the Soroban \`PaymentChannel\` contract, paying the provider for delivered tokens and returning every remaining stroop to your wallet.

This replaces dozens of individual on-chain micro-transactions with a single auditable Stellar settlement, making sub-cent AI inference viable for both humans and autonomous agents.`;

function pickDemoResponse(prompt: string): string {
  const cleaned = prompt.trim();
  for (const candidate of CANNED_RESPONSES) {
    if (candidate.match.test(cleaned)) {
      return candidate.text;
    }
  }
  const snippet =
    cleaned.length > 0
      ? `Regarding "${cleaned.slice(0, 120)}${cleaned.length > 120 ? '…' : ''}" — `
      : '';
  return `${snippet}${DEFAULT_FALLBACK_INTRO}\n\n${DEFAULT_FALLBACK_BODY}`;
}

/**
 * Splits text into realistic LLM-like token chunks (words + trailing punctuation/whitespace).
 */
export function tokenizeText(text: string): string[] {
  const matches = text.match(/(\s+|[A-Za-z0-9]+|[^\sA-Za-z0-9]+)/g);
  if (!matches) return [text];

  // Merge leading whitespace with the following token so SSE output looks natural like GPT/Gemini streams.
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

/**
 * Generates realistic per-token cadence strictly inside 60–120ms for demo streams.
 */
function nextTokenDelayMs(token: string): number {
  const base = 60 + Math.floor(Math.random() * 61); // 60–120ms
  if (/[.!?]\s*$/.test(token)) {
    return 115;
  }
  if (token.includes('\n')) {
    return 100;
  }
  return base;
}

async function* streamFromOpenAI(
  prompt: string,
  signal: AbortSignal,
): AsyncGenerator<TokenChunk, void, unknown> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return;

  const baseUrl = (process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = process.env.OPENAI_MODEL ?? 'gpt-4o-mini';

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
      max_tokens: 400,
      messages: [
        {
          role: 'system',
          content:
            'You are an AI model running behind the PayPulse pay-per-token Stellar MPP metering proxy. Give concise, crisp, technically accurate answers.',
        },
        { role: 'user', content: prompt },
      ],
    }),
  });

  if (!res.ok || !res.body) {
    throw new Error(`Real LLM endpoint returned HTTP ${res.status}`);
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
        };
        const delta = parsed.choices?.[0]?.delta?.content;
        if (delta) {
          yield { text: delta, delayMs: 0 };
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
): AsyncGenerator<TokenChunk, void, unknown> {
  const useRealLlm = Boolean(process.env.OPENAI_API_KEY);

  if (useRealLlm) {
    try {
      yield* streamFromOpenAI(prompt, signal);
      return;
    } catch (err) {
      if (signal.aborted) return;
      // Gracefully fall back to demo mode if the upstream LLM key is invalid or unreachable.
      console.warn('[PayPulse LLM] Real LLM hook failed, falling back to demo stream:', err);
    }
  }

  const responseText = pickDemoResponse(prompt);
  const tokens = tokenizeText(responseText);

  for (const token of tokens) {
    if (signal.aborted) {
      return;
    }
    yield { text: token, delayMs: nextTokenDelayMs(token) };
  }
}
