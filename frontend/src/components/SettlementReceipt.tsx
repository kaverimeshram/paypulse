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
  const [copiedId, setCopiedId] = useState(false);
  const isLive = receipt.mode === 'testnet-live' && Boolean(receipt.txHash);
  const primaryHash = receipt.txHash ?? receipt.receiptDigest;

  const handleCopyHash = async () => {
    try {
      await navigator.clipboard.writeText(primaryHash);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // Ignore clipboard failure in restricted contexts.
    }
  };

  return (
    <section
      aria-label="Final settlement and usage reconciliation receipt"
      className="voucher-enter overflow-hidden rounded-2xl border border-[#75d6c2]/25 bg-[#0a0d10]"
    >
      {/* Receipt banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-teal-200/[0.045] px-5 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-full border border-teal-200/20 bg-teal-200/10 text-teal-100">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-['Instrument_Serif'] font-normal text-2xl leading-none text-white">
                Settled & reconciled
              </h2>
              {isLive ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/50 bg-emerald-500/20 px-2 py-0.5 text-[11px] font-semibold text-emerald-200">
                  <Radio className="h-3 w-3 text-emerald-300" aria-hidden="true" />
                  <span>Live testnet</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/45 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                  <FlaskConical className="h-3 w-3 text-amber-300" aria-hidden="true" />
                  <span>Off-chain sandbox</span>
                </span>
              )}
              {receipt.nonCustodial && (
                <span className="rounded-full border border-teal-200/30 bg-teal-200/10 px-2 py-0.5 text-[11px] font-medium text-teal-100">
                  Client-signed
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
          className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-slate-100 transition-colors hover:border-teal-200/40 hover:text-teal-100"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>New channel</span>
        </button>
      </div>

      {/* Metrics grid */}
      <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2 lg:grid-cols-4">
        <div className="p-4">
          <div className="text-xs font-medium text-slate-400">
            Delivered vs. signed
          </div>
          <div className="font-mono-tabular mt-2 text-3xl font-semibold text-white">
            {receipt.tokensDelivered} / {receipt.acknowledgedTokens}
          </div>
          <div className="font-mono-tabular mt-1 text-xs text-slate-500">
            chunks in {receipt.elapsedSeconds.toFixed(2)}s
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs font-medium text-slate-400">
            Provider received
          </div>
          <div className="font-mono-tabular mt-2 text-3xl font-semibold text-teal-100">
            {formatMoney(receipt.earnedAmount, receipt.currencySign, 6, receipt.asset)}
          </div>
          <div className="font-mono-tabular mt-1 text-xs text-slate-500">
            {receipt.earnedStroops} stroops
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs font-medium text-slate-400">
            Returned to buyer
          </div>
          <div className="font-mono-tabular mt-2 text-3xl font-semibold text-emerald-300">
            {formatMoney(receipt.refundedAmount, receipt.currencySign, 6, receipt.asset)}
          </div>
          <div className="font-mono-tabular mt-1 text-xs text-slate-500">
            {receipt.refundedStroops} stroops returned
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs font-medium text-slate-400">
            Usage & billing basis
          </div>
          <div className="font-mono-tabular mt-1.5 text-lg font-semibold text-white">
            {receipt.llmSource === 'upstream'
              ? `${receipt.upstreamUsage?.completionTokens ?? receipt.tokensDelivered} tok`
              : 'Simulator'}
          </div>
          <div className="font-mono-tabular mt-1 truncate text-xs text-slate-500">
            {receipt.billingBasis} · {receipt.llmModel}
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
            <ArrowRightLeft className="h-3.5 w-3.5 text-teal-200" aria-hidden="true" />
            <span>Ledger #{receipt.ledgerSequence.toLocaleString()}</span>
            <span
              className={
                isLive
                  ? 'rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[11px] font-medium text-emerald-300'
                  : 'rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-200'
              }
            >
              {isLive ? 'On-Chain Confirmed' : 'Off-chain Receipt Digest'}
            </span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopyHash}
            title={isLive ? 'Copy Stellar Testnet transaction hash' : 'Copy off-chain receipt digest'}
            className="font-mono-tabular inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs text-slate-200 transition-colors hover:border-teal-200/40 hover:text-white"
          >
            <span className="text-[11px] font-sans font-medium uppercase tracking-wide text-slate-400">
              {isLive ? 'Tx' : 'Digest'}
            </span>
            <span>{truncateMiddle(primaryHash, 10, 8)}</span>
            {copiedId ? (
              <span className="inline-flex items-center gap-1 font-sans text-xs font-medium text-emerald-300">
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Copied
              </span>
            ) : (
              <Copy className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            )}
          </button>

          {receipt.openExplorerUrl && (
            <a
              href={receipt.openExplorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.04] px-3 py-1 text-xs font-medium text-slate-200 transition-colors hover:border-teal-200/35 hover:text-teal-100"
            >
              <span>Open Tx</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}

          {isLive && receipt.explorerUrl && (
            <a
              href={receipt.explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-teal-200/30 bg-teal-200/[0.08] px-3 py-1 text-xs font-semibold text-teal-100 transition-colors hover:bg-teal-200/[0.14]"
            >
              <span>Settle Tx</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
