# PayPulse

**Pay AI only for the words delivered. Set a cap, stream live, stop mid-sentence anytime, and get every unspent cent back in 1 Stellar transaction.**

Built for **Stellar Hacks: Full Orbit**.

- **The Problem:** Buying AI APIs forces users and autonomous agents to lock up $20+ in prepaid credit packs—or trust a server not to overcharge when a stream crashes, loops, or gets cut short.
- **The Solution:** PayPulse locks a tiny budget (`0.50 XLM` or `$0.05 USDC`) inside a Soroban payment channel controlled by **your own client key**, streams AI responses over SSE while signing micro-approvals every few chunks, halts delivery immediately if approvals stop, and settles everything in **1 atomic Stellar transaction** (paying what was used and refunding the rest).

## Full Orbit Judging Criteria Map

| Criterion (Weight) | Verifiable Proof in This Repo |
| --- | --- |
| **Working Product (30%)** | Real Stellar Testnet contract [`CAJXJO...QPI5`](https://stellar.expert/explorer/testnet/contract/CAJXJOQY4LVSLHH3FKC4AIO5F7IXWWRAY4MXADAMLZCHAMWILNYDQPI5) with real `XLM` & `USDC` open + settle transactions linked below; 1-click Friendbot `XLM` live flow in the UI & CLI (`npm start`). |
| **Innovation (25%)** | Mid-stream SSE backpressure gating (`voucher_required` pause/cutoff every N chunks), client-held Ed25519 signing (`BUYER_SECRET_KEY` never leaves client), and post-stream reconciliation against upstream `usage.completion_tokens`. |
| **Market Fit (25%)** | Built for AI inference APIs & agents needing sub-cent, zero-subscription metering without trusting a proxy with wallet secrets; includes a custom `HTTP 402` OpenAI-compatible `/v1/chat/completions` endpoint and Groq/Gemini/OpenRouter support. |
| **Code Quality (20%)** | 6/6 Soroban Rust unit tests (`cargo test`), 9/9 backend TypeScript tests (`npm --prefix backend test`), strict XDR draft verification before Testnet relay, durable disk persistence (`channels.json`), and transparent live vs. simulator labeling. |

## Live Stellar Testnet Proof

| Item | Details |
| --- | --- |
| **Network** | Stellar Testnet (Soroban) |
| **Contract ID** | [`CAJXJOQY4LVSLHH3FKC4AIO5F7IXWWRAY4MXADAMLZCHAMWILNYDQPI5`](https://stellar.expert/explorer/testnet/contract/CAJXJOQY4LVSLHH3FKC4AIO5F7IXWWRAY4MXADAMLZCHAMWILNYDQPI5) |
| **Verified Assets** | `XLM` (native SAC, 1-click Friendbot fundable) & `USDC` (Testnet Circle SAC) |
| **XLM Live Open Tx** | [`bb545cc1…b8518`](https://stellar.expert/explorer/testnet/tx/bb545cc1c0091770405a458f4be0a98bd437691a57d52247bbda06c5a24b8518) |
| **XLM Live Settle Tx** | [`26e0c5de…82dab`](https://stellar.expert/explorer/testnet/tx/26e0c5de8c7e68c5606285bf1957115c9dab69861a9d16066c948c2292f82dab) (`0.0012 XLM` paid / `0.4988 XLM` refunded, 3 client vouchers) |
| **USDC Live Open Tx** | [`9c2a8be6…87cec`](https://stellar.expert/explorer/testnet/tx/9c2a8be61d8cb1984678717ca185909686ed1d3ef4a63240c1dc2cc31b087cec) |
| **USDC Live Settle Tx** | [`44b28c8d…0f5d3`](https://stellar.expert/explorer/testnet/tx/44b28c8d8774f72f96a4c9b5dde35e18979435b2ad1b3e60a68e5096cd00f5d3) (`$0.00024 USDC` paid / `$0.04976 USDC` refunded, 3 client vouchers) |
| **Settlement Ratio** | **1 On-Chain Settlement vs. N Client-Signed Off-Chain Micro-Vouchers** |

---

## How It Works (Non-Custodial Flow)

PayPulse gives AI inference providers and autonomous agents a verifiable usage bill without API-key subscriptions or trusting the proxy server with buyer funds:

1. **Client-Signed Escrow (`open_channel_with_key`)** — The proxy prepares & simulates an unsigned Soroban transaction (`POST /api/channel/prepare-open`). The buyer (browser or `cli/paypulse-cli.ts`) signs the XDR locally with their own Stellar key and binds a client-held 32-byte Ed25519 voucher public key (`POST /api/channel/submit-open`). Before relaying, the proxy decodes and verifies that the signed XDR's signer, contract, method, buyer, provider, token, deposit, expiry, and `buyer_pubkey` strictly match the draft. The server never sees a buyer secret key.
2. **Backpressure-Gated Streaming (`GET /api/stream` or `POST /v1/chat/completions`)** — Unpaid calls to `/v1/chat/completions` return a **custom PayPulse `HTTP 402` challenge** (`paypulse-v1-custom-402` with `X-PayPulse-Channel-Id`, distinct from `@stellar/mpp`'s wire protocol). During active streaming, every 5 chunks the server emits `voucher_required` and pauses until the client signs the 75-byte `PAYPULSE_V1` commitment locally and posts it to `POST /api/channel/voucher`. If signatures stop, delivery halts immediately.
3. **Reconciled Settlement Receipt (`POST /api/channel/settle`)** — When an upstream OpenAI-compatible LLM reports `usage.completion_tokens`, final billable stroops reconcile against `completion_tokens` (floored by any already-signed rolling voucher commitment so monotonicity holds). One atomic `close_cooperative` Soroban transaction verifies the highest-nonce Ed25519 signature via `env.crypto().ed25519_verify`, pays earned stroops to the provider, refunds unspent balance to the buyer, and records the full receipt (`billingBasis`: `upstream-completion-tokens`, `rolling-voucher-floor`, or `streamed-chunks`).
4. **Permissionless Timeout Recovery (`POST /api/channel/timeout`)** — If a provider disappears before settling, `close_timeout(channel_id)` refunds 100% of escrowed funds back to the buyer once `ledger.sequence >= expiry_ledger`.

### How PayPulse Differs From Per-Request `x402` / `@stellar/mpp`

| Capability | Per-Request `x402` / `@stellar/mpp/channel` | PayPulse |
| --- | --- | --- |
| **Payment unit** | One HTTP request = one payment step | One long-lived SSE stream gated mid-stream every N chunks |
| **Stream cutoff** | Request-level gate | Server pauses (`voucher_required`) & aborts SSE if client stops signing |
| **Circuit breaker** | Wait for response end | Client **Stop stream** freezes trailing spend to the latest voucher |
| **Usage billing** | Fixed per-request price | Reconciles `chunksDelivered` vs. upstream `usage.completion_tokens` on close |

### Canonical 75-Byte `PAYPULSE_V1` Voucher Payload

Shared byte-for-byte between `contracts/paypulse-channel/src/lib.rs` and `backend/src/crypto.ts`:

```text
"PAYPULSE_V1"  (11 bytes ASCII domain prefix)
|| network_id   (32 bytes SHA-256 of Stellar network passphrase)
|| channel_id   (8 bytes u64 big-endian)
|| final_amount (16 bytes i128 big-endian, 7-decimal stroops)
|| nonce        (8 bytes u64 big-endian)
```

---

## Hackathon Transparency & Commit History (Full Orbit)

To comply transparently with **Stellar Hacks: Full Orbit** rules:
- **Pre-window baseline (`Dec 7, 2026`, commit `a15035d`):** Initial monorepo scaffold created by `@kaverimeshram` containing the base `PaymentChannel` Soroban contract (`contracts/paypulse-channel/src/lib.rs`), initial `PAYPULSE_V1` voucher helpers, and prototype sandbox UI/CLI.
- **Built during Full Orbit (`Dec 24–27, 2026`):**
  - Replaced server-custodial buyer signing with **non-custodial client XDR preparation/signing** (`/api/channel/prepare-open`, `/api/channel/submit-open`) and **client-held Ed25519 voucher signing** (`/api/channel/voucher`, browser WebCrypto/`@stellar/stellar-sdk`, and `cli/paypulse-cli.ts`).
  - Added **SSE backpressure gating** (`voucher_required` pause/cutoff on missing signatures).
  - Added **OpenAI-compatible `HTTP 402` custom gateway** (`/v1/chat/completions`, PayPulse `402` flow) and **upstream LLM usage reconciliation** (`stream_options: { include_usage: true }`, reconciling final billable stroops to `completion_tokens` above the rolling voucher floor) with honest `Simulator` labeling when no LLM key is set.
  - Added durable JSON persistence (`backend/data/channels.json`), `POST /api/channel/timeout`, `POST /api/testnet/friendbot`, Railway persistent deployment config (`railway.toml`), verified Testnet SAC addresses (`XLM` & `USDC`, removing invalid Testnet `EURC`/`USDT0`), and executed real on-chain Testnet `XLM` + `USDC` channel lifecycles on `CAJXJO...QPI5`.

---

## Run Locally

### 1. Install Dependencies

```bash
npm --prefix backend install
npm --prefix frontend install
```

### 2. Optional: Enable Live Stellar Testnet Mode (`XLM` + `USDC`)

Generate and auto-fund a Testnet provider keypair (plus Testnet SDEX `USDC` trustline) in one command:

```bash
node scripts/fund-testnet.mjs
```

Copy `.env.example` to `backend/.env` and paste `PROVIDER_PUBLIC_KEY` and `PROVIDER_SECRET_KEY`. (No buyer secret key is placed on the server—both the web console and CLI generate/hold buyer keys locally and can 1-click fund `XLM` via Friendbot.)

### 3. Optional: Enable a Free Real LLM (Groq / Gemini / OpenRouter)

Set `OPENAI_API_KEY`, `OPENAI_BASE_URL`, and `OPENAI_MODEL` in `backend/.env` (works with Groq, Google Gemini OpenAI-compatible API, OpenRouter `:free` models, or local Ollama). Without an API key, PayPulse runs cleanly in explicitly labeled `Simulator` mode.

### 4. Start Unified App (`http://localhost:8787`)

```bash
npm start
```

### 5. Run Non-Custodial Agent CLI

```bash
# Live Testnet XLM with 1-click Friendbot + circuit breaker stop at 12 chunks:
npx --prefix backend tsx cli/paypulse-cli.ts --asset XLM --deposit 0.5 --max-tokens 12
```

---

## Deploy to Railway (Recommended for Persistent SSE & State)

PayPulse uses long-lived SSE streams and durable local channel storage, so deploy to a persistent Node host like **Railway** (included `railway.toml`) rather than stateless serverless functions:

1. Create a new Railway project from this GitHub repo (`railway.toml` configures the build & `/api/health` check automatically).
2. Attach a **Railway Volume** mounted at `/data` and set `PAYPULSE_DATA_DIR=/data` so `channels.json` persists across deploys and restarts.
3. Set `STELLAR_MODE=live`, `CONTRACT_ID=CAJXJOQY4LVSLHH3FKC4AIO5F7IXWWRAY4MXADAMLZCHAMWILNYDQPI5`, `PROVIDER_PUBLIC_KEY`, and `PROVIDER_SECRET_KEY` (plus optional free `OPENAI_API_KEY` / `OPENAI_BASE_URL` / `OPENAI_MODEL`).
4. Open the Railway URL → **Open console** → click **Start Stream** (`XLM` auto-funds an ephemeral Testnet buyer via Friendbot, signs `open_channel_with_key` in the browser, signs rolling vouchers live, and settles on Stellar Testnet).

---

## Run Tests & Builds

```bash
# Soroban smart contract unit tests (6/6)
cargo test --manifest-path contracts/paypulse-channel/Cargo.toml

# Backend tests & build (7/7)
npm --prefix backend test && npm --prefix backend run build

# Frontend type-check & production build
npm --prefix frontend run build
```

---

## API Summary

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Service mode (`testnet-live` vs `testnet-sandbox`), contract ID, LLM mode |
| `GET` | `/api/assets` | Verified Testnet SAC metadata (`XLM`, `USDC`) |
| `POST` | `/api/testnet/friendbot` | Funds a valid `G...` Stellar Testnet account with Testnet XLM |
| `POST` | `/api/channel/prepare-open` | Simulates & returns unsigned `open_channel_with_key` XDR for client signing |
| `POST` | `/api/channel/submit-open` | Submits client-signed XDR to Soroban Testnet and registers channel |
| `POST` | `/api/channel/open` | Opens a sandbox channel (non-custodial when `buyerPublicKeyHex` is provided) |
| `GET` | `/api/stream` | SSE stream with `voucher_required` backpressure gating |
| `POST` | `/api/channel/voucher` | Verifies & records a client-signed 75-byte `PAYPULSE_V1` voucher |
| `GET` | `/api/channel/:id/challenge` | Returns canonical `messageHex` for trailing/zero-spend final signature |
| `POST` | `/api/channel/stop` | Circuit breaker — aborts stream and freezes latest verified voucher |
| `POST` | `/api/channel/settle` | Executes `close_cooperative` (live) or receipt digest (sandbox) |
| `POST` | `/api/channel/timeout` | Executes permissionless `close_timeout` refund after `expiry_ledger` |
| `POST` | `/v1/chat/completions` | OpenAI-compatible route returning custom PayPulse `HTTP 402` challenge when unpaid |
