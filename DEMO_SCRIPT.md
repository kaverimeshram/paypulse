# PayPulse — 90-Second Hackathon Demo Script

**Track:** Stellar Hacks: Full Orbit — *Wild (Moonshot)*  
**App URL:** `http://localhost:8787` (`npm start`)  
**Deployed Contract (Stellar Testnet):** `CAJXJOQY4LVSLHH3FKC4AIO5F7IXWWRAY4MXADAMLZCHAMWILNYDQPI5`  
**Explorer:** https://stellar.expert/explorer/testnet/contract/CAJXJOQY4LVSLHH3FKC4AIO5F7IXWWRAY4MXADAMLZCHAMWILNYDQPI5

---

## Pre-Recording Setup (15 seconds)

1. Run `npm start` from `/Users/mikasa05/Documents/paypulse`.
2. Open `http://localhost:8787` at 1280×720 or 1440×900 (dark mode looks sharpest full-width).
3. Keep a second browser tab ready on Stellar Expert Testnet (contract page above).
4. Optional: keep `DEMO_SCRIPT.md` off-screen. Leave the prompt pre-filled with **Stellar MPP Protocol** and float set to **`$0.05` `USDC`**.

---

## Scene-by-Scene Script (0:00 – 1:30)

### 0:00 – 0:15 | The Hook & Live Contract Proof
- **On screen:** Top bar of PayPulse — point cursor briefly at the **`Stellar Testnet • Live`** badge, the **`CAJXJO…QPI5`** contract pill, and the **`USDC` / `EURC` / `USDT0`** asset switcher.
- **Click:** Hover the **`CAJXJO…QPI5`** pill (optional quick click to copy or glance at Stellar Expert tab).
- **Say:**
  > *"Today, paying for AI forces a bad tradeoff: lock up $20 in prepaid credits per provider, or pay an on-chain fee for every token. PayPulse turns Stellar Soroban payment channels into a real-time pay-per-token meter for USDC, EURC, and USDT0—deployed live on Stellar Testnet right here."*

### 0:15 – 0:42 | Start Stream (Rolling Ed25519 Micro-Vouchers)
- **Click:** **`Start Stream`** (green-cyan button in the left pane).
- **Wait ~4–6 seconds** while tokens stream smoothly and **4–6 signed micro-vouchers** appear in the right-hand audit feed.
- **Point cursor at:**
  1. Live token-by-token output and `tok/s` counter on the left.
  2. Animated **`Cumulative Spend`** odometer (`~$0.00002 / token`) and shrinking **`Remaining Channel Float`** bar on the right.
  3. Rolling **`Ed25519 Micro-Voucher Audit Feed`** emitting `#1`, `#2`, `#3`… every 5 tokens.
- **Say:**
  > *"Opening the channel locks a bounded 5-cent float in our Soroban PaymentChannel contract and binds an Ed25519 voucher key. As tokens stream every 60 to 120 milliseconds, the proxy emits a cryptographically signed 75-byte PAYPULSE_V1 micro-voucher every 5 tokens—bound to Stellar Testnet's network_id with a strictly increasing nonce, so vouchers can't be replayed."*

### 0:42 – 0:58 | Kill Stream (Instant Circuit Breaker)
- **Click:** Red **`Kill Stream`** button mid-sentence!
- **Show:** Output stops instantaneously, status pill flips to **`Circuit Breaker Frozen`**, and the trailing tokens are sealed into the final voucher badge marked **`Latest`**.
- **Click (optional, 2s):** Expand the chevron on the latest voucher to flash the 75-byte payload hex and hit **`Re-verify via backend`**.
- **Say:**
  > *"Hit Kill Stream at any millisecond—it's an instant circuit breaker. Metering freezes immediately, you never pay a single stroop past the cutoff, and every voucher is cryptographically verifiable off-chain."*

### 0:58 – 1:20 | Settle Channel (1 Atomic On-Chain Tx)
- **Click:** **`Settle Channel (1 Tx)`** at the bottom of the right pane.
- **Show:** The green **Final Settlement Receipt** card slides in cleanly.
- **Point cursor at:**
  - **`1 On-Chain Settlement vs. N Off-Chain Micro-Vouchers`** pill
  - **Tokens Delivered**, **Total Paid (Provider)**, and **Unused Refunded (Buyer)** in exact stroops
  - **`Live Testnet`** / **`On-Chain Confirmed`** badge *(or **`Sandbox Simulation`** if demoing without funded Testnet stablecoins)*
  - Click the **`Tx`** hash pill once to show **`Copied`** confirmation, then click **`Open in Stellar Expert`**.
- **Say:**
  > *"Now one click settles the entire session. Our Soroban contract verifies the highest-nonce Ed25519 signature via host crypto, updates state before transfers using CEI ordering, pays the provider exactly what was earned, and refunds every unused stroop back to the buyer—replacing N off-chain micro-vouchers with one atomic Stellar transaction."*

### 1:20 – 1:30 | Close (Agent CLI + Vision)
- **Show:** Brief flash of Stellar Expert transaction page (or terminal running `npx --prefix backend tsx cli/paypulse-cli.ts`).
- **Say:**
  > *"And autonomous AI agents can run that entire loop—open, stream, stop, settle—in one CLI command. PayPulse makes sub-cent machine-to-machine AI commerce native to Stellar. Thank you!"*

---

## Backup Note for Judges Without Testnet Stablecoins
If a judge's buyer account doesn't yet hold Testnet `USDC`/`EURC`/`USDT0` SAC balance, PayPulse detects the missing trustline or insufficient balance before calling `open_channel_with_key`, displays the exact buyer address to fund, and offers a one-click **`Retry in Sandbox simulation`** button with real Ed25519 voucher signing.
