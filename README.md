# PayPulse

**Pay-per-token streaming micropayments for AI inference over MPP payment channels on Stellar Soroban.**

Built for **Stellar Hacks: Full Orbit** (*Wild — Moonshot* track).

---

## Why PayPulse?

Paying for AI inference today forces an awkward tradeoff:
- **Prepaid API credits / subscriptions** lock up $20–$100 upfront per provider — unusable for autonomous AI agents hopping between specialized models.
- **Naive on-chain micro-payments** pay a network fee on every token or chunk — economically broken for sub-cent inference (~$0.00002/token).

**PayPulse solves both.** A buyer locks a small stablecoin float (`USDC`, `EURC`, or `USDT0`) in a unidirectional Soroban `PaymentChannel`, streams LLM tokens over SSE, signs **rolling 75-byte Ed25519 micro-vouchers off-chain every 5 tokens**, can hit an instant **Kill Stream** circuit breaker at any millisecond, and settles the entire session in **1 atomic on-chain transaction** that pays the provider what was earned and refunds every unused stroop back to the buyer.

---

## Architecture Overview

```mermaid
sequenceDiagram
    participant Buyer as Buyer / AI Agent (UI or CLI)
    participant Proxy as PayPulse Metering Proxy (Node/TS)
    participant Contract as Soroban PaymentChannel Contract

    Buyer->>Contract: open_channel(buyer, provider, token, deposit, expiry_ledger)
    Note over Contract: Escrows USDC / EURC / USDT0<br/>Binds buyer 32-byte Ed25519 key

    Buyer->>Proxy: GET /api/stream?channelId=...&prompt=...&asset=USDC
    loop Every 60-120ms (SSE)
        Proxy-->>Buyer: token event (tokenCount, elapsedSeconds, cumulativeCost)
        alt Every 5 tokens
            Proxy-->>Buyer: Signed Ed25519 micro-voucher (#nonce, 75-byte canonical payload)
        end
    end

    opt Instant Circuit Breaker
        Buyer->>Proxy: POST /api/channel/stop
        Proxy-->>Buyer: Freezes latest signed voucher (zero further spend)
    end

    Buyer->>Proxy: POST /api/channel/settle
    Proxy->>Contract: close_cooperative(channel_id, final_amount, nonce, buyer_sig)
    Note over Contract: Verifies Ed25519 sig via env.crypto().ed25519_verify<br/>Pays provider + refunds unused float in 1 atomic tx
    Contract-->>Buyer: Settlement Receipt (1 Tx vs. N Micro-Vouchers)
```

### Canonical 75-Byte Micro-Voucher Payload

The Rust/Soroban contract (`contracts/paypulse-channel/src/lib.rs`) and TypeScript proxy (`backend/src/crypto.ts`) construct the **exact same byte layout**:

```text
"PAYPULSE_V1"  (11 bytes ASCII domain prefix)
|| network_id   (32 bytes SHA-256(STELLAR_NETWORK_PASSPHRASE))
|| channel_id   (8 bytes u64 big-endian)
|| final_amount (16 bytes i128 big-endian, 7-decimal Stellar stroops)
|| nonce        (8 bytes u64 big-endian, strictly monotonic)
```

Total: **75 bytes**. Cross-network replay protection is enforced natively via `env.ledger().network_id()`.

---

## Monorepo Structure

```text
paypulse/
├── contracts/paypulse-channel/
│   ├── Cargo.toml
│   └── src/
│       ├── lib.rs          # Soroban PaymentChannel contract (open, cooperative close, timeout recovery)
│       └── test.rs         # Soroban unit tests (Ed25519 verification, replay, over-spend, timeout, allowlist)
├── backend/
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts        # Express server + SSE /api/stream + REST endpoints
│       ├── assets.ts       # USDC / EURC / USDT0 SAC configs & stroop pricing (~$0.00002/token)
│       ├── crypto.ts       # Ed25519 keygen, SEP-23 G-address encoding, 75-byte sign & verify
│       ├── demoLlm.ts      # Built-in 60-120ms/token demo LLM + optional OpenAI-compatible hook
│       ├── channelStore.ts # Channel state machine, monotonic vouchers, instant circuit breaker
│       ├── stellar.ts      # Stellar Testnet RPC / live hook + deterministic sandbox settlement hash
│       └── __tests__/
│           └── metering.test.ts
├── frontend/
│   ├── package.json
│   ├── vite.config.ts      # Proxies /api -> http://localhost:8787
│   └── src/
│       ├── App.tsx
│       ├── api.ts
│       ├── components/
│       │   ├── TopBar.tsx            # Logo, Testnet badge, USDC/EURC/USDT0 switcher, wallet pill
│       │   ├── StreamWorkspace.tsx   # Prompt, float selector, Start/Kill buttons, live output
│       │   ├── MeteringPanel.tsx     # Live stablecoin meter, <progress> float bar, voucher audit feed
│       │   └── SettlementReceipt.tsx # 1 Tx vs. N Vouchers receipt + Stellar Explorer link
│       └── index.css
├── cli/
│   ├── package.json
│   └── paypulse-cli.ts     # One-command AI agent script: open -> stream -> settle
├── .env.example
├── Cargo.toml
└── package.json
```

---

## Smart Contract Interface (`contracts/paypulse-channel`)

| Method | Purpose |
| --- | --- |
| `open_channel(buyer, provider, token, amount, expiry_ledger)` | Escrows `USDC`/`EURC`/`USDT0` float in the contract and returns `channel_id`. |
| `open_channel_with_key(buyer, provider, token, amount, expiry_ledger, buyer_pubkey)` | Atomically opens a channel and binds the buyer's 32-byte Ed25519 voucher key. |
| `register_voucher_key(channel_id, buyer_pubkey)` | Binds or rotates the buyer's Ed25519 voucher key (`buyer.require_auth()`). |
| `close_cooperative(channel_id, final_amount, nonce, buyer_sig)` | Verifies Ed25519 signature + monotonic nonce, pays provider `final_amount`, and refunds `deposit - final_amount` to buyer in **one transaction**. |
| `close_timeout(channel_id)` | Permissionless buyer recovery of 100% of escrowed float once `ledger.sequence >= expiry_ledger`. |
| `init_assets(admin, usdc, eurc, usdt0)` | Optional admin allowlist restricting deposits to approved stablecoin SAC contracts. |
| `build_voucher_message(channel_id, final_amount, nonce)` | Returns the canonical 75-byte payload signed off-chain. |

---

## Backend API (`backend/`)

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Service status, Stellar Testnet mode, contract ID, active LLM mode |
| `GET` | `/api/assets` | Pricing & Testnet SAC metadata for `USDC`, `EURC`, and `USDT0` |
| `POST` | `/api/channel/open` | Opens a channel (`{ asset, depositAmount }`) and generates/binds an Ed25519 keypair |
| `GET` | `/api/stream` | SSE endpoint (`?channelId=...&prompt=...&asset=USDC`) emitting `token` and signed `voucher` events |
| `POST` | `/api/channel/stop` | Instant circuit breaker — aborts SSE stream and freezes the latest signed voucher |
| `POST` | `/api/channel/settle` | Verifies the latest Ed25519 voucher and executes single batched settlement |
| `POST` | `/api/voucher/verify` | Cryptographically verifies any voucher `{ publicKeyHex, messageHex, signatureHex }` |

---

## Quick Start (Runs Out of the Box — Zero API Keys Required)

### 1. Install Dependencies

```bash
cd backend && npm install
cd ../frontend && npm install
```

### 2. Start the Backend Metering Proxy

```bash
cd backend
npm run dev
```

Runs on `http://localhost:8787` in **Stellar Testnet Sandbox** mode with the built-in realistic demo LLM streamer (60–120ms/token).

### 3. Start the Frontend Dashboard

In a second terminal:

```bash
cd frontend
npm run dev
```

Open `http://localhost:5173`.

### 4. Run the One-Command Agent CLI

With the backend running:

```bash
npx --prefix backend tsx cli/paypulse-cli.ts --asset USDC --deposit 0.05 --prompt "Explain how PayPulse settles micropayments on Stellar"
```

Stop early with the circuit breaker or output machine-readable JSON:

```bash
npx --prefix backend tsx cli/paypulse-cli.ts --asset EURC --deposit 0.02 --max-tokens 35 --json
```

---

## Running Tests & Builds

```bash
# Backend unit & lifecycle tests (Ed25519 signing, tamper rejection, 5-token vouchers, circuit breaker, settlement)
cd backend && npm test

# Type-check & build backend + frontend
cd backend && npm run build
cd ../frontend && npm run build

# Soroban contract unit tests (requires crates.io access / soroban-sdk)
cargo test --manifest-path contracts/paypulse-channel/Cargo.toml

# Compile Soroban contract to WASM (requires soroban-sdk + wasm32-unknown-unknown target)
cargo build --manifest-path contracts/paypulse-channel/Cargo.toml --target wasm32-unknown-unknown --release
```

---

## Optional Real LLM & Live Stellar Testnet Config

Copy `.env.example` to `backend/.env`:
- Set `OPENAI_API_KEY` (and optionally `OPENAI_BASE_URL` / `OPENAI_MODEL`) to stream from any OpenAI-compatible provider while keeping PayPulse's Ed25519 metering untouched.
- Set `PAYPULSE_ENABLE_LIVE_TX=true`, `CHANNEL_CONTRACT_ID`, `BUYER_SECRET_KEY`, and `PROVIDER_SECRET_KEY` to connect against a deployed Stellar Testnet contract.
