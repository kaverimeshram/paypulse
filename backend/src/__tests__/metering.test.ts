import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { ChannelStore } from '../channelStore.js';
import {
  buildVoucherMessage,
  computeNetworkId,
  generateEd25519Keypair,
  signVoucherPayload,
  verifyVoucherSignature,
} from '../crypto.js';
import { tokenizeText } from '../demoLlm.js';
import { getLiveConfigDiagnostics, getStellarMode } from '../stellar.js';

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

    // Tamper with amount byte.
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

describe('ChannelStore Metering & Settlement Lifecycle', () => {
  it('emits signed rolling micro-vouchers every 5 tokens and settles atomically', async () => {
    const store = new ChannelStore();
    const opened = store.openChannel({ asset: 'USDC', depositAmount: 0.05 });

    assert.equal(opened.asset, 'USDC');
    assert.equal(opened.status, 'open');
    assert.equal(opened.depositAmount, 0.05);
    assert.equal(opened.remainingAmount, 0.05);

    store.beginStream(opened.channelId);

    let voucherCount = 0;
    for (let i = 1; i <= 12; i += 1) {
      const m = store.recordToken(opened.channelId);
      assert.equal(m.tokenCount, i);
      if (i % 5 === 0) {
        assert.ok(m.voucher, `Expected voucher at token ${i}`);
        assert.equal(m.voucher.verified, true);
        assert.equal(m.voucher.nonce, i / 5);
        voucherCount += 1;
      } else {
        assert.equal(m.voucher, null);
      }
    }
    assert.equal(voucherCount, 2);

    // Instant circuit breaker freezes trailing tokens (11, 12) into voucher #3.
    const stopped = store.stopChannel(opened.channelId);
    assert.equal(stopped.channel.status, 'frozen');
    assert.ok(stopped.frozenVoucher);
    assert.equal(stopped.frozenVoucher.nonce, 3);
    assert.equal(stopped.frozenVoucher.tokenCount, 12);

    const receipt = await store.settleChannel(opened.channelId);
    assert.equal(receipt.tokensDelivered, 12);
    assert.equal(receipt.voucherCount, 3);
    assert.equal(receipt.signatureVerified, true);
    assert.equal(
      receipt.settlementRatioLabel,
      '1 On-Chain Settlement vs. 3 Off-Chain Micro-Vouchers',
    );
    assert.equal(BigInt(receipt.earnedStroops) + BigInt(receipt.refundedStroops), 500_000n);
    assert.match(receipt.txHash, /^[a-f0-9]{64}$/);
    assert.ok(receipt.explorerUrl.includes(receipt.txHash));
  });

  it('supports EURC and USDT0 channels and safely refunds 0-spend channels', async () => {
    const store = new ChannelStore();
    const eurc = store.openChannel({ asset: 'EURC', depositAmount: 0.02 });
    const usdt = store.openChannel({ asset: 'USDT0', depositAmount: 0.03 });

    assert.equal(eurc.asset, 'EURC');
    assert.equal(usdt.asset, 'USDT0');

    const receipt = await store.settleChannel(eurc.channelId);
    assert.equal(receipt.earnedAmount, 0);
    assert.equal(receipt.refundedAmount, 0.02);
    assert.equal(receipt.tokensDelivered, 0);
    assert.equal(receipt.signatureVerified, true);
  });

  it('tokenizes text into readable streaming chunks', () => {
    const tokens = tokenizeText('PayPulse streams AI tokens on Stellar.');
    assert.ok(tokens.length >= 5);
    assert.equal(tokens.join(''), 'PayPulse streams AI tokens on Stellar.');
  });
});

describe('Stellar Mode Detection & Sandbox Fallback', () => {
  it('defaults to testnet-sandbox and safely falls back when live keys are missing', () => {
    const prevMode = process.env.STELLAR_MODE;
    const prevContract = process.env.CONTRACT_ID;
    const prevProvider = process.env.PROVIDER_SECRET_KEY;
    const prevBuyer = process.env.BUYER_SECRET_KEY;

    try {
      delete process.env.STELLAR_MODE;
      delete process.env.CONTRACT_ID;
      delete process.env.PROVIDER_SECRET_KEY;
      delete process.env.BUYER_SECRET_KEY;
      assert.equal(getStellarMode(), 'testnet-sandbox');

      process.env.STELLAR_MODE = 'live';
      const diag = getLiveConfigDiagnostics();
      assert.equal(diag.liveRequested, true);
      assert.equal(diag.mode, 'testnet-sandbox');
      assert.deepEqual(diag.missingOrInvalid, [
        'CONTRACT_ID',
        'PROVIDER_SECRET_KEY',
        'BUYER_SECRET_KEY',
      ]);

      const providerKp = Keypair.random();
      const buyerKp = Keypair.random();
      process.env.CONTRACT_ID = 'C' + 'A'.repeat(55);
      process.env.PROVIDER_SECRET_KEY = providerKp.secret();
      process.env.BUYER_SECRET_KEY = buyerKp.secret();
      assert.equal(getStellarMode(), 'testnet-live');

      // forceSandbox opens a sandbox channel cleanly even when live env vars are active.
      const store = new ChannelStore();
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
      if (prevBuyer === undefined) delete process.env.BUYER_SECRET_KEY;
      else process.env.BUYER_SECRET_KEY = prevBuyer;
    }
  });
});
