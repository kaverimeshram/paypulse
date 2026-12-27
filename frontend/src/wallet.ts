import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  getNetworkDetails as freighterNetwork,
  isConnected as freighterIsConnected,
  requestAccess as freighterRequestAccess,
  signTransaction as freighterSignTransaction,
} from '@stellar/freighter-api';

const STORAGE_KEY = 'paypulse_testnet_buyer_secret_v1';

export type WalletKind = 'session' | 'custom' | 'freighter';

export interface ClientWalletSession {
  kind: WalletKind;
  /** Null for Freighter: the account key stays in the extension. */
  stellarKeypair: Keypair | null;
  /** Ed25519 key that signs commitments mid-stream. Always local, fresh per channel. */
  voucherKeypair: Keypair;
  buyerAddress: string;
  voucherPublicKeyHex: string;
  isCustomSecret: boolean;
}

function freshVoucherKey() {
  const voucherKeypair = Keypair.random();
  return { voucherKeypair, voucherPublicKeyHex: bytesToHex(voucherKeypair.rawPublicKey()) };
}

/** Same account, new commitment key: used for every new channel. */
export function withFreshVoucherKey(wallet: ClientWalletSession): ClientWalletSession {
  return { ...wallet, ...freshVoucherKey() };
}

/**
 * Connects Freighter. The account (and its funds) stays in the extension, which signs only the
 * channel-open transaction. Commitments are signed by a local session key whose public half is
 * locked into the channel, so Freighter is not prompted once per 5 chunks.
 */
export async function connectFreighter(expectedPassphrase: string): Promise<ClientWalletSession> {
  const conn = await freighterIsConnected();
  if (conn.error || !conn.isConnected) {
    throw new Error('Freighter is not installed. Get it at freighter.app, or use the session key.');
  }
  const access = await freighterRequestAccess();
  if (access.error || !access.address) {
    throw new Error(`Freighter did not share an account: ${access.error?.message ?? 'request declined'}.`);
  }
  const net = await freighterNetwork();
  if (net.error || net.networkPassphrase !== expectedPassphrase) {
    throw new Error(`Switch Freighter to Testnet (it is on ${net.network || 'another network'}).`);
  }
  return {
    kind: 'freighter',
    stellarKeypair: null,
    buyerAddress: access.address,
    isCustomSecret: false,
    ...freshVoucherKey(),
  };
}

/** Signs the (already checked) open transaction with the session key or Freighter. */
export async function signOpenTransaction(
  wallet: ClientWalletSession,
  unsignedXdr: string,
  networkPassphrase: string,
): Promise<string> {
  if (wallet.stellarKeypair) return signTransactionXdr(unsignedXdr, networkPassphrase, wallet.stellarKeypair);
  const out = await freighterSignTransaction(unsignedXdr, { networkPassphrase, address: wallet.buyerAddress });
  if (out.error || !out.signedTxXdr) {
    throw new Error(`Freighter did not sign: ${out.error?.message ?? 'request declined'}.`);
  }
  // The wallet must sign the exact transaction we checked, not a changed one.
  const checked = bytesToHex(TransactionBuilder.fromXDR(unsignedXdr, networkPassphrase).hash());
  const signed = bytesToHex(TransactionBuilder.fromXDR(out.signedTxXdr, networkPassphrase).hash());
  if (checked !== signed) throw new Error('Freighter returned a different transaction than the one checked; not submitting.');
  return out.signedTxXdr;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(hex: string): Uint8Array {
  const cleaned = hex.trim().replace(/^0x/, '');
  const out = new Uint8Array(cleaned.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function loadOrCreateClientWallet(overrideSecret?: string): ClientWalletSession {
  let stellarKeypair: Keypair;
  let isCustomSecret = false;

  if (overrideSecret && overrideSecret.trim()) {
    stellarKeypair = Keypair.fromSecret(overrideSecret.trim());
    isCustomSecret = true;
  } else {
    let saved: string | null = null;
    try {
      saved = window.sessionStorage.getItem(STORAGE_KEY);
    } catch {
      saved = null;
    }

    if (saved) {
      try {
        stellarKeypair = Keypair.fromSecret(saved);
      } catch {
        stellarKeypair = Keypair.random();
      }
    } else {
      stellarKeypair = Keypair.random();
      try {
        window.sessionStorage.setItem(STORAGE_KEY, stellarKeypair.secret());
      } catch {
        // Ignore storage restrictions.
      }
    }
  }

  // Fresh ephemeral Ed25519 voucher signing key kept strictly in browser memory.
  return {
    kind: isCustomSecret ? 'custom' : 'session',
    stellarKeypair,
    buyerAddress: stellarKeypair.publicKey(),
    isCustomSecret,
    ...freshVoucherKey(),
  };
}

export function signTransactionXdr(
  unsignedXdr: string,
  networkPassphrase: string,
  signer: Keypair,
): string {
  const tx = TransactionBuilder.fromXDR(unsignedXdr, networkPassphrase);
  tx.sign(signer);
  return tx.toXDR();
}

export function signVoucherMessageHex(messageHex: string, voucherSigner: Keypair): string {
  const bytes = hexToBytes(messageHex);
  const sig = voucherSigner.sign(bytes as Parameters<Keypair['sign']>[0]);
  return bytesToHex(sig);
}
