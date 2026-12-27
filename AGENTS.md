# AGENTS.md

Instructions for coding agents and judges working in this repository.

## How to run

```bash
npm --prefix backend install && npm --prefix frontend install
cp .env.example backend/.env   # sandbox mode works with no keys
npm start                      # builds frontend + backend, serves http://localhost:8787
```

Live Testnet: run `node scripts/fund-testnet.mjs`, put the printed `PROVIDER_PUBLIC_KEY` / `PROVIDER_SECRET_KEY` in `backend/.env` with `STELLAR_MODE=live`. Real LLM: set `OPENAI_API_KEY` (Groq works, `OPENAI_MODEL=openai/gpt-oss-20b`).

Agent CLI against a running server:

```bash
PAYPULSE_CONTRACT_ID=CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX \
  npx --prefix backend tsx cli/paypulse-cli.ts --asset XLM --deposit 0.5 --max-tokens 40
```

MPP channel mode (Stellar reference one-way-channel): add `--protocol mpp`. To redeploy its factory: `scripts/deploy-mpp-factory.sh`.

## Tests

```bash
npm run test:contract   # Soroban contract, 11 tests (one per attack)
npm run test:backend    # metering, commitments, client guard, access tokens
npm run build           # type-checks backend and frontend
```

## Layout

- `contracts/paypulse-channel/` – Soroban contract (`lib.rs`) and tests (`test.rs`).
- `backend/src/` – Express metering server: `channelStore.ts` (channel state, billing), `stellar.ts` (Soroban RPC), `crypto.ts` (commitment bytes), `index.ts` (routes), `demoLlm.ts` (upstream LLM or simulator).
- `frontend/src/lib/paypulseClient.ts` – buyer-side guard shared by the web console and `cli/paypulse-cli.ts`.
- `backend/src/mpp.ts` – MPP channel mode: factory open, MPP commitment, close.
- `scripts/` – Testnet deploy (PayPulse contract and MPP factory) and funding.

## Rules that must hold

- The commitment payload is 115 bytes and must stay byte-identical across `lib.rs`, `backend/src/crypto.ts` and `frontend/src/lib/paypulseClient.ts`. A test checks backend vs client; `build_voucher_message` on the deployed contract is the reference.
- Clients never sign server-supplied bytes; they rebuild them and cap at chunks received.
- Only the provider redeems commitments on-chain.
- Never commit `backend/.env` or any secret key.
