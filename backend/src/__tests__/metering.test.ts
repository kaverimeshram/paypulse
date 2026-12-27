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
  getLiveConfigDiagnostics,
  getStellarMode,
  verifySignedOpenChannelXdr,
} from '../stellar.js';

describe('PayPulse Ed25519 Voucher Protocol', () => {
  it('constructs the exact 75-byte canonical payload matching Soroban contract', () => {
    const networkId = computeNetworkId();
    const message = buildVoucherMessage({
      networkId,
      onChainChannelId: 42n,
      amountStroops: 120_000n,
      nonce: 7n,
    });

    assert.equal(message.length, 75);
    assert.equal(message.subarray(0, 11).toString('ascii'), 'PAYPULSE_V1');
    assert.deepEqual(message.subarray(11, 43), networkId);
    assert.equal(message.readBigUInt64BE(43), 42n);
    assert.equal(message.readBigUInt64BE(67), 7n);
  });

  it('signs and verifies valid Ed25519 vouchers and rejects tampering', () => {
    const kp = generateEd25519Keypair();
    const msg = buildVoucherMessage({
      networkId: computeNetworkId(),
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
    const contractId = 'CAJXJOQY4LVSLHH3FKC4AIO5F7IXWWRAY4MXADAMLZCHAMWILNYDQPI5';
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
