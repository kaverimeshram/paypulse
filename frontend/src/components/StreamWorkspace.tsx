import { AlertTriangle, Check, Copy, FlaskConical, Play, Square, Terminal, Timer, Zap } from 'lucide-react';
import { Fragment, useState, type ReactNode } from 'react';
import { truncateMiddle, type ApiErrorDetails } from '../api';
import type { AssetSymbol, ChannelStatus } from '../types';

const EXAMPLE_PROMPTS = [
  {
    label: 'Voucher rules',
    text: 'Explain how PayPulse signs an Ed25519 voucher after every five delivered tokens. Include the amount, nonce, and signature.',
  },
  {
    label: 'Settlement flow',
    text: 'Trace a Soroban channel settlement. Show how the latest signed voucher pays the provider and returns unused funds to the buyer.',
  },
  {
    label: 'Agent budget',
    text: 'Design an AI agent loop that sets a stablecoin budget, streams a response, and stops before the payment channel runs out.',
  },
];

const DEPOSIT_PRESETS = [0.01, 0.05, 0.1, 0.25];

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
  realLlmEnabled: boolean;
  error: ApiErrorDetails | null;
  onStart: () => void;
  onRetrySandbox: () => void;
  onKill: () => void;
}

/**
 * Lightweight safe renderer for bold (`**...**`), inline code (`` `...` ``),
 * and fenced code blocks (```...```) with zero dangerouslySetInnerHTML.
 */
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
          className="rounded border border-cyan-500/20 bg-cyan-500/10 px-1.5 py-0.5 font-mono-tabular text-[0.88em] text-cyan-200"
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
          className="my-3 overflow-x-auto rounded-xl border border-slate-700/80 bg-[#05070B] p-3.5 font-mono-tabular text-xs leading-relaxed text-cyan-100"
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
    label: 'Channel Open',
    className: 'border-cyan-500/35 bg-cyan-500/10 text-cyan-200',
    dotClass: 'bg-cyan-400',
  },
  streaming: {
    label: 'Streaming Live',
    className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
    dotClass: 'bg-emerald-400 animate-pulse',
  },
  frozen: {
    label: 'Circuit Breaker Frozen',
    className: 'border-red-500/40 bg-red-500/15 text-red-200',
    dotClass: 'bg-red-400',
  },
  settled: {
    label: 'Settled On-Chain',
    className: 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200',
    dotClass: 'bg-cyan-300',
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
  realLlmEnabled,
  error,
  onStart,
  onRetrySandbox,
  onKill,
}: StreamWorkspaceProps) {
  const [copiedBuyer, setCopiedBuyer] = useState(false);
  const badge = STATUS_BADGE[status];
  const tokensPerSec =
    elapsedSeconds > 0.15 ? (tokenCount / elapsedSeconds).toFixed(1) : '0.0';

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
      aria-label="AI inference prompt and streaming output"
      className="flex flex-col gap-5 rounded-xl border border-white/[0.09] bg-[#11161c] p-4 sm:p-5"
    >
      {/* Pane header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-teal-200" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-100">Inference</h2>
          <span className="rounded border border-white/10 px-2 py-0.5 text-[10px] font-medium text-slate-500">
            {realLlmEnabled ? 'Live model' : 'Demo model · 60 to 120 ms/token'}
          </span>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${badge.className}`}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${badge.dotClass}`} aria-hidden="true" />
          <span>{badge.label}</span>
        </span>
      </div>

      {/* Prompt input */}
      <div className="space-y-2">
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
                className="inline-flex min-h-[40px] items-center gap-1 rounded-md border border-white/10 bg-white/[0.025] px-2.5 py-1 text-[11px] text-slate-400 transition-colors hover:border-teal-200/30 hover:text-teal-100 disabled:opacity-50"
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
          placeholder="Enter a prompt. Pay for each token the stream returns."
          className="w-full resize-y rounded-lg border border-white/10 bg-[#0c1015] px-3.5 py-3 text-sm leading-relaxed text-slate-100 placeholder:text-slate-600 focus:border-teal-200/50 focus:outline-none disabled:opacity-65"
        />
      </div>

      {/* Deposit float selector + Start / Kill actions */}
      <div className="flex flex-col gap-3 border-y border-white/[0.08] py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <label
            htmlFor="deposit-input"
            className="text-xs font-medium whitespace-nowrap text-slate-400"
          >
            Budget ({asset})
          </label>
          <div className="flex items-center gap-1">
            {DEPOSIT_PRESETS.map((preset) => {
              const active = Math.abs(depositAmount - preset) < 1e-9;
              return (
                <button
                  key={preset}
                  type="button"
                  disabled={status !== 'idle' && status !== 'settled'}
                  onClick={() => onDepositAmountChange(preset)}
                  className={[
                    'font-mono-tabular min-h-[40px] rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors',
                    active
                      ? 'border-teal-200/35 bg-teal-200/10 text-teal-100'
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
              className="font-mono-tabular w-20 rounded-md border border-white/10 bg-[#0c1015] px-2 py-1.5 text-xs text-slate-100 disabled:opacity-55"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!canStart || isOpening || isSettling}
            onClick={onStart}
            className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-2 rounded-lg bg-teal-200 px-4 py-2 text-sm font-semibold text-[#0b1513] transition-colors hover:bg-teal-100 disabled:cursor-not-allowed disabled:opacity-45 sm:flex-initial"
          >
            <Play className="h-4 w-4 fill-current" aria-hidden="true" />
            <span>{isOpening ? 'Opening…' : 'Start Stream'}</span>
          </button>

          <button
            type="button"
            disabled={!canKill}
            onClick={onKill}
            className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-2 rounded-lg border border-red-400/25 bg-red-400/10 px-4 py-2 text-sm font-medium text-red-200 transition-colors hover:bg-red-400/15 disabled:cursor-not-allowed disabled:border-white/10 disabled:bg-white/[0.025] disabled:text-slate-600 sm:flex-initial"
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
            'flex flex-col gap-2.5 rounded-xl border px-3.5 py-3 text-xs sm:flex-row sm:items-start sm:justify-between',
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
              {error.buyerAddress && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-amber-200/90">
                  <span>Buyer to fund ({error.asset ?? asset}):</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyBuyer(error.buyerAddress!)}
                    className="font-mono-tabular inline-flex items-center gap-1 rounded border border-amber-400/35 bg-amber-950/50 px-1.5 py-0.5 text-[11px] text-amber-100 hover:border-amber-300/70"
                  >
                    <span>{truncateMiddle(error.buyerAddress, 8, 6)}</span>
                    {copiedBuyer ? (
                      <Check className="h-3 w-3 text-emerald-300" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3 w-3 text-amber-300" aria-hidden="true" />
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>

          {error.canFallbackToSandbox && (
            <button
              type="button"
              disabled={isOpening || isStreaming}
              onClick={onRetrySandbox}
              className="inline-flex min-h-[34px] shrink-0 items-center justify-center gap-1.5 rounded-lg border border-cyan-400/50 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-100 transition-colors hover:bg-cyan-500/25 disabled:opacity-50"
            >
              <FlaskConical className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
              <span>Retry in Sandbox simulation</span>
            </button>
          )}
        </div>
      )}

      {/* Live token-by-token output */}
      <div className="flex flex-1 flex-col overflow-hidden rounded-lg border border-white/[0.08] bg-[#0c1015]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-white/[0.02] px-3.5 py-2.5 text-[11px] text-slate-500">
          <div className="flex items-center gap-4 font-mono-tabular">
            <span className="inline-flex items-center gap-1.5">
              <Zap className="h-3 w-3 text-teal-200" aria-hidden="true" />
              <strong className="text-slate-200">{tokenCount}</strong> tokens
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Timer className="h-3 w-3 text-slate-400" aria-hidden="true" />
              <strong className="text-slate-200">{elapsedSeconds.toFixed(1)}s</strong>
            </span>
            <span>
              <strong className="text-slate-200">{tokensPerSec}</strong> tok/s
            </span>
          </div>
          <span className="text-[10px] tracking-wide text-slate-500 uppercase">
            Live output
          </span>
        </div>

        <div className="min-h-[300px] flex-1 overflow-y-auto p-4 text-sm leading-7 text-slate-200 sm:min-h-[360px]">
          {outputText ? (
            <div className="whitespace-pre-wrap">
              {renderFormattedOutput(outputText)}
              {isStreaming && <span className="stream-cursor" aria-hidden="true" />}
            </div>
          ) : (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 text-center text-slate-500">
              <div className="rounded-full border border-slate-800 bg-slate-900/70 p-3">
                <Terminal className="h-5 w-5 text-slate-500" aria-hidden="true" />
              </div>
              <p className="text-sm font-medium text-slate-300">
                Stream output will appear here
              </p>
              <p className="max-w-sm text-xs text-slate-500">
                Start a {currencySign}{depositAmount.toFixed(2)} {asset} channel. A signed voucher
                records usage every five tokens.
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
