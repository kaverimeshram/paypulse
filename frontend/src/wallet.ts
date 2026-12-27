import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';

const STORAGE_KEY = 'paypulse_testnet_buyer_secret_v1';

export interface ClientWalletSession {
  stellarKeypair: Keypair;
  voucherKeypair: Keypair;
  buyerAddress: string;
  voucherPublicKeyHex: string;
  isCustomSecret: boolean;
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
  const voucherKeypair = Keypair.random();
  return {
    stellarKeypair,
    voucherKeypair,
    buyerAddress: stellarKeypair.publicKey(),
    voucherPublicKeyHex: bytesToHex(voucherKeypair.rawPublicKey()),
    isCustomSecret,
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
