import { Check, Copy, ExternalLink, FileCode2, Radio, ShieldCheck, Wallet } from 'lucide-react';
import { useState } from 'react';
import { truncateMiddle } from '../api';
import type { AssetSymbol, HealthInfo } from '../types';

const ASSET_OPTIONS: Array<{
  symbol: AssetSymbol;
  sign: string;
  dotClass: string;
  activeBorderClass: string;
}> = [
  {
    symbol: 'USDC',
    sign: '$',
    dotClass: 'bg-blue-400',
    activeBorderClass: 'border-blue-400/60 bg-blue-500/15 text-blue-100',
  },
  {
    symbol: 'EURC',
    sign: '€',
    dotClass: 'bg-indigo-400',
    activeBorderClass: 'border-indigo-400/60 bg-indigo-500/15 text-indigo-100',
  },
  {
    symbol: 'USDT0',
    sign: '$',
    dotClass: 'bg-emerald-400',
    activeBorderClass: 'border-emerald-400/60 bg-emerald-500/15 text-emerald-100',
  },
];

interface TopBarProps {
  selectedAsset: AssetSymbol;
  onSelectAsset: (asset: AssetSymbol) => void;
  assetDisabled: boolean;
  walletAddress: string | null;
  health: HealthInfo | null;
  backendOnline: boolean;
}

export function TopBar({
  selectedAsset,
  onSelectAsset,
  assetDisabled,
  walletAddress,
  health,
  backendOnline,
}: TopBarProps) {
  const [copied, setCopied] = useState(false);
  const [copiedContract, setCopiedContract] = useState(false);

  const contractId = health?.contractId ?? null;
  const contractExplorerUrl = contractId
    ? `https://stellar.expert/explorer/testnet/contract/${contractId}`
    : null;

  const handleCopyWallet = async () => {
    if (!walletAddress) return;
    try {
      await navigator.clipboard.writeText(walletAddress);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  const handleCopyContract = async () => {
    if (!contractId) return;
    try {
      await navigator.clipboard.writeText(contractId);
      setCopiedContract(true);
      window.setTimeout(() => setCopiedContract(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#07090D]/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        {/* Brand + Stellar Testnet badge */}
        <div className="flex items-center gap-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-400/35 bg-gradient-to-br from-cyan-500/20 to-emerald-500/15 shadow-sm shadow-cyan-500/10">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-5 w-5 text-cyan-300"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M2 12h4l2.5-6 4 12 3-8 2 2H22" />
              </svg>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-semibold tracking-tight text-white">PayPulse</h1>
                <span className="hidden rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-slate-300 uppercase sm:inline-block">
                  MPP Channels
                </span>
              </div>
              <p className="text-[11px] leading-tight text-slate-400">
                Pay-per-token AI inference on Soroban
              </p>
            </div>
          </div>

          <div
            className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300"
            title={
              backendOnline
                ? `Connected to PayPulse proxy (${health?.mode ?? 'testnet-sandbox'})`
                : 'Backend proxy unreachable'
            }
          >
            {backendOnline ? (
              <Radio className="h-3 w-3 text-emerald-400" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-3 w-3 text-amber-400" aria-hidden="true" />
            )}
            <span>Stellar Testnet</span>
            <span className="hidden text-emerald-400/70 sm:inline">
              {!backendOnline
                ? '• Offline'
                : health?.mode === 'testnet-live'
                  ? '• Live'
                  : '• Sandbox'}
            </span>
          </div>

          {contractId && contractExplorerUrl && (
            <div className="hidden items-center overflow-hidden rounded-full border border-slate-700/80 bg-slate-900/90 text-[11px] text-slate-300 md:inline-flex">
              <a
                href={contractExplorerUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={`View Soroban contract ${contractId} on Stellar Expert Testnet`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 transition-colors hover:bg-slate-800 hover:text-cyan-200"
              >
                <FileCode2 className="h-3 w-3 text-cyan-400" aria-hidden="true" />
                <span className="font-mono-tabular">{truncateMiddle(contractId, 6, 4)}</span>
                <ExternalLink className="h-2.5 w-2.5 text-slate-500" aria-hidden="true" />
              </a>
              <button
                type="button"
                onClick={handleCopyContract}
                aria-label={
                  copiedContract
                    ? 'Contract ID copied'
                    : `Copy contract ID ${contractId}`
                }
                title="Copy full Contract ID"
                className="inline-flex items-center gap-1 border-l border-slate-700/80 px-2 py-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white"
              >
                {copiedContract ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                    <span className="text-[10px] font-medium text-emerald-300">Copied</span>
                  </>
                ) : (
                  <Copy className="h-3 w-3" aria-hidden="true" />
                )}
              </button>
            </div>
          )}
        </div>

        {/* Asset switcher + Wallet status */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div
            role="group"
            aria-label="Select settlement stablecoin"
            className="inline-flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950/80 p-1"
          >
            {ASSET_OPTIONS.map((asset) => {
              const active = selectedAsset === asset.symbol;
              return (
                <button
                  key={asset.symbol}
                  type="button"
                  disabled={assetDisabled}
                  aria-pressed={active}
                  onClick={() => onSelectAsset(asset.symbol)}
                  className={[
                    'inline-flex min-h-[30px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors',
                    active
                      ? asset.activeBorderClass
                      : 'border-transparent text-slate-400 hover:bg-slate-800/70 hover:text-slate-200',
                    assetDisabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
                  ].join(' ')}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${asset.dotClass}`}
                    aria-hidden="true"
                  />
                  <span>{asset.symbol}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={handleCopyWallet}
            disabled={!walletAddress}
            aria-label={
              walletAddress
                ? `Copy connected wallet address ${walletAddress}`
                : 'Ephemeral session wallet ready'
            }
            className="inline-flex min-h-[38px] items-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-800/90 disabled:cursor-default disabled:opacity-80"
          >
            <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
            <Wallet className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            <span className="font-mono-tabular">
              {walletAddress ? truncateMiddle(walletAddress, 6, 4) : 'Session Key Ready'}
            </span>
            {walletAddress &&
              (copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
              ))}
          </button>
        </div>
      </div>
    </header>
  );
}
