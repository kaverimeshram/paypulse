import { RotateCw } from 'lucide-react';
import { formatMoney, truncateMiddle } from '../api';
import type { AssetMeta, HealthInfo } from '../types';

type BackendStatus = 'checking' | 'online' | 'offline';

interface LandingPageProps {
  backendStatus: BackendStatus;
  health: HealthInfo | null;
  assets: AssetMeta[];
  onRetry: () => void;
  onOpenConsole: () => void;
}

function StatusLine({ status, mode }: { status: BackendStatus; mode: HealthInfo['mode'] | undefined }) {
  const label =
    status === 'checking'
      ? 'Reading service'
      : status === 'offline'
        ? 'Service offline'
        : mode === 'testnet-live'
          ? 'Testnet live'
          : 'Testnet sandbox';

  return (
    <span className="inline-flex items-center gap-2 text-xs">
      <span
        className={`h-2 w-2 rounded-full ${status === 'online' ? 'bg-emerald-400' : status === 'checking' ? 'bg-amber-300' : 'bg-red-400'}`}
        aria-hidden="true"
      />
      <span>{label}</span>
    </span>
  );
}

export function LandingPage({
  backendStatus,
  health,
  assets,
  onRetry,
  onOpenConsole,
}: LandingPageProps) {
  const quoteAsset = assets[0];
  const contractHref = health?.contractId
    ? `https://stellar.expert/explorer/${health.network.includes('testnet') ? 'testnet' : 'public'}/contract/${health.contractId}`
    : null;

  return (
    <div className="landing-page min-h-dvh bg-[#0b0e12] text-slate-100">
      <header className="mx-auto flex w-full max-w-[1320px] items-center justify-between gap-5 border-b border-white/[0.08] px-5 py-4 sm:px-8 lg:px-12">
        <a href="/" className="group inline-flex min-h-11 items-center gap-3" aria-label="PayPulse home">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-teal-200/20 bg-teal-200/[0.08] text-teal-200">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 12h4l2.5-6 4 12 3-8 2 2H22" />
            </svg>
          </span>
          <span className="text-sm font-semibold tracking-tight">PayPulse</span>
        </a>

        <nav aria-label="Main navigation" className="flex items-center gap-5 sm:gap-8">
          <a href="#mechanics" className="hidden min-h-11 items-center text-sm text-slate-400 transition-colors hover:text-slate-100 sm:inline-flex">Payment flow</a>
          <button type="button" onClick={onOpenConsole} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-teal-200 px-4 text-sm font-semibold text-[#0b1513] transition-colors hover:bg-teal-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-200">
            Open console
          </button>
        </nav>
      </header>

      <main>
        <section className="mx-auto grid w-full max-w-[1320px] gap-12 px-5 pb-20 pt-12 sm:px-8 sm:pb-28 sm:pt-16 lg:grid-cols-[1.08fr_0.92fr] lg:items-center lg:gap-16 lg:px-12 lg:pb-32 lg:pt-20">
          <div className="max-w-[690px]">
            <div className="mb-7 flex flex-wrap items-center gap-x-4 gap-y-2 text-slate-400">
              <StatusLine status={backendStatus} mode={health?.mode} />
              <span className="text-xs text-slate-500">·</span>
              <span className="text-xs text-slate-400">Client-signed Soroban channels</span>
            </div>
            <h1 className="max-w-[720px] font-serif text-[clamp(3.25rem,7.4vw,6.5rem)] leading-[0.93] tracking-[-0.03em] text-[#eef3ee]">
              A verifiable bill for streamed AI.
            </h1>
            <p className="mt-7 max-w-[560px] text-base leading-7 text-slate-300 sm:text-lg sm:leading-8">
              Buyers lock a bounded XLM or USDC float on Soroban and sign rolling Ed25519 vouchers from their own client key. If signatures stop, streaming halts. One atomic close settles usage and refunds the rest.
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-4">
              <button type="button" onClick={onOpenConsole} className="inline-flex min-h-12 items-center gap-3 rounded-lg bg-teal-200 px-5 text-sm font-semibold text-[#0b1513] transition-colors hover:bg-teal-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-200">
                Try a metered stream
              </button>
              <a href="#mechanics" className="inline-flex min-h-12 items-center gap-2 px-2 text-sm font-medium text-slate-400 transition-colors hover:text-slate-100">
                See how it settles
              </a>
            </div>
            <div className="mt-12 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-white/[0.1] pt-5 text-xs text-slate-400">
              <span>Verified Testnet SAC assets</span>
              {assets.length > 0 ? assets.map((asset) => (
                <span key={asset.symbol} className="font-mono-tabular text-teal-100">{asset.symbol}</span>
              )) : <span>{backendStatus === 'checking' ? 'Loading asset list' : 'Asset list unavailable'}</span>}
            </div>
          </div>

          <aside className="relative mx-auto w-full max-w-[560px] lg:mr-0" aria-label="Live PayPulse service readout">
            <div className="rounded-xl border border-white/[0.1] bg-[#11161c] p-5 text-slate-100 sm:p-7">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/15 pb-5">
                <div>
                  <h2 className="font-serif text-2xl tracking-tight">Channel protocol</h2>
                </div>
                {backendStatus === 'offline' ? (
                  <button type="button" onClick={onRetry} className="inline-flex min-h-10 items-center gap-2 rounded-md border border-white/20 px-3 text-xs text-slate-200 transition-colors hover:bg-white/10">
                    <RotateCw className="h-3.5 w-3.5" aria-hidden="true" /> Check service
                  </button>
                ) : <StatusLine status={backendStatus} mode={health?.mode} />}
              </div>

              <dl className="grid grid-cols-2 border-b border-white/[0.1] py-4 text-sm">
                <div className="border-r border-white/15 pr-4">
                  <dt className="text-xs text-slate-400">Custody model</dt>
                  <dd className="mt-2 font-medium text-teal-100">Client-signed keys</dd>
                </div>
                <div className="pl-4">
                  <dt className="text-xs text-slate-400">Mode</dt>
                  <dd className="mt-2 font-medium">{health ? (health.mode === 'testnet-live' ? 'Live testnet' : 'Sandbox') : '—'}</dd>
                </div>
              </dl>

              <div className="grid grid-cols-[1fr_auto] items-end gap-4 border-b border-white/[0.1] py-5">
                <div>
                  <p className="text-xs text-slate-400">Rate per chunk</p>
                  <p className="mt-2 font-mono-tabular text-2xl tracking-tight text-teal-100 sm:text-3xl">
                    {quoteAsset ? formatMoney(quoteAsset.pricePerToken, quoteAsset.currencySign, 5, quoteAsset.symbol) : '—'}
                  </p>
                </div>
                <p className="pb-1 font-mono-tabular text-xs text-slate-400">{quoteAsset ? `${quoteAsset.symbol} / chunk` : 'Waiting for API'}</p>
              </div>

              <dl className="grid grid-cols-2 gap-5 py-5 text-sm">
                <div>
                  <dt className="text-xs text-slate-400">Backpressure gate</dt>
                  <dd className="mt-2 font-mono-tabular text-lg">{health ? `Every ${health.voucherIntervalTokens} chunks` : '—'}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-400">Soroban contract</dt>
                  {contractHref ? (
                    <dd className="mt-2"><a href={contractHref} target="_blank" rel="noreferrer" className="font-mono-tabular text-sm text-teal-100 underline decoration-teal-200/50 underline-offset-4 hover:text-white">{truncateMiddle(health?.contractId ?? '', 6, 4)}</a></dd>
                  ) : <dd className="mt-2 font-mono-tabular text-sm">{backendStatus === 'checking' ? 'Reading…' : 'Not configured'}</dd>}
                </div>
              </dl>

            </div>
          </aside>
        </section>

        <section id="mechanics" className="border-y border-white/[0.08] bg-[#10151a]">
          <div className="mx-auto w-full max-w-[1320px] px-5 py-16 sm:px-8 sm:py-20 lg:px-12 lg:py-24">
            <div className="grid gap-8 lg:grid-cols-[0.62fr_1.38fr] lg:gap-16">
              <div>
                <h2 className="max-w-sm font-serif text-4xl leading-[1.02] tracking-[-0.02em] sm:text-5xl">Client-authorized spend, settled once.</h2>
              </div>
              <ol className="divide-y divide-white/[0.08] border-y border-white/[0.08]">
                <li className="grid gap-3 py-5 sm:grid-cols-[64px_1fr_1.1fr] sm:items-start sm:gap-5 sm:py-6">
                  <span className="font-mono-tabular text-xs text-teal-100/70">01</span>
                  <h3 className="text-sm font-semibold">Sign escrow on-chain</h3>
                  <p className="text-sm leading-6 text-slate-400">Your browser or CLI signs `open_channel_with_key` directly, locking XLM or USDC and binding your local Ed25519 voucher key.</p>
                </li>
                <li className="grid gap-3 py-5 sm:grid-cols-[64px_1fr_1.1fr] sm:items-start sm:gap-5 sm:py-6">
                  <span className="font-mono-tabular text-xs text-teal-100/70">02</span>
                  <h3 className="text-sm font-semibold">Authorize chunks via backpressure</h3>
                  <p className="text-sm leading-6 text-slate-400">Every 5 chunks, the client signs a 75-byte `PAYPULSE_V1` commitment. Without a valid signature, the stream halts immediately.</p>
                </li>
                <li className="grid gap-3 py-5 sm:grid-cols-[64px_1fr_1.1fr] sm:items-start sm:gap-5 sm:py-6">
                  <span className="font-mono-tabular text-xs text-teal-100/70">03</span>
                  <h3 className="text-sm font-semibold">Reconcile and settle</h3>
                  <p className="text-sm leading-6 text-slate-400">One Soroban close verifies the highest-nonce signature, pays the provider, refunds unused stroops, and records the full usage receipt.</p>
                </li>
              </ol>
            </div>
          </div>
        </section>

        <section className="mx-auto grid w-full max-w-[1320px] gap-8 px-5 py-16 sm:px-8 sm:py-20 lg:grid-cols-[1fr_auto] lg:items-end lg:px-12 lg:py-24">
          <div>
            <h2 className="max-w-2xl font-serif text-4xl leading-[1.03] tracking-[-0.025em] sm:text-6xl">Verify every chunk before it settles.</h2>
          </div>
          <button type="button" onClick={onOpenConsole} className="inline-flex min-h-12 items-center justify-center justify-self-start rounded-lg bg-teal-200 px-5 text-sm font-semibold text-[#0b1513] transition-colors hover:bg-teal-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-200 lg:justify-self-end">
            Open the console
          </button>
        </section>
      </main>

      <footer className="border-t border-white/[0.08]">
        <div className="mx-auto flex max-w-[1320px] flex-col gap-3 px-5 py-5 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-8 lg:px-12">
          <span>PayPulse · Stellar Soroban</span>
          <span>Client-signed PAYPULSE_V1 commitments · Atomic close</span>
        </div>
      </footer>
    </div>
  );
}
