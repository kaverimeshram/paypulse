import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  fetchAssets,
  fetchHealth,
  fetchVoucherChallenge,
  fundViaFriendbot,
  openSandboxChannel,
  openStream,
  prepareOpenChannel,
  settleChannel,
  stopChannel,
  submitClientVoucher,
  submitSignedOpen,
  type ApiErrorDetails,
} from './api';
import { LandingPage } from './components/LandingPage';
import { MeteringPanel } from './components/MeteringPanel';
import { SettlementReceiptCard } from './components/SettlementReceipt';
import { StreamWorkspace } from './components/StreamWorkspace';
import { TopBar } from './components/TopBar';
import type {
  AssetMeta,
  AssetSymbol,
  ChannelProtocol,
  ChannelState,
  ChannelStatus,
  HealthInfo,
  SettlementReceipt,
  SignedVoucher,
  UpstreamUsage,
} from './types';
import {
  loadOrCreateClientWallet,
  connectFreighter,
  signOpenTransaction,
  withFreshVoucherKey,
  signVoucherMessageHex,
  type ClientWalletSession,
} from './wallet';
import {
  SpendGuard,
  TESTNET_MPP_FACTORY_ID,
  TESTNET_SAC,
  assertFactoryWasmHash,
  assertMppOpenTransaction,
  assertOpenTransaction,
  bytesToHex,
} from './lib/paypulseClient';

const RPC_URL = (import.meta.env.VITE_STELLAR_RPC_URL ?? '').trim() || 'https://soroban-testnet.stellar.org';
const MPP_FACTORY_ID = (import.meta.env.VITE_PAYPULSE_MPP_FACTORY_ID ?? '').trim() || TESTNET_MPP_FACTORY_ID;

/** Contract the buyer trusts. Pin it at build time; otherwise the server's value is used. */
function pinnedContractId(health: HealthInfo): string {
  const pinned = (import.meta.env.VITE_PAYPULSE_CONTRACT_ID ?? '').trim();
  return pinned || health.contractId;
}

const DEFAULT_PROMPT =
  'In 4 short bullets: why should an AI agent pay per token streamed instead of buying prepaid credits?';

export function App() {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [backendStatus, setBackendStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const [assets, setAssets] = useState<AssetMeta[]>([]);
  const [selectedAsset, setSelectedAsset] = useState<AssetSymbol>('XLM');
  const [protocol, setProtocol] = useState<ChannelProtocol>('paypulse');
  const [depositAmount, setDepositAmount] = useState<number>(0.5);
  const [prompt, setPrompt] = useState<string>(DEFAULT_PROMPT);

  const [wallet, setWallet] = useState<ClientWalletSession>(() => loadOrCreateClientWallet());
  const [customSecretInput, setCustomSecretInput] = useState('');
  const [friendbotFundedAddr, setFriendbotFundedAddr] = useState<string | null>(null);
  const [isFunding, setIsFunding] = useState(false);

  const [channel, setChannel] = useState<ChannelState | null>(null);
  const [status, setStatus] = useState<ChannelStatus | 'idle'>('idle');
  const [outputText, setOutputText] = useState<string>('');
  const [tokenCount, setTokenCount] = useState<number>(0);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [spentAmount, setSpentAmount] = useState<number>(0);
  const [remainingAmount, setRemainingAmount] = useState<number>(0.5);
  const [vouchers, setVouchers] = useState<SignedVoucher[]>([]);
  const [upstreamUsage, setUpstreamUsage] = useState<UpstreamUsage | null>(null);
  const [receipt, setReceipt] = useState<SettlementReceipt | null>(null);

  const [isOpening, setIsOpening] = useState(false);
  const [isSettling, setIsSettling] = useState(false);
  const [error, setError] = useState<ApiErrorDetails | null>(null);
  const [announcement, setAnnouncement] = useState<string>('');
  const [route, setRoute] = useState(() =>
    window.location.pathname.startsWith('/console') ? 'console' : 'home',
  );

  const streamAbortRef = useRef<AbortController | null>(null);
  // Buyer-side state the server never sees: channel bearer token and spend guard.
  const accessTokenRef = useRef<string | null>(null);
  const guardRef = useRef<SpendGuard | null>(null);

  const loadMeta = useCallback(async () => {
    setBackendStatus('checking');
    try {
      const [h, a] = await Promise.all([fetchHealth(), fetchAssets()]);
      setHealth(h);
      setAssets(a);
      setSelectedAsset((current) =>
        a.some((asset) => asset.symbol === current) ? current : a[0]?.symbol ?? current,
      );
      setBackendStatus('online');
    } catch {
      setBackendStatus('offline');
    }
  }, []);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    const handlePopState = () =>
      setRoute(window.location.pathname.startsWith('/console') ? 'console' : 'home');
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
    };
  }, []);

  const currentAssetMeta = assets.find((a) => a.symbol === selectedAsset);
  const currencySign = currentAssetMeta?.currencySign ?? '';
  const pricePerToken = currentAssetMeta?.pricePerToken ?? 0;
  const isStreaming = status === 'streaming';

  const navigate = (path: '/console' | '/') => {
    window.history.pushState({}, '', path);
    setRoute(path === '/console' ? 'console' : 'home');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const abortStream = () => {
    if (streamAbortRef.current) {
      streamAbortRef.current.abort();
      streamAbortRef.current = null;
    }
  };

  const resetForFreshChannel = (nextAsset = selectedAsset, nextDeposit = depositAmount) => {
    abortStream();
    setChannel(null);
    setStatus('idle');
    setOutputText('');
    setTokenCount(0);
    setElapsedSeconds(0);
    setSpentAmount(0);
    setRemainingAmount(nextDeposit);
    setVouchers([]);
    setUpstreamUsage(null);
    setReceipt(null);
    setError(null);
    setSelectedAsset(nextAsset);
  };

  const handleSelectAsset = (asset: AssetSymbol) => {
    if (isStreaming) return;
    const defaultBudget = asset === 'USDC' ? 0.05 : 0.5;
    setDepositAmount(defaultBudget);
    if (channel && channel.status !== 'settled') {
      resetForFreshChannel(asset, defaultBudget);
      return;
    }
    setSelectedAsset(asset);
    setRemainingAmount(defaultBudget);
    setReceipt(null);
  };

  const handleDepositChange = (val: number) => {
    setDepositAmount(val);
    if (!channel || channel.status === 'settled') {
      setRemainingAmount(val);
    }
  };

  const handleApplySecret = (secret: string) => {
    setError(null);
    try {
      const next = loadOrCreateClientWallet(secret);
      setWallet(next);
      setCustomSecretInput('');
      setFriendbotFundedAddr(null);
      setAnnouncement(`Loaded Testnet buyer address ${next.buyerAddress}`);
    } catch {
      setError({ message: 'Invalid Stellar secret key (expected S... 56-char key).' });
    }
  };

  const handleConnectFreighter = async () => {
    setError(null);
    try {
      if (!health) throw new Error('Server health unknown.');
      const next = await connectFreighter(health.networkPassphrase);
      setWallet(next);
      setFriendbotFundedAddr(null);
      setAnnouncement(`Connected Freighter account ${next.buyerAddress}`);
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Could not connect Freighter.' });
    }
  };

  const handleFundFriendbot = async () => {
    setError(null);
    setIsFunding(true);
    try {
      await fundViaFriendbot(wallet.buyerAddress);
      setFriendbotFundedAddr(wallet.buyerAddress);
      setAnnouncement(`Funded ${wallet.buyerAddress} with Testnet XLM via Friendbot.`);
    } catch (err) {
      setError({
        message: err instanceof Error ? err.message : 'Friendbot funding failed.',
      });
    } finally {
      setIsFunding(false);
    }
  };

  const handleStartStream = async (forceSandbox = false) => {
    setError(null);
    setReceipt(null);

    let activeChannel = channel;
    let activeWallet = wallet;

    try {
      if (
        forceSandbox ||
        !activeChannel ||
        activeChannel.status === 'settled' ||
        activeChannel.status === 'timeout' ||
        activeChannel.asset !== selectedAsset ||
        activeChannel.protocol !== protocol
      ) {
        // Fresh ephemeral voucher keypair per channel.
        activeWallet = withFreshVoucherKey(wallet);
        setWallet(activeWallet);
        setIsOpening(true);

        const wantLive = !forceSandbox && health?.mode === 'testnet-live';
        if (wantLive) {
          if (selectedAsset === 'XLM' && friendbotFundedAddr !== activeWallet.buyerAddress && !activeWallet.isCustomSecret) {
            try {
              await fundViaFriendbot(activeWallet.buyerAddress);
              setFriendbotFundedAddr(activeWallet.buyerAddress);
            } catch {
              // If already funded in a prior session, prepareOpen will succeed anyway.
            }
          }

          const prepared = await prepareOpenChannel({
            asset: selectedAsset,
            depositAmount,
            buyerAddress: activeWallet.buyerAddress,
            buyerPublicKeyHex: activeWallet.voucherPublicKeyHex,
            protocol,
          });
          if (!health) throw new Error('Server health unknown; refusing to sign.');
          // Refuse to sign unless the transaction does exactly what the buyer asked for.
          const expect = {
            unsignedXdr: prepared.unsignedXdr,
            networkPassphrase: health.networkPassphrase,
            buyerAddress: activeWallet.buyerAddress,
            providerAddress: health.providerAddress,
            tokenAddress: TESTNET_SAC[selectedAsset],
            depositStroops: BigInt(Math.round(depositAmount * 10_000_000)),
            voucherPublicKeyHex: activeWallet.voucherPublicKeyHex,
          };
          let expectedContract: string;
          if (protocol === 'mpp') {
            await assertFactoryWasmHash({ rpcUrl: RPC_URL, networkPassphrase: health.networkPassphrase, factoryId: MPP_FACTORY_ID });
            expectedContract = assertMppOpenTransaction({ ...expect, factoryId: MPP_FACTORY_ID }).channelAddress;
          } else {
            expectedContract = pinnedContractId(health);
            assertOpenTransaction({ ...expect, contractId: expectedContract });
          }
          if (activeWallet.kind === 'freighter') setAnnouncement('Approve the channel open in Freighter...');
          const signedXdr = await signOpenTransaction(activeWallet, prepared.unsignedXdr, prepared.networkPassphrase);
          activeChannel = await submitSignedOpen({
            draftId: prepared.draftId,
            signedXdr,
          });
          if (activeChannel.contractId !== expectedContract) {
            throw new Error(`Server registered the channel on ${activeChannel.contractId}, expected ${expectedContract}.`);
          }
        } else {
          activeChannel = await openSandboxChannel({
            asset: selectedAsset,
            depositAmount,
            buyerAddress: activeWallet.buyerAddress,
            buyerPublicKeyHex: activeWallet.voucherPublicKeyHex,
            protocol,
          });
        }

        if (!activeChannel.accessToken) throw new Error('Server did not return a channel access token.');
        accessTokenRef.current = activeChannel.accessToken;
        const quotedPrice = assets.find((a) => a.symbol === activeChannel!.asset)?.pricePerTokenStroops;
        if (!quotedPrice || !health) throw new Error('No price quote for this asset; refusing to stream.');
        guardRef.current = new SpendGuard({
          networkPassphrase: health.networkPassphrase,
          contractId: activeChannel.contractId,
          onChainChannelId: BigInt(activeChannel.onChainChannelId),
          depositStroops: BigInt(activeChannel.depositStroops),
          pricePerChunkStroops: BigInt(quotedPrice),
          protocol: activeChannel.protocol ?? 'paypulse',
        });
        setChannel(activeChannel);
        setOutputText('');
        setTokenCount(0);
        setElapsedSeconds(0);
        setSpentAmount(0);
        setRemainingAmount(activeChannel.depositAmount);
        setVouchers([]);
        setUpstreamUsage(null);
        setIsOpening(false);
        setAnnouncement(
          `Opened non-custodial ${activeChannel.asset} channel (${activeChannel.mode === 'testnet-live' ? 'Live Testnet' : 'Sandbox'}).`,
        );
      }

      abortStream();
      const controller = new AbortController();
      streamAbortRef.current = controller;
      // Each question gets a fresh answer pane; spend stays cumulative for the channel.
      setOutputText('');
      setStatus('streaming');
      setAnnouncement('Streaming metered AI response.');

      const accessToken = accessTokenRef.current;
      const guard = guardRef.current;
      if (!accessToken || !guard) throw new Error('Open a new channel to stream.');

      const res = await openStream({
        channelId: activeChannel.channelId,
        prompt: prompt.trim() || DEFAULT_PROMPT,
        accessToken,
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        throw new Error(`Stream request failed (HTTP ${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const handleEvent = async (block: string) => {
        let eventName = 'message';
        const dataLines: string[] = [];
        for (const rawLine of block.split('\n')) {
          if (rawLine.startsWith('event:')) eventName = rawLine.slice(6).trim();
          else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trim());
        }
        if (dataLines.length === 0) return;

        const data = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;

        if (eventName === 'token') {
          guard.noteChunk();
          setOutputText((prev) => prev + String(data.token ?? ''));
          setTokenCount(Number(data.tokenCount ?? 0));
          setElapsedSeconds(Number(data.elapsedSeconds ?? 0));
          setSpentAmount(Number(data.cumulativeCost ?? 0));
          setRemainingAmount(Number(data.remainingAmount ?? 0));
        } else if (eventName === 'usage') {
          setUpstreamUsage(data as unknown as UpstreamUsage);
        } else if (eventName === 'voucher_required') {
          const req = data as {
            nextNonce: number;
            amountStroops: string;
            messageHex: string;
            tokenCount: number;
          };
          // Throws (nothing is signed) if the server asks for more than was received.
          const approved = guard.approve(req);
          const signatureHex = signVoucherMessageHex(bytesToHex(approved.message), activeWallet.voucherKeypair);
          const ack = await submitClientVoucher({
            channelId: activeChannel!.channelId,
            nonce: approved.nonce,
            amountStroops: approved.amount.toString(),
            signatureHex,
            tokenCount: req.tokenCount,
          });
          setVouchers(ack.channel.vouchers);
          setChannel(ack.channel);
        } else if (eventName === 'voucher') {
          const voucher = data as unknown as SignedVoucher;
          setVouchers((prev) => (prev.some((v) => v.nonce === voucher.nonce) ? prev : [...prev, voucher]));
        } else if (eventName === 'stopped') {
          const payload = data as { reason: string; channel: ChannelState };
          setChannel(payload.channel);
          setVouchers(payload.channel.vouchers);
          setSpentAmount(payload.channel.spentAmount);
          setRemainingAmount(payload.channel.remainingAmount);
          setTokenCount(payload.channel.tokenCount);
          setElapsedSeconds(payload.channel.elapsedSeconds);
          setUpstreamUsage(payload.channel.upstreamUsage);
          setStatus(payload.channel.status);
          if (payload.reason === 'voucher-timeout') {
            setError({ message: 'Stream halted by server backpressure: missing client voucher.' });
          }
        } else if (eventName === 'done') {
          const payload = data as { channel: ChannelState };
          setChannel(payload.channel);
          setVouchers(payload.channel.vouchers);
          setSpentAmount(payload.channel.spentAmount);
          setRemainingAmount(payload.channel.remainingAmount);
          setTokenCount(payload.channel.tokenCount);
          setElapsedSeconds(payload.channel.elapsedSeconds);
          setUpstreamUsage(payload.channel.upstreamUsage);
          setStatus('open');
        } else if (eventName === 'error') {
          setError({ message: String(data.message ?? 'Upstream stream error') });
          setStatus('frozen');
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let sep = buffer.indexOf('\n\n');
        while (sep !== -1) {
          const block = buffer.slice(0, sep).trim();
          buffer = buffer.slice(sep + 2);
          if (block) {
            await handleEvent(block);
          }
          sep = buffer.indexOf('\n\n');
        }
      }
      streamAbortRef.current = null;
    } catch (err) {
      setIsOpening(false);
      if (err instanceof DOMException && err.name === 'AbortError') return;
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
          message: err instanceof Error ? err.message : 'Unable to complete stream.',
        });
      }
    }
  };

  const handleKillStream = async () => {
    abortStream();
    if (!channel) return;
    setError(null);
    try {
      if (!accessTokenRef.current) throw new Error('Missing channel access token.');
      const result = await stopChannel(channel.channelId, accessTokenRef.current);
      setChannel(result.channel);
      setVouchers(result.channel.vouchers);
      setSpentAmount(result.channel.spentAmount);
      setRemainingAmount(result.channel.remainingAmount);
      setTokenCount(result.channel.tokenCount);
      setElapsedSeconds(result.channel.elapsedSeconds);
      setStatus('frozen');
      setAnnouncement(`Stream stopped at ${result.channel.tokenCount} chunks.`);
    } catch (err) {
      setError({
        message: err instanceof Error ? err.message : 'Failed to stop stream.',
      });
    }
  };

  const handleSettle = async () => {
    if (!channel) return;
    abortStream();
    setError(null);
    setIsSettling(true);
    try {
      let finalClientVoucher:
        | { nonce: number; amountStroops: string; signatureHex: string; tokenCount: number }
        | undefined;

      if (channel.nonCustodial) {
        const challenge = await fetchVoucherChallenge(channel.channelId);
        const lastSignedAmount = BigInt(vouchers[vouchers.length - 1]?.amountStroops ?? '0');
        const needsFinalSign =
          vouchers.length === 0 ||
          BigInt(challenge.amountStroops) > lastSignedAmount ||
          challenge.tokenCount > (channel.acknowledgedTokens ?? 0);
        if (needsFinalSign) {
          if (!guardRef.current) throw new Error('Spend guard missing; open a new channel.');
          const approved = guardRef.current.approve(challenge);
          finalClientVoucher = {
            nonce: approved.nonce,
            amountStroops: approved.amount.toString(),
            signatureHex: signVoucherMessageHex(bytesToHex(approved.message), wallet.voucherKeypair),
            tokenCount: challenge.tokenCount,
          };
        }
      }

      if (!accessTokenRef.current) throw new Error('Missing channel access token.');
      const result = await settleChannel({
        accessToken: accessTokenRef.current,
        channelId: channel.channelId,
        finalClientVoucher,
      });
      setChannel(result.channel);
      setVouchers(result.channel.vouchers);
      setSpentAmount(result.channel.spentAmount);
      setRemainingAmount(result.channel.remainingAmount);
      setReceipt(result.receipt);
      setStatus('settled');
      setAnnouncement(`Channel settled. ${result.receipt.settlementRatioLabel}.`);
    } catch (err) {
      setError({
        message: err instanceof Error ? err.message : 'Settlement failed.',
      });
    } finally {
      setIsSettling(false);
    }
  };

  const canStart =
    backendStatus === 'online' &&
    Boolean(currentAssetMeta) &&
    !isStreaming &&
    status !== 'frozen';
  const canKill = isStreaming && Boolean(channel);
  const canSettle =
    Boolean(channel) &&
    status !== 'settled' &&
    status !== 'timeout';
  const activeStep = status === 'settled' ? 3 : isStreaming ? 2 : channel ? 3 : 1;
  const flowHint =
    backendStatus !== 'online'
      ? 'Connecting to the PayPulse metering service…'
      : !channel
        ? 'Pick XLM (1-click free Testnet) or USDC, set a small spending cap, and stream.'
        : isStreaming
          ? 'Streaming live — hit Stop anytime to freeze spending.'
          : status === 'settled'
            ? 'Done — exact amount paid and unspent balance returned in one transaction.'
            : 'Click below to pay for what was delivered and refund the rest.';

  return (
    <>
      {route === 'home' ? (
        <LandingPage
          backendStatus={backendStatus}
          health={health}
          assets={assets}
          onRetry={() => void loadMeta()}
          onOpenConsole={() => navigate('/console')}
        />
      ) : (
        <div className="flex min-h-dvh flex-col bg-[#0b0e12] text-slate-100">
          <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
            {announcement}
          </div>
          <TopBar
            selectedAsset={selectedAsset}
            onSelectAsset={handleSelectAsset}
            protocol={protocol}
            onSelectProtocol={(p) => {
              if (isStreaming) return;
              if (channel && channel.status !== 'settled') resetForFreshChannel();
              setProtocol(p);
            }}
            assetDisabled={backendStatus !== 'online' || isStreaming || isOpening || isSettling}
            walletAddress={channel?.buyerAddress ?? wallet.buyerAddress}
            walletRole={wallet.kind === 'freighter' ? 'Buyer (Freighter)' : 'Buyer (Local Key)'}
            health={health}
            assets={assets}
            backendStatus={backendStatus}
            onOpenOverview={() => navigate('/')}
          />

          <main className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col gap-5 px-4 py-6 sm:px-6 sm:py-8">
            <section className="border-b border-white/[0.08] pb-5" aria-labelledby="console-title">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h1 id="console-title" className="font-serif text-3xl tracking-tight text-slate-100 sm:text-4xl">
                    Pay AI per word, stop anytime
                  </h1>
                  <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">{flowHint}</p>
                </div>
              </div>

              <ol aria-label="Payment flow progress" className="mt-5 grid grid-cols-3 border-y border-white/[0.08]">
                {['Set cap', 'Stream & meter', 'Settle & refund'].map((label, index) => {
                  const step = index + 1;
                  const complete = step < activeStep || status === 'settled';
                  const active = step === activeStep && status !== 'settled';
                  return (
                    <li
                      key={label}
                      aria-current={active ? 'step' : undefined}
                      className={`flex items-center gap-2 border-b-2 px-2 py-3 sm:gap-3 sm:px-3 ${active ? 'border-teal-200 text-teal-100' : complete ? 'border-emerald-400/70 text-emerald-200' : 'border-transparent text-slate-500'}`}
                    >
                      <span className="font-mono-tabular text-[10px] sm:text-xs">
                        {complete ? '✓' : `0${step}`}
                      </span>
                      <span className="text-xs font-medium sm:text-sm">{label}</span>
                    </li>
                  );
                })}
              </ol>
            </section>

            {backendStatus !== 'online' && (
              <div
                role={backendStatus === 'offline' ? 'alert' : 'status'}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-4 py-3 text-sm text-amber-100"
              >
                <span>
                  {backendStatus === 'checking'
                    ? 'Reading live channel configuration…'
                    : 'The metering API is offline. Start the backend to open a channel.'}
                </span>
                {backendStatus === 'offline' && (
                  <button
                    type="button"
                    onClick={() => void loadMeta()}
                    className="min-h-10 rounded-md border border-amber-300/30 px-3 text-xs font-semibold text-amber-100 hover:bg-amber-200/10"
                  >
                    Check again
                  </button>
                )}
              </div>
            )}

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
                llmSource={health?.llmSource ?? 'simulator'}
                llmModel={health?.llmModel ?? 'paypulse-local-simulator'}
                upstreamUsage={upstreamUsage}
                buyerAddress={wallet.buyerAddress}
                isCustomSecret={wallet.isCustomSecret}
                walletKind={wallet.kind}
                onConnectFreighter={() => void handleConnectFreighter()}
                isFriendbotFunded={friendbotFundedAddr === wallet.buyerAddress}
                isFunding={isFunding}
                customSecretInput={customSecretInput}
                onCustomSecretInputChange={setCustomSecretInput}
                onApplySecret={handleApplySecret}
                onFundFriendbot={() => void handleFundFriendbot()}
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
                vouchers={vouchers}
                voucherIntervalTokens={health?.voucherIntervalTokens ?? null}
                isSettling={isSettling}
                canSettle={canSettle}
                onSettle={() => void handleSettle()}
              />
            </div>

            {receipt && (
              <SettlementReceiptCard
                receipt={receipt}
                onNewChannel={() => resetForFreshChannel(selectedAsset, depositAmount)}
              />
            )}
          </main>

          <footer className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-white/[0.07] px-4 py-4 text-[11px] text-slate-600 sm:px-6">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="underline decoration-slate-700 underline-offset-4 hover:text-slate-300"
            >
              PayPulse overview
            </button>
            <span>Non-custodial buyer-signed PAYPULSE_V2 commitments on Stellar Soroban.</span>
          </footer>
        </div>
      )}
    </>
  );
}

export default App;
