import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Layers,
  Lock,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import { formatMoney, truncateMiddle, verifyVoucher } from '../api';
import type { AssetSymbol, ChannelState, SignedVoucher } from '../types';

interface MeteringPanelProps {
  channel: ChannelState | null;
  asset: AssetSymbol;
  currencySign: string;
  pricePerToken: number;
  depositAmount: number;
  spentAmount: number;
  remainingAmount: number;
  tokenCount: number;
  vouchers: SignedVoucher[];
  voucherIntervalTokens: number;
  isStreaming: boolean;
  isSettling: boolean;
  canSettle: boolean;
  onSettle: () => void;
}

export function MeteringPanel({
  channel,
  asset,
  currencySign,
  pricePerToken,
  depositAmount,
  spentAmount,
  remainingAmount,
  tokenCount,
  vouchers,
  voucherIntervalTokens,
  isStreaming,
  isSettling,
  canSettle,
  onSettle,
}: MeteringPanelProps) {
  const [expandedNonce, setExpandedNonce] = useState<number | null>(null);
  const [verifyMap, setVerifyMap] = useState<Record<number, 'checking' | 'valid' | 'invalid'>>({});

  const effectiveDeposit = channel?.depositAmount ?? depositAmount;
  const remainingPct =
    effectiveDeposit > 0
      ? Math.max(0, Math.min(100, (remainingAmount / effectiveDeposit) * 100))
      : 100;
  const spentPct = 100 - remainingPct;
  const floatLevel =
    remainingPct <= 15 ? 'critical' : remainingPct <= 35 ? 'low' : 'healthy';

  const latestNonce = vouchers.length > 0 ? vouchers[vouchers.length - 1].nonce : 0;
  const orderedVouchers = [...vouchers].reverse();

  const handleReverify = async (voucher: SignedVoucher) => {
    setVerifyMap((prev) => ({ ...prev, [voucher.nonce]: 'checking' }));
    const ok = await verifyVoucher(voucher);
    setVerifyMap((prev) => ({ ...prev, [voucher.nonce]: ok ? 'valid' : 'invalid' }));
  };

  return (
    <aside
      aria-label="Live stablecoin meter and signed micro-voucher audit feed"
      className="flex flex-col gap-4 rounded-2xl border border-slate-800/90 bg-[#0D1117]/90 p-4 shadow-xl shadow-black/30 sm:p-5"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity
            className={`h-4 w-4 ${isStreaming ? 'text-emerald-400 animate-pulse' : 'text-cyan-400'}`}
            aria-hidden="true"
          />
          <h2 className="text-sm font-semibold text-white">Live Metering Engine</h2>
        </div>
        {channel && (
          <span className="font-mono-tabular rounded-md border border-slate-700/80 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-400">
            ID #{channel.onChainChannelId}
          </span>
        )}
      </div>

      {/* Live animated stablecoin odometer */}
      <div className="relative overflow-hidden rounded-2xl border border-cyan-500/25 bg-gradient-to-br from-[#08131B] via-[#0B121B] to-[#081715] p-4">
        <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
          <span className="uppercase tracking-wider">Cumulative Spend</span>
          <span className="font-mono-tabular rounded border border-cyan-500/25 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-200">
            ~{currencySign}
            {pricePerToken.toFixed(5)} / token
          </span>
        </div>

        <div className="mt-2 flex items-baseline justify-between gap-3">
          <div className="font-mono-tabular text-3xl font-semibold tracking-tight text-white sm:text-4xl">
            {formatMoney(spentAmount, currencySign, 6)}
          </div>
          <span className="rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 py-1 text-xs font-semibold text-cyan-300">
            {asset}
          </span>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2.5 text-[11px] text-slate-400">
          <span>
            Off-chain vouchers:{' '}
            <strong className="font-mono-tabular text-emerald-300">{vouchers.length}</strong>
          </span>
          <span>
            On-chain tx count:{' '}
            <strong className="font-mono-tabular text-white">
              {channel?.status === 'settled' ? '1' : '0'}
            </strong>{' '}
            <span className="text-slate-500">(batched)</span>
          </span>
          <span>
            Interval:{' '}
            <strong className="font-mono-tabular text-slate-200">
              {voucherIntervalTokens} tok
            </strong>
          </span>
        </div>
      </div>

      {/* Remaining Float Bar (<progress> semantic element) */}
      <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/65 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="remaining-float-bar" className="text-xs font-medium text-slate-300">
            Remaining Channel Float
          </label>
          <span className="font-mono-tabular text-xs font-semibold text-slate-200">
            {remainingPct.toFixed(1)}% left
          </span>
        </div>

        <progress
          id="remaining-float-bar"
          className="float-bar"
          value={remainingAmount}
          max={effectiveDeposit > 0 ? effectiveDeposit : 1}
          data-level={floatLevel}
        />

        <div className="flex items-center justify-between text-[11px] font-mono-tabular">
          <span className="text-emerald-300">
            {formatMoney(remainingAmount, currencySign, 6)} refundable
          </span>
          <span className="text-slate-400">
            {spentPct.toFixed(1)}% used of {formatMoney(effectiveDeposit, currencySign, 4)}
          </span>
        </div>
      </div>

      {/* Rolling Signed Micro-Voucher Audit Feed */}
      <div className="flex min-h-[240px] flex-1 flex-col overflow-hidden rounded-xl border border-slate-800 bg-[#05070B]">
        <div className="flex items-center justify-between border-b border-slate-800/90 bg-slate-950/80 px-3.5 py-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            <h3 className="text-xs font-semibold text-slate-200">
              Ed25519 Micro-Voucher Audit Feed
            </h3>
          </div>
          <span className="font-mono-tabular text-[11px] text-slate-400">
            Nonce #{latestNonce}
          </span>
        </div>

        <div className="max-h-[300px] flex-1 overflow-y-auto p-2.5">
          {orderedVouchers.length === 0 ? (
            <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-1.5 px-4 text-center text-xs text-slate-500">
              <Lock className="h-4 w-4 text-slate-600" aria-hidden="true" />
              <p className="font-medium text-slate-400">No vouchers signed yet</p>
              <p>
                A cryptographic 75-byte Ed25519 voucher is emitted every {voucherIntervalTokens}{' '}
                delivered tokens ({tokenCount} so far).
              </p>
            </div>
          ) : (
            <ul className="space-y-2" aria-label="Signed micro-vouchers">
              {orderedVouchers.map((voucher) => {
                const expanded = expandedNonce === voucher.nonce;
                const checkState = verifyMap[voucher.nonce];
                const isLatest = voucher.nonce === latestNonce;

                return (
                  <li
                    key={voucher.nonce}
                    className={[
                      'voucher-enter rounded-xl border p-2.5 transition-colors',
                      isLatest
                        ? 'border-emerald-500/40 bg-emerald-500/[0.06]'
                        : 'border-slate-800/90 bg-slate-950/80',
                    ].join(' ')}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono-tabular rounded bg-slate-800 px-1.5 py-0.5 text-[11px] font-semibold text-cyan-200">
                            #{voucher.nonce}
                          </span>
                          <span className="font-mono-tabular text-xs font-semibold text-white">
                            {formatMoney(voucher.cumulativeCost, currencySign, 6)}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            @{voucher.tokenCount} tok (+{voucher.deltaTokens})
                          </span>
                          {isLatest && (
                            <span className="rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold tracking-wide text-emerald-300 uppercase">
                              Latest
                            </span>
                          )}
                        </div>
                        <div className="mt-1 font-mono-tabular text-[10px] text-slate-500">
                          sig: {truncateMiddle(voucher.signatureHex, 14, 10)}
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                          <span>Ed25519</span>
                        </span>
                        <button
                          type="button"
                          aria-expanded={expanded}
                          aria-label={`Toggle details for voucher #${voucher.nonce}`}
                          onClick={() =>
                            setExpandedNonce(expanded ? null : voucher.nonce)
                          }
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                        >
                          {expanded ? (
                            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>

                    {expanded && (
                      <div className="mt-2.5 space-y-1.5 border-t border-slate-800 pt-2 font-mono-tabular text-[10px] text-slate-400">
                        <div>
                          <span className="text-slate-500">Amount (stroops):</span>{' '}
                          <span className="text-slate-200">{voucher.amountStroops}</span>
                        </div>
                        <div className="break-all">
                          <span className="text-slate-500">Payload (75B):</span>{' '}
                          <span className="text-cyan-200/90">{voucher.messageHex}</span>
                        </div>
                        <div className="break-all">
                          <span className="text-slate-500">PubKey:</span>{' '}
                          <span className="text-slate-300">{voucher.publicKeyHex}</span>
                        </div>
                        <div className="flex items-center justify-between pt-1">
                          <button
                            type="button"
                            onClick={() => handleReverify(voucher)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] font-medium text-cyan-200 hover:border-cyan-500/50"
                          >
                            <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                            <span>
                              {checkState === 'checking'
                                ? 'Verifying…'
                                : 'Re-verify via backend'}
                            </span>
                          </button>
                          {checkState === 'valid' && (
                            <span className="inline-flex items-center gap-1 text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                              Signature valid
                            </span>
                          )}
                          {checkState === 'invalid' && (
                            <span className="inline-flex items-center gap-1 text-red-300">
                              <XCircle className="h-3 w-3" aria-hidden="true" />
                              Invalid
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {/* Primary Settlement CTA */}
      <button
        type="button"
        disabled={!canSettle || isSettling}
        onClick={onSettle}
        className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-cyan-400/50 bg-gradient-to-r from-cyan-500/20 via-emerald-500/20 to-cyan-500/20 px-4 py-2.5 text-sm font-semibold text-cyan-100 shadow-lg shadow-cyan-950/50 transition-all hover:border-cyan-300/70 hover:from-cyan-500/30 hover:to-emerald-500/30 disabled:cursor-not-allowed disabled:border-slate-800 disabled:bg-slate-900/60 disabled:text-slate-500 disabled:shadow-none"
      >
        <Layers className="h-4 w-4" aria-hidden="true" />
        <span>
          {isSettling
            ? 'Submitting Atomic Settlement…'
            : `Settle Channel (1 Tx)${vouchers.length > 0 ? ` • Batch ${vouchers.length} Vouchers` : ''}`}
        </span>
      </button>
    </aside>
  );
}
