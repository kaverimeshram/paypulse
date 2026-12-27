# PayPulse

**Pay-per-token AI on Stellar, on both sides of the sale: MPP payment channels, metered inside a single LLM stream.**
An agent locks a capped deposit, the stream pauses the moment it stops signing, and one transaction pays for exactly the chunks delivered and refunds the rest.

- **Sellers:** one command puts **any OpenAI-compatible model server** (Ollama on a laptop, vLLM, Groq, OpenRouter) behind per-token billing on Stellar. No accounts, no Stripe, no invoices.
- **Buyers:** agents pay with **no code changes**: an MCP tool, or an OpenAI-compatible local endpoint.

Two channel backends, one streaming protocol:
- **MPP channel mode**: Stellar's reference [`one-way-channel`](https://github.com/stellar-experimental/one-way-channel) (the contract behind `@stellar/mpp` channel mode), opened through its factory, with standard MPP commitments and `stellar`/`channel` credentials, carried inside the SSE stream.
- **PayPulse contract**: one shared hardened contract holding every channel (no per-channel deploy), with contract-bound commitments.

Built for **Stellar Hacks: Full Orbit**. Runs on Stellar Testnet with a real LLM.

**Live demo (Testnet, real model, real settlement):** [paypulse-production-46fd308a.up.railway.app](https://paypulse-production-46fd308a.up.railway.app) → **Open console** → **Start Stream**. No wallet needed; a Testnet account is created and funded for you. Or connect Freighter.

> SDF's own Full Orbit idea list asks for this: *"Pay per token. Streaming micropayments for AI inference over MPP payment channels, metered by the second or by the token."* MPP sessions are live on Stellar, but today they are priced per HTTP request, and Stellar has no MPP session profile yet ([stellar-mpp-sdk#56](https://github.com/stellar/stellar-mpp-sdk/issues/56)). Tempo already has pay-per-token inference. PayPulse brings it to Stellar.

## Who it's for

- **Inference providers**, down to one person with a GPU running Ollama, who want to sell to agents per token without accounts, API keys, card processing or invoicing.
- **Agent builders** whose agents call LLMs and must never overspend: today that means prepaid credits that expire, hard limits that fail, and bills you can't check.

## What happens in one stream

1. **Open.** The buyer's client (browser or CLI) asks the server for an unsigned `open_channel_with_key` transaction, **decodes it and checks it locally** (contract, function, every argument, fee cap, every authorization it grants), signs it with its own key, and the deposit is escrowed in the PayPulse contract. The server never sees a buyer secret.
2. **Stream.** The response streams over SSE (`POST /api/stream`, or the OpenAI-compatible `POST /v1/chat/completions`). Every 5 chunks the server emits `voucher_required` and **pauses**. The client counts the chunks it actually received, **rebuilds the commitment bytes itself**, refuses anything above *chunks received × price quoted at open*, and signs a cumulative Ed25519 commitment. No signature, no more tokens.
3. **Stop anytime.** The buyer (or an agent's circuit breaker, e.g. `--max-tokens`) stops mid-sentence. Spend freezes at the last commitment.
4. **Settle.** The provider redeems the latest commitment in **one** `close_cooperative` transaction: it pays the provider what is owed and refunds the rest to the buyer.
5. **Reconcile.** If the model reports `usage.completion_tokens`, the bill is `min(chunks delivered, completion tokens)`. Reconciliation can only lower a bill. In a live run the model reported 115 tokens (mostly hidden reasoning) and the buyer paid for the 18 chunks it received.

## Sell tokens from any model server (one command)

`cli/paypulse-sell.ts` checks the upstream with one tiny completion, creates a seller account on the first run (Friendbot XLM plus a USDC trustline; the secret stays in `~/.paypulse/seller.json`, mode 0600), and starts a PayPulse gateway in front of the model at the seller's own price. Buyers pay through the deployed PayPulse contract or Stellar's reference MPP one-way-channel. Nothing new is deployed per seller.

```bash
# A model on this laptop (Ollama). No API key; thinking switched off so buyers get answers, not hidden reasoning.
npm run sell -- --model qwen3.5:4b --reasoning none --price-xlm 0.0002

# A hosted provider. The key is read from an env var you name, never from the command line.
GROQ_KEY=... npm run sell -- --upstream https://api.groq.com/openai/v1 --model openai/gpt-oss-20b --api-key-env GROQ_KEY
```

The gateway sends no API key upstream unless one is set. It runs keyless only when the upstream is on the same machine (`localhost`, `127.*`) or the seller sets `OPENAI_ALLOW_NO_KEY=true`. A test checks this.

Live Testnet runs: `qwen3.5:4b` running in Ollama on a laptop, new seller account [`GDCUDT…76F2`](https://stellar.expert/explorer/testnet/account/GDCUDTWUL562BX42NMUUJSQ5TENWWFMSZCKFCHSQ332PZ4JJJE2B76F2), price 0.0002 XLM per chunk:

| Buyer | Chunks | Seller got / buyer refunded | Transactions |
| --- | --- | --- | --- |
| CLI, PayPulse contract | 40 | 0.008 / 0.292 XLM | [open](https://stellar.expert/explorer/testnet/tx/a78352a4b20f3dc8cca58288f582b82529f1504e9bb5f59d5662445a8a189e35) · [settle](https://stellar.expert/explorer/testnet/tx/530ebe164cb2ce23e87e09a4928584798ef7f30099d7447da7de808750814e1b) |
| CLI, MPP channel mode | 40 | 0.008 / 0.292 XLM | [open](https://stellar.expert/explorer/testnet/tx/3962fc8c64827505bcd4405804c38720eb713b6f11071fda3eeeec05369923e6) · [close](https://stellar.expert/explorer/testnet/tx/09093fd0e28f6ad11c03767a491e42826eaa2cbfd0c4f7a1c40c127ca7e1a31b) |
| Official `openai` SDK through the buyer proxy | 1 ("Pacific") | 0.0002 XLM | [settle](https://stellar.expert/explorer/testnet/tx/5bf3162967555b478d06fd66acfd685b4abb40ed15dfa56603a9156f701788c8) |

Horizon shows each settlement crediting the seller's account and refunding the buyer in the same transaction. The last row covers the whole path: an unmodified OpenAI SDK agent, the buyer proxy, a laptop model, and Stellar.

Not done: no seller directory or discovery (buyers need the seller's URL), and selling beyond one machine needs a tunnel or a host.

## Use it from any agent (no code changes)

Agents shouldn't need a payments SDK. Two drop-ins wrap the same non-custodial client (`cli/agentClient.ts`): keys stay local, every open transaction is checked before signing, and every commitment is capped at chunks received.

Spend limits, and where each one is enforced:
- **Per call: on-chain.** Each call locks at most `PAYPULSE_MAX_SPEND_PER_CALL` in a channel, and the contract can never pay out more than the deposit (`full_spend_leaves_no_refund_and_over_deposit_is_rejected`).
- **Per session: in the MCP or proxy process.** `PAYPULSE_SESSION_BUDGET` is read from env, not from tool arguments, so a prompt can't raise it. It is not on-chain.

**MCP server** for Claude Code, Claude Desktop, Cursor or any MCP client. It has two tools: `paypulse_ask` (prompt → answer + on-chain receipt) and `paypulse_budget`.

```bash
claude mcp add paypulse \
  -e PAYPULSE_API_URL=https://paypulse-production-46fd308a.up.railway.app -e PAYPULSE_MAX_SPEND_PER_CALL=0.3 -e PAYPULSE_SESSION_BUDGET=1 \
  -- npx --prefix /path/to/paypulse/backend tsx /path/to/paypulse/cli/paypulse-mcp.ts
```

**OpenAI-compatible local proxy** for the OpenAI SDK or any client that takes an OpenAI `baseURL` (verified with the official `openai` SDK). Each request opens a capped channel, streams, and settles. The response carries a `paypulse` field with the paid and refunded amounts and the explorer links.

```bash
PAYPULSE_API_URL=https://paypulse-production-46fd308a.up.railway.app PAYPULSE_PROTOCOL=mpp PAYPULSE_MAX_SPEND_PER_CALL=0.2 npx --prefix backend tsx cli/paypulse-proxy.ts   # http://127.0.0.1:8788/v1
```

```js
import OpenAI from 'openai';
const client = new OpenAI({ baseURL: 'http://127.0.0.1:8788/v1', apiKey: 'unused' });
const stream = await client.chat.completions.create({ model: 'paypulse', stream: true, messages: [{ role: 'user', content: 'Name two colors.' }] });
for await (const c of stream) process.stdout.write(c.choices[0]?.delta?.content ?? '');
```

Live Testnet runs, real LLM:
- **MCP `paypulse_ask`:** "Tokyo." for 0.0002 XLM ([open](https://stellar.expert/explorer/testnet/tx/b50c601f40106552cffe661b3277a36f5bcb1dfbbe92d52eeaa2d335b7b772fb) · [settle](https://stellar.expert/explorer/testnet/tx/166e55388715ddf4cafb29e0d0ad298af013bb4762a8eb3ef541945377afe361)).
- **Proxy, streaming, MPP channel mode:** 29 chunks for 0.0029 XLM ([open](https://stellar.expert/explorer/testnet/tx/c79bd6acad096a657b2466d147990da10f916d7baf0a6802c881bf5b506ecc01) · [close](https://stellar.expert/explorer/testnet/tx/1e762a5214e1907ab569973b4be937c683584cbf074e6d74b0bae55b80a69890)).
- **Official `openai` npm SDK (v4) against the proxy:** "Red, blue." for 0.0004 XLM ([settle](https://stellar.expert/explorer/testnet/tx/e81ea0e0f4cdac417872d08386c0f808646a79d7cb12175ed9bbc42a26bf5747)).

## How PayPulse compares

Many Full Orbit teams build agent payments on Stellar. Here is where PayPulse fits, by category:

| Approach | What it does well | Where PayPulse differs |
| --- | --- | --- |
| x402 / per-request MPP paywalls | One payment per HTTP call; standard and simple | Pays **inside** one streamed answer, with cutoff within 5 chunks |
| Smart-account spending policies (OpenZeppelin context rules) | Wallet-level limits enforced on-chain, even with a stolen agent key | PayPulse doesn't do wallet policies. They're complementary, and opening a PayPulse or MPP channel from such an account is untested. |
| Buyer-side keys and SDKs | Easy for agent developers | PayPulse also ships the **seller side**: any OpenAI-compatible model server, including a laptop running Ollama, gets per-token billing in one command |

## MPP channel mode, inside a stream

MPP channel mode on Stellar today charges per HTTP request (`402 → sign → 200` per call). PayPulse carries the same MPP pieces inside **one** streamed LLM response:

| MPP piece | Standard | PayPulse |
| --- | --- | --- |
| Contract | `stellar-experimental/one-way-channel` | Same, built at commit `25dea1b`, deployed through its factory [`CDU6FQ…PX4`](https://stellar.expert/explorer/testnet/contract/CDU6FQNPABNAAFKYZNZVRVNTWUOIDQXW52DN4LOMDOP3K62P3OSGXPX4) |
| Commitment | `prepare_commitment(amount)` = `{amount, channel, domain:"chancmmt", network}` XDR | Built **locally**, byte-identical (test pins the bytes a live channel returned), so no RPC simulation per commitment mid-stream |
| Challenge | `stellar`/`channel` request: `amount`, `channel`, `methodDetails.cumulativeAmount` | Sent in the `voucher_required` SSE event every 5 chunks |
| Credential | `{action:"voucher", amount, signature}` | Accepted by `POST /api/channel/voucher` |
| Settlement | Recipient calls `close(amount, sig)`; remainder auto-refunds | Same |
| Code check | Open issue [stellar-mpp-sdk#73](https://github.com/stellar/stellar-mpp-sdk/issues/73): nothing pins the channel code | Client reads `factory.wasm_hash()` and refuses unless it equals the reference build, then checks `factory.open → __constructor → transfer(deposit)` is the only authorization |

```bash
npx --prefix backend tsx cli/paypulse-cli.ts --protocol mpp --asset XLM --deposit 0.5 --max-tokens 30
```

Live run: [open via factory](https://stellar.expert/explorer/testnet/tx/105ac4a255de24b3b5e5006648f8c1849f9593d536bbc055a4c0409a7a23a81c) → 30 chunks, 6 MPP commitments → [close](https://stellar.expert/explorer/testnet/tx/f644e10567685ef1a9f3c2da3b7a0d33bc532e3ec36714bfe4f275a987a938ff). On-chain afterwards: `withdrawn = 30000`, `balance = 0` on channel [`CCEBOG…NM4P`](https://stellar.expert/explorer/testnet/contract/CCEBOG4ZSESSJMK7E2PRZM3AITDKCG7VP2BLNEWYW2ASKKAHXG5SNM4P). In the web console, switch the top bar to **MPP channel**.

Not done: PayPulse does not use the `@stellar/mpp` npm package itself (0.7.1 targets `stellar-sdk` 15 and breaks on 17's XDR objects), and challenges travel in the SSE stream rather than mppx `WWW-Authenticate: Payment` headers. Buyer exit is the contract's own `close_start` → `refund`, signed by the buyer; there is no UI for it yet.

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
| **MPP channel mode**, circuit breaker at 30 | 30 | 6 | 0.0030 / 0.4970 XLM | [open](https://stellar.expert/explorer/testnet/tx/105ac4a255de24b3b5e5006648f8c1849f9593d536bbc055a4c0409a7a23a81c) · [close](https://stellar.expert/explorer/testnet/tx/f644e10567685ef1a9f3c2da3b7a0d33bc532e3ec36714bfe4f275a987a938ff) |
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

**Docker / Railway:** `docker build -t paypulse . && docker run -p 8787:8787 --env-file backend/.env paypulse`. The live demo runs this Dockerfile on Railway, with a volume at `/data` (`PAYPULSE_DATA_DIR=/data`). Free fallback: `render.yaml` deploys the same Dockerfile on Render's free tier (it sleeps when idle, so the first request is slow, and it has no persistent disk).

**Tests:** `npm run test:contract` (11 Soroban tests) · `npm run test:backend` (19 tests) · `npm run build`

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
| A prompt-injected agent tries to spend more | MCP server and proxy clamp every call to a per-call cap and a session budget set in env, outside the model | `cli/paypulse-mcp.ts`, `cli/paypulse-proxy.ts` |
| Wallet signs a different transaction than the one checked | After Freighter signs, the console compares the signed tx hash to the checked one | `frontend/src/wallet.ts` |
| Stranger stops or drains someone else's stream | Per-channel bearer token issued only to the opener | `issues a channel access token only to the opener` |

Commitment payload (shared byte-for-byte by `contracts/paypulse-channel/src/lib.rs`, `backend/src/crypto.ts` and `frontend/src/lib/paypulseClient.ts`; checked against the deployed contract's `build_voucher_message`):

```text
"PAYPULSE_V2" (11) || network_id (32) || contract address ScVal XDR (40) || channel_id u64 BE (8) || cumulative_amount i128 BE (16) || nonce u64 BE (8)
```

## PayPulse contract vs. MPP channel mode

The PayPulse contract follows the same safety design as the reference one-way-channel: cumulative Ed25519 commitments, recipient-only redemption, partial `settle`, `top_up`, and a buyer refund path. What streaming adds either way:

| | MPP channel mode today | PayPulse |
| --- | --- | --- |
| Payment unit | One HTTP request | Chunks inside one SSE stream |
| Cutoff | Between requests | Mid-response, within 5 chunks of the last signature |
| Billing check | Server's count | Client caps at its own count; reconciled against model usage, only downwards |
| Contract | One deployed contract per channel | One shared contract for all channels (one code hash to audit, no per-channel deploy) |

## What is not done (honest list)

- **MPP mode is protocol-compatible, not package-compatible.** Same contract, commitment bytes, challenge and credential fields, but not the `@stellar/mpp` npm package or mppx HTTP headers (see above).
- **Billing unit is a streamed chunk**, not a tokenizer-exact token; reconciliation with the model's reported usage only ever lowers the bill.
- **Browser trust:** in the web console the page's code is served by the same server, so the browser guard protects against a compromised API, not a compromised page. The CLI with `--contract` pinned is the fully server-independent path.
- **Wallets:** the console can use **Freighter** (Testnet) to sign the channel open, or a session key. Commitments are always signed by a local per-channel session key whose public half is locked into the channel, so the wallet isn't prompted every 5 chunks. The Freighter path is built against `@stellar/freighter-api` 6.0.1 and tested for the not-installed case; we have not recorded a run with the extension. There is no passkey or Varial support.
- **Provider must settle before expiry**; there is no watchtower. Sandbox server-signed test channels can't be settled after a server restart.
- Testnet only. Not audited.

## Full Orbit judging map

| Criterion | Where to look |
| --- | --- |
| **Working product (30)** | Live contract + 6 linked open/settle pairs above (XLM and USDC, real LLM); `npm start` sandbox works with zero keys. |
| **Innovation (25)** | MPP channel mode metered inside one SSE response (SDF's "pay per token" idea); a one-command **seller** gateway, so a laptop model can sell tokens to agents; client pins the reference channel code (MPP issue #73); client-side spend guard; reconciliation that can only lower a bill. |
| **Market fit (25)** | Two-sided: `paypulse-sell` puts any OpenAI-compatible model server (verified with Ollama on a laptop and with Groq) behind per-token billing in one command, and the buyer side has drop-ins that agents already speak: an **MCP server** and an **OpenAI-compatible local proxy** (verified with the official `openai` SDK), each with a spend cap the model can't change. Also the agent CLI, a Freighter wallet in the console, XLM and USDC. |
| **Code quality (20)** | 11 contract tests (one per attack, mutation-checked), 19 backend tests, byte-exact commitment builders checked against live contracts for both modes. |

## Hackathon transparency

Full Orbit window: **Dec 14–29, 2026**. Commits are listed in history order (`git log --reverse`). Only work after `a15035d` should be scored.

| Commit | Author | What |
| --- | --- | --- |
| `a15035d` | `@kaverimeshram` | **Before the window (Dec 7).** Monorepo scaffold: first `PaymentChannel` contract, voucher helpers, prototype sandbox UI/CLI. |
| `ed89139`, `892f05b` | `@kaverimeshram` | Testnet deploy script, first live settlement wiring, single-port `npm start`. |
| `b0dfd52`, `be3a4ea` | `@kaverimeshram` | Live SAC balance errors, demo script, Vercel config. Their author dates (Dec 24/25) are earlier than their parent `892f05b` (Dec 26), so they were made on or after Dec 26. |
| `b0a09c2` → latest | – | Everything else, below. |

Built during the window:
- Rewrote the contract: provider-only redemption, partial `settle`, `top_up`, constructor-set admin/allowlist, contract-bound `PAYPULSE_V2` commitments, no key rotation, 11 attack tests. Redeployed as `CB5EYH…P6CX`.
- Non-custodial client signing with a client-side open-transaction check and `SpendGuard` (browser + CLI).
- SSE backpressure gating, OpenAI-compatible 402 gateway, upstream usage reconciliation (buyer-safe).
- Per-channel access tokens, POST streaming with prompt limits, draft expiry, durable JSON persistence, Dockerfile + Railway deploy with a persistent volume.
- MPP channel mode on Stellar's reference one-way-channel via factory, with client-side code pinning.
- MCP server and OpenAI-compatible local proxy for agents, plus Freighter signing in the console.
- `paypulse-sell`: one-command seller gateway for any OpenAI-compatible model server, including keyless local models.
- Live XLM, USDC and MPP runs with a real LLM (tables above).

## API

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | – | Mode, contract, provider, LLM |
| `GET` | `/api/assets` | – | XLM/USDC SACs and quoted price per chunk |
| `POST` | `/api/channel/prepare-open` | – | Unsigned, simulated open XDR (`protocol: "paypulse"` or `"mpp"`) |
| `POST` | `/api/channel/submit-open` | – | Relay client-signed XDR; returns channel + `accessToken` |
| `POST` | `/api/channel/open` | – | Sandbox channel |
| `POST` | `/api/stream` | Bearer | SSE stream with `voucher_required` gating |
| `POST` | `/api/channel/voucher` | signature | Submit a client-signed commitment |
| `GET` | `/api/channel/:id/challenge` | – | Next commitment the client may sign (client re-checks it) |
| `POST` | `/api/channel/stop` | Bearer | Circuit breaker |
| `POST` | `/api/channel/settle` | Bearer | `close_cooperative` on Testnet (or sandbox receipt) |
| `POST` | `/api/channel/timeout` | Bearer | `close_timeout` after expiry |
| `POST` | `/v1/chat/completions` | Bearer + `X-PayPulse-Channel-Id` | OpenAI-compatible; returns `402` with payment details when unpaid |
