# PayPulse

**Pay-per-token AI on Stellar: the streaming layer for MPP-style payment sessions.**
An agent locks a capped deposit, the stream pauses the moment it stops signing, and one transaction pays for exactly the chunks delivered and refunds the rest.

Built for **Stellar Hacks: Full Orbit**. Runs on Stellar Testnet with a real LLM.

> SDF's own Full Orbit idea list asks for this: *"Pay per token. Streaming micropayments for AI inference over MPP payment channels, metered by the second or by the token."* MPP sessions are live on Stellar, but today they are priced per HTTP request, and Stellar has no MPP session profile yet ([stellar-mpp-sdk#56](https://github.com/stellar/stellar-mpp-sdk/issues/56)). Tempo already has pay-per-token inference. PayPulse brings it to Stellar.

## Who it's for

- **Inference providers** selling open models to agents, who want to be paid per token without accounts, API keys or invoicing.
- **Agent builders** whose agents call LLMs and must never overspend: today that means prepaid credits that expire, hard limits that fail, and bills you can't check.

## What happens in one stream

1. **Open.** The buyer's client (browser or CLI) asks the server for an unsigned `open_channel_with_key` transaction, **decodes it and checks it locally** (contract, function, every argument, fee cap, every authorization it grants), signs it with its own key, and the deposit is escrowed in the PayPulse contract. The server never sees a buyer secret.
2. **Stream.** The response streams over SSE (`POST /api/stream`, or the OpenAI-compatible `POST /v1/chat/completions`). Every 5 chunks the server emits `voucher_required` and **pauses**. The client counts the chunks it actually received, **rebuilds the commitment bytes itself**, refuses anything above *chunks received × price quoted at open*, and signs a cumulative Ed25519 commitment. No signature, no more tokens.
3. **Stop anytime.** The buyer (or an agent's circuit breaker, e.g. `--max-tokens`) stops mid-sentence. Spend freezes at the last commitment.
4. **Settle.** The provider redeems the latest commitment in **one** `close_cooperative` transaction: it pays the provider what is owed and refunds the rest to the buyer.
5. **Reconcile.** If the model reports `usage.completion_tokens`, the bill is `min(chunks delivered, completion tokens)`. Reconciliation can only lower a bill. In a live run the model reported 115 tokens (mostly hidden reasoning) and the buyer paid for the 18 chunks it received.

## Live Stellar Testnet proof

| | |
| --- | --- |
| **Contract** | [`CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX`](https://stellar.expert/explorer/testnet/contract/CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX) ([deploy tx](https://stellar.expert/explorer/testnet/tx/42acb82695731286412e4f8346f8fea26c96c661ecb8039538faf98ce57e76ae)), admin + XLM/USDC allowlist set in the constructor |
| **LLM** | Groq `openai/gpt-oss-20b`, real streamed output |
| **Assets** | XLM (native SAC, Friendbot-funded) and USDC (Testnet Circle SAC) |

| Run | Chunks | Client commitments | Paid / refunded | Transactions |
| --- | --- | --- | --- | --- |
| XLM, circuit breaker at 40 chunks | 40 | 8 | 0.0040 / 0.4960 XLM | [open](https://stellar.expert/explorer/testnet/tx/0ad235d201a11d9dcf41e1c20f5d0402bb1345ac513ad6eef73f265ec41fafe0) · [settle](https://stellar.expert/explorer/testnet/tx/c51585909de13695a9f5c2aa357e446ee67ff0044b6d3328737c15cf86307660) |
| XLM, full answer; model reported 115 tokens | 18 | 4 | 0.0018 / 0.4982 XLM | [open](https://stellar.expert/explorer/testnet/tx/caa592cf81966ae0c744a8732d746f828141ae3d426ec17ab50c77df32ffa10c) · [settle](https://stellar.expert/explorer/testnet/tx/4af6882683488eeb4b8139c1a9ac8d4c6c3b1bea399048ce6694c9734b62c6ca) |
| USDC, circuit breaker at 25 chunks | 25 | 5 | $0.0005 / $0.0495 | [open](https://stellar.expert/explorer/testnet/tx/0bdb4fc13ac7799d4c7275cd462204a4be9bc58fcbcfe34202f45469425de0bf) · [settle](https://stellar.expert/explorer/testnet/tx/e8aa7137676879e73b3d153a8c2f7e8733ac4c1a5237f0ce95068f7d5dee0a51) |
| XLM, full answer | 35 | 7 | 0.0035 / 0.2965 XLM | [open](https://stellar.expert/explorer/testnet/tx/ff722c5f2068c92cf419e8bd831b51e0a5be87b219eceb0c450ca67daa82af17) · [settle](https://stellar.expert/explorer/testnet/tx/244e2189aafd8c5e202d1f6a6ecc239cbcfabf2ee99d08a48137a4ed44fd93c7) |
| XLM, full answer | 40 | 8 | 0.0040 / 0.2960 XLM | [open](https://stellar.expert/explorer/testnet/tx/9e06ab27e2a22bdff785ca0fcea21a99197301c034f13ab5515ef0fb7407356e) · [settle](https://stellar.expert/explorer/testnet/tx/5b87820463c7fb94fa926230546c6c23b49129f78392745a1c2cf518cc7be4f8) |
| XLM, full answer | 26 | 6 | 0.0026 / 0.2974 XLM | [open](https://stellar.expert/explorer/testnet/tx/1d831e6d51b2fb895616fabacaf500adb6b6212d2897ad4d34fe8d0844392bd4) · [settle](https://stellar.expert/explorer/testnet/tx/5d26b5da845291ea3160082793d9843d9dd4f20de64d46cf4026febc66cf83d8) |

Every run: many off-chain commitments, **one** on-chain settlement. Read any channel yourself:
`stellar contract invoke --id CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX --network testnet --source <any> --send=no -- get_channel --channel_id 1`

## How to run

Requires Node 20+ (and Rust + `stellar` CLI only if you rebuild the contract).

```bash
npm --prefix backend install && npm --prefix frontend install
cp .env.example backend/.env       # works as-is in sandbox mode, no keys needed
npm start                          # http://localhost:8787 → Open console → Start Stream
```

**Live Testnet mode:** `node scripts/fund-testnet.mjs` creates and funds a provider key; paste `PROVIDER_PUBLIC_KEY` / `PROVIDER_SECRET_KEY` into `backend/.env` (`STELLAR_MODE=live`, `CONTRACT_ID` already set). **Real LLM:** set `OPENAI_API_KEY` (a free Groq key works; `OPENAI_MODEL=openai/gpt-oss-20b`). Without a key the stream comes from a built-in simulator and is labelled `Simulator` everywhere.

**Agent CLI (fully non-custodial path):**

```bash
# Ephemeral Friendbot-funded buyer, contract pinned, circuit breaker at 40 chunks
PAYPULSE_CONTRACT_ID=CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX \
  npx --prefix backend tsx cli/paypulse-cli.ts --asset XLM --deposit 0.5 --max-tokens 40
```

**Tests:** `npm run test:contract` (11 Soroban tests) · `npm run test:backend` (14 tests) · `npm run build`

## Security model

The buyer trusts the contract, not the server. The provider trusts the contract, not the buyer.

| Threat | Defense | Proven by |
| --- | --- | --- |
| Buyer signs "0 owed" and closes before the provider redeems | `settle` / `close_cooperative` require **provider auth** | `buyer_cannot_close_with_self_signed_zero_commitment`, `settle_also_requires_provider_auth` |
| Buyer swaps signing key to void commitments | Key fixed at open, no rotation function | contract API |
| Someone front-runs initialization and seizes admin | Admin + allowlist set in `__constructor` at deploy | `allowlist_is_fixed_at_deploy_and_admin_only` |
| Commitment replayed on another deployment | 115-byte `PAYPULSE_V2` payload binds network **and contract address** | `commitment_is_bound_to_contract_address`, on-chain byte parity check |
| Old or lower commitment re-used | Cumulative amounts, strictly increasing nonce, pays only the delta | `partial_settle_then_close_pays_only_the_difference` |
| Provider vanishes | `close_timeout` after expiry refunds the unredeemed balance, permissionless | `timeout_refunds_only_the_unredeemed_balance_after_expiry` |
| Server asks the client to sign more than it delivered | Client `SpendGuard` caps at chunks received × quoted price, rebuilds bytes locally | `client SpendGuard refuses…` (backend tests) |
| Server hands the client a malicious open transaction | Client decodes and checks contract, args, fee cap, all Soroban auth entries | `client rejects an open transaction…` |
| Stranger stops or drains someone else's stream | Per-channel bearer token issued only to the opener | `issues a channel access token only to the opener` |

Commitment payload (shared byte-for-byte by `contracts/paypulse-channel/src/lib.rs`, `backend/src/crypto.ts` and `frontend/src/lib/paypulseClient.ts`; checked against the deployed contract's `build_voucher_message`):

```text
"PAYPULSE_V2" (11) || network_id (32) || contract address ScVal XDR (40) || channel_id u64 BE (8) || cumulative_amount i128 BE (16) || nonce u64 BE (8)
```

## How it relates to MPP sessions

PayPulse follows the same design as Stellar's reference [`one-way-channel`](https://github.com/stellar-experimental/one-way-channel) used by MPP channel mode: cumulative Ed25519 commitments, recipient-only redemption, partial `settle`, `top_up`, and a buyer refund path. What it adds for LLM streaming:

| | MPP channel mode today | PayPulse |
| --- | --- | --- |
| Payment unit | One HTTP request | Chunks inside one SSE stream |
| Cutoff | Between requests | Mid-response, within 5 chunks of the last signature |
| Billing check | Server's count | Client caps at its own count; reconciled against model usage, only downwards |
| Contract | One deployed contract per channel | One shared contract for all channels (one code hash to audit, no per-channel deploy) |

## What is not done (honest list)

- **Not wire-compatible with `@stellar/mpp` yet.** PayPulse uses its own 402 challenge and commitment format. Speaking the MPP session wire format is the next step.
- **Billing unit is a streamed chunk**, not a tokenizer-exact token; reconciliation with the model's reported usage only ever lowers the bill.
- **Browser trust:** in the web console the page's code is served by the same server, so the browser guard protects against a compromised API, not a compromised page. The CLI with `--contract` pinned is the fully server-independent path.
- **Browser keys are ephemeral Testnet keys** in session storage. No Freighter/Varial or passkey wallet integration yet.
- **Provider must settle before expiry**; there is no watchtower. Sandbox server-signed test channels can't be settled after a server restart.
- Testnet only. Not audited.

## Full Orbit judging map

| Criterion | Where to look |
| --- | --- |
| **Working product (30)** | Live contract + 6 linked open/settle pairs above (XLM and USDC, real LLM); `npm start` sandbox works with zero keys. |
| **Innovation (25)** | Mid-stream payment gating inside one SSE response; client-side spend guard; reconciliation that can only lower a bill; shared-contract channel design. |
| **Market fit (25)** | OpenAI-compatible `/v1/chat/completions` with `Authorization: Bearer <channel token>`, agent CLI with circuit breaker, XLM and USDC. |
| **Code quality (20)** | 11 contract tests (one per attack, mutation-checked), 14 backend tests, shared byte-exact commitment builder verified on-chain. |

## Hackathon transparency

- **Pre-window baseline (`Dec 7, 2026`, commit `a15035d`):** initial monorepo scaffold created by `@kaverimeshram` with a first `PaymentChannel` contract, voucher helpers and a prototype sandbox UI/CLI.
- **Built during Full Orbit (`Dec 14–29, 2026`):**
  - Rewrote the contract: provider-only redemption, partial `settle`, `top_up`, constructor-set admin/allowlist, contract-bound `PAYPULSE_V2` commitments, no key rotation, 11 attack tests. Redeployed as `CB5EYH…P6CX`.
  - Non-custodial client signing with a client-side open-transaction check and `SpendGuard` (browser + CLI).
  - SSE backpressure gating, OpenAI-compatible 402 gateway, upstream usage reconciliation (buyer-safe).
  - Per-channel access tokens, POST streaming with prompt limits, draft expiry, durable JSON persistence, Railway config.
  - Live XLM and USDC runs with a real LLM (table above).

## API

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | – | Mode, contract, provider, LLM |
| `GET` | `/api/assets` | – | XLM/USDC SACs and quoted price per chunk |
| `POST` | `/api/channel/prepare-open` | – | Unsigned, simulated `open_channel_with_key` XDR |
| `POST` | `/api/channel/submit-open` | – | Relay client-signed XDR; returns channel + `accessToken` |
| `POST` | `/api/channel/open` | – | Sandbox channel |
| `POST` | `/api/stream` | Bearer | SSE stream with `voucher_required` gating |
| `POST` | `/api/channel/voucher` | signature | Submit a client-signed commitment |
| `GET` | `/api/channel/:id/challenge` | – | Next commitment the client may sign (client re-checks it) |
| `POST` | `/api/channel/stop` | Bearer | Circuit breaker |
| `POST` | `/api/channel/settle` | Bearer | `close_cooperative` on Testnet (or sandbox receipt) |
| `POST` | `/api/channel/timeout` | Bearer | `close_timeout` after expiry |
| `POST` | `/v1/chat/completions` | Bearer + `X-PayPulse-Channel-Id` | OpenAI-compatible; returns `402` with payment details when unpaid |
