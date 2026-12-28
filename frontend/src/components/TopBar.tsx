import { Check, Copy, ExternalLink, Radio, ShieldCheck, Wallet } from 'lucide-react';
import { useState } from 'react';
import { truncateMiddle } from '../api';
import type { AssetMeta, AssetSymbol, ChannelProtocol, HealthInfo } from '../types';

interface TopBarProps {
  selectedAsset: AssetSymbol;
  onSelectAsset: (asset: AssetSymbol) => void;
  protocol: ChannelProtocol;
  onSelectProtocol: (protocol: ChannelProtocol) => void;
  assetDisabled: boolean;
  walletAddress: string | null;
  walletRole: string;
  health: HealthInfo | null;
  assets: AssetMeta[];
  backendStatus: 'checking' | 'online' | 'offline';
  onOpenOverview: () => void;
}

export function TopBar({
  selectedAsset,
  onSelectAsset,
  protocol,
  onSelectProtocol,
  assetDisabled,
  walletAddress,
  walletRole,
  health,
  assets,
  backendStatus,
  onOpenOverview,
}: TopBarProps) {
  const [copied, setCopied] = useState(false);
  const contractId = health?.contractId ?? null;
  const networkSlug = health?.network.includes('testnet') ? 'testnet' : 'public';

  const handleCopy = async () => {
    if (!walletAddress) return;
    try {
      await navigator.clipboard.writeText(walletAddress);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard access can be unavailable in restricted contexts.
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-white/[0.06] bg-black/75 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-3 sm:gap-4">
          <button type="button" onClick={onOpenOverview} className="flex min-h-11 items-center gap-2.5 text-left">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#75d6c2]">
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4.5 w-4.5 text-[#0a0d10]" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2 12h4l2.5-6 4 12 3-8 2 2H22" />
              </svg>
            </span>
            <span>
              <span className="text-base font-semibold tracking-tight text-white">PayPulse</span>
            </span>
          </button>

          <span
            className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.035] px-3 py-1.5 text-xs font-medium text-slate-300"
          >
            {backendStatus === 'online' ? <Radio className="h-3 w-3 text-teal-200" aria-hidden="true" /> : <ShieldCheck className="h-3 w-3 text-amber-400" aria-hidden="true" />}
            <span>
              {backendStatus === 'checking' ? 'Checking service' : backendStatus === 'offline' ? 'Service offline' : health?.mode === 'testnet-live' ? 'Live testnet' : 'Sandbox'}
            </span>
          </span>

          {contractId && (
            <a
              href={`https://stellar.expert/explorer/${networkSlug}/contract/${contractId}`}
              target="_blank"
              rel="noreferrer"
              className="hidden min-h-10 items-center gap-2 rounded-full border border-white/10 px-3 font-mono-tabular text-xs text-slate-400 transition-colors hover:border-teal-200/30 hover:text-teal-100 md:inline-flex"
              title={`View Soroban contract ${contractId}`}
            >
              <span>{truncateMiddle(contractId, 6, 4)}</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Channel protocol" className="inline-flex items-center gap-0.5 rounded-full border border-white/10 bg-white/[0.03] p-1">
            {(
              [
                ['paypulse', 'PayPulse contract', 'One shared PayPulse channel contract'],
                ['mpp', 'MPP channel', "Stellar's reference one-way-channel (MPP channel mode), opened via factory"],
              ] as const
            ).map(([value, label, title]) => {
              const active = protocol === value;
              return (
                <button
                  key={value}
                  type="button"
                  title={title}
                  disabled={assetDisabled}
                  aria-pressed={active}
                  onClick={() => onSelectProtocol(value)}
                  className={`inline-flex min-h-9 items-center rounded-full border px-3.5 text-xs font-medium transition-colors ${active ? 'border-transparent bg-[#f4f7f6] text-[#0a0d10]' : 'border-transparent text-slate-400 hover:bg-white/[0.06] hover:text-slate-100'} disabled:cursor-not-allowed disabled:opacity-60`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          {assets.length > 0 && (
            <div role="group" aria-label="Settlement asset" className="inline-flex items-center gap-0.5 rounded-full border border-white/10 bg-white/[0.03] p-1">
              {assets.map((asset) => {
                const active = selectedAsset === asset.symbol;
                return (
                  <button
                    key={asset.symbol}
                    type="button"
                    disabled={assetDisabled}
                    aria-pressed={active}
                    onClick={() => onSelectAsset(asset.symbol)}
                    className={`inline-flex min-h-9 items-center rounded-full border px-3.5 text-xs font-medium transition-colors ${active ? 'border-transparent bg-[#f4f7f6] text-[#0a0d10]' : 'border-transparent text-slate-400 hover:bg-white/[0.06] hover:text-slate-100'} disabled:cursor-not-allowed disabled:opacity-60`}
                  >
                    {asset.symbol}
                  </button>
                );
              })}
            </div>
          )}

          <button
            type="button"
            onClick={handleCopy}
            disabled={!walletAddress}
            aria-label={walletAddress ? `Copy ${walletRole} ${walletAddress}` : 'Wallet address will appear when the service is ready'}
            className="inline-flex min-h-10 items-center gap-2 rounded-full border border-white/10 bg-white/[0.035] px-3.5 text-xs font-medium text-slate-300 transition-colors hover:bg-white/[0.07] disabled:cursor-default disabled:opacity-70"
          >
            <Wallet className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            <span className="hidden font-mono-tabular text-slate-500 sm:inline">{walletRole}</span>
            <span className="font-mono-tabular">{walletAddress ? truncateMiddle(walletAddress, 6, 4) : '—'}</span>
            {walletAddress && (copied ? <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />)}
          </button>
        </div>
      </div>
    </header>
  );
}
