import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Layers,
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
  vouchers: SignedVoucher[];
  voucherIntervalTokens: number | null;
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
  vouchers,
  voucherIntervalTokens,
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
      aria-label="Live meter and client-signed micro-voucher audit feed"
      className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-[#0a0d10] p-5 sm:p-6"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="font-['Instrument_Serif'] font-normal text-2xl leading-none text-white">Payment meter</h2>
          {channel?.nonCustodial && (
            <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[11px] font-medium text-emerald-200">
              Non-custodial
            </span>
          )}
        </div>
        {channel && (
          <span className="font-mono-tabular rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[11px] text-slate-400">
            ID #{channel.onChainChannelId}
          </span>
        )}
      </div>

      {/* Live odometer */}
      <div className="relative overflow-hidden rounded-xl border border-white/[0.08] bg-black/50 p-4">
        <div className="flex items-center justify-between text-xs font-medium text-slate-400">
          <span>Metered spend</span>
          <span className="font-mono-tabular rounded bg-white/[0.045] px-1.5 py-0.5 text-[11px] text-slate-400">
            {pricePerToken > 0
              ? `~${formatMoney(pricePerToken, currencySign, 5, asset)} / chunk`
              : 'Rate unavailable'}
          </span>
        </div>

        <div className="mt-2 flex items-baseline justify-between gap-3">
          <div className="font-mono-tabular text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            {formatMoney(spentAmount, currencySign, 6)}
          </div>
          <span className="rounded-full border border-white/10 px-3 py-1 text-xs font-medium text-teal-100">
            {asset}
          </span>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] pt-2.5 text-xs text-slate-500">
          <span>
            Signed vouchers:{' '}
            <strong className="font-mono-tabular text-emerald-300">{vouchers.length}</strong>
          </span>
          <span>
            On-chain close:{' '}
            <strong className="font-mono-tabular text-white">
              {channel?.status === 'settled' ? '1 tx' : '0 tx'}
            </strong>
          </span>
          <span>
            Gate:{' '}
            <strong className="font-mono-tabular text-slate-200">
              {voucherIntervalTokens ? `${voucherIntervalTokens} chunks` : 'Unavailable'}
            </strong>
          </span>
        </div>
      </div>

      {/* Remaining Float Bar */}
      <div className="space-y-2 rounded-xl border border-white/[0.08] bg-black/50 p-3.5">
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

        <div className="flex items-center justify-between text-xs font-mono-tabular">
          <span className="text-emerald-300">
            {formatMoney(remainingAmount, currencySign, 6, asset)} left to refund
          </span>
          <span className="text-slate-400">
            {spentPct.toFixed(1)}% used of {formatMoney(effectiveDeposit, currencySign, 4, asset)}
          </span>
        </div>
      </div>

      {/* Rolling Signed Micro-Voucher Audit Feed */}
      <div className="flex min-h-[240px] flex-1 flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-black/50">
        <div className="flex items-center justify-between border-b border-white/[0.08] bg-white/[0.02] px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-3.5 w-3.5 text-teal-200" aria-hidden="true" />
            <h3 className="text-xs font-semibold text-slate-200">
              Signed vouchers
            </h3>
          </div>
          <span className="font-mono-tabular text-xs text-slate-400">
            Nonce #{latestNonce}
          </span>
        </div>

        <div className="max-h-[300px] flex-1 overflow-y-auto p-2.5">
          {orderedVouchers.length === 0 ? (
            <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-1.5 px-4 text-center text-xs text-slate-500">
              <p className="font-medium text-slate-400">Waiting for client-signed voucher</p>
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
                      'voucher-enter rounded-lg border p-3 transition-colors',
                      isLatest
                        ? 'border-teal-200/25 bg-teal-200/[0.04]'
                        : 'border-white/[0.07] bg-white/[0.015]',
                    ].join(' ')}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono-tabular rounded bg-teal-200/[0.08] px-1.5 py-0.5 text-xs font-semibold text-teal-100">
                            #{voucher.nonce}
                          </span>
                          <span className="font-mono-tabular text-xs font-semibold text-white">
                            {formatMoney(voucher.cumulativeCost, currencySign, 6, voucher.asset)}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            @{voucher.tokenCount} ch (+{voucher.deltaTokens})
                          </span>
                          {isLatest && (
                            <span className="rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-emerald-300 uppercase">
                              Latest
                            </span>
                          )}
                        </div>
                        <div className="mt-1 font-mono-tabular text-[11px] text-slate-500">
                          sig: {truncateMiddle(voucher.signatureHex, 14, 10)}
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[11px] font-medium text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                          <span>{voucher.signer === 'client' ? 'Client Ed25519' : 'Ed25519'}</span>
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
                      <div className="mt-2.5 space-y-1.5 border-t border-slate-800 pt-2 font-mono-tabular text-[11px] text-slate-400">
                        <div>
                          <span className="text-slate-500">Amount (stroops):</span>{' '}
                          <span className="text-slate-200">{voucher.amountStroops}</span>
                        </div>
                        <div className="break-all">
                          <span className="text-slate-500">Payload ({voucher.messageHex.length / 2} bytes):</span>{' '}
                          <span className="text-teal-100/90">{voucher.messageHex}</span>
                        </div>
                        <div className="break-all">
                          <span className="text-slate-500">PubKey:</span>{' '}
                          <span className="text-slate-300">{voucher.publicKeyHex}</span>
                        </div>
                        <div className="flex items-center justify-between pt-1">
                          <button
                            type="button"
                            onClick={() => handleReverify(voucher)}
                            className="inline-flex min-h-10 items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] font-medium text-teal-100 hover:border-teal-200/40"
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
        className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-[#75d6c2] px-5 py-2.5 text-sm font-semibold text-[#0a0d10] transition-colors hover:bg-[#8fe3d2] disabled:cursor-not-allowed disabled:bg-white/[0.04] disabled:text-slate-600"
      >
        <Layers className="h-4 w-4" aria-hidden="true" />
        <span>
          {isSettling
            ? 'Submitting settlement…'
            : channel?.mode === 'testnet-live'
              ? 'Settle on Stellar Testnet'
              : 'Settle sandbox run'}
        </span>
      </button>
    </aside>
  );
}
