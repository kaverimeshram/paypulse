import {
  ArrowRightLeft,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FlaskConical,
  Radio,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { useState } from 'react';
import { formatMoney, truncateMiddle } from '../api';
import type { SettlementReceipt } from '../types';

interface SettlementReceiptCardProps {
  receipt: SettlementReceipt;
  onNewChannel: () => void;
}

export function SettlementReceiptCard({
  receipt,
  onNewChannel,
}: SettlementReceiptCardProps) {
  const [copiedHash, setCopiedHash] = useState(false);
  const isLive = receipt.mode === 'testnet-live';

  const handleCopyHash = async () => {
    try {
      await navigator.clipboard.writeText(receipt.txHash);
      setCopiedHash(true);
      window.setTimeout(() => setCopiedHash(false), 1800);
    } catch {
      // Ignore clipboard failure in restricted contexts.
    }
  };

  return (
    <section
      aria-label="Final settlement receipt"
      className="voucher-enter overflow-hidden rounded-xl border border-teal-200/20 bg-[#11161c]"
    >
      {/* Receipt banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-teal-200/[0.045] px-5 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-teal-200/20 bg-teal-200/10 text-teal-100">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-100">
                Settled in one transaction
              </h2>
              {isLive ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/50 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-200">
                  <Radio className="h-3 w-3 text-emerald-300" aria-hidden="true" />
                  <span>Live Testnet</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/45 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-200">
                  <FlaskConical className="h-3 w-3 text-amber-300" aria-hidden="true" />
                  <span>Sandbox</span>
                </span>
              )}
            </div>
            <div className="mt-1 inline-flex items-center gap-1.5 rounded-md border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-200">
              <span>{receipt.settlementRatioLabel}</span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onNewChannel}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-600/80 bg-slate-900/90 px-3 py-1.5 text-xs font-semibold text-slate-100 transition-colors hover:border-cyan-400/60 hover:text-cyan-100"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>New Channel</span>
        </button>
      </div>

      {/* Metrics grid */}
      <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-white/[0.08] bg-[#0c1015] p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Tokens Delivered
          </div>
          <div className="font-mono-tabular mt-1.5 text-2xl font-semibold text-white">
            {receipt.tokensDelivered.toLocaleString()}
          </div>
          <div className="font-mono-tabular mt-1 text-[11px] text-slate-500">
            in {receipt.elapsedSeconds.toFixed(2)}s
          </div>
        </div>

        <div className="rounded-lg border border-white/[0.08] bg-[#0c1015] p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Provider received
          </div>
          <div className="font-mono-tabular mt-1.5 text-2xl font-semibold text-cyan-300">
            {formatMoney(receipt.earnedAmount, receipt.currencySign, 6)}
          </div>
          <div className="font-mono-tabular mt-1 text-[11px] text-slate-500">
            {receipt.earnedStroops} stroops • {receipt.asset}
          </div>
        </div>

        <div className="rounded-lg border border-white/[0.08] bg-[#0c1015] p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Returned to buyer
          </div>
          <div className="font-mono-tabular mt-1.5 text-2xl font-semibold text-emerald-300">
            {formatMoney(receipt.refundedAmount, receipt.currencySign, 6)}
          </div>
          <div className="font-mono-tabular mt-1 text-[11px] text-slate-500">
            {receipt.refundedStroops} stroops returned
          </div>
        </div>

        <div className="rounded-lg border border-white/[0.08] bg-[#0c1015] p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Vouchers settled
          </div>
          <div className="font-mono-tabular mt-1.5 text-2xl font-semibold text-white">
            {receipt.voucherCount}
          </div>
          <div className="font-mono-tabular mt-1 text-[11px] text-slate-500">
            One transaction closed the channel
          </div>
        </div>
      </div>

      {/* Crypto proof & Stellar Explorer row */}
      <div className="flex flex-col gap-3 border-t border-white/[0.08] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-0.5 font-medium text-emerald-300">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              Ed25519 Voucher #{receipt.finalNonce}{' '}
              {receipt.signatureVerified ? 'Verified' : 'Failed'}
            </span>
          </span>

          <span className="inline-flex items-center gap-1.5 text-slate-400">
            <ArrowRightLeft className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
            <span>Ledger #{receipt.ledgerSequence.toLocaleString()}</span>
            <span
              className={
                isLive
                  ? 'rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300'
                  : 'rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-200'
              }
            >
              {isLive ? 'On-Chain Confirmed' : 'Sandbox Simulation'}
            </span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopyHash}
            title="Click to copy full Stellar Testnet transaction hash"
            aria-label={
              copiedHash
                ? 'Transaction hash copied to clipboard'
                : `Copy Stellar Testnet transaction hash ${receipt.txHash}`
            }
            className="font-mono-tabular inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-lg border border-slate-700/80 bg-slate-900 px-2.5 py-1 text-xs text-slate-200 transition-colors hover:border-cyan-400/60 hover:text-white"
          >
            <span className="text-[10px] font-sans font-medium uppercase tracking-wide text-slate-400">
              Tx
            </span>
            <span>{truncateMiddle(receipt.txHash, 10, 8)}</span>
            {copiedHash ? (
              <span className="inline-flex items-center gap-1 font-sans text-[11px] font-medium text-emerald-300">
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Copied
              </span>
            ) : (
              <Copy className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            )}
          </button>

          <a
            href={receipt.explorerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1 text-xs font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/25"
          >
            <span>{isLive ? 'View on Stellar Expert' : 'View sandbox record'}</span>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>
    </section>
  );
}
