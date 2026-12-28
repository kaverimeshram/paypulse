# PayPulse

[![CI](https://github.com/kaverimeshram/paypulse/actions/workflows/ci.yml/badge.svg)](https://github.com/kaverimeshram/paypulse/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-teal.svg)](LICENSE)
[![Stellar Testnet](https://img.shields.io/badge/Stellar-Testnet-0f766e.svg)](https://stellar.expert/explorer/testnet/contract/CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX)

**Pay-per-token AI on Stellar.** An AI agent pays for an answer while it streams, a few chunks at a time, from a capped payment channel. If it stops halfway, it pays for half.

Today an agent has to pay for AI the way a person does: an account, a card, and prepaid credits that expire. PayPulse replaces that with a Soroban payment channel. The agent locks a small deposit, signs a running total as the words arrive, and the stream pauses the moment it stops signing. One transaction pays the provider for exactly what was delivered and refunds the rest.

**[Live demo on Testnet →](https://paypulse-production-46fd308a.up.railway.app)** Open console → Start Stream. No wallet needed: a Testnet account is created and funded for you, or connect Freighter.

![The PayPulse console mid-stream: the answer on the left, the metered spend and the buyer-signed commitments on the right](docs/images/console-streaming.png)

Built for **Stellar Hacks: Full Orbit**. It implements an item on SDF's Full Orbit idea list: *"Pay per token. Streaming micropayments for AI inference over MPP payment channels, metered by the second or by the token."*

## Contents

- [How it works](#how-it-works)
- [Architecture](#architecture)
- [Quick start](#quick-start)
- [For agents: MCP server and OpenAI-compatible proxy](#for-agents-mcp-server-and-openai-compatible-proxy)
- [For sellers: one-command gateway](#for-sellers-one-command-gateway)
- [MPP channel mode](#mpp-channel-mode)
- [Security model](#security-model)
- [Live Testnet proof](#live-testnet-proof)
- [Project layout](#project-layout)
- [API](#api)
- [Limitations](#limitations)
- [Hackathon notes](#hackathon-notes)

## How it works

1. **Open.** The buyer's client asks the server for an unsigned `open_channel_with_key` transaction, decodes and checks it locally (contract, function, every argument, fee cap, every authorization it grants), and signs it with its own key. The deposit is escrowed in the contract. The server never sees a buyer secret.
2. **Stream.** The answer streams over SSE. Every 5 chunks the server sends `voucher_required` and pauses.
3. **Sign.** The client counts the chunks it actually received, rebuilds the commitment bytes itself, refuses anything above *chunks received × quoted price*, and signs a cumulative Ed25519 commitment. No signature, no more tokens.
4. **Stop anytime.** The buyer, or an agent's circuit breaker, stops mid-sentence. Spend freezes at the last commitment.
5. **Settle.** The provider redeems the latest commitment in one `close_cooperative` transaction: it pays the provider what is owed and refunds the rest to the buyer. If the model reports `usage.completion_tokens`, the bill is `min(chunks delivered, completion tokens)`, so reconciliation can only lower a bill.

Many signed commitments off-chain, two transactions on-chain, however long the answer.

## Architecture

```mermaid
flowchart LR
  subgraph Buyer["Buyer side · keys stay here"]
    direction TB
    W["Web console"]
    C["Agent CLI"]
    M["MCP server"]
    P["OpenAI-compatible proxy"]
    G["Client guard<br/>checks the open tx · SpendGuard · Ed25519 signer"]
    W --> G
    C --> G
    M --> G
    P --> G
  end

  subgraph Server["PayPulse server · Node + Express"]
    direction TB
    R["HTTP + SSE routes<br/>/api/stream · /v1/chat/completions"]
    CS["Channel store<br/>metering · 5-chunk gate · reconciliation"]
    SC["Stellar client<br/>Soroban RPC · MPP mode"]
    R --> CS --> SC
  end

  L["Model server<br/>Groq · Ollama · vLLM<br/>any OpenAI-compatible API"]

  subgraph Chain["Stellar Testnet"]
    direction TB
    PC["PayPulse channel contract"]
    OW["MPP one-way-channel<br/>opened via factory"]
  end

  G -- "signed open tx · signed commitments" --> R
  R -- "SSE chunks · voucher_required" --> G
  CS <--> L
  SC -- "open · close_cooperative" --> PC
  SC -- "open · close" --> OW
```

One stream, end to end:

```mermaid
sequenceDiagram
  autonumber
  participant A as Buyer client
  participant S as PayPulse server
  participant M as Model
  participant C as Soroban contract
  A->>S: prepare-open (asset, deposit)
  S-->>A: unsigned open transaction
  A->>A: decode, check, sign
  A->>S: submit-open (signed transaction)
  S->>C: open channel, deposit escrowed
  A->>S: POST /api/stream
  loop every 5 chunks
    S->>M: next tokens
    S-->>A: chunks, then voucher_required
    A->>A: count chunks, rebuild bytes, cap, sign
    A->>S: signed cumulative commitment
  end
  A->>S: stop (any time)
  S->>C: close_cooperative(latest commitment)
  C-->>S: provider paid, buyer refunded
```

| Component | Where | Role |
| --- | --- | --- |
| Channel contract | `contracts/paypulse-channel/src/lib.rs` | One shared Soroban contract holding every channel: escrow, provider-only redemption, partial `settle`, `top_up`, timeout refund. |
| Metering server | `backend/src/index.ts`, `channelStore.ts` | SSE streaming with the 5-chunk gate, commitment checks, usage reconciliation, per-channel access tokens. |
| Stellar client | `backend/src/stellar.ts`, `mpp.ts` | Builds and simulates open transactions, relays the client-signed ones, settles on-chain. MPP mode uses Stellar's reference one-way-channel. |
| Commitment bytes | `backend/src/crypto.ts`, `frontend/src/lib/paypulseClient.ts` | The 115-byte payload, byte-identical to the contract's `build_voucher_message`. |
| Client guard | `frontend/src/lib/paypulseClient.ts`, `cli/agentClient.ts` | Checks the open transaction, caps every commitment at chunks received, signs locally. Shared by the console, CLI, MCP server and proxy. |
| Model upstream | `backend/src/demoLlm.ts` | Any OpenAI-compatible server, or a labelled simulator when no key is set. |

## Screenshots

| Settlement receipt in the console | The same settlement on stellar.expert |
| --- | --- |
| ![Receipt: 80 chunks delivered, 75 signed, 0.0075 XLM to the provider, 0.4925 XLM refunded](docs/images/settlement-receipt.png) | ![close_cooperative(35, 75000, 15, …) returning [75000, 4925000]](docs/images/explorer-settlement.png) |

![Landing page](docs/images/landing.png)

## Quick start

Requires Node 20+ (Rust and the `stellar` CLI only to rebuild the contract).

```bash
npm --prefix backend install && npm --prefix frontend install
cp .env.example backend/.env       # works as-is in sandbox mode, no keys needed
npm start                          # http://localhost:8787 → Open console → Start Stream
```

**Live Testnet mode:** `node scripts/fund-testnet.mjs` creates and funds a provider key. Put `PROVIDER_PUBLIC_KEY` and `PROVIDER_SECRET_KEY` in `backend/.env` with `STELLAR_MODE=live` (`CONTRACT_ID` is already set).

**Real model:** set `OPENAI_API_KEY` (a free Groq key works, with `OPENAI_MODEL=openai/gpt-oss-20b`). Without a key the stream comes from a built-in simulator, labelled `Simulator` everywhere.

**Agent CLI**, the fully non-custodial path:

```bash
# Ephemeral Friendbot-funded buyer, contract pinned, circuit breaker at 40 chunks
PAYPULSE_CONTRACT_ID=CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX \
  npx --prefix backend tsx cli/paypulse-cli.ts --asset XLM --deposit 0.5 --max-tokens 40
```

**Docker:** `docker build -t paypulse . && docker run -p 8787:8787 --env-file backend/.env paypulse`. The live demo runs this Dockerfile on Railway, with a volume at `/data` (`PAYPULSE_DATA_DIR=/data`). `render.yaml` deploys the same image on Render's free tier.

**Tests:**

```bash
npm run test:contract   # 11 Soroban contract tests, one per attack
npm run test:backend    # 19 tests: metering, commitment bytes, client guard, access tokens
npm run build           # type-checks backend and frontend
```

## For agents: MCP server and OpenAI-compatible proxy

Agents shouldn't need a payments SDK. Two drop-ins wrap the same non-custodial client (`cli/agentClient.ts`): keys stay local, every open transaction is checked before signing, and every commitment is capped at chunks received.

Spend limits, and where each one is enforced:
- **Per call, on-chain.** Each call locks at most `PAYPULSE_MAX_SPEND_PER_CALL` in a channel, and the contract never pays out more than the deposit.
- **Per session, in the MCP or proxy process.** `PAYPULSE_SESSION_BUDGET` is read from the environment, not from tool arguments, so a prompt can't raise it.

**MCP server** for Claude Code, Claude Desktop, Cursor or any MCP client. Two tools: `paypulse_ask` (prompt → answer and on-chain receipt) and `paypulse_budget`.

```bash
claude mcp add paypulse \
  -e PAYPULSE_API_URL=https://paypulse-production-46fd308a.up.railway.app -e PAYPULSE_MAX_SPEND_PER_CALL=0.3 -e PAYPULSE_SESSION_BUDGET=1 \
  -- npx --prefix /path/to/paypulse/backend tsx /path/to/paypulse/cli/paypulse-mcp.ts
```

**OpenAI-compatible proxy** for the OpenAI SDK or any client that takes a `baseURL`. Each request opens a capped channel, streams and settles. The response carries a `paypulse` field with the amounts paid and refunded and the explorer links.

```bash
PAYPULSE_API_URL=https://paypulse-production-46fd308a.up.railway.app PAYPULSE_PROTOCOL=mpp PAYPULSE_MAX_SPEND_PER_CALL=0.2 \
  npx --prefix backend tsx cli/paypulse-proxy.ts   # http://127.0.0.1:8788/v1
```

```js
import OpenAI from 'openai';
const client = new OpenAI({ baseURL: 'http://127.0.0.1:8788/v1', apiKey: 'unused' });
const stream = await client.chat.completions.create({ model: 'paypulse', stream: true, messages: [{ role: 'user', content: 'Name two colors.' }] });
for await (const c of stream) process.stdout.write(c.choices[0]?.delta?.content ?? '');
```

Live Testnet runs with a real model:
- **MCP `paypulse_ask`:** "Tokyo." for 0.0002 XLM ([open](https://stellar.expert/explorer/testnet/tx/b50c601f40106552cffe661b3277a36f5bcb1dfbbe92d52eeaa2d335b7b772fb) · [settle](https://stellar.expert/explorer/testnet/tx/166e55388715ddf4cafb29e0d0ad298af013bb4762a8eb3ef541945377afe361)).
- **Proxy, streaming, MPP channel mode:** 29 chunks for 0.0029 XLM ([open](https://stellar.expert/explorer/testnet/tx/c79bd6acad096a657b2466d147990da10f916d7baf0a6802c881bf5b506ecc01) · [close](https://stellar.expert/explorer/testnet/tx/1e762a5214e1907ab569973b4be937c683584cbf074e6d74b0bae55b80a69890)).
- **Official `openai` npm SDK (v4) against the proxy:** "Red, blue." for 0.0004 XLM ([settle](https://stellar.expert/explorer/testnet/tx/e81ea0e0f4cdac417872d08386c0f808646a79d7cb12175ed9bbc42a26bf5747)).

## For sellers: one-command gateway

`cli/paypulse-sell.ts` checks the upstream with one small completion, creates a seller account on first run (Friendbot XLM and a USDC trustline; the secret stays in `~/.paypulse/seller.json`, mode 0600), and starts a PayPulse gateway in front of the model at the seller's own price. Nothing new is deployed per seller.

```bash
# A model on this laptop (Ollama). No API key; thinking off so buyers get answers, not hidden reasoning.
npm run sell -- --model qwen3.5:4b --reasoning none --price-xlm 0.0002

# A hosted provider. The key is read from an env var you name, never from the command line.
GROQ_KEY=... npm run sell -- --upstream https://api.groq.com/openai/v1 --model openai/gpt-oss-20b --api-key-env GROQ_KEY
```

The gateway runs keyless only when the upstream is on the same machine (`localhost`, `127.*`) or the seller sets `OPENAI_ALLOW_NO_KEY=true`. A test checks this.

Live runs: `qwen3.5:4b` in Ollama on a laptop, new seller account [`GDCUDT…76F2`](https://stellar.expert/explorer/testnet/account/GDCUDTWUL562BX42NMUUJSQ5TENWWFMSZCKFCHSQ332PZ4JJJE2B76F2), 0.0002 XLM per chunk:

| Buyer | Chunks | Seller got / buyer refunded | Transactions |
| --- | --- | --- | --- |
| CLI, PayPulse contract | 40 | 0.008 / 0.292 XLM | [open](https://stellar.expert/explorer/testnet/tx/a78352a4b20f3dc8cca58288f582b82529f1504e9bb5f59d5662445a8a189e35) · [settle](https://stellar.expert/explorer/testnet/tx/530ebe164cb2ce23e87e09a4928584798ef7f30099d7447da7de808750814e1b) |
| CLI, MPP channel mode | 40 | 0.008 / 0.292 XLM | [open](https://stellar.expert/explorer/testnet/tx/3962fc8c64827505bcd4405804c38720eb713b6f11071fda3eeeec05369923e6) · [close](https://stellar.expert/explorer/testnet/tx/09093fd0e28f6ad11c03767a491e42826eaa2cbfd0c4f7a1c40c127ca7e1a31b) |
| Official `openai` SDK through the buyer proxy | 1 ("Pacific") | 0.0002 XLM | [settle](https://stellar.expert/explorer/testnet/tx/5bf3162967555b478d06fd66acfd685b4abb40ed15dfa56603a9156f701788c8) |

The last row covers the whole path: an unmodified OpenAI SDK agent, the buyer proxy, a laptop model, and Stellar.

## MPP channel mode

MPP channel mode on Stellar today charges per HTTP request (`402 → sign → 200` per call). PayPulse carries the same MPP pieces inside **one** streamed response:

| MPP piece | Standard | PayPulse |
| --- | --- | --- |
| Contract | `stellar-experimental/one-way-channel` | Same, built at commit `25dea1b`, deployed through its factory [`CDU6FQ…PX4`](https://stellar.expert/explorer/testnet/contract/CDU6FQNPABNAAFKYZNZVRVNTWUOIDQXW52DN4LOMDOP3K62P3OSGXPX4) |
| Commitment | `prepare_commitment(amount)` = `{amount, channel, domain:"chancmmt", network}` XDR | Built locally and byte-identical (a test pins the bytes a live channel returned), so no RPC simulation per commitment mid-stream |
| Challenge | `stellar`/`channel` request: `amount`, `channel`, `methodDetails.cumulativeAmount` | Sent in the `voucher_required` SSE event every 5 chunks |
| Credential | `{action:"voucher", amount, signature}` | Accepted by `POST /api/channel/voucher` |
| Settlement | Recipient calls `close(amount, sig)`; remainder auto-refunds | Same |
| Code check | Open issue [stellar-mpp-sdk#73](https://github.com/stellar/stellar-mpp-sdk/issues/73): nothing pins the channel code | Client reads `factory.wasm_hash()` and refuses unless it equals the reference build, then checks that `factory.open → __constructor → transfer(deposit)` is the only authorization |

```bash
npx --prefix backend tsx cli/paypulse-cli.ts --protocol mpp --asset XLM --deposit 0.5 --max-tokens 30
```

Live run: [open via factory](https://stellar.expert/explorer/testnet/tx/105ac4a255de24b3b5e5006648f8c1849f9593d536bbc055a4c0409a7a23a81c) → 30 chunks, 6 MPP commitments → [close](https://stellar.expert/explorer/testnet/tx/f644e10567685ef1a9f3c2da3b7a0d33bc532e3ec36714bfe4f275a987a938ff). On-chain afterwards: `withdrawn = 30000`, `balance = 0` on channel [`CCEBOG…NM4P`](https://stellar.expert/explorer/testnet/contract/CCEBOG4ZSESSJMK7E2PRZM3AITDKCG7VP2BLNEWYW2ASKKAHXG5SNM4P). In the web console, switch the top bar to **MPP channel**.

| | MPP channel mode today | PayPulse |
| --- | --- | --- |
| Payment unit | One HTTP request | Chunks inside one SSE stream |
| Cutoff | Between requests | Mid-response, within 5 chunks of the last signature |
| Billing check | Server's count | Client caps at its own count; reconciled against model usage, only downwards |
| Contract | One deployed contract per channel | PayPulse mode: one shared contract for all channels |

## Security model

The buyer trusts the contract, not the server. The provider trusts the contract, not the buyer.

| Threat | Defense | Proven by |
| --- | --- | --- |
| Buyer signs "0 owed" and closes before the provider redeems | `settle` / `close_cooperative` require **provider auth** | `buyer_cannot_close_with_self_signed_zero_commitment`, `settle_also_requires_provider_auth` |
| Buyer swaps signing key to void commitments | Key fixed at open, no rotation function | contract API |
| Someone front-runs initialization and seizes admin | Admin and allowlist set in `__constructor` at deploy | `allowlist_is_fixed_at_deploy_and_admin_only` |
| Commitment replayed on another deployment | 115-byte `PAYPULSE_V2` payload binds network **and contract address** | `commitment_is_bound_to_contract_address`, on-chain byte parity check |
| Old or lower commitment re-used | Cumulative amounts, strictly increasing nonce, pays only the delta | `partial_settle_then_close_pays_only_the_difference` |
| Provider vanishes | `close_timeout` after expiry refunds the unredeemed balance, permissionless | `timeout_refunds_only_the_unredeemed_balance_after_expiry` |
| Server asks the client to sign more than it delivered | Client `SpendGuard` caps at chunks received × quoted price, rebuilds bytes locally | `client SpendGuard refuses…` (backend tests) |
| Server hands the client a malicious open transaction | Client decodes and checks contract, args, fee cap, all Soroban auth entries | `client rejects an open transaction…` |
| A prompt-injected agent tries to spend more | MCP server and proxy clamp every call to a per-call cap and a session budget set in env, outside the model | `cli/paypulse-mcp.ts`, `cli/paypulse-proxy.ts` |
| Wallet signs a different transaction than the one checked | After Freighter signs, the console compares the signed tx hash to the checked one | `frontend/src/wallet.ts` |
| Stranger stops or drains someone else's stream | Per-channel bearer token issued only to the opener | `issues a channel access token only to the opener` |

Commitment payload, shared byte-for-byte by `contracts/paypulse-channel/src/lib.rs`, `backend/src/crypto.ts` and `frontend/src/lib/paypulseClient.ts`, and checked against the deployed contract's `build_voucher_message`:

```text
"PAYPULSE_V2" (11) || network_id (32) || contract address ScVal XDR (40) || channel_id u64 BE (8) || cumulative_amount i128 BE (16) || nonce u64 BE (8)
```

## Live Testnet proof

| | |
| --- | --- |
| **Contract** | [`CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX`](https://stellar.expert/explorer/testnet/contract/CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX) ([deploy tx](https://stellar.expert/explorer/testnet/tx/42acb82695731286412e4f8346f8fea26c96c661ecb8039538faf98ce57e76ae)), admin and XLM/USDC allowlist set in the constructor |
| **Model** | Groq `openai/gpt-oss-20b`, real streamed output |
| **Assets** | XLM (native SAC, Friendbot-funded) and USDC (Testnet Circle SAC) |

| Run | Chunks | Client commitments | Paid / refunded | Transactions |
| --- | --- | --- | --- | --- |
| XLM, stopped by the buyer at 75 signed chunks | 80 | 15 | 0.0075 / 0.4925 XLM | [open](https://stellar.expert/explorer/testnet/tx/d36fcaf57e04e0105b63790ba26a3c02bd92b5ee51dcd3db98e939992e74a11f) · [settle](https://stellar.expert/explorer/testnet/tx/0daaaecca366415ff549640ef404dae92074b1311b2d3200a2d39d1cab52be9c) |
| XLM, circuit breaker at 40 chunks | 40 | 8 | 0.0040 / 0.4960 XLM | [open](https://stellar.expert/explorer/testnet/tx/0ad235d201a11d9dcf41e1c20f5d0402bb1345ac513ad6eef73f265ec41fafe0) · [settle](https://stellar.expert/explorer/testnet/tx/c51585909de13695a9f5c2aa357e446ee67ff0044b6d3328737c15cf86307660) |
| XLM, full answer; model reported 115 tokens | 18 | 4 | 0.0018 / 0.4982 XLM | [open](https://stellar.expert/explorer/testnet/tx/caa592cf81966ae0c744a8732d746f828141ae3d426ec17ab50c77df32ffa10c) · [settle](https://stellar.expert/explorer/testnet/tx/4af6882683488eeb4b8139c1a9ac8d4c6c3b1bea399048ce6694c9734b62c6ca) |
| USDC, circuit breaker at 25 chunks | 25 | 5 | $0.0005 / $0.0495 | [open](https://stellar.expert/explorer/testnet/tx/0bdb4fc13ac7799d4c7275cd462204a4be9bc58fcbcfe34202f45469425de0bf) · [settle](https://stellar.expert/explorer/testnet/tx/e8aa7137676879e73b3d153a8c2f7e8733ac4c1a5237f0ce95068f7d5dee0a51) |
| XLM, full answer | 35 | 7 | 0.0035 / 0.2965 XLM | [open](https://stellar.expert/explorer/testnet/tx/ff722c5f2068c92cf419e8bd831b51e0a5be87b219eceb0c450ca67daa82af17) · [settle](https://stellar.expert/explorer/testnet/tx/244e2189aafd8c5e202d1f6a6ecc239cbcfabf2ee99d08a48137a4ed44fd93c7) |
| **MPP channel mode**, circuit breaker at 30 | 30 | 6 | 0.0030 / 0.4970 XLM | [open](https://stellar.expert/explorer/testnet/tx/105ac4a255de24b3b5e5006648f8c1849f9593d536bbc055a4c0409a7a23a81c) · [close](https://stellar.expert/explorer/testnet/tx/f644e10567685ef1a9f3c2da3b7a0d33bc532e3ec36714bfe4f275a987a938ff) |

In the 18-chunk run the model reported 115 tokens, mostly hidden reasoning; the buyer paid for the 18 chunks it received. Read any channel yourself:

```bash
stellar contract invoke --id CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX --network testnet --source <any> --send=no -- get_channel --channel_id 1
```

## Project layout

```text
contracts/paypulse-channel/   Soroban contract (lib.rs) and its attack tests (test.rs)
backend/src/                  Express metering server
  index.ts                    routes: SSE stream, OpenAI-compatible endpoint, channel lifecycle
  channelStore.ts             channel state, 5-chunk gate, billing and reconciliation
  stellar.ts                  Soroban RPC: build, simulate, relay, settle
  mpp.ts                      MPP channel mode on the reference one-way-channel
  crypto.ts                   commitment bytes and signature checks
  demoLlm.ts                  OpenAI-compatible upstream, or a labelled simulator
frontend/src/                 React web console
  lib/paypulseClient.ts       buyer-side guard: open-tx check, SpendGuard, signer
  wallet.ts                   session key or Freighter for the open transaction
cli/
  agentClient.ts              open → stream → sign → settle, shared by the tools below
  paypulse-cli.ts             agent CLI
  paypulse-mcp.ts             MCP server (paypulse_ask, paypulse_budget)
  paypulse-proxy.ts           OpenAI-compatible endpoint
  paypulse-sell.ts            one-command seller gateway
scripts/                      Testnet deploy (contract, MPP factory) and funding
```

## API

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | – | Mode, contract, provider, model |
| `GET` | `/api/assets` | – | XLM/USDC SACs and quoted price per chunk |
| `POST` | `/api/channel/prepare-open` | – | Unsigned, simulated open XDR (`protocol: "paypulse"` or `"mpp"`) |
| `POST` | `/api/channel/submit-open` | – | Relay a client-signed XDR; returns the channel and an `accessToken` |
| `POST` | `/api/channel/open` | – | Sandbox channel |
| `POST` | `/api/stream` | Bearer | SSE stream with `voucher_required` gating |
| `POST` | `/api/channel/voucher` | signature | Submit a client-signed commitment |
| `GET` | `/api/channel/:id/challenge` | – | Next commitment the client may sign (the client re-checks it) |
| `POST` | `/api/channel/stop` | Bearer | Circuit breaker |
| `POST` | `/api/channel/settle` | Bearer | `close_cooperative` on Testnet (or a sandbox receipt) |
| `POST` | `/api/channel/timeout` | Bearer | `close_timeout` after expiry |
| `POST` | `/v1/chat/completions` | Bearer + `X-PayPulse-Channel-Id` | OpenAI-compatible; returns `402` with payment details when unpaid |

## Limitations

- **MPP mode is protocol-compatible, not package-compatible.** It uses the same contract, commitment bytes, challenge and credential fields, but not the `@stellar/mpp` npm package (0.7.1 targets `stellar-sdk` 15 and breaks on 17's XDR objects) or mppx `WWW-Authenticate: Payment` headers. Buyer exit is the contract's own `close_start` → `refund`; there is no UI for it yet.
- **The billing unit is a streamed chunk**, not a tokenizer-exact token. Reconciliation with the model's reported usage only ever lowers the bill.
- **Browser trust:** the console's code is served by the same server, so the browser guard protects against a compromised API, not a compromised page. The CLI with the contract pinned is the fully server-independent path.
- **Wallets:** the console signs the open with Freighter (Testnet) or a session key. Commitments are always signed by a local per-channel key locked into the channel, so the wallet isn't prompted every 5 chunks. The Freighter path is built against `@stellar/freighter-api` 6.0.1 and tested for the not-installed case; no run with the extension has been recorded.
- **The provider must settle before expiry**; there is no watchtower. Sandbox test channels can't be settled after a server restart.
- **Sellers:** no directory or discovery yet (buyers need the seller's URL), and selling beyond one machine needs a tunnel or a host.
- Testnet only. Not audited.

## Hackathon notes

**Full Orbit judging map**

| Criterion | Where to look |
| --- | --- |
| **Working product** | The live demo, the contract, and the linked open/settle pairs above (XLM and USDC, real model). `npm start` runs in sandbox mode with no keys. |
| **Innovation** | MPP channel mode metered inside one SSE response (SDF's "pay per token" idea); a one-command seller gateway; client pinning of the reference channel code (MPP issue #73); a client-side spend guard; reconciliation that can only lower a bill. |
| **Market fit** | Two-sided: any OpenAI-compatible model server sells per token in one command (verified with Ollama on a laptop and with Groq), and buyers use drop-ins agents already speak, an MCP server and an OpenAI-compatible proxy (verified with the official `openai` SDK), each with a spend cap the model can't change. |
| **Code quality** | 11 contract tests (one per attack), 19 backend tests, byte-exact commitment builders checked against live contracts for both modes, CI on every push. |

**Timeline.** Full Orbit window: Dec 14–29, 2026. `a15035d` (Dec 7, `@kaverimeshram`) is the pre-window scaffold: a first `PaymentChannel` contract, voucher helpers and a prototype UI. `ed89139`, `892f05b`, `b0dfd52` and `be3a4ea` (`@kaverimeshram`) add the Testnet deploy script, first live settlement wiring and a single-port `npm start`. Everything from `b0a09c2` on was built in the window: the rewritten contract and its attack tests, non-custodial client signing, SSE gating, MPP channel mode, the MCP server and proxy, Freighter signing, the seller gateway, and the live runs above.

## License

[MIT](LICENSE)
