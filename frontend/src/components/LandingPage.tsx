import { ArrowUpRight, RotateCw } from 'lucide-react';
import { truncateMiddle } from '../api';
import type { AssetMeta, HealthInfo } from '../types';

type BackendStatus = 'checking' | 'online' | 'offline';

interface LandingPageProps {
  backendStatus: BackendStatus;
  health: HealthInfo | null;
  assets: AssetMeta[];
  onRetry: () => void;
  onOpenConsole: () => void;
}

const EXPLORER = 'https://stellar.expert/explorer/testnet';

/** Every figure on this page links to where it came from. */
const EVIDENCE = [
  {
    figure: '79%',
    label: 'of OpenRouter tokens came from agent API keys',
    detail: 'November 2026. Agents, not people, are now the main buyers of AI inference.',
    source: 'OpenRouter State of AI 2026',
    href: 'https://openrouter.ai/state-of-ai',
  },
  {
    figure: '$0.15',
    label: 'per million tokens, blended price',
    detail: 'Down 84% in a year. A typical answer costs a fraction of a cent: far below what cards or invoices can charge.',
    source: 'Stripe on 3.13 quadrillion OpenRouter tokens',
    href: 'https://stripe.com/blog/analyzing-quadrillions-of-tokens-processed-on-openrouter-2026',
  },
  {
    figure: '$1,600',
    label: 'in prepaid credits lost after using $0.28',
    detail: 'OpenAI credits expire after a year with no reminder. Developers report losing $250, $400, $1,060 and more.',
    source: 'OpenAI developer forum',
    href: 'https://community.openai.com/t/i-feel-scammed-paid-1-600-in-openai-api-credits-just-0-28-used-then-gone-the-expiry-was-never-communicated-to-me-at-any-point/1403086',
  },
  {
    figure: 'Nov 2026',
    label: 'pay-per-token inference went live over MPP, on Tempo',
    detail: 'Boundless sells 16 open models to agents per token with no account or API key. Stellar has no equivalent yet.',
    source: 'Boundless on MPP',
    href: 'https://defiprime.com/boundless-mpp-tempo-inference-payments',
  },
];

const RUNS = [
  { label: 'Circuit breaker at 40 chunks', paid: '0.0040 XLM', refunded: '0.4960 XLM', open: '0ad235d201a11d9dcf41e1c20f5d0402bb1345ac513ad6eef73f265ec41fafe0', settle: 'c51585909de13695a9f5c2aa357e446ee67ff0044b6d3328737c15cf86307660' },
  { label: 'MPP channel mode, 6 commitments', paid: '0.0030 XLM', refunded: '0.4970 XLM', open: '105ac4a255de24b3b5e5006648f8c1849f9593d536bbc055a4c0409a7a23a81c', settle: 'f644e10567685ef1a9f3c2da3b7a0d33bc532e3ec36714bfe4f275a987a938ff' },
  { label: 'USDC, stopped at 25 chunks', paid: '$0.0005', refunded: '$0.0495', open: '0bdb4fc13ac7799d4c7275cd462204a4be9bc58fcbcfe34202f45469425de0bf', settle: 'e8aa7137676879e73b3d153a8c2f7e8733ac4c1a5237f0ce95068f7d5dee0a51' },
];

function StatusLine({ status, mode }: { status: BackendStatus; mode: HealthInfo['mode'] | undefined }) {
  const label =
    status === 'checking' ? 'Connecting…' : status === 'offline' ? 'Service offline' : mode === 'testnet-live' ? 'Live on Stellar Testnet' : 'Sandbox mode';
  return (
    <span className="inline-flex items-center gap-2 text-xs">
      <span className={`h-2 w-2 rounded-full ${status === 'online' ? 'bg-emerald-400' : status === 'checking' ? 'bg-amber-300' : 'bg-red-400'}`} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

const primaryBtn =
  'inline-flex min-h-12 items-center gap-2 rounded-lg bg-teal-200 px-5 text-sm font-semibold text-[#0b1513] transition-colors hover:bg-teal-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-200';
const sectionWrap = 'mx-auto w-full max-w-[1320px] px-5 sm:px-8 lg:px-12';

export function LandingPage({ backendStatus, health, onRetry, onOpenConsole }: LandingPageProps) {
  const apiOrigin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:8787';
  const contractHref = health?.contractId ? `${EXPLORER}/contract/${health.contractId}` : null;

  return (
    <div className="landing-page min-h-dvh bg-[#0b0e12] text-slate-100">
      <header className={`${sectionWrap} flex items-center justify-between gap-5 border-b border-white/[0.08] py-4`}>
        <a href="/" className="inline-flex min-h-11 items-center gap-3" aria-label="PayPulse home">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-teal-200/20 bg-teal-200/[0.08] text-teal-200">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 12h4l2.5-6 4 12 3-8 2 2H22" />
            </svg>
          </span>
          <span className="text-sm font-semibold tracking-tight">PayPulse</span>
        </a>
        <nav aria-label="Main navigation" className="flex items-center gap-5 sm:gap-8">
          <a href="#problem" className="hidden min-h-11 items-center text-sm text-slate-400 hover:text-slate-100 sm:inline-flex">The problem</a>
          <a href="#proof" className="hidden min-h-11 items-center text-sm text-slate-400 hover:text-slate-100 sm:inline-flex">Proof</a>
          <button type="button" onClick={onOpenConsole} className={primaryBtn.replace('min-h-12', 'min-h-11')}>Try live demo</button>
        </nav>
      </header>

      <main>
        {/* Hero */}
        <section className={`${sectionWrap} grid gap-12 pb-20 pt-12 sm:pt-16 lg:grid-cols-[1.1fr_0.9fr] lg:items-center lg:gap-16 lg:pb-28 lg:pt-20`}>
          <div className="max-w-[700px]">
            <div className="mb-7 flex flex-wrap items-center gap-x-3 gap-y-2 text-slate-400">
              <StatusLine status={backendStatus} mode={health?.mode} />
              <span className="text-xs text-slate-600">·</span>
              <span className="text-xs">MPP payment channels on Stellar</span>
            </div>
            <h1 className="font-serif text-[clamp(2.8rem,6.4vw,5.6rem)] leading-[0.96] tracking-[-0.03em] text-[#eef3ee]">
              AI agents buy tokens. Billing still expects a person with a card.
            </h1>
            <p className="mt-7 max-w-[580px] text-base leading-7 text-slate-300 sm:text-lg sm:leading-8">
              PayPulse lets an agent pay an LLM provider per token from a capped Stellar payment channel. No account, no API key, no prepaid credits. The answer streams only while the agent keeps signing, and one transaction settles exactly what was delivered.
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-4">
              <button type="button" onClick={onOpenConsole} className={primaryBtn}>Try live demo</button>
              <a href="#problem" className="inline-flex min-h-12 items-center px-2 text-sm font-medium text-slate-400 hover:text-slate-100">Why this matters</a>
            </div>
          </div>

          <aside className="mx-auto w-full max-w-[540px] lg:mr-0" aria-label="A real settlement receipt">
            <div className="rounded-xl border border-white/[0.1] bg-[#11161c] p-6 sm:p-7">
              <div className="flex items-start justify-between gap-4 border-b border-white/[0.1] pb-5">
                <div>
                  <p className="text-xs text-slate-400">Real Testnet receipt</p>
                  <h2 className="mt-1 font-serif text-2xl tracking-tight">The model counted 115 tokens.</h2>
                </div>
                {backendStatus === 'offline' && (
                  <button type="button" onClick={onRetry} className="inline-flex min-h-10 items-center gap-2 rounded-md border border-white/20 px-3 text-xs text-slate-200 hover:bg-white/10">
                    <RotateCw className="h-3.5 w-3.5" aria-hidden="true" /> Retry
                  </button>
                )}
              </div>
              <dl className="grid grid-cols-2 gap-5 border-b border-white/[0.1] py-5">
                <div>
                  <dt className="text-xs text-slate-400">Chunks the agent received</dt>
                  <dd className="mt-2 font-mono-tabular text-3xl text-teal-100">18</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-400">Chunks it paid for</dt>
                  <dd className="mt-2 font-mono-tabular text-3xl text-emerald-300">18</dd>
                </div>
              </dl>
              <p className="py-5 text-sm leading-6 text-slate-300">
                Most of the 115 were hidden reasoning the agent never saw. Its client refuses to sign for more than it received, so it paid 0.0018 XLM and got 0.4982 XLM back in the same transaction.
              </p>
              <div className="flex flex-wrap gap-3 border-t border-white/[0.1] pt-5 text-xs">
                <a className="inline-flex items-center gap-1 text-teal-100 underline decoration-teal-200/40 underline-offset-4 hover:text-white" href={`${EXPLORER}/tx/caa592cf81966ae0c744a8732d746f828141ae3d426ec17ab50c77df32ffa10c`} target="_blank" rel="noreferrer">Open tx <ArrowUpRight className="h-3 w-3" aria-hidden="true" /></a>
                <a className="inline-flex items-center gap-1 text-teal-100 underline decoration-teal-200/40 underline-offset-4 hover:text-white" href={`${EXPLORER}/tx/4af6882683488eeb4b8139c1a9ac8d4c6c3b1bea399048ce6694c9734b62c6ca`} target="_blank" rel="noreferrer">Settle tx <ArrowUpRight className="h-3 w-3" aria-hidden="true" /></a>
              </div>
            </div>
          </aside>
        </section>

        {/* Problem, with sources */}
        <section id="problem" className="border-y border-white/[0.08] bg-[#10151a]">
          <div className={`${sectionWrap} py-16 sm:py-20 lg:py-24`}>
            <h2 className="max-w-3xl font-serif text-4xl leading-[1.03] tracking-[-0.02em] sm:text-5xl">The buyers changed. The billing didn't.</h2>
            <p className="mt-4 max-w-2xl text-sm leading-6 text-slate-400">Every figure links to its source.</p>
            <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {EVIDENCE.map((e) => (
                <li key={e.figure} className="flex flex-col rounded-xl border border-white/[0.08] bg-[#0d1217] p-5">
                  <p className="font-mono-tabular text-3xl text-teal-100">{e.figure}</p>
                  <p className="mt-3 text-sm font-semibold leading-5 text-slate-100">{e.label}</p>
                  <p className="mt-2 flex-1 text-sm leading-6 text-slate-400">{e.detail}</p>
                  <a href={e.href} target="_blank" rel="noreferrer" className="mt-4 inline-flex items-center gap-1 text-xs text-slate-400 underline decoration-white/20 underline-offset-4 hover:text-slate-100">
                    {e.source} <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
            <div className="mt-6 rounded-xl border border-amber-200/15 bg-amber-200/[0.04] p-5 text-sm leading-6 text-slate-300">
              <span className="font-semibold text-amber-100">Reality check. </span>
              On-chain agent payments are still early: x402 shows about 134M transactions but only about $19M of real volume, and TRM Labs puts the AI-agent share at 0.6–7.5%.{' '}
              <a className="underline decoration-white/30 underline-offset-4 hover:text-white" href="https://www.chainalysis.com/blog/x402-agentic-payments-adoption/" target="_blank" rel="noreferrer">Chainalysis</a>
              {' · '}
              <a className="underline decoration-white/30 underline-offset-4 hover:text-white" href="https://www.qatom.ai/learn/x402-in-2026" target="_blank" rel="noreferrer">x402 in 2026</a>.
              PayPulse is a bet that agents keep becoming the main buyers of tokens, not proof that they already pay on-chain.
            </div>
          </div>
        </section>

        {/* Who it's for */}
        <section className={`${sectionWrap} grid gap-6 py-16 sm:py-20 lg:grid-cols-2 lg:py-24`}>
          <div className="rounded-xl border border-white/[0.08] p-6">
            <p className="text-xs text-teal-100/70">For inference providers</p>
            <h3 className="mt-2 font-serif text-2xl">Sell to agents without accounts or chargebacks.</h3>
            <p className="mt-3 text-sm leading-6 text-slate-400">78% of OpenRouter tokens now run on open-weight models served by many small providers. PayPulse gives them an OpenAI-compatible endpoint that returns HTTP 402 until a channel is open, and pays them per token in one settlement.</p>
          </div>
          <div className="rounded-xl border border-white/[0.08] p-6">
            <p className="text-xs text-teal-100/70">For agent builders</p>
            <h3 className="mt-2 font-serif text-2xl">A hard cap your agent cannot exceed.</h3>
            <p className="mt-3 text-sm leading-6 text-slate-400">The deposit is the ceiling. The client counts what it received and refuses to sign for more, checks every transaction before signing, and can stop mid-sentence. Unused money comes back in the same transaction, and it never expires.</p>
          </div>
        </section>

        {/* How it works */}
        <section className="border-y border-white/[0.08] bg-[#10151a]">
          <div className={`${sectionWrap} grid gap-8 py-16 sm:py-20 lg:grid-cols-[0.6fr_1.4fr] lg:gap-16 lg:py-24`}>
            <h2 className="max-w-sm font-serif text-4xl leading-[1.02] tracking-[-0.02em] sm:text-5xl">One channel, one stream, one settlement.</h2>
            <ol className="divide-y divide-white/[0.08] border-y border-white/[0.08]">
              {[
                ['Lock a cap', "The agent opens a Stellar payment channel: Stellar's reference one-way-channel (MPP channel mode) or the shared PayPulse contract. Its client checks the transaction before signing."],
                ['Pay while it streams', 'Every 5 chunks the stream pauses until the client signs a commitment for what it actually received. No signature, no more tokens.'],
                ['Settle once', 'The provider redeems the latest commitment in one transaction: paid for what was delivered, the rest refunded.'],
              ].map(([title, body], i) => (
                <li key={title} className="grid gap-3 py-5 sm:grid-cols-[64px_1fr_1.2fr] sm:items-start sm:gap-5 sm:py-6">
                  <span className="font-mono-tabular text-xs text-teal-100/70">0{i + 1}</span>
                  <h3 className="text-sm font-semibold">{title}</h3>
                  <p className="text-sm leading-6 text-slate-400">{body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Agent drop-ins (commands point at the server hosting this page) */}
        <section id="agents" className={`${sectionWrap} grid gap-8 py-16 sm:py-20 lg:grid-cols-[0.8fr_1.2fr] lg:gap-16 lg:py-24`}>
          <div>
            <h2 className="max-w-md font-serif text-4xl leading-[1.02] tracking-[-0.02em] sm:text-5xl">Both sides of the sale, one command each.</h2>
            <p className="mt-5 max-w-md text-sm leading-6 text-slate-400">
              Sellers put any OpenAI-compatible model server behind per-token billing, even a laptop running Ollama. Agents buy through an MCP tool or a local OpenAI endpoint, with no code changes. Keys stay on each side's machine.
            </p>
            <p className="mt-4 max-w-md text-sm leading-6 text-slate-400">
              Spend limits: the per-call cap is the channel deposit, which the contract enforces. The session budget is set in env, outside the model, so a prompt can't raise it.
            </p>
          </div>
          <div className="min-w-0 space-y-4">
            {[
              ['Sell: any model server, here Ollama on a laptop', 'npm run sell -- --model qwen3.5:4b --reasoning none --price-xlm 0.0002'],
              ['Buy via MCP: Claude Code, Claude Desktop, Cursor', `claude mcp add paypulse -e PAYPULSE_API_URL=${apiOrigin} \\\n  -e PAYPULSE_MAX_SPEND_PER_CALL=0.3 -- npx --prefix backend tsx cli/paypulse-mcp.ts`],
              ['Buy via the OpenAI SDK or any OpenAI-compatible client', `PAYPULSE_API_URL=${apiOrigin} npx --prefix backend tsx cli/paypulse-proxy.ts\n\nnew OpenAI({ baseURL: 'http://127.0.0.1:8788/v1', apiKey: 'unused' })`],
            ].map(([label, code]) => (
              <div key={label} className="rounded-xl border border-white/[0.08] bg-[#0b0f13]">
                <p className="border-b border-white/[0.08] px-4 py-2.5 text-xs font-medium text-slate-300">{label}</p>
                <pre className="overflow-x-auto px-4 py-3 font-mono text-[12px] leading-5 text-teal-50/90">{code}</pre>
              </div>
            ))}
            <p className="text-xs leading-5 text-slate-500">
              Verified live on Testnet: an unmodified <code className="font-mono">openai</code> SDK agent bought an answer from a laptop running Ollama, and one transaction{' '}
              <a className="text-teal-100 underline decoration-teal-100/30 underline-offset-4" href="https://stellar.expert/explorer/testnet/tx/5bf3162967555b478d06fd66acfd685b4abb40ed15dfa56603a9156f701788c8" target="_blank" rel="noreferrer">paid the seller</a>.
            </p>
          </div>
        </section>

        {/* Proof */}
        <section id="proof" className={`${sectionWrap} py-16 sm:py-20 lg:py-24`}>
          <h2 className="font-serif text-4xl tracking-[-0.02em] sm:text-5xl">Running on Stellar Testnet, with a real model.</h2>
          <div className="mt-8 overflow-x-auto rounded-xl border border-white/[0.08]">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="text-xs text-slate-400">
                <tr className="border-b border-white/[0.08]">
                  <th className="px-4 py-3 font-medium">Run</th>
                  <th className="px-4 py-3 font-medium">Paid</th>
                  <th className="px-4 py-3 font-medium">Refunded</th>
                  <th className="px-4 py-3 font-medium">Transactions</th>
                </tr>
              </thead>
              <tbody>
                {RUNS.map((r) => (
                  <tr key={r.open} className="border-b border-white/[0.05] last:border-0">
                    <td className="px-4 py-3 text-slate-200">{r.label}</td>
                    <td className="px-4 py-3 font-mono-tabular text-teal-100">{r.paid}</td>
                    <td className="px-4 py-3 font-mono-tabular text-emerald-300">{r.refunded}</td>
                    <td className="px-4 py-3 text-xs">
                      <a className="text-slate-300 underline decoration-white/20 underline-offset-4 hover:text-white" href={`${EXPLORER}/tx/${r.open}`} target="_blank" rel="noreferrer">open</a>
                      {' · '}
                      <a className="text-slate-300 underline decoration-white/20 underline-offset-4 hover:text-white" href={`${EXPLORER}/tx/${r.settle}`} target="_blank" rel="noreferrer">settle</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-10 flex flex-wrap items-center justify-between gap-6">
            <p className="max-w-xl text-sm leading-6 text-slate-400">
              Contract{' '}
              {contractHref ? (
                <a className="font-mono-tabular text-teal-100 underline decoration-teal-200/40 underline-offset-4" href={contractHref} target="_blank" rel="noreferrer">{truncateMiddle(health?.contractId ?? '', 6, 4)}</a>
              ) : 'loading…'}
              {' '}· MPP factory{' '}
              <a className="font-mono-tabular text-teal-100 underline decoration-teal-200/40 underline-offset-4" href={`${EXPLORER}/contract/CDU6FQNPABNAAFKYZNZVRVNTWUOIDQXW52DN4LOMDOP3K62P3OSGXPX4`} target="_blank" rel="noreferrer">CDU6FQ…PX4</a>
              . Testnet only, not audited.
            </p>
            <button type="button" onClick={onOpenConsole} className={primaryBtn}>Run it yourself</button>
          </div>
        </section>
      </main>

      <footer className="border-t border-white/[0.08]">
        <div className={`${sectionWrap} flex flex-col gap-3 py-5 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between`}>
          <span>PayPulse · Built on Stellar for Stellar Hacks: Full Orbit</span>
          <span>Client-held keys · Per-token billing · One-transaction settlement</span>
        </div>
      </footer>
    </div>
  );
}
