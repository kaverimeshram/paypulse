import { AlertTriangle, Check, Copy, FlaskConical, KeyRound, Play, Square, Terminal, Timer } from 'lucide-react';
import { Fragment, useState, type ReactNode } from 'react';
import { truncateMiddle, type ApiErrorDetails } from '../api';
import type { AssetSymbol, ChannelStatus, UpstreamUsage } from '../types';

const EXAMPLE_PROMPTS = [
  {
    label: 'Prepaid risk',
    text: 'In 3 short bullets: why is prepaid-credit billing risky for AI agents that call LLM APIs?',
  },
  {
    label: 'Payment channels',
    text: 'Explain how a one-way payment channel works, in 4 short steps, for someone new to crypto.',
  },
  {
    label: 'Agent spending caps',
    text: 'Why do autonomous AI agents need hard spending caps and instant cutoffs when calling LLM APIs?',
  },
];

interface StreamWorkspaceProps {
  prompt: string;
  onPromptChange: (value: string) => void;
  depositAmount: number;
  onDepositAmountChange: (value: number) => void;
  asset: AssetSymbol;
  currencySign: string;
  outputText: string;
  tokenCount: number;
  elapsedSeconds: number;
  status: ChannelStatus | 'idle';
  isStreaming: boolean;
  isOpening: boolean;
  isSettling: boolean;
  canStart: boolean;
  canKill: boolean;
  llmSource: 'upstream' | 'simulator';
  llmModel: string;
  upstreamUsage: UpstreamUsage | null;
  buyerAddress: string;
  isCustomSecret: boolean;
  walletKind: 'session' | 'custom' | 'freighter';
  onConnectFreighter: () => void;
  isFriendbotFunded: boolean;
  isFunding: boolean;
  customSecretInput: string;
  onCustomSecretInputChange: (val: string) => void;
  onApplySecret: (secret: string) => void;
  onFundFriendbot: () => void;
  error: ApiErrorDetails | null;
  onStart: () => void;
  onRetrySandbox: () => void;
  onKill: () => void;
}

function renderInline(line: string): ReactNode[] {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded border border-teal-200/20 bg-teal-200/[0.08] px-1.5 py-0.5 font-mono-tabular text-[0.88em] text-teal-100"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function renderFormattedOutput(text: string): ReactNode {
  if (!text) return null;
  const blocks = text.split(/(```[\s\S]*?```)/g);
  return blocks.map((block, blockIdx) => {
    if (block.startsWith('```')) {
      const inner = block.replace(/^```[a-zA-Z]*\n?/, '').replace(/```$/, '');
      return (
        <pre
          key={blockIdx}
          className="my-3 overflow-x-auto rounded-lg border border-white/10 bg-[#080d10] p-3.5 font-mono-tabular text-xs leading-relaxed text-teal-100"
        >
          <code>{inner}</code>
        </pre>
      );
    }

    const lines = block.split('\n');
    return (
      <Fragment key={blockIdx}>
        {lines.map((line, lineIdx) => (
          <Fragment key={lineIdx}>
            {renderInline(line)}
            {lineIdx < lines.length - 1 && <br />}
          </Fragment>
        ))}
      </Fragment>
    );
  });
}

const STATUS_BADGE: Record<
  ChannelStatus | 'idle',
  { label: string; className: string; dotClass: string }
> = {
  idle: {
    label: 'Ready',
    className: 'border-slate-700 bg-slate-800/70 text-slate-300',
    dotClass: 'bg-slate-400',
  },
  open: {
    label: 'Channel open',
    className: 'border-teal-200/30 bg-teal-200/[0.08] text-teal-100',
    dotClass: 'bg-teal-200',
  },
  streaming: {
    label: 'Streaming',
    className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
    dotClass: 'bg-emerald-400 animate-pulse',
  },
  frozen: {
    label: 'Circuit Breaker Frozen',
    className: 'border-red-500/40 bg-red-500/15 text-red-200',
    dotClass: 'bg-red-400',
  },
  settled: {
    label: 'Settled',
    className: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200',
    dotClass: 'bg-emerald-300',
  },
  timeout: {
    label: 'Timed Out',
    className: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
    dotClass: 'bg-amber-400',
  },
};

export function StreamWorkspace({
  prompt,
  onPromptChange,
  depositAmount,
  onDepositAmountChange,
  asset,
  currencySign,
  outputText,
  tokenCount,
  elapsedSeconds,
  status,
  isStreaming,
  isOpening,
  isSettling,
  canStart,
  canKill,
  llmSource,
  llmModel,
  upstreamUsage,
  buyerAddress,
  isCustomSecret,
  walletKind,
  onConnectFreighter,
  isFriendbotFunded,
  isFunding,
  customSecretInput,
  onCustomSecretInputChange,
  onApplySecret,
  onFundFriendbot,
  error,
  onStart,
  onRetrySandbox,
  onKill,
}: StreamWorkspaceProps) {
  const [copiedBuyer, setCopiedBuyer] = useState(false);
  const [showWalletTools, setShowWalletTools] = useState(false);
  const badge = STATUS_BADGE[status];
  const tokensPerSec =
    elapsedSeconds > 0.15 ? (tokenCount / elapsedSeconds).toFixed(1) : '0.0';
  const presets = asset === 'USDC' ? [0.01, 0.05, 0.1, 0.25] : [0.1, 0.5, 1.0, 2.0];

  const handleCopyBuyer = async (addr: string) => {
    try {
      await navigator.clipboard.writeText(addr);
      setCopiedBuyer(true);
      window.setTimeout(() => setCopiedBuyer(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted contexts.
    }
  };

  return (
    <section
      aria-label="Inference prompt and streaming output"
      className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-[#0a0d10] p-5 sm:p-6"
    >
      {/* Pane header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Terminal className="h-4 w-4 text-teal-200" aria-hidden="true" />
          <h2 className="font-['Instrument_Serif'] font-normal text-2xl leading-none text-white">Inference</h2>
          <span
            className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
              llmSource === 'upstream'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-white/10 text-slate-400'
            }`}
          >
            {llmSource === 'upstream' ? `Live LLM (${llmModel})` : 'No AI model connected'}
          </span>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${badge.className}`}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${badge.dotClass}`} aria-hidden="true" />
          <span>{badge.label}</span>
        </span>
      </div>

      {/* Browser buyer key bar */}
      <div className="flex flex-col gap-2 rounded-xl border border-white/[0.08] bg-black/50 px-3.5 py-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-slate-300">
            <KeyRound className="h-3.5 w-3.5 text-teal-200" aria-hidden="true" />
            <span className="text-slate-400">Client buyer:</span>
            <button
              type="button"
              onClick={() => void handleCopyBuyer(buyerAddress)}
              className="font-mono-tabular inline-flex items-center gap-1 rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-xs text-slate-200 hover:border-teal-200/30"
            >
              <span>{truncateMiddle(buyerAddress, 6, 5)}</span>
              {copiedBuyer ? (
                <Check className="h-3 w-3 text-emerald-300" aria-hidden="true" />
              ) : (
                <Copy className="h-3 w-3 text-slate-400" aria-hidden="true" />
              )}
            </button>
            <span className="text-[11px] text-slate-500">
              {walletKind === 'freighter'
                ? 'Freighter'
                : isCustomSecret
                  ? 'custom key'
                  : isFriendbotFunded
                    ? 'Friendbot funded'
                    : 'session key'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {walletKind !== 'freighter' && (
              <button
                type="button"
                disabled={isStreaming}
                onClick={onConnectFreighter}
                className="rounded-full border border-white/15 bg-white/[0.04] px-3 py-1 text-xs font-medium text-slate-100 hover:bg-white/[0.09] disabled:opacity-50"
              >
                Connect Freighter
              </button>
            )}
            {asset === 'XLM' && (
              <button
                type="button"
                disabled={isFunding || isStreaming}
                onClick={onFundFriendbot}
                className="rounded-full border border-teal-200/25 bg-teal-200/[0.07] px-3 py-1 text-xs font-medium text-teal-100 hover:bg-teal-200/[0.13] disabled:opacity-50"
              >
                {isFunding ? 'Funding…' : 'Fund XLM (Friendbot)'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowWalletTools((v) => !v)}
              className="rounded-full border border-white/10 px-3 py-1 text-xs text-slate-400 hover:text-slate-200"
            >
              {showWalletTools ? 'Hide key' : 'Use S... key'}
            </button>
          </div>
        </div>

        {showWalletTools && (
          <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-2">
            <input
              type="password"
              value={customSecretInput}
              onChange={(e) => onCustomSecretInputChange(e.target.value)}
              placeholder="Optional Testnet secret (S...) kept in browser only"
              className="font-mono-tabular min-w-[240px] flex-1 rounded border border-white/10 bg-[#080b0f] px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-600"
            />
            <button
              type="button"
              onClick={() => onApplySecret(customSecretInput)}
              className="rounded bg-white/10 px-2.5 py-1.5 text-xs font-medium text-slate-100 hover:bg-white/15"
            >
              Load locally
            </button>
          </div>
        )}
      </div>

      {/* Prompt input */}
      <div className="space-y-2">
      {llmSource !== 'upstream' && (
        <p role="status" className="rounded-lg border border-amber-300/25 bg-amber-300/[0.06] px-3 py-2 text-xs leading-5 text-amber-100">
          No AI model is connected to this server, so answers are placeholder text and won't reflect your question. Payments, signing and settlement still run for real. To enable real answers, set <code className="font-mono">OPENAI_API_KEY</code> on the server.
        </p>
      )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="prompt-input" className="text-xs font-medium text-slate-300">
            Prompt
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            {EXAMPLE_PROMPTS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                disabled={isStreaming}
                onClick={() => onPromptChange(preset.text)}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-white/10 bg-white/[0.025] px-3 py-1 text-xs text-slate-400 transition-colors hover:border-teal-200/30 hover:text-teal-100 disabled:opacity-50"
              >
                <span>{preset.label}</span>
              </button>
            ))}
          </div>
        </div>

        <textarea
          id="prompt-input"
          rows={3}
          value={prompt}
          disabled={isStreaming}
          onChange={(e) => onPromptChange(e.target.value)}
          className="w-full resize-y rounded-xl border border-white/10 bg-black/50 px-4 py-3.5 text-[15px] leading-relaxed text-slate-100 placeholder:text-slate-600 focus:border-teal-200/50 focus:outline-none disabled:opacity-65"
        />
      </div>

      {/* Deposit float selector + Start / Stop actions */}
      <div className="flex flex-col gap-3 border-y border-white/[0.08] py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <label
            htmlFor="deposit-input"
            className="text-xs font-medium whitespace-nowrap text-slate-400"
          >
            Budget ({asset})
          </label>
          <div className="flex flex-wrap items-center gap-1">
            {presets.map((preset) => {
              const active = Math.abs(depositAmount - preset) < 1e-9;
              return (
                <button
                  key={preset}
                  type="button"
                  disabled={status !== 'idle' && status !== 'settled'}
                  onClick={() => onDepositAmountChange(preset)}
                  className={[
                    'font-mono-tabular min-h-9 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                    active
                      ? 'border-[#75d6c2]/50 bg-[#75d6c2]/15 text-[#c9f3ea]'
                      : 'border-white/10 bg-white/[0.025] text-slate-400 hover:text-slate-200',
                    status !== 'idle' && status !== 'settled'
                      ? 'cursor-not-allowed opacity-55'
                      : 'cursor-pointer',
                  ].join(' ')}
                >
                  {currencySign}
                  {preset.toFixed(2)}
                </button>
              );
            })}
            <input
              id="deposit-input"
              type="number"
              step="0.01"
              min="0.001"
              max="100"
              disabled={status !== 'idle' && status !== 'settled'}
              value={depositAmount}
              onChange={(e) => {
                const val = Number(e.target.value);
                if (Number.isFinite(val) && val > 0) onDepositAmountChange(val);
              }}
              aria-label={`Custom deposit float in ${asset}`}
              className="font-mono-tabular w-20 rounded-full border border-white/10 bg-black/50 px-3 py-1.5 text-xs text-slate-100 disabled:opacity-55"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!canStart || isOpening || isSettling}
            onClick={onStart}
            className="inline-flex min-h-11 whitespace-nowrap flex-1 items-center justify-center gap-2 rounded-full bg-[#f4f7f6] px-5 py-2 text-sm font-semibold text-[#0a0d10] transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-45 sm:flex-initial"
          >
            <Play className="h-4 w-4 fill-current" aria-hidden="true" />
            <span>{isOpening ? 'Signing escrow…' : 'Start Stream'}</span>
          </button>

          <button
            type="button"
            disabled={!canKill}
            onClick={onKill}
            className="inline-flex min-h-11 whitespace-nowrap flex-1 items-center justify-center gap-2 rounded-full border border-red-400/30 bg-red-400/10 px-5 py-2 text-sm font-medium text-red-200 transition-colors hover:bg-red-400/15 disabled:cursor-not-allowed disabled:border-white/10 disabled:bg-white/[0.025] disabled:text-slate-600 sm:flex-initial"
          >
            <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            <span>Stop stream</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className={[
            'flex flex-col gap-2.5 rounded-2xl border px-4 py-3.5 text-xs sm:flex-row sm:items-start sm:justify-between',
            error.canFallbackToSandbox
              ? 'border-amber-500/45 bg-amber-500/10 text-amber-100'
              : 'border-red-500/40 bg-red-500/10 text-red-200',
          ].join(' ')}
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className={`mt-0.5 h-4 w-4 shrink-0 ${
                error.canFallbackToSandbox ? 'text-amber-300' : 'text-red-400'
              }`}
              aria-hidden="true"
            />
            <div className="space-y-1.5">
              <p className="font-medium leading-relaxed">{error.message}</p>
            </div>
          </div>

          {error.canFallbackToSandbox && (
            <button
              type="button"
              disabled={isOpening || isStreaming}
              onClick={onRetrySandbox}
              className="inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-full border border-teal-200/30 bg-teal-200/[0.08] px-3.5 py-1.5 text-xs font-semibold text-teal-100 transition-colors hover:bg-teal-200/[0.14] disabled:opacity-50"
            >
              <FlaskConical className="h-3.5 w-3.5 text-teal-200" aria-hidden="true" />
              <span>Retry in Sandbox</span>
            </button>
          )}
        </div>
      )}

      {/* Live token-by-token output */}
      <div className="flex flex-1 flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-black/50">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-white/[0.02] px-3.5 py-2.5 text-xs text-slate-500">
          <div className="flex flex-wrap items-center gap-4 font-mono-tabular">
            <span className="inline-flex items-center gap-1.5">
              <strong className="text-slate-200">{tokenCount}</strong> chunks
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Timer className="h-3 w-3 text-slate-400" aria-hidden="true" />
              <strong className="text-slate-200">{elapsedSeconds.toFixed(1)}s</strong>
            </span>
            <span>
              <strong className="text-slate-200">{tokensPerSec}</strong> ch/s
            </span>
            {upstreamUsage && (
              <span className="text-emerald-300">
                Upstream usage: <strong>{upstreamUsage.completionTokens}</strong> tok
              </span>
            )}
          </div>
        </div>

        <div className="min-h-[300px] flex-1 overflow-y-auto p-5 text-[15px] leading-7 text-slate-200 sm:min-h-[360px]">
          {outputText ? (
            <div className="whitespace-pre-wrap">
              {renderFormattedOutput(outputText)}
              {isStreaming && <span className="stream-cursor" aria-hidden="true" />}
            </div>
          ) : (
            <div className="flex h-full min-h-[260px] items-center justify-center text-center">
              <p className="max-w-sm text-sm text-slate-400">
                Start a stream to see the response and client-signed vouchers here.
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
