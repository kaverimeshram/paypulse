import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
} from '@stellar/stellar-sdk';
import { ChannelStore } from '../channelStore.js';
import {
  buildVoucherMessage,
  computeNetworkId,
  generateEd25519Keypair,
  signVoucherPayload,
  verifyVoucherSignature,
} from '../crypto.js';
import { tokenizeText } from '../demoLlm.js';
import {
  GuardError,
  SpendGuard,
  assertOpenTransaction,
  buildCommitmentMessage,
  buildMppCommitment as clientMppCommitment,
} from '../../../frontend/src/lib/paypulseClient.js';
import { buildMppCommitment } from '../mpp.js';

const CONTRACT = 'CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX';
import {
  getLiveConfigDiagnostics,
  getStellarMode,
  verifySignedOpenChannelXdr,
} from '../stellar.js';

describe('PayPulse Ed25519 Voucher Protocol', () => {
  it('constructs the exact 115-byte PAYPULSE_V2 payload bound to the contract', () => {
    const networkId = computeNetworkId();
    const message = buildVoucherMessage({
      networkId,
      contractId: CONTRACT,
      onChainChannelId: 42n,
      amountStroops: 120_000n,
      nonce: 7n,
    });

    assert.equal(message.length, 115);
    assert.equal(message.subarray(0, 11).toString('ascii'), 'PAYPULSE_V2');
    assert.deepEqual(message.subarray(11, 43), networkId);
    assert.deepEqual(message.subarray(43, 83), Buffer.from(new Address(CONTRACT).toScVal().toXDR()));
    assert.equal(message.readBigUInt64BE(83), 42n);
    assert.equal(message.readBigUInt64BE(107), 7n);

    const other = buildVoucherMessage({
      networkId,
      contractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
      onChainChannelId: 42n,
      amountStroops: 120_000n,
      nonce: 7n,
    });
    assert.notDeepEqual(message, other);
  });

  it('client guard builds byte-identical commitments to the server', () => {
    const server = buildVoucherMessage({
      networkId: computeNetworkId(Networks.TESTNET),
      contractId: CONTRACT,
      onChainChannelId: 9n,
      amountStroops: 12_345n,
      nonce: 3n,
    });
    const client = buildCommitmentMessage({
      networkPassphrase: Networks.TESTNET,
      contractId: CONTRACT,
      onChainChannelId: 9n,
      cumulativeAmount: 12_345n,
      nonce: 3n,
    });
    assert.equal(Buffer.from(client).toString('hex'), server.toString('hex'));
  });

  it('signs and verifies valid Ed25519 vouchers and rejects tampering', () => {
    const kp = generateEd25519Keypair();
    const msg = buildVoucherMessage({
      networkId: computeNetworkId(),
      contractId: CONTRACT,
      onChainChannelId: 1n,
      amountStroops: 10_000n,
      nonce: 3n,
    });
    const sig = signVoucherPayload(kp.privateKey, msg);

    assert.equal(
      verifyVoucherSignature({
        publicKeyHex: kp.publicKeyHex,
        messageHex: msg.toString('hex'),
        signatureHex: sig.toString('hex'),
      }),
      true,
    );

    const tampered = Buffer.from(msg);
    tampered[60] ^= 0xff;
    assert.equal(
      verifyVoucherSignature({
        publicKeyHex: kp.publicKeyHex,
        messageHex: tampered.toString('hex'),
        signatureHex: sig.toString('hex'),
      }),
      false,
    );
  });
});

describe('Non-Custodial ChannelStore, Backpressure & Persistence', () => {
  it('accepts client-signed vouchers, rejects forged ones, and persists across restarts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paypulse-test-'));
    const persistPath = path.join(tmpDir, 'channels.json');
    const clientKp = generateEd25519Keypair();
    const attackerKp = generateEd25519Keypair();

    try {
      const store = new ChannelStore({ persistPath });
      const opened = store.openChannel({
        asset: 'XLM',
        depositAmount: 0.5,
        buyerPublicKeyHex: clientKp.publicKeyHex,
        forceSandbox: true,
      });

      assert.equal(opened.asset, 'XLM');
      assert.equal(opened.nonCustodial, true);
      assert.equal(opened.mode, 'testnet-sandbox');

      store.beginStream(opened.channelId);

      // Stream 5 chunks until client voucher challenge triggers.
      let challenge: { nextNonce: number; amountStroops: string; messageHex: string } | null = null;
      for (let i = 1; i <= 5; i += 1) {
        const m = store.recordToken(opened.channelId);
        assert.equal(m.voucher, null);
        if (i === 5) challenge = m.needsClientVoucher;
      }
      assert.ok(challenge);
      assert.equal(challenge.nextNonce, 1);

      // Forged signature from attacker keypair must be rejected.
      const forgedSig = signVoucherPayload(
        attackerKp.privateKey,
        Buffer.from(challenge.messageHex, 'hex'),
      );
      assert.throws(() => {
        store.submitClientVoucher({
          channelId: opened.channelId,
          nonce: challenge!.nextNonce,
          amountStroops: challenge!.amountStroops,
          signatureHex: forgedSig.toString('hex'),
          tokenCount: 5,
        });
      });

      // Valid client-signed voucher succeeds.
      const validSig = signVoucherPayload(
        clientKp.privateKey,
        Buffer.from(challenge.messageHex, 'hex'),
      );
      const submitted = store.submitClientVoucher({
        channelId: opened.channelId,
        nonce: challenge.nextNonce,
        amountStroops: challenge.amountStroops,
        signatureHex: validSig.toString('hex'),
        tokenCount: 5,
      });
      assert.equal(submitted.voucher.signer, 'client');
      assert.equal(submitted.voucher.verified, true);

      // Reload from disk to verify durable state.
      const reloadedStore = new ChannelStore({ persistPath });
      const loaded = reloadedStore.getChannel(opened.channelId);
      assert.ok(loaded);
      assert.equal(loaded.vouchers.length, 1);
      assert.equal(loaded.acknowledgedTokens, 5);

      const receipt = await reloadedStore.settleChannel(opened.channelId);
      assert.equal(receipt.nonCustodial, true);
      assert.equal(receipt.txHash, null);
      assert.equal(receipt.explorerUrl, null);
      assert.match(receipt.receiptDigest, /^[a-f0-9]{64}$/);
      assert.equal(BigInt(receipt.earnedStroops) + BigInt(receipt.refundedStroops), 5_000_000n);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('halts backpressure waiter when client withholds voucher signature', async () => {
    const clientKp = generateEd25519Keypair();
    const store = new ChannelStore({ persistPath: null });
    const opened = store.openChannel({
      asset: 'USDC',
      depositAmount: 0.05,
      buyerPublicKeyHex: clientKp.publicKeyHex,
      forceSandbox: true,
    });

    const controller = store.beginStream(opened.channelId);
    for (let i = 1; i <= 5; i += 1) {
      store.recordToken(opened.channelId);
    }

    const acked = await store.waitForVoucherAck(opened.channelId, 1000n, controller.signal, 80);
    assert.equal(acked, false);
  });

  it('supports server-test sandbox fallback and 0-spend refunds', async () => {
    const store = new ChannelStore({ persistPath: null });
    const usdc = store.openChannel({ asset: 'USDC', depositAmount: 0.02, forceSandbox: true });
    assert.equal(usdc.nonCustodial, false);

    const receipt = await store.settleChannel(usdc.channelId);
    assert.equal(receipt.earnedAmount, 0);
    assert.equal(receipt.refundedAmount, 0.02);
    assert.equal(receipt.signatureVerified, true);
    assert.equal(receipt.billingBasis, 'streamed-chunks');
  });

  it('reconciles billable stroops against upstream completion_tokens while respecting rolling floor', async () => {
    const clientKp = generateEd25519Keypair();
    const store = new ChannelStore({ persistPath: null });
    const opened = store.openChannel({
      asset: 'XLM',
      depositAmount: 0.5,
      buyerPublicKeyHex: clientKp.publicKeyHex,
      forceSandbox: true,
    });

    store.beginStream(opened.channelId);
    // 5 chunks metered -> client signs voucher #1 for 5,000 stroops.
    let challenge: { nextNonce: number; amountStroops: string; messageHex: string } | null = null;
    for (let i = 1; i <= 8; i += 1) {
      const m = store.recordToken(opened.channelId);
      if (i === 5) challenge = m.needsClientVoucher;
    }
    const sig1 = signVoucherPayload(clientKp.privateKey, Buffer.from(challenge!.messageHex, 'hex'));
    store.submitClientVoucher({
      channelId: opened.channelId,
      nonce: challenge!.nextNonce,
      amountStroops: challenge!.amountStroops,
      signatureHex: sig1.toString('hex'),
      tokenCount: 5,
    });

    // Upstream reports 7 completion tokens (7 * 1000 = 7,000 stroops >= 5,000 rolling floor).
    store.recordUpstreamUsage(opened.channelId, {
      promptTokens: 10,
      completionTokens: 7,
      totalTokens: 17,
    });

    const finalChallenge = store.buildNextVoucherChallenge(opened.channelId);
    assert.equal(finalChallenge.amountStroops, '7000');

    const sig2 = signVoucherPayload(clientKp.privateKey, Buffer.from(finalChallenge.messageHex, 'hex'));
    const receipt = await store.settleChannel(opened.channelId, {
      nonce: finalChallenge.nextNonce,
      amountStroops: finalChallenge.amountStroops,
      signatureHex: sig2.toString('hex'),
      tokenCount: finalChallenge.tokenCount,
    });
    assert.equal(receipt.earnedStroops, '7000');
    assert.equal(receipt.billingBasis, 'upstream-completion-tokens');
  });

  it('verifies signed open_channel_with_key XDR strictly against server draft', () => {
    const buyerKp = Keypair.random();
    const providerKp = Keypair.random();
    const attackerKp = Keypair.random();
    const contractId = 'CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX';
    const tokenAddress = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    const voucherPubKey = Buffer.alloc(32, 9);
    const acc = {
      accountId: () => buyerKp.publicKey(),
      sequenceNumber: () => '100',
      incrementSequenceNumber: () => {},
    };

    const buildSigned = (deposit: bigint, signer = buyerKp) => {
      const tx = new TransactionBuilder(acc, {
        fee: BASE_FEE,
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(
          new Contract(contractId).call(
            'open_channel_with_key',
            new Address(buyerKp.publicKey()).toScVal(),
            new Address(providerKp.publicKey()).toScVal(),
            new Address(tokenAddress).toScVal(),
            nativeToScVal(deposit, { type: 'i128' }),
            nativeToScVal(2000, { type: 'u32' }),
            nativeToScVal(voucherPubKey, { type: 'bytes' }),
          ),
        )
        .setTimeout(60)
        .build();
      tx.sign(signer);
      return tx.toXDR();
    };

    const validXdr = buildSigned(5_000_000n, buyerKp);
    const verified = verifySignedOpenChannelXdr({
      signedXdr: validXdr,
      buyerAddress: buyerKp.publicKey(),
      providerAddress: providerKp.publicKey(),
      tokenAddress,
      contractId,
      depositStroops: 5_000_000n,
      expiryLedger: 2000,
      buyerPublicKeyHex: voucherPubKey.toString('hex'),
    });
    assert.ok(verified);

    // Tampered deposit must fail before RPC relay.
    const tamperedDepositXdr = buildSigned(1n, buyerKp);
    assert.throws(() => {
      verifySignedOpenChannelXdr({
        signedXdr: tamperedDepositXdr,
        buyerAddress: buyerKp.publicKey(),
        providerAddress: providerKp.publicKey(),
        tokenAddress,
        contractId,
        depositStroops: 5_000_000n,
        expiryLedger: 2000,
        buyerPublicKeyHex: voucherPubKey.toString('hex'),
      });
    }, /deposit/);

    // Wrong signer must fail before RPC relay.
    const wrongSignerXdr = buildSigned(5_000_000n, attackerKp);
    assert.throws(() => {
      verifySignedOpenChannelXdr({
        signedXdr: wrongSignerXdr,
        buyerAddress: buyerKp.publicKey(),
        providerAddress: providerKp.publicKey(),
        tokenAddress,
        contractId,
        depositStroops: 5_000_000n,
        expiryLedger: 2000,
        buyerPublicKeyHex: voucherPubKey.toString('hex'),
      });
    }, /valid signature/);
  });

  it('tokenizes text into readable streaming chunks', () => {
    const tokens = tokenizeText('PayPulse streams AI tokens on Stellar.');
    assert.ok(tokens.length >= 5);
    assert.equal(tokens.join(''), 'PayPulse streams AI tokens on Stellar.');
  });
});

describe('MPP channel mode', () => {
  // Returned by prepare_commitment(12345) on a live Testnet one-way-channel opened via our factory.
  const LIVE_CHANNEL = 'CDV6QFG3M74Q3IOI6DZ5UB6KISAJREFXQUMPKYIB5R3K67YG7URN5YRW';
  const LIVE_PREPARE_COMMITMENT_12345 =
    '0000001100000001000000040000000f00000006616d6f756e7400000000000a000000000000000000000000000030390000000f000000076368616e6e656c000000001200000001ebe814db67f90da1c8f0f3da07ca44809890b78518f56101ec76af7f06fd22de0000000f00000006646f6d61696e00000000000f000000086368616e636d6d740000000f000000076e6574776f726b000000000d00000020cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd472';

  it('server and client build the exact bytes the on-chain prepare_commitment returns', () => {
    const server = buildMppCommitment({ networkPassphrase: Networks.TESTNET, channelAddress: LIVE_CHANNEL, amount: 12_345n });
    const client = clientMppCommitment({ networkPassphrase: Networks.TESTNET, channelAddress: LIVE_CHANNEL, amount: 12_345n });
    assert.equal(server.toString('hex'), LIVE_PREPARE_COMMITMENT_12345);
    assert.equal(Buffer.from(client).toString('hex'), LIVE_PREPARE_COMMITMENT_12345);
  });

  it('streams with MPP challenges and accepts an MPP-signed commitment', () => {
    const clientKp = generateEd25519Keypair();
    const store = new ChannelStore({ persistPath: null });
    const opened = store.openChannel({
      asset: 'XLM',
      depositAmount: 0.5,
      buyerPublicKeyHex: clientKp.publicKeyHex,
      forceSandbox: true,
      protocol: 'mpp',
    });
    assert.equal(opened.protocol, 'mpp');
    store.beginStream(opened.channelId);
    let challenge: (ReturnType<typeof store.recordToken>['needsClientVoucher'] & { mpp?: { request: { channel: string; methodDetails: { cumulativeAmount: string } } } }) | null = null;
    for (let i = 0; i < 5; i += 1) challenge = store.recordToken(opened.channelId).needsClientVoucher as typeof challenge;
    assert.ok(challenge?.mpp);
    assert.equal(challenge.mpp.request.channel, opened.contractId);
    assert.equal(challenge.mpp.request.methodDetails.cumulativeAmount, '5000');

    const guard = new SpendGuard({
      networkPassphrase: Networks.TESTNET,
      contractId: opened.contractId,
      onChainChannelId: 0n,
      depositStroops: 5_000_000n,
      pricePerChunkStroops: 1_000n,
      protocol: 'mpp',
    });
    for (let i = 0; i < 5; i += 1) guard.noteChunk();
    const approved = guard.approve(challenge);
    const sig = signVoucherPayload(clientKp.privateKey, Buffer.from(approved.message));
    const res = store.submitClientVoucher({
      channelId: opened.channelId,
      nonce: approved.nonce,
      amountStroops: approved.amount.toString(),
      signatureHex: sig.toString('hex'),
    });
    assert.equal(res.voucher.verified, true);
    assert.equal(res.voucher.messageHex, Buffer.from(approved.message).toString('hex'));
  });
});

describe('Buyer protections', () => {
  it('never bills more chunks than were delivered, even if upstream reports more tokens', () => {
    const clientKp = generateEd25519Keypair();
    const store = new ChannelStore({ persistPath: null });
    const opened = store.openChannel({
      asset: 'XLM',
      depositAmount: 0.5,
      buyerPublicKeyHex: clientKp.publicKeyHex,
      forceSandbox: true,
    });
    store.beginStream(opened.channelId);
    for (let i = 0; i < 3; i += 1) store.recordToken(opened.channelId);
    store.recordUpstreamUsage(opened.channelId, { promptTokens: 5, completionTokens: 500, totalTokens: 505 });
    assert.equal(store.buildNextVoucherChallenge(opened.channelId).amountStroops, '3000');
  });

  it('issues a channel access token only to the opener', () => {
    const store = new ChannelStore({ persistPath: null });
    const opened = store.openChannel({ asset: 'XLM', depositAmount: 0.5, forceSandbox: true });
    assert.match(opened.accessToken, /^ppk_/);
    assert.equal(store.hasAccess(opened.channelId, opened.accessToken), true);
    assert.equal(store.hasAccess(opened.channelId, 'ppk_wrong'), false);
    assert.equal(store.hasAccess(opened.channelId, undefined), false);
    assert.equal('accessToken' in (store.getChannel(opened.channelId) ?? {}), false);
  });

  it('client SpendGuard refuses to sign more than it received or server-altered bytes', () => {
    const guard = new SpendGuard({
      networkPassphrase: Networks.TESTNET,
      contractId: CONTRACT,
      onChainChannelId: 4n,
      depositStroops: 5_000_000n,
      pricePerChunkStroops: 1_000n,
    });
    for (let i = 0; i < 5; i += 1) guard.noteChunk();

    // Malicious server asks for the whole deposit after 5 chunks.
    assert.throws(() => guard.approve({ nextNonce: 1, amountStroops: '5000000' }), GuardError);

    // Honest amount, but server tampers the bytes it wants signed.
    const tampered = Buffer.from(
      buildCommitmentMessage({
        networkPassphrase: Networks.TESTNET,
        contractId: CONTRACT,
        onChainChannelId: 4n,
        cumulativeAmount: 5_000_000n,
        nonce: 1n,
      }),
    ).toString('hex');
    assert.throws(() => guard.approve({ nextNonce: 1, amountStroops: '5000', messageHex: tampered }), GuardError);

    const ok = guard.approve({ nextNonce: 1, amountStroops: '5000' });
    assert.equal(ok.message.length, 115);
    // Replayed nonce and lowered amount are refused.
    assert.throws(() => guard.approve({ nextNonce: 1, amountStroops: '5000' }), GuardError);
    guard.noteChunk();
    assert.throws(() => guard.approve({ nextNonce: 2, amountStroops: '4000' }), GuardError);
  });

  it('client rejects an open transaction that is not exactly the requested deposit', () => {
    const buyer = Keypair.random();
    const provider = Keypair.random();
    const token = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    const pk = Buffer.alloc(32, 7);
    const acc = { accountId: () => buyer.publicKey(), sequenceNumber: () => '1', incrementSequenceNumber: () => {} };
    const build = (deposit: bigint, fee = BASE_FEE, fn = 'open_channel_with_key') =>
      new TransactionBuilder(acc, { fee, networkPassphrase: Networks.TESTNET })
        .addOperation(
          new Contract(CONTRACT).call(
            fn,
            new Address(buyer.publicKey()).toScVal(),
            new Address(provider.publicKey()).toScVal(),
            new Address(token).toScVal(),
            nativeToScVal(deposit, { type: 'i128' }),
            nativeToScVal(2000, { type: 'u32' }),
            nativeToScVal(pk, { type: 'bytes' }),
          ),
        )
        .setTimeout(60)
        .build()
        .toXDR();
    const expect = {
      networkPassphrase: Networks.TESTNET,
      contractId: CONTRACT,
      buyerAddress: buyer.publicKey(),
      providerAddress: provider.publicKey(),
      tokenAddress: token,
      depositStroops: 5_000_000n,
      voucherPublicKeyHex: pk.toString('hex'),
    };
    assert.ok(assertOpenTransaction({ ...expect, unsignedXdr: build(5_000_000n) }));
    assert.throws(() => assertOpenTransaction({ ...expect, unsignedXdr: build(500_000_000n) }), /Deposit/);
    assert.throws(() => assertOpenTransaction({ ...expect, unsignedXdr: build(5_000_000n, '900000000') }), /Fee/);
    assert.throws(() => assertOpenTransaction({ ...expect, unsignedXdr: build(5_000_000n, BASE_FEE, 'top_up') }), /expected open_channel_with_key/);
  });
});

describe('Stellar Mode Detection & Sandbox Fallback', () => {
  it('defaults to testnet-sandbox and safely enables live without BUYER_SECRET_KEY', () => {
    const prevMode = process.env.STELLAR_MODE;
    const prevContract = process.env.CONTRACT_ID;
    const prevProvider = process.env.PROVIDER_SECRET_KEY;

    try {
      delete process.env.STELLAR_MODE;
      delete process.env.CONTRACT_ID;
      delete process.env.PROVIDER_SECRET_KEY;
      assert.equal(getStellarMode(), 'testnet-sandbox');

      process.env.STELLAR_MODE = 'live';
      const diag = getLiveConfigDiagnostics();
      assert.equal(diag.liveRequested, true);
      assert.equal(diag.mode, 'testnet-sandbox');
      assert.deepEqual(diag.missingOrInvalid, ['PROVIDER_SECRET_KEY']);

      const providerKp = Keypair.random();
      process.env.PROVIDER_SECRET_KEY = providerKp.secret();
      assert.equal(getStellarMode(), 'testnet-live');

      const store = new ChannelStore({ persistPath: null });
      const fallbackChannel = store.openChannel({
        asset: 'USDC',
        depositAmount: 0.05,
        forceSandbox: true,
      });
      assert.equal(fallbackChannel.mode, 'testnet-sandbox');
    } finally {
      if (prevMode === undefined) delete process.env.STELLAR_MODE;
      else process.env.STELLAR_MODE = prevMode;
      if (prevContract === undefined) delete process.env.CONTRACT_ID;
      else process.env.CONTRACT_ID = prevContract;
      if (prevProvider === undefined) delete process.env.PROVIDER_SECRET_KEY;
      else process.env.PROVIDER_SECRET_KEY = prevProvider;
    }
  });
});

describe('agent drop-in (MCP server and OpenAI-compatible proxy)', () => {
  it('flattens chat messages into one prompt that keeps the latest turns within the limit', async () => {
    const { flattenMessages } = await import('../../../cli/agentClient.js');
    assert.equal(flattenMessages([{ role: 'user', content: 'Hi there' }]), 'Hi there');
    assert.equal(
      flattenMessages([
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: [{ type: 'text', text: 'Two colors?' }] },
      ]),
      'system: Be brief.\nuser: Two colors?',
    );
    const long = flattenMessages([
      { role: 'user', content: 'x'.repeat(3000) },
      { role: 'assistant', content: 'y'.repeat(3000) },
      { role: 'user', content: 'latest question' },
    ]);
    assert.ok(long.length <= 4000);
    assert.ok(long.endsWith('user: latest question'));
    assert.ok(!long.includes('x'));
  });
});

describe('seller upstream selection', () => {
  it('uses a keyless upstream only on this machine, so the zero-key sandbox stays a labelled simulator', async () => {
    const { isUpstreamConfigured } = await import('../demoLlm.js');
    const keys = ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_ALLOW_NO_KEY'] as const;
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    const set = (vals: Partial<Record<(typeof keys)[number], string>>) => {
      for (const k of keys) delete process.env[k];
      Object.assign(process.env, vals);
    };
    try {
      set({});
      assert.equal(isUpstreamConfigured(), false);
      set({ OPENAI_BASE_URL: 'https://api.groq.com/openai/v1' }); // .env.example default, no key
      assert.equal(isUpstreamConfigured(), false);
      set({ OPENAI_BASE_URL: 'http://localhost:11434/v1' }); // Ollama
      assert.equal(isUpstreamConfigured(), true);
      set({ OPENAI_BASE_URL: 'http://127.0.0.1:8000/v1' }); // vLLM / llama.cpp
      assert.equal(isUpstreamConfigured(), true);
      set({ OPENAI_BASE_URL: 'https://gpu.example.com/v1', OPENAI_ALLOW_NO_KEY: 'true' });
      assert.equal(isUpstreamConfigured(), true);
      set({ OPENAI_API_KEY: 'k', OPENAI_BASE_URL: 'https://api.groq.com/openai/v1' });
      assert.equal(isUpstreamConfigured(), true);
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});

describe('closing mid-stream', () => {
  it('signs only for chunks that arrived when the server counted chunks still in flight', () => {
    const contractId = 'CB5EYHDX6I4YCQDLSE462BH6Q4XZHT4ZNFYGK2YAW2RRLZY22NVMP6CX';
    const guard = new SpendGuard({
      networkPassphrase: Networks.TESTNET,
      contractId,
      onChainChannelId: 7n,
      depositStroops: 5_000_000n,
      pricePerChunkStroops: 1000n,
    });
    for (let i = 0; i < 5; i += 1) guard.noteChunk();
    guard.approve({ nextNonce: 1, amountStroops: '5000' });
    for (let i = 0; i < 5; i += 1) guard.noteChunk();

    // The live bug: Settle pressed mid-stream; the server had sent 15 chunks, the browser saw 10.
    assert.throws(() => guard.approve({ nextNonce: 2, amountStroops: '15000' }), /only 10 chunks/);
    const capped = guard.approveFinal({ nextNonce: 2, amountStroops: '15000', messageHex: 'ab', tokenCount: 15 });
    assert.ok(capped);
    assert.equal(capped.amount, 10_000n);
    assert.equal(capped.tokenCount, 10);
    assert.equal(
      Buffer.from(capped.message).toString('hex'),
      Buffer.from(
        buildCommitmentMessage({
          networkPassphrase: Networks.TESTNET,
          contractId,
          onChainChannelId: 7n,
          cumulativeAmount: 10_000n,
          nonce: 2n,
        }),
      ).toString('hex'),
    );
    // Nothing new since the last signature: nothing to sign.
    assert.equal(guard.approveFinal({ nextNonce: 3, amountStroops: '15000', tokenCount: 15 }), null);
    // Trailing chunks that did arrive are paid, and a server ask at or below them is taken as is.
    guard.noteChunk();
    guard.noteChunk();
    const trailing = guard.approveFinal({ nextNonce: 3, amountStroops: '12000', tokenCount: 12 });
    assert.equal(trailing?.amount, 12_000n);
  });
});
