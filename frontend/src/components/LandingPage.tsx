import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, Copy, RotateCw } from 'lucide-react';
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
const REPO = 'https://github.com/kaverimeshram/paypulse';
const wrap = 'mx-auto w-full max-w-[1200px] px-4 sm:px-8 lg:px-12';
const display = "font-['Instrument_Serif',ui-serif,Georgia,serif] font-normal";

const STATS = [
  { value: '2', label: 'transactions per answer, however long it streams' },
  { value: '5', label: 'chunks at most between payments' },
  { value: '0', label: 'accounts, API keys or cards' },
  { value: '100%', label: 'of what you didn’t use comes back' },
];

const PROBLEMS = [
  {
    figure: '79%',
    line: 'of tokens on OpenRouter are bought by agents, not people.',
    source: 'OpenRouter, State of AI 2026',
    href: 'https://openrouter.ai/state-of-ai',
  },
  {
    figure: '$1,600',
    line: 'in prepaid credits one developer lost when they expired.',
    source: 'OpenAI developer forum',
    href: 'https://community.openai.com/t/i-feel-scammed-paid-1-600-in-openai-api-credits-just-0-28-used-then-gone-the-expiry-was-never-communicated-to-me-at-any-point/1403086',
  },
  {
    figure: '$0.30',
    line: 'card fee on an answer that costs a fraction of a cent.',
    source: 'Stripe US pricing',
    href: 'https://stripe.com/pricing',
  },
];

const STEPS = [
  { title: 'Lock a cap', body: 'The agent puts a small deposit into a Soroban payment channel. That deposit is the most it can ever spend.' },
  { title: 'Pay as it streams', body: 'Every five chunks, the agent signs a running total for what it received. No signature, no more words.' },
  { title: 'Settle once', body: 'One transaction pays the provider for exactly what was delivered and sends the rest back.' },
];

const RUNS = [
  { label: 'Stopped by the buyer at 75 chunks', paid: '0.0075 XLM', back: '0.4925 XLM', open: 'd36fcaf57e04e0105b63790ba26a3c02bd92b5ee51dcd3db98e939992e74a11f', settle: '0daaaecca366415ff549640ef404dae92074b1311b2d3200a2d39d1cab52be9c' },
  { label: 'MPP channel mode, 30 chunks', paid: '0.0030 XLM', back: '0.4970 XLM', open: '105ac4a255de24b3b5e5006648f8c1849f9593d536bbc055a4c0409a7a23a81c', settle: 'f644e10567685ef1a9f3c2da3b7a0d33bc532e3ec36714bfe4f275a987a938ff' },
  { label: 'USDC, stopped at 25 chunks', paid: '$0.0005', back: '$0.0495', open: '0bdb4fc13ac7799d4c7275cd462204a4be9bc58fcbcfe34202f45469425de0bf', settle: 'e8aa7137676879e73b3d153a8c2f7e8733ac4c1a5237f0ce95068f7d5dee0a51' },
];

/** A dust cloud of teal particles gathered along a heartbeat line. Static when the viewer prefers reduced motion. */
function PulseField({ center = 0.55 }: { center?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let w = 0, h = 0, raf = 0;
    let seed = 7; // seeded so the field looks the same on every load
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) / 2;
    // one heartbeat per width: flat, small dip, tall spike, deep dip, back to flat
    const beat = (x: number) => {
      const p = (x - 0.58) / 0.16;
      if (p < 0 || p > 1) return 0;
      if (p < 0.2) return -p * 0.9;
      if (p < 0.45) return -0.18 + (p - 0.2) * 4.7;
      if (p < 0.7) return 1.0 - (p - 0.45) * 6.2;
      return -0.55 + (p - 0.7) * 1.83;
    };
    const core = Array.from({ length: 3600 }, () => ({ x: rnd(), off: gauss(), a: 0.35 + rnd() * 0.65, s: rnd() < 0.06 ? 2 : 1.2, ph: rnd() * 6.28, v: 0.5 + rnd() }));
    const haze = Array.from({ length: 900 }, () => ({ x: rnd(), off: gauss() * 4, a: 0.08 + rnd() * 0.25, s: 1, ph: rnd() * 6.28, v: 0.3 + rnd() * 0.5 }));
    const resize = () => {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = r.width; h = r.height;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const draw = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      const mid = h * center, amp = h * 0.36, spread = Math.max(10, h * 0.035);
      const k = still ? 0 : t / 1000;
      for (const set of [haze, core]) {
        for (const d of set) {
          const x = (d.x + k * 0.006 * d.v) % 1;
          const b = beat(x);
          const y = mid - b * amp + d.off * spread * (1 + Math.abs(b) * 1.6);
          const tw = still ? 1 : 0.7 + 0.3 * Math.sin(k * 1.4 * d.v + d.ph);
          const edge = Math.min(1, x * 5, (1 - x) * 5);
          ctx.fillStyle = `rgba(117, 214, 194, ${(d.a * tw * edge).toFixed(3)})`;
          ctx.fillRect(x * w, y, d.s, d.s);
        }
      }
      if (!still) raf = requestAnimationFrame(draw);
    };
    resize();
    const ro = new ResizeObserver(() => { resize(); if (still) draw(0); });
    ro.observe(canvas);
    raf = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [center]);
  return <canvas ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />;
}

function PillButton({ children, onClick, href, variant = 'solid' }: { children: React.ReactNode; onClick?: () => void; href?: string; variant?: 'solid' | 'ghost' }) {
  const cls =
    variant === 'solid'
      ? 'group inline-flex min-h-12 items-center gap-3 rounded-full bg-[#f4f7f6] py-1.5 pl-5 pr-1.5 text-sm font-medium text-[#0a0d10] transition-colors hover:bg-white'
      : 'group inline-flex min-h-12 items-center gap-3 rounded-full border border-white/25 py-1.5 pl-5 pr-1.5 text-sm font-medium text-slate-100 transition-colors hover:border-white/50';
  const dot = (
    <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#75d6c2] text-[#0a0d10] transition-transform group-hover:translate-x-0.5">
      {href ? <ArrowUpRight className="h-4 w-4" aria-hidden="true" /> : <ArrowRight className="h-4 w-4" aria-hidden="true" />}
    </span>
  );
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" className={cls}>{children}{dot}</a>
  ) : (
    <button type="button" onClick={onClick} className={cls}>{children}{dot}</button>
  );
}

function CodeCard({ label, code }: { label: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="min-w-0 rounded-2xl border border-white/10 bg-[#0d1115]">
      <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-2.5">
        <p className="text-xs font-medium text-slate-300">{label}</p>
        <button
          type="button"
          onClick={() => { void navigator.clipboard?.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}
          className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 text-xs text-slate-400 hover:bg-white/5 hover:text-slate-100"
          aria-label={`Copy: ${label}`}
        >
          {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto px-4 py-4 font-mono text-[12.5px] leading-6 text-teal-50/90">{code}</pre>
    </div>
  );
}

export function LandingPage({ backendStatus, health, onRetry, onOpenConsole }: LandingPageProps) {
  const apiOrigin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:8787';
  const contractHref = health?.contractId ? `${EXPLORER}/contract/${health.contractId}` : null;
  const statusLabel =
    backendStatus === 'checking' ? 'Connecting' : backendStatus === 'offline' ? 'Service offline' : health?.mode === 'testnet-live' ? 'Live on Stellar Testnet' : 'Sandbox mode';

  return (
    <div className="landing-page min-h-dvh bg-black text-slate-100">
      <header className="sticky top-0 z-20 border-b border-white/[0.06] bg-black/70 backdrop-blur-md">
        <div className={`${wrap} flex h-16 items-center justify-between gap-4`}>
          <a href="/" className="inline-flex min-h-11 items-center gap-2.5" aria-label="PayPulse home">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#75d6c2] text-[#0a0d10]">
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2 12h4l2.5-6 4 12 3-8 2 2H22" />
              </svg>
            </span>
            <span className="text-[15px] font-semibold tracking-tight">PayPulse</span>
          </a>
          <nav aria-label="Main navigation" className="flex items-center gap-1 sm:gap-6">
            <a href="#how" className="hidden min-h-11 items-center text-sm text-slate-400 hover:text-white md:inline-flex">How it works</a>
            <a href="#build" className="hidden min-h-11 items-center text-sm text-slate-400 hover:text-white md:inline-flex">Build</a>
            <a href="#proof" className="hidden min-h-11 items-center text-sm text-slate-400 hover:text-white md:inline-flex">Proof</a>
            <a href={REPO} target="_blank" rel="noreferrer" className="hidden min-h-11 items-center text-sm text-slate-400 hover:text-white sm:inline-flex">GitHub</a>
            <button type="button" onClick={onOpenConsole} className="ml-2 inline-flex min-h-10 items-center rounded-full bg-[#f4f7f6] px-4 text-sm font-medium text-[#0a0d10] hover:bg-white">
              Try the demo
            </button>
          </nav>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="relative overflow-hidden">
          <div className="absolute inset-x-0 bottom-0 h-[30%] md:inset-0 md:h-auto md:[mask-image:linear-gradient(to_right,transparent_38%,black_72%)]"><PulseField center={0.56} /></div>
          <div className={`${wrap} relative flex min-h-[calc(100dvh-4rem)] flex-col justify-center py-20`}>
            <p className="inline-flex items-center gap-2 text-sm text-slate-300">
              <span className={`h-2 w-2 rounded-full ${backendStatus === 'online' ? 'bg-emerald-400' : backendStatus === 'checking' ? 'bg-amber-300' : 'bg-red-400'}`} aria-hidden="true" />
              {statusLabel}
              {backendStatus === 'offline' && (
                <button type="button" onClick={onRetry} className="ml-2 inline-flex min-h-8 items-center gap-1.5 rounded-full border border-white/20 px-3 text-xs hover:bg-white/10">
                  <RotateCw className="h-3 w-3" aria-hidden="true" /> Retry
                </button>
              )}
            </p>
            <h1 className={`${display} mt-6 max-w-[11ch] text-[clamp(3.4rem,9vw,7.5rem)] leading-[0.95] tracking-[-0.02em] text-white`}>
              Pay for AI by the word.
            </h1>
            <p className="mt-7 max-w-[34rem] text-lg leading-8 text-slate-300">
              Agents pay for each answer as it streams, from a capped Stellar payment channel. Stop anytime. Pay only for what arrived.
            </p>
            <div className="mt-10 flex flex-wrap items-center gap-3">
              <PillButton onClick={onOpenConsole}>Try the live demo</PillButton>
              <PillButton href={REPO} variant="ghost">View on GitHub</PillButton>
            </div>
          </div>
        </section>

        {/* Stats */}
        <section className="border-y border-white/[0.08]">
          <dl className={`${wrap} grid grid-cols-2 lg:grid-cols-4`}>
            {STATS.map((s, i) => (
              <div key={s.label} className={`py-10 pr-6 ${i % 2 === 1 ? 'pl-6 border-l border-white/[0.08]' : ''} ${i >= 2 ? 'border-t border-white/[0.08] lg:border-t-0' : ''} ${i === 2 ? 'lg:border-l lg:pl-6' : ''} ${i === 3 ? '' : ''}`}>
                <dt className="sr-only">{s.label}</dt>
                <dd className={`${display} text-6xl leading-none text-white`}>{s.value}</dd>
                <dd className="mt-3 max-w-[15rem] text-sm leading-6 text-slate-400">{s.label}</dd>
              </div>
            ))}
          </dl>
        </section>

        {/* Problem */}
        <section className={`${wrap} py-24 sm:py-32`}>
          <h2 className={`${display} max-w-[16ch] text-[clamp(2.6rem,5.5vw,4.5rem)] leading-[1.02] tracking-[-0.01em]`}>
            Agents became the buyers. Billing never changed.
          </h2>
          <p className="mt-6 max-w-[36rem] text-lg leading-8 text-slate-400">
            To buy one answer, an agent still needs an account, a card and credits paid upfront.
          </p>
          <ul className="mt-14 grid gap-px overflow-hidden rounded-2xl border border-white/10 bg-white/10 md:grid-cols-3">
            {PROBLEMS.map((p) => (
              <li key={p.figure} className="flex flex-col bg-black p-7 sm:p-8">
                <p className={`${display} text-6xl leading-none text-[#75d6c2]`}>{p.figure}</p>
                <p className="mt-5 flex-1 text-base leading-7 text-slate-200">{p.line}</p>
                <a href={p.href} target="_blank" rel="noreferrer" className="mt-6 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-200">
                  {p.source} <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                </a>
              </li>
            ))}
          </ul>
        </section>

        {/* How it works */}
        <section id="how" className="scroll-mt-16 border-t border-white/[0.08] bg-[#050708]">
          <div className={`${wrap} py-24 sm:py-32`}>
            <p className="text-sm text-[#75d6c2]">How it works</p>
            <h2 className={`${display} mt-3 max-w-[18ch] text-[clamp(2.6rem,5.5vw,4.5rem)] leading-[1.02]`}>
              Like a taxi meter, settled on Stellar.
            </h2>
            <ol className="mt-16 grid gap-10 md:grid-cols-3 md:gap-8">
              {STEPS.map((s, i) => (
                <li key={s.title} className="border-t border-white/15 pt-6">
                  <span className="font-mono-tabular text-sm text-[#75d6c2]">0{i + 1}</span>
                  <h3 className="mt-4 text-xl font-semibold tracking-tight text-white">{s.title}</h3>
                  <p className="mt-3 text-base leading-7 text-slate-400">{s.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Build */}
        <section id="build" className={`${wrap} scroll-mt-16 py-24 sm:py-32`}>
          <div className="grid gap-12 lg:grid-cols-[0.85fr_1.15fr] lg:gap-16">
            <div>
              <p className="text-sm text-[#75d6c2]">Build with it</p>
              <h2 className={`${display} mt-3 text-[clamp(2.6rem,5.5vw,4.5rem)] leading-[1.02]`}>No new code on either side.</h2>
              <p className="mt-6 max-w-[30rem] text-lg leading-8 text-slate-400">
                Agents buy through an MCP tool or any OpenAI SDK. Anyone with a model sells with one command, even from a laptop.
              </p>
              <p className="mt-6 max-w-[30rem] text-sm leading-6 text-slate-500">
                Keys stay on each side's machine. Spend caps live outside the model, so a prompt can't raise them.
              </p>
            </div>
            <div className="min-w-0 space-y-4">
              <CodeCard label="Buy from an agent: MCP tool" code={`claude mcp add paypulse \\\n  -e PAYPULSE_API_URL=${apiOrigin} \\\n  -e PAYPULSE_MAX_SPEND_PER_CALL=0.3 \\\n  -- npx --prefix backend tsx cli/paypulse-mcp.ts`} />
              <CodeCard label="Buy from any OpenAI SDK" code={`new OpenAI({ baseURL: 'http://127.0.0.1:8788/v1', apiKey: 'unused' })`} />
              <CodeCard label="Sell any model, here Ollama on a laptop" code="npm run sell -- --model qwen3.5:4b --price-xlm 0.0002" />
            </div>
          </div>
        </section>

        {/* Proof */}
        <section id="proof" className="scroll-mt-16 border-t border-white/[0.08] bg-[#050708]">
          <div className={`${wrap} py-24 sm:py-32`}>
            <p className="text-sm text-[#75d6c2]">Proof</p>
            <h2 className={`${display} mt-3 max-w-[18ch] text-[clamp(2.6rem,5.5vw,4.5rem)] leading-[1.02]`}>Real answers, real settlements.</h2>
            <p className="mt-6 max-w-[34rem] text-lg leading-8 text-slate-400">Every run below streamed a real model on Stellar Testnet and settled in one transaction.</p>
            <div className="mt-12 overflow-x-auto rounded-2xl border border-white/10">
              <table className="w-full min-w-[600px] text-left text-sm">
                <thead className="text-xs text-slate-500">
                  <tr className="border-b border-white/10">
                    <th className="px-5 py-4 font-medium">Run</th>
                    <th className="px-5 py-4 font-medium">Paid</th>
                    <th className="px-5 py-4 font-medium">Sent back</th>
                    <th className="px-5 py-4 font-medium">On the explorer</th>
                  </tr>
                </thead>
                <tbody>
                  {RUNS.map((r) => (
                    <tr key={r.open} className="border-b border-white/[0.06] last:border-0">
                      <td className="px-5 py-4 text-slate-200">{r.label}</td>
                      <td className="px-5 py-4 font-mono-tabular text-white">{r.paid}</td>
                      <td className="px-5 py-4 font-mono-tabular text-[#75d6c2]">{r.back}</td>
                      <td className="px-5 py-4 text-xs">
                        <a className="text-slate-300 underline decoration-white/20 underline-offset-4 hover:text-white" href={`${EXPLORER}/tx/${r.open}`} target="_blank" rel="noreferrer">open</a>
                        {' · '}
                        <a className="text-slate-300 underline decoration-white/20 underline-offset-4 hover:text-white" href={`${EXPLORER}/tx/${r.settle}`} target="_blank" rel="noreferrer">settle</a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-6 text-sm text-slate-500">
              Contract{' '}
              {contractHref ? (
                <a className="font-mono-tabular text-slate-300 underline decoration-white/20 underline-offset-4 hover:text-white" href={contractHref} target="_blank" rel="noreferrer">{truncateMiddle(health?.contractId ?? '', 6, 4)}</a>
              ) : 'loading'}
              {' · '}MPP factory{' '}
              <a className="font-mono-tabular text-slate-300 underline decoration-white/20 underline-offset-4 hover:text-white" href={`${EXPLORER}/contract/CDU6FQNPABNAAFKYZNZVRVNTWUOIDQXW52DN4LOMDOP3K62P3OSGXPX4`} target="_blank" rel="noreferrer">CDU6FQ…PX4</a>
              {' · '}Testnet only, not audited.
            </p>
          </div>
        </section>

        {/* Closing call to action */}
        <section className="relative overflow-hidden border-t border-white/[0.08]">
          <div className="absolute inset-0 opacity-50 [mask-image:radial-gradient(ellipse_at_center,transparent_25%,black_75%)]"><PulseField center={0.5} /></div>
          <div className={`${wrap} relative flex flex-col items-center py-28 text-center sm:py-36`}>
            <h2 className={`${display} max-w-[14ch] text-[clamp(2.8rem,6vw,5rem)] leading-[1.0]`}>Watch it pay by the word.</h2>
            <p className="mt-5 max-w-[28rem] text-lg leading-8 text-slate-300">No wallet needed. We fund a Testnet account for you.</p>
            <div className="mt-10"><PillButton onClick={onOpenConsole}>Start a live stream</PillButton></div>
          </div>
        </section>
      </main>

      <footer className="border-t border-white/[0.08]">
        <div className={`${wrap} flex flex-col gap-3 py-8 text-sm text-slate-500 sm:flex-row sm:items-center sm:justify-between`}>
          <span>PayPulse · Built on Stellar</span>
          <span className="flex gap-5">
            <a className="hover:text-slate-200" href={REPO} target="_blank" rel="noreferrer">GitHub</a>
            <a className="hover:text-slate-200" href={`${REPO}/blob/main/LICENSE`} target="_blank" rel="noreferrer">MIT license</a>
          </span>
        </div>
      </footer>
    </div>
  );
}
