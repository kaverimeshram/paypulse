# PayPulse

**Pay-per-token streaming micropayments for AI inference over MPP payment channels on Stellar Soroban.**

Built for **Stellar Hacks: Full Orbit** (*Wild — Moonshot* track).

## Live Deployment

| Item | Details |
| --- | --- |
| **Network** | Stellar Testnet (Soroban) |
| **Contract ID** | `CAJXJOQY4LVSLHH3FKC4AIO5F7IXWWRAY4MXADAMLZCHAMWILNYDQPI5` |
| **Stellar Expert** | [View Contract on Stellar Expert Testnet](https://stellar.expert/explorer/testnet/contract/CAJXJOQY4LVSLHH3FKC4AIO5F7IXWWRAY4MXADAMLZCHAMWILNYDQPI5) |
| **Supported Assets** | `USDC`, `EURC`, `USDT0` (Soroban Asset Contracts) |
| **Quickstart** | `npm start` → open `http://localhost:8787` (single unified server) |
| **Demo Script** | [DEMO_SCRIPT.md](./DEMO_SCRIPT.md) (90-second submission walkthrough) |
| **Settlement Ratio** | **1 On-Chain Settlement vs. N Off-Chain Micro-Vouchers** |

---

## Architecture Overview

Instead of forcing prepaid credit packs or paying an on-chain fee per token, **PayPulse** locks a bounded stablecoin float (`USDC`, `EURC`, or `USDT0`) inside a unidirectional Soroban `PaymentChannel`, streams AI tokens over SSE every 60–120 ms, signs rolling Ed25519 micro-vouchers off-chain every 5 tokens, supports an instant **Kill Stream** circuit breaker, and settles everything in a single atomic transaction: **"1 On-Chain Settlement vs. N Off-Chain Micro-Vouchers"**.

```mermaid
sequenceDiagram
    participant Buyer as Buyer / AI Agent (UI or CLI)
    participant Proxy as PayPulse Metering Proxy (Node/TS)
    participant Contract as Soroban PaymentChannel Contract

    Buyer->>Contract: open_channel_with_key(buyer, provider, token, deposit, expiry, buyer_pubkey)
    Note over Contract: Escrows USDC / EURC / USDT0<br/>Binds buyer 32-byte Ed25519 key

    Buyer->>Proxy: GET /api/stream?channelId=...&prompt=...&asset=USDC
    loop Every 60-120ms (SSE)
        Proxy-->>Buyer: token event (tokenCount, elapsedSeconds, cumulativeCost)
        alt Every 5 tokens
            Proxy-->>Buyer: Signed 75-byte Ed25519 micro-voucher (#nonce)
        end
    end

    opt Instant Circuit Breaker
        Buyer->>Proxy: POST /api/channel/stop
        Proxy-->>Buyer: Aborts stream & freezes latest signed voucher
    end

    Buyer->>Proxy: POST /api/channel/settle
    Proxy->>Contract: close_cooperative(channel_id, final_amount, nonce, buyer_sig)
    Note over Contract: 1. Verifies Ed25519 sig + monotonic nonce<br/>2. CEI state update before transfers<br/>3. Pays provider & refunds unused float in 1 tx
    Contract-->>Buyer: Receipt (1 On-Chain Settlement vs. N Off-Chain Micro-Vouchers)
```

### Core Protocol Guarantees

- **75-Byte Canonical `PAYPULSE_V1` Ed25519 Voucher Payload** — Shared byte-for-byte between `contracts/paypulse-channel/src/lib.rs` and `backend/src/crypto.ts`:
  ```text
  "PAYPULSE_V1"  (11 bytes ASCII domain prefix)
  || network_id   (32 bytes SHA-256 of Stellar network passphrase — prevents cross-network replay)
  || channel_id   (8 bytes u64 big-endian)
  || final_amount (16 bytes i128 big-endian, 7-decimal Stellar stroops)
  || nonce        (8 bytes u64 big-endian)
  ```
- **Monotonic Nonce Replay Protection** — `close_cooperative` enforces `nonce > channel.nonce`, `final_amount <= channel.deposit`, and `status == ChannelStatus::Open`, blocking stale vouchers, over-spends, and duplicate closes.
- **CEI (Checks–Effects–Interactions) Transfer Ordering** — Channel status, settled amount, refunded amount, and nonce are written to persistent storage **before** calling `token_client.transfer` to pay the provider and refund unused stroops to the buyer.
- **Permissionless Buyer Recovery** — If a provider disappears before cooperative settlement, `close_timeout(channel_id)` refunds 100% of the escrowed float strictly back to `channel.buyer` once `ledger.sequence >= expiry_ledger`.
- **1 On-Chain Settlement vs. N Off-Chain Micro-Vouchers** — Every 5 delivered tokens emits a signed voucher off-chain, but only the highest-nonce voucher ever touches Soroban during settlement.

---

## Monorepo Layout

```text
paypulse/
├── contracts/paypulse-channel/   # Rust/Soroban PaymentChannel contract + unit tests
├── scripts/deploy-testnet.sh     # One-command build, keypair funding & Testnet deployment
├── backend/                      # Express + TypeScript SSE metering proxy (@stellar/stellar-sdk)
├── frontend/                     # React + Vite + TypeScript + Tailwind dark-mode dashboard
├── cli/paypulse-cli.ts           # One-command agent CLI (open → stream → settle)
├── .env.example
└── Cargo.toml
```

---

## Deploy to Stellar Testnet (Live Mode)

### 1. Deploy the Soroban Contract

Ensure the [Stellar CLI](https://developers.stellar.org/docs/tools/cli/install-cli) is installed, then run:

```bash
./scripts/deploy-testnet.sh
```

The script automatically:
1. Checks that `stellar` CLI is installed and builds `target/wasm32-unknown-unknown/release/paypulse_channel.wasm` if missing.
2. Uses or generates & funds `paypulse-deployer` (provider) and `paypulse-buyer` on Stellar Testnet via `stellar keys generate --network testnet --fund`.
3. Deploys `paypulse_channel.wasm` to Stellar Testnet and prints the exact environment lines to paste into `backend/.env`:

```env
CONTRACT_ID=C...
PROVIDER_PUBLIC_KEY=G...
PROVIDER_SECRET_KEY=S...
STELLAR_MODE=live
BUYER_SECRET_KEY=S...
```

> Make sure the `BUYER_SECRET_KEY` account holds Testnet `USDC`/`EURC`/`USDT0` SAC balance matching your channel float before opening a live channel.
> If `STELLAR_MODE=live` or any required key/contract variable is missing, the backend **automatically falls back to `testnet-sandbox`** so local demos always work out of the box.

---

## Run Locally

### 1. Install Dependencies

```bash
cd backend && npm install
cd ../frontend && npm install
cd ..
```

### 2. Start Everything in One Command (`http://localhost:8787`)

```bash
npm start
```

This builds the React frontend (`frontend/dist`), compiles the backend (`backend/dist`), and starts a **single Express server** that serves both the PayPulse UI and all `/api/*` endpoints together at **`http://localhost:8787`**.

*(If `backend/.env` has live keys + `CONTRACT_ID` + `STELLAR_MODE=live`, `POST /api/channel/open` and `POST /api/channel/settle` submit real Soroban Testnet RPC transactions and return confirmed transaction hashes. Otherwise it runs in `testnet-sandbox` mode with real Ed25519 signatures.)*

### Optional: Hot-Reload Dev Mode

If you want Vite HMR (`http://localhost:5173`) and `tsx watch` (`http://localhost:8787`) running together concurrently:

```bash
npm run dev
```

### Optional: One-Command Agent CLI

```bash
npx --prefix backend tsx cli/paypulse-cli.ts --asset USDC --deposit 0.05 --prompt "Explain Soroban MPP channels"
```

---

## Run Tests & Builds

```bash
# Soroban smart contract unit tests
cargo test --manifest-path contracts/paypulse-channel/Cargo.toml

# Build Soroban contract WASM
cargo build --manifest-path contracts/paypulse-channel/Cargo.toml --target wasm32-unknown-unknown --release

# Backend build & unit tests (Ed25519 payload/verify, 5-token vouchers, circuit breaker, live/sandbox fallback)
cd backend && npm run build && npm test

# Frontend type-check & production build
cd frontend && npm run build
```

---

## API Summary

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Status, active mode (`testnet-live` vs. `testnet-sandbox`), contract ID, diagnostics |
| `GET` | `/api/assets` | Pricing & Testnet SAC addresses for `USDC`, `EURC`, and `USDT0` |
| `POST` | `/api/channel/open` | Opens a channel (`open_channel_with_key` on-chain in live mode, in-memory in sandbox) |
| `GET` | `/api/stream` | SSE endpoint (`?channelId=...&prompt=...&asset=USDC`) emitting tokens & Ed25519 vouchers |
| `POST` | `/api/channel/stop` | Instant circuit breaker — aborts stream and freezes the latest signed voucher |
| `POST` | `/api/channel/settle` | Calls `close_cooperative` (live) or deterministic hash (sandbox) & returns receipt |
| `POST` | `/api/voucher/verify` | Verifies any 75-byte voucher `{ publicKeyHex, messageHex, signatureHex }` |
