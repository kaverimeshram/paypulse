#!/usr/bin/env node
/**
 * PayPulse Testnet Funder — funds a fresh or existing Stellar Testnet provider & buyer
 * via Friendbot, and optionally acquires Testnet USDC via Stellar Testnet SDEX
 * (zero manual faucets required when Testnet SDEX liquidity is available).
 *
 * Usage:
 *   node scripts/fund-testnet.mjs
 */

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const backendRequire = createRequire(path.resolve(currentDir, '../backend/package.json'));
const {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} = backendRequire('@stellar/stellar-sdk');

const HORIZON_URL = process.env.HORIZON_URL?.trim() || 'https://horizon-testnet.stellar.org';
const USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const USDC_ASSET = new Asset('USDC', USDC_ISSUER);

async function fundFriendbot(address) {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`);
  if (!res.ok) {
    throw new Error(`Friendbot failed for ${address}: ${res.status} ${await res.text()}`);
  }
}

async function acquireTestnetUsdc(server, kp, targetUsdc = '1.0000000') {
  const account = await server.loadAccount(kp.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.changeTrust({
        asset: USDC_ASSET,
      }),
    )
    .addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: '50',
        destination: kp.publicKey(),
        destAsset: USDC_ASSET,
        destAmount: targetUsdc,
        path: [],
      }),
    )
    .setTimeout(60)
    .build();

  tx.sign(kp);
  return server.submitTransaction(tx);
}

async function main() {
  const server = new Horizon.Server(HORIZON_URL);
  const provider = Keypair.random();
  const buyer = Keypair.random();

  console.log('Funding provider & buyer via Stellar Testnet Friendbot...');
  await Promise.all([fundFriendbot(provider.publicKey()), fundFriendbot(buyer.publicKey())]);

  let usdcReady = false;
  try {
    await acquireTestnetUsdc(server, buyer, '1.0000000');
    // Also establish USDC trustline on provider so close_cooperative transfer succeeds.
    const provAcc = await server.loadAccount(provider.publicKey());
    const trustTx = new TransactionBuilder(provAcc, {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.changeTrust({ asset: USDC_ASSET }))
      .setTimeout(60)
      .build();
    trustTx.sign(provider);
    await server.submitTransaction(trustTx);
    usdcReady = true;
  } catch (err) {
    console.warn('Warning: Testnet SDEX USDC funding failed (XLM still funded):', err?.message || err);
  }

  console.log('\nGenerated & funded Testnet keypairs:');
  console.log(`PROVIDER_PUBLIC_KEY=${provider.publicKey()}`);
  console.log(`PROVIDER_SECRET_KEY=${provider.secret()}`);
  console.log(`# Client-only buyer key (keep out of backend/.env):`);
  console.log(`PAYPULSE_BUYER_SECRET=${buyer.secret()}`);
  console.log(`# Buyer Public: ${buyer.publicKey()}`);
  console.log(`# Testnet USDC ready: ${usdcReady}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
