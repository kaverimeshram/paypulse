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

Drop-ins for agents (same non-custodial client, `cli/agentClient.ts`):

```bash
npx --prefix backend tsx cli/paypulse-mcp.ts     # MCP stdio server: tools paypulse_ask, paypulse_budget
npx --prefix backend tsx cli/paypulse-proxy.ts   # OpenAI-compatible endpoint on http://127.0.0.1:8788/v1
```

Seller side: `npm run sell -- --model <id>` puts any OpenAI-compatible server (default Ollama at `http://localhost:11434/v1`) behind a live PayPulse gateway with its own price and a seller key in `~/.paypulse/seller.json`. Hosted upstreams take `--api-key-env NAME`.

The MCP server and proxy read `PAYPULSE_API_URL`, `PAYPULSE_ASSET`, `PAYPULSE_PROTOCOL`, `PAYPULSE_MAX_SPEND_PER_CALL` and `PAYPULSE_SESSION_BUDGET`. The caps are enforced in these processes, never taken from the model.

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
- `frontend/src/lib/paypulseClient.ts` – buyer-side guard shared by the web console and the agent tools.
- `cli/paypulse-sell.ts` – one-command seller gateway (spawns the backend with the seller's key, upstream and price).
- `cli/agentClient.ts` – open → stream → sign → settle loop used by `paypulse-cli.ts`, `paypulse-mcp.ts` and `paypulse-proxy.ts`.
- `frontend/src/wallet.ts` – session key or Freighter for the open transaction; commitments always use a local per-channel key.
- `backend/src/mpp.ts` – MPP channel mode: factory open, MPP commitment, close.
- `scripts/` – Testnet deploy (PayPulse contract and MPP factory) and funding.

## Rules that must hold

- The commitment payload is 115 bytes and must stay byte-identical across `lib.rs`, `backend/src/crypto.ts` and `frontend/src/lib/paypulseClient.ts`. A test checks backend vs client; `build_voucher_message` on the deployed contract is the reference.
- Clients never sign server-supplied bytes; they rebuild them and cap at chunks received.
- Only the provider redeems commitments on-chain.
- The server never runs a keyless hosted upstream: keyless only for `localhost`/`127.*` or `OPENAI_ALLOW_NO_KEY=true` (tested).
- Spend caps for agents live in the MCP server / proxy, never in tool arguments the model controls.
- Never commit `backend/.env` or any secret key.
