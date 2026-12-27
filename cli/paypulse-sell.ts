#!/usr/bin/env tsx
/**
 * paypulse sell: put any OpenAI-compatible model server behind a PayPulse gateway and get paid
 * per token on Stellar Testnet, in one command.
 *
 *   # a model on this laptop (Ollama), no API key
 *   npx --prefix backend tsx cli/paypulse-sell.ts --model qwen3.5:4b
 *
 *   # a hosted provider: the key is read from an env var you name, never from the command line
 *   GROQ_KEY=... npx --prefix backend tsx cli/paypulse-sell.ts \
 *     --upstream https://api.groq.com/openai/v1 --model openai/gpt-oss-20b --api-key-env GROQ_KEY
 *
 * First run creates a seller (provider) account, funds it with Friendbot and adds a USDC trustline.
 * Its secret stays in ~/.paypulse/seller.json (mode 0600). Buyers pay through the deployed PayPulse
 * contract or Stellar's reference MPP one-way-channel; the seller only redeems commitments.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backendRequire = createRequire(path.join(repoRoot, 'backend/package.json'));
const { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder } = backendRequire(
  '@stellar/stellar-sdk',
) as typeof import('@stellar/stellar-sdk');

const DEFAULT_CONTRACT_ID = 'CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX';
const USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
const HORIZON_URL = process.env.HORIZON_URL?.trim() || 'https://horizon-testnet.stellar.org';

interface SellOptions {
  upstream: string;
  model: string | null;
  apiKeyEnv: string | null;
  priceXlm: string;
  priceUsdc: string;
  port: number;
  name: string | null;
  reasoning: string | null;
  system: string | null;
  keyFile: string;
  check: boolean;
}

function parseArgs(argv: string[]): SellOptions {
  const o: SellOptions = {
    upstream: 'http://localhost:11434/v1',
    model: null,
    apiKeyEnv: null,
    priceXlm: '0.0001',
    priceUsdc: '0.00002',
    port: 8787,
    name: null,
    reasoning: null,
    system: null,
    keyFile: path.join(os.homedir(), '.paypulse', 'seller.json'),
    check: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const v = argv[i + 1];
    const take = () => {
      if (v === undefined) throw new Error(`${a} needs a value`);
      i += 1;
      return v;
    };
    switch (a) {
      case '--upstream': o.upstream = take().replace(/\/$/, ''); break;
      case '--model': o.model = take(); break;
      case '--api-key-env': o.apiKeyEnv = take(); break;
      case '--price-xlm': o.priceXlm = take(); break;
      case '--price-usdc': o.priceUsdc = take(); break;
      case '--port': o.port = Number(take()); break;
      case '--name': o.name = take(); break;
      case '--reasoning': o.reasoning = take(); break;
      case '--system': o.system = take(); break;
      case '--key-file': o.keyFile = take(); break;
      case '--check': o.check = true; break;
      case '-h':
      case '--help':
        console.log(`paypulse sell: get paid per token for any OpenAI-compatible model, on Stellar Testnet

  --upstream <url>       OpenAI-compatible base URL (default http://localhost:11434/v1, Ollama)
  --model <id>           Model to sell (default: the first one the upstream lists)
  --api-key-env <NAME>   Read the upstream API key from this env var (not needed for local servers)
  --price-xlm <n>        XLM per streamed chunk (default 0.0001)
  --price-usdc <n>       USDC per streamed chunk (default 0.00002)
  --port <n>             Port to serve buyers on (default 8787)
  --name <text>          Seller name shown to buyers
  --reasoning <level>    reasoning_effort sent upstream (e.g. none for Ollama thinking models)
  --system <text|none>   System prompt for the model (default: a neutral assistant prompt)
  --key-file <path>      Seller key file (default ~/.paypulse/seller.json)
  --check                Check the upstream and seller account, then exit without serving`);
        process.exit(0);
      default:
        throw new Error(`Unknown option ${a}. Use --help.`);
    }
  }
  for (const [flag, val] of [['--price-xlm', o.priceXlm], ['--price-usdc', o.priceUsdc]] as const) {
    if (!(Number(val) > 0)) throw new Error(`${flag} must be a positive number`);
  }
  if (!Number.isInteger(o.port) || o.port <= 0) throw new Error('--port must be a positive integer');
  return o;
}

async function firstModel(upstream: string, apiKey: string | undefined): Promise<string> {
  const res = await fetch(`${upstream}/models`, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {} });
  if (!res.ok) throw new Error(`GET ${upstream}/models returned HTTP ${res.status}; pass --model.`);
  const data = (await res.json()) as { data?: Array<{ id: string }> };
  const id = data.data?.[0]?.id;
  if (!id) throw new Error(`${upstream}/models lists no models; pass --model.`);
  return id;
}

/** One tiny completion, so a seller finds a bad URL, key or model before any buyer does. */
async function probeUpstream(o: SellOptions, model: string, apiKey: string | undefined): Promise<string> {
  const res = await fetch(`${o.upstream}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    body: JSON.stringify({
      model,
      max_tokens: 16,
      messages: [{ role: 'user', content: 'Reply with the word ready.' }],
      ...(o.reasoning ? { reasoning_effort: o.reasoning } : {}),
    }),
  });
  if (!res.ok) throw new Error(`Upstream check failed: HTTP ${res.status} ${(await res.text()).slice(0, 160)}`);
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return (data.choices?.[0]?.message?.content ?? '').trim();
}

/** Loads the seller key, or creates one: Friendbot XLM plus a USDC trustline so USDC settles too. */
async function loadOrCreateSeller(keyFile: string) {
  if (fs.existsSync(keyFile)) {
    const saved = JSON.parse(fs.readFileSync(keyFile, 'utf8')) as { secret: string };
    return { kp: Keypair.fromSecret(saved.secret), created: false };
  }
  const kp = Keypair.random();
  const fb = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(kp.publicKey())}`);
  if (!fb.ok) throw new Error(`Friendbot could not fund the new seller account (HTTP ${fb.status}).`);
  const horizon = new Horizon.Server(HORIZON_URL);
  const account = await horizon.loadAccount(kp.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.changeTrust({ asset: USDC }))
    .setTimeout(60)
    .build();
  tx.sign(kp);
  await horizon.submitTransaction(tx);
  fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile, JSON.stringify({ publicKey: kp.publicKey(), secret: kp.secret() }, null, 2), { mode: 0o600 });
  return { kp, created: true };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const apiKey = o.apiKeyEnv ? process.env[o.apiKeyEnv]?.trim() : undefined;
  if (o.apiKeyEnv && !apiKey) throw new Error(`Env var ${o.apiKeyEnv} is empty.`);

  const model = o.model ?? (await firstModel(o.upstream, apiKey));
  console.log(`Checking ${o.upstream} with ${model}...`);
  const reply = await probeUpstream(o, model, apiKey);
  console.log(`  upstream replied: ${JSON.stringify(reply.slice(0, 40))}`);

  const { kp, created } = await loadOrCreateSeller(o.keyFile);
  console.log(`${created ? 'Created' : 'Loaded'} seller account ${kp.publicKey()} (${o.keyFile})`);
  if (o.check) return;

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(o.port),
    STELLAR_MODE: 'live',
    CONTRACT_ID: process.env.CONTRACT_ID?.trim() || DEFAULT_CONTRACT_ID,
    PROVIDER_PUBLIC_KEY: kp.publicKey(),
    PROVIDER_SECRET_KEY: kp.secret(),
    OPENAI_BASE_URL: o.upstream,
    OPENAI_MODEL: model,
    OPENAI_API_KEY: apiKey ?? '',
    OPENAI_ALLOW_NO_KEY: apiKey ? 'false' : 'true',
    PRICE_PER_TOKEN_XLM: o.priceXlm,
    PRICE_PER_TOKEN_USD: o.priceUsdc,
    PAYPULSE_SELLER_NAME: o.name ?? `${model} via ${new URL(o.upstream).host}`,
    PAYPULSE_SYSTEM_PROMPT: o.system ?? 'You are a helpful assistant. Give concise, accurate answers.',
    PAYPULSE_DATA_DIR: path.join(path.dirname(o.keyFile), `data-${o.port}`),
    ...(o.reasoning ? { OPENAI_REASONING_EFFORT: o.reasoning } : {}),
  };
  delete env.BUYER_SECRET_KEY;

  const built = path.join(repoRoot, 'backend/dist/index.js');
  const [cmd, args] = fs.existsSync(built)
    ? ['node', [built]]
    : ['npx', ['--prefix', path.join(repoRoot, 'backend'), 'tsx', path.join(repoRoot, 'backend/src/index.ts')]];
  // The server loads backend/.env with dotenv, which does not override what is set here.
  const child = spawn(cmd, args as string[], { env, stdio: 'inherit', cwd: path.join(repoRoot, 'backend') });

  const url = `http://localhost:${o.port}`;
  console.log(`
Selling ${model} at ${o.priceXlm} XLM / ${o.priceUsdc} USDC per chunk on Stellar Testnet.
  Buyers (web):   ${url}/console
  Buyers (CLI):   npx --prefix backend tsx cli/paypulse-cli.ts --url ${url} --protocol mpp
  Buyers (agent): PAYPULSE_API_URL=${url} npx --prefix backend tsx cli/paypulse-proxy.ts
To sell beyond this machine, expose port ${o.port} (e.g. cloudflared tunnel --url ${url}).
`);
  const stop = () => child.kill('SIGTERM');
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  child.on('exit', (code) => process.exit(code ?? 0));
}

main().catch((err) => {
  console.error('paypulse sell:', err instanceof Error ? err.message : err);
  process.exit(1);
});
