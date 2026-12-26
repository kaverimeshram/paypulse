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
      className="flex flex-col gap-5 rounded-xl border border-white/[0.09] bg-[#11161c] p-4 sm:p-5"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity
            className={`h-4 w-4 ${isStreaming ? 'text-emerald-400 animate-pulse' : 'text-cyan-400'}`}
            aria-hidden="true"
          />
          <h2 className="text-sm font-semibold text-slate-100">Payment meter</h2>
        </div>
        {channel && (
          <span className="font-mono-tabular rounded-md border border-slate-700/80 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-400">
            ID #{channel.onChainChannelId}
          </span>
        )}
      </div>

      {/* Live animated stablecoin odometer */}
      <div className="relative overflow-hidden rounded-lg border border-white/[0.08] bg-[#0c1015] p-4">
        <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
          <span className="uppercase tracking-wider">Spent</span>
          <span className="font-mono-tabular rounded bg-white/[0.045] px-1.5 py-0.5 text-[10px] text-slate-400">
            ~{currencySign}
            {pricePerToken.toFixed(5)} / token
          </span>
        </div>

        <div className="mt-2 flex items-baseline justify-between gap-3">
          <div className="font-mono-tabular text-3xl font-semibold tracking-tight text-white sm:text-4xl">
            {formatMoney(spentAmount, currencySign, 6)}
          </div>
          <span className="rounded-md border border-white/10 px-2.5 py-1 text-xs font-medium text-teal-100">
            {asset}
          </span>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] pt-2.5 text-[11px] text-slate-500">
          <span>
            Signed vouchers:{' '}
            <strong className="font-mono-tabular text-emerald-300">{vouchers.length}</strong>
          </span>
          <span>
            Settlement transactions:{' '}
            <strong className="font-mono-tabular text-white">
              {channel?.status === 'settled' ? '1' : '0'}
            </strong>{' '}
            <span className="text-slate-500">(one close)</span>
          </span>
          <span>
            Signs every:{' '}
            <strong className="font-mono-tabular text-slate-200">
              {voucherIntervalTokens} tokens
            </strong>
          </span>
        </div>
      </div>

      {/* Remaining Float Bar (<progress> semantic element) */}
      <div className="space-y-2 rounded-lg border border-white/[0.08] bg-[#0c1015] p-3.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="remaining-float-bar" className="text-xs font-medium text-slate-300">
            Budget remaining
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
            {formatMoney(remainingAmount, currencySign, 6)} left to refund
          </span>
          <span className="text-slate-400">
            {spentPct.toFixed(1)}% used of {formatMoney(effectiveDeposit, currencySign, 4)}
          </span>
        </div>
      </div>

      {/* Rolling Signed Micro-Voucher Audit Feed */}
      <div className="flex min-h-[240px] flex-1 flex-col overflow-hidden rounded-lg border border-white/[0.08] bg-[#0c1015]">
        <div className="flex items-center justify-between border-b border-white/[0.08] bg-white/[0.02] px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-3.5 w-3.5 text-teal-200" aria-hidden="true" />
            <h3 className="text-xs font-semibold text-slate-200">
              Signed vouchers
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
              <p className="font-medium text-slate-400">Waiting for the first voucher</p>
              <p>
                The next voucher signs at{' '}
                {(Math.floor(tokenCount / voucherIntervalTokens) + 1) * voucherIntervalTokens}{' '}
                tokens. {tokenCount} delivered so far.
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
                      'voucher-enter rounded-md border p-2.5 transition-colors',
                      isLatest
                        ? 'border-teal-200/25 bg-teal-200/[0.04]'
                        : 'border-white/[0.07] bg-white/[0.015]',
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
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-white/[0.06] hover:text-slate-200"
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
        className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-lg bg-teal-200 px-4 py-2.5 text-sm font-semibold text-[#0b1513] transition-colors hover:bg-teal-100 disabled:cursor-not-allowed disabled:bg-white/[0.04] disabled:text-slate-600"
      >
        <Layers className="h-4 w-4" aria-hidden="true" />
        <span>
          {isSettling
            ? 'Submitting settlement…'
            : channel?.mode === 'testnet-live'
              ? 'Settle on Stellar'
              : 'Settle sandbox run'}
        </span>
      </button>
    </aside>
  );
}
