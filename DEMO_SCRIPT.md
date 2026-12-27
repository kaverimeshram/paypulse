# PayPulse — 90-Second Demo Script

**Event:** Stellar Hacks: Full Orbit  
**App URL:** `http://localhost:8787` (`npm start`) or your Railway deployment URL  
**Deployed Contract (Stellar Testnet):** `CAJXJOQY4LVSLHH3FKC4AIO5F7IXWWRAY4MXADAMLZCHAMWILNYDQPI5`  
**Explorer:** https://stellar.expert/explorer/testnet/contract/CAJXJOQY4LVSLHH3FKC4AIO5F7IXWWRAY4MXADAMLZCHAMWILNYDQPI5

---

## Pre-Recording Setup (15 seconds)

1. Run `npm start` from the repo root (with `backend/.env` configured for `STELLAR_MODE=live`).
2. Open `http://localhost:8787` at 1280×720 or 1440×900, click **Open console**.
3. Keep Stellar Expert Testnet open on `CAJXJOQY4LVSLHH3FKC4AIO5F7IXWWRAY4MXADAMLZCHAMWILNYDQPI5`.
4. Select **`XLM`** (auto-funded via Friendbot in 1 click) or **`USDC`** (with a funded Testnet `S...` buyer key loaded locally in the browser).

---

## Scene-by-Scene Script (0:00 – 1:30)

### 0:00 – 0:15 | The Hook & Non-Custodial Setup
- **On screen:** Top bar showing **`Live testnet`**, contract pill **`CAJXJO…QPI5`**, **`XLM` / `USDC`** switcher, and **`Client buyer`** bar.
- **Say:**
  > *"PayPulse gives AI inference providers a verifiable, non-custodial usage bill on Stellar Soroban. Your browser holds the buyer and Ed25519 voucher keys—the proxy never touches buyer secrets."*

### 0:15 – 0:45 | Client-Signed Escrow & Backpressure Stream
- **Click:** **`Start Stream`** (automatically funds the browser's ephemeral `XLM` key via Friendbot if needed, signs `open_channel_with_key` XDR locally, and opens on Stellar Testnet).
- **Point cursor at:**
  1. Live chunks streaming on the left.
  2. **`Signed vouchers`** feed on the right showing `Client Ed25519` badges incrementing `#1`, `#2`, `#3`—each signed by the browser in response to server `voucher_required` backpressure gates.
- **Say:**
  > *"Every 5 chunks, the proxy pauses until our browser signs a 75-byte PAYPULSE_V1 commitment locally. If client signatures stop, streaming halts immediately."*

### 0:45 – 1:00 | Stop Stream (Instant Circuit Breaker)
- **Click:** **`Stop stream`** mid-response.
- **Show:** Output freezes immediately (`Circuit Breaker Frozen`), and expand the latest voucher chevron to click **`Re-verify via backend`**.

### 1:00 – 1:30 | Atomic 1-Tx Settlement & Reconciled Receipt
- **Click:** **`Settle on Stellar Testnet`**.
- **Show:** The **Settled & reconciled** card showing **`1 On-Chain Settlement vs. N Off-Chain Micro-Vouchers`**, **Delivered vs. signed**, **Provider received**, **Returned to buyer**, **Usage source**, and clickable **`Open Tx`** + **`Settle Tx`** Stellar Expert links.
- **Say:**
  > *"One Soroban close verifies the highest client signature on-chain, pays exact earned stroops to the provider, and refunds every unspent stroop back to the buyer—and autonomous agents can run the entire non-custodial loop from our CLI."*
