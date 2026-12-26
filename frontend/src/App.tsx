import { useEffect, useRef, useState } from 'react';
import {
  ApiError,
  buildStreamUrl,
  fetchAssets,
  fetchHealth,
  openChannel,
  settleChannel,
  stopChannel,
  type ApiErrorDetails,
} from './api';
import { MeteringPanel } from './components/MeteringPanel';
import { SettlementReceiptCard } from './components/SettlementReceipt';
import { StreamWorkspace } from './components/StreamWorkspace';
import { TopBar } from './components/TopBar';
import type {
  AssetMeta,
  AssetSymbol,
  ChannelState,
  ChannelStatus,
  HealthInfo,
  SettlementReceipt,
  SignedVoucher,
} from './types';

const DEFAULT_PROMPT =
  'Show how PayPulse charges for five tokens at a time, signs a voucher, and returns unused channel funds at settlement.';

const FALLBACK_PRICE: Record<AssetSymbol, { sign: string; price: number }> = {
  USDC: { sign: '$', price: 0.00002 },
  EURC: { sign: '€', price: 0.0000184 },
  USDT0: { sign: '$', price: 0.00002 },
};

export function App() {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [backendOnline, setBackendOnline] = useState(true);
  const [assets, setAssets] = useState<AssetMeta[]>([]);
  const [selectedAsset, setSelectedAsset] = useState<AssetSymbol>('USDC');
  const [depositAmount, setDepositAmount] = useState<number>(0.05);
  const [prompt, setPrompt] = useState<string>(DEFAULT_PROMPT);

  const [channel, setChannel] = useState<ChannelState | null>(null);
  const [status, setStatus] = useState<ChannelStatus | 'idle'>('idle');
  const [outputText, setOutputText] = useState<string>('');
  const [tokenCount, setTokenCount] = useState<number>(0);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [spentAmount, setSpentAmount] = useState<number>(0);
  const [remainingAmount, setRemainingAmount] = useState<number>(0.05);
  const [vouchers, setVouchers] = useState<SignedVoucher[]>([]);
  const [receipt, setReceipt] = useState<SettlementReceipt | null>(null);

  const [isOpening, setIsOpening] = useState(false);
  const [isSettling, setIsSettling] = useState(false);
  const [error, setError] = useState<ApiErrorDetails | null>(null);
  const [announcement, setAnnouncement] = useState<string>('');

  const eventSourceRef = useRef<EventSource | null>(null);

  useEffect(() => {
    let active = true;
    const loadMeta = async () => {
      try {
        const [h, a] = await Promise.all([fetchHealth(), fetchAssets()]);
        if (!active) return;
        setHealth(h);
        setAssets(a);
        setBackendOnline(true);
      } catch {
        if (!active) return;
        setBackendOnline(false);
      }
    };
    void loadMeta();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      eventSourceRef.current?.close();
    };
  }, []);

  const currentAssetMeta = assets.find((a) => a.symbol === selectedAsset);
  const currencySign = currentAssetMeta?.currencySign ?? FALLBACK_PRICE[selectedAsset].sign;
  const pricePerToken = currentAssetMeta?.pricePerToken ?? FALLBACK_PRICE[selectedAsset].price;
  const isStreaming = status === 'streaming';

  const closeEventSource = () => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  };

  const resetForFreshChannel = (nextAsset = selectedAsset, nextDeposit = depositAmount) => {
    closeEventSource();
    setChannel(null);
    setStatus('idle');
    setOutputText('');
    setTokenCount(0);
    setElapsedSeconds(0);
    setSpentAmount(0);
    setRemainingAmount(nextDeposit);
    setVouchers([]);
    setReceipt(null);
    setError(null);
    setSelectedAsset(nextAsset);
  };

  const handleSelectAsset = (asset: AssetSymbol) => {
    if (isStreaming) return;
    if (channel && channel.status !== 'settled') {
      resetForFreshChannel(asset, depositAmount);
      return;
    }
    setSelectedAsset(asset);
    setReceipt(null);
  };

  const handleDepositChange = (val: number) => {
    setDepositAmount(val);
    if (!channel || channel.status === 'settled') {
      setRemainingAmount(val);
    }
  };

  const handleStartStream = async (forceSandbox = false) => {
    setError(null);
    setReceipt(null);

    let activeChannel = channel;

    try {
      if (
        forceSandbox ||
        !activeChannel ||
        activeChannel.status === 'settled' ||
        activeChannel.status === 'timeout' ||
        activeChannel.asset !== selectedAsset
      ) {
        setIsOpening(true);
        activeChannel = await openChannel({
          asset: selectedAsset,
          depositAmount,
          forceSandbox,
        });
        setChannel(activeChannel);
        setOutputText('');
        setTokenCount(0);
        setElapsedSeconds(0);
        setSpentAmount(0);
        setRemainingAmount(activeChannel.depositAmount);
        setVouchers([]);
        setIsOpening(false);
        setAnnouncement(
          `Opened ${activeChannel.asset} payment channel (${activeChannel.mode === 'testnet-live' ? 'Live Testnet' : 'Sandbox'}) with ${currencySign}${activeChannel.depositAmount.toFixed(4)} float.`,
        );
      }

      closeEventSource();
      setStatus('streaming');
      setAnnouncement('Streaming AI tokens started.');

      const url = buildStreamUrl({
        channelId: activeChannel.channelId,
        prompt: prompt.trim() || DEFAULT_PROMPT,
        asset: activeChannel.asset,
      });

      const es = new EventSource(url);
      eventSourceRef.current = es;

      es.addEventListener('token', (event) => {
        const data = JSON.parse((event as MessageEvent).data) as {
          token: string;
          tokenCount: number;
          elapsedSeconds: number;
          cumulativeCost: number;
          remainingAmount: number;
        };
        setOutputText((prev) => prev + data.token);
        setTokenCount(data.tokenCount);
        setElapsedSeconds(data.elapsedSeconds);
        setSpentAmount(data.cumulativeCost);
        setRemainingAmount(data.remainingAmount);
      });

      es.addEventListener('voucher', (event) => {
        const voucher = JSON.parse((event as MessageEvent).data) as SignedVoucher;
        setVouchers((prev) => {
          if (prev.some((v) => v.nonce === voucher.nonce)) return prev;
          return [...prev, voucher];
        });
      });

      es.addEventListener('stopped', (event) => {
        const data = JSON.parse((event as MessageEvent).data) as {
          reason: string;
          channel: ChannelState;
        };
        closeEventSource();
        setChannel(data.channel);
        setVouchers(data.channel.vouchers);
        setSpentAmount(data.channel.spentAmount);
        setRemainingAmount(data.channel.remainingAmount);
        setTokenCount(data.channel.tokenCount);
        setElapsedSeconds(data.channel.elapsedSeconds);
        setStatus(data.channel.status);
        setAnnouncement(
          data.reason === 'exhausted'
            ? 'Channel float exhausted. Latest voucher frozen and ready to settle.'
            : 'Stream stopped by circuit breaker. Latest voucher frozen.',
        );
      });

      es.addEventListener('done', (event) => {
        const data = JSON.parse((event as MessageEvent).data) as {
          channel: ChannelState;
        };
        closeEventSource();
        setChannel(data.channel);
        setVouchers(data.channel.vouchers);
        setSpentAmount(data.channel.spentAmount);
        setRemainingAmount(data.channel.remainingAmount);
        setTokenCount(data.channel.tokenCount);
        setElapsedSeconds(data.channel.elapsedSeconds);
        setStatus('open');
        setAnnouncement(
          `Stream finished with ${data.channel.tokenCount} tokens and ${data.channel.vouchers.length} signed micro-vouchers. Ready to settle.`,
        );
      });

      es.addEventListener('error', () => {
        // Ignore expected close after terminal events.
        if (eventSourceRef.current !== es) return;
        closeEventSource();
        setStatus((prev) => (prev === 'streaming' ? 'frozen' : prev));
        setError({
          message: 'Lost connection to the metering stream. Check that the server is running.',
        });
      });
    } catch (err) {
      setIsOpening(false);
      setStatus(channel ? channel.status : 'idle');
      if (err instanceof ApiError) {
        setError({
          message: err.message,
          code: err.code,
          asset: err.asset,
          buyerAddress: err.buyerAddress,
          requiredAmount: err.requiredAmount,
          availableAmount: err.availableAmount,
          canFallbackToSandbox: err.canFallbackToSandbox,
        });
      } else {
        setError({
          message: err instanceof Error ? err.message : 'Unable to start stream.',
        });
      }
    }
  };

  const handleKillStream = async () => {
    closeEventSource();
    if (!channel) return;
    setError(null);
    try {
      const result = await stopChannel(channel.channelId);
      setChannel(result.channel);
      setVouchers(result.channel.vouchers);
      setSpentAmount(result.channel.spentAmount);
      setRemainingAmount(result.channel.remainingAmount);
      setTokenCount(result.channel.tokenCount);
      setElapsedSeconds(result.channel.elapsedSeconds);
      setStatus('frozen');
      setAnnouncement(
        `Circuit breaker engaged at ${result.channel.tokenCount} tokens. Voucher #${result.frozenVoucher?.nonce ?? 0} frozen.`,
      );
    } catch (err) {
      setError({
        message: err instanceof Error ? err.message : 'Failed to stop channel.',
      });
    }
  };

  const handleSettle = async () => {
    if (!channel) return;
    closeEventSource();
    setError(null);
    setIsSettling(true);
    try {
      const result = await settleChannel(channel.channelId);
      setChannel(result.channel);
      setVouchers(result.channel.vouchers);
      setSpentAmount(result.channel.spentAmount);
      setRemainingAmount(result.channel.remainingAmount);
      setReceipt(result.receipt);
      setStatus('settled');
      setAnnouncement(
        `Channel settled. ${result.receipt.settlementRatioLabel}.`,
      );
    } catch (err) {
      setError({
        message: err instanceof Error ? err.message : 'Settlement failed.',
      });
    } finally {
      setIsSettling(false);
    }
  };

  const canStart = !isStreaming && status !== 'frozen';
  const canKill = isStreaming && Boolean(channel);
  const canSettle =
    Boolean(channel) &&
    status !== 'settled' &&
    status !== 'timeout';

  return (
    <div className="flex min-h-dvh flex-col">
      <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <TopBar
        selectedAsset={selectedAsset}
        onSelectAsset={handleSelectAsset}
        assetDisabled={isStreaming || isOpening || isSettling}
        walletAddress={channel?.buyerAddress ?? health?.providerAddress ?? null}
        health={health}
        backendOnline={backendOnline}
      />

      <main className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col gap-5 px-4 py-6 sm:px-6 sm:py-8">
        {!backendOnline && (
          <div
            role="alert"
            className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200"
          >
            Backend metering proxy is not responding on <code>/api</code>. Start it with{' '}
            <code className="font-mono-tabular">npm start</code>.
          </div>
        )}

        {/* Split-screen primary workspace */}
        <div className="grid flex-1 grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(340px,0.8fr)]">
          <StreamWorkspace
            prompt={prompt}
            onPromptChange={setPrompt}
            depositAmount={depositAmount}
            onDepositAmountChange={handleDepositChange}
            asset={selectedAsset}
            currencySign={currencySign}
            outputText={outputText}
            tokenCount={tokenCount}
            elapsedSeconds={elapsedSeconds}
            status={status}
            isStreaming={isStreaming}
            isOpening={isOpening}
            isSettling={isSettling}
            canStart={canStart}
            canKill={canKill}
            realLlmEnabled={Boolean(health?.realLlmEnabled)}
            error={error}
            onStart={() => void handleStartStream(false)}
            onRetrySandbox={() => void handleStartStream(true)}
            onKill={() => void handleKillStream()}
          />

          <MeteringPanel
            channel={channel}
            asset={selectedAsset}
            currencySign={currencySign}
            pricePerToken={pricePerToken}
            depositAmount={depositAmount}
            spentAmount={spentAmount}
            remainingAmount={remainingAmount}
            tokenCount={tokenCount}
            vouchers={vouchers}
            voucherIntervalTokens={health?.voucherIntervalTokens ?? 5}
            isStreaming={isStreaming}
            isSettling={isSettling}
            canSettle={canSettle}
            onSettle={() => void handleSettle()}
          />
        </div>

        {/* Final Settlement Receipt Card */}
        {receipt && (
          <SettlementReceiptCard
            receipt={receipt}
            onNewChannel={() => resetForFreshChannel(selectedAsset, depositAmount)}
          />
        )}
      </main>

      <footer className="border-t border-white/[0.07] px-4 py-4 text-center text-[11px] text-slate-600 sm:px-6">
        Usage stays off chain until settlement. PayPulse submits the latest signed voucher to
        Soroban and returns the unused {selectedAsset} balance.
      </footer>
    </div>
  );
}

export default App;
