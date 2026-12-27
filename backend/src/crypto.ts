import crypto from 'node:crypto';
import { Address } from '@stellar/stellar-sdk';

/**
 * Exact 115-byte commitment payload shared with `contracts/paypulse-channel/src/lib.rs`
 * (`build_voucher_message`) and `frontend/src/lib/paypulseClient.ts`:
 *   "PAYPULSE_V2" (11 bytes ASCII)
 *   || network_id (32 bytes = SHA-256(STELLAR_NETWORK_PASSPHRASE))
 *   || contract address as ScVal XDR (40 bytes, binds the commitment to one deployment)
 *   || channel_id (u64 big-endian, 8 bytes)
 *   || cumulative_amount (i128 big-endian, 16 bytes, in 7-decimal stroops)
 *   || nonce (u64 big-endian, 8 bytes)
 */
const VOUCHER_DOMAIN_PREFIX = Buffer.from('PAYPULSE_V2', 'ascii');
export const VOUCHER_MESSAGE_LENGTH = 115;
export const STELLAR_TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

// ASN.1 DER prefixes for raw 32-byte Ed25519 keys (RFC 8410).
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export interface Ed25519Keypair {
  publicKey: crypto.KeyObject;
  privateKey: crypto.KeyObject;
  publicKeyRaw: Buffer;
  publicKeyHex: string;
}

export function computeNetworkId(passphrase: string = STELLAR_TESTNET_PASSPHRASE): Buffer {
  return crypto.createHash('sha256').update(passphrase, 'utf8').digest();
}

export function generateEd25519Keypair(): Ed25519Keypair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const publicKeyRaw = Buffer.from(spki.subarray(spki.length - 32));
  return {
    publicKey,
    privateKey,
    publicKeyRaw,
    publicKeyHex: publicKeyRaw.toString('hex'),
  };
}

export function keypairFromSeedHex(seedHex: string): Ed25519Keypair {
  const seed = Buffer.from(seedHex.replace(/^0x/, ''), 'hex');
  if (seed.length !== 32) {
    throw new Error(`Expected 32-byte Ed25519 seed hex, got ${seed.length} bytes`);
  }
  const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, seed]);
  const privateKey = crypto.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  const publicKey = crypto.createPublicKey(privateKey);
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const publicKeyRaw = Buffer.from(spki.subarray(spki.length - 32));
  return {
    publicKey,
    privateKey,
    publicKeyRaw,
    publicKeyHex: publicKeyRaw.toString('hex'),
  };
}

function encodeI128BigEndian(value: bigint): Buffer {
  const buf = Buffer.alloc(16);
  let remaining = BigInt.asUintN(128, value);
  for (let i = 15; i >= 0; i -= 1) {
    buf[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return buf;
}

export function buildVoucherMessage(params: {
  networkId: Buffer;
  contractId: string;
  onChainChannelId: bigint;
  amountStroops: bigint;
  nonce: bigint;
}): Buffer {
  if (params.networkId.length !== 32) {
    throw new Error(`networkId must be 32 bytes, got ${params.networkId.length}`);
  }
  if (params.onChainChannelId < 0n) {
    throw new Error('onChainChannelId must be unsigned');
  }
  if (params.nonce < 0n) {
    throw new Error('nonce must be unsigned');
  }

  const channelIdBuf = Buffer.alloc(8);
  channelIdBuf.writeBigUInt64BE(params.onChainChannelId);

  const amountBuf = encodeI128BigEndian(params.amountStroops);

  const nonceBuf = Buffer.alloc(8);
  nonceBuf.writeBigUInt64BE(params.nonce);

  const contractXdr = Buffer.from(new Address(params.contractId).toScVal().toXDR());

  const payload = Buffer.concat([
    VOUCHER_DOMAIN_PREFIX,
    params.networkId,
    contractXdr,
    channelIdBuf,
    amountBuf,
    nonceBuf,
  ]);

  if (payload.length !== VOUCHER_MESSAGE_LENGTH) {
    throw new Error(`Expected ${VOUCHER_MESSAGE_LENGTH}-byte voucher payload, got ${payload.length}`);
  }
  return payload;
}

export function signVoucherPayload(privateKey: crypto.KeyObject, message: Buffer): Buffer {
  return crypto.sign(null, message, privateKey);
}

export function verifyVoucherSignature(params: {
  publicKeyHex: string;
  messageHex: string;
  signatureHex: string;
}): boolean {
  try {
    const rawPub = Buffer.from(params.publicKeyHex.replace(/^0x/, ''), 'hex');
    const message = Buffer.from(params.messageHex.replace(/^0x/, ''), 'hex');
    const signature = Buffer.from(params.signatureHex.replace(/^0x/, ''), 'hex');
    if (rawPub.length !== 32 || signature.length !== 64) {
      return false;
    }
    const spki = Buffer.concat([ED25519_SPKI_PREFIX, rawPub]);
    const publicKey = crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' });
    return crypto.verify(null, message, publicKey, signature);
  } catch {
    return false;
  }
}

/**
 * Generates a realistic display-only Stellar StrKey-style G... public address
 * derived deterministically from a 32-byte Ed25519 public key for sandbox sessions.
 */
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function crc16Xmodem(buf: Buffer): Buffer {
  let crc = 0x0000;
  for (const byte of buf) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i += 1) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  const out = Buffer.alloc(2);
  out.writeUInt16LE(crc);
  return out;
}

export function ed25519PublicKeyToStellarAddress(rawPubKey: Buffer): string {
  if (rawPubKey.length !== 32) {
    throw new Error(`Expected 32-byte public key, got ${rawPubKey.length}`);
  }
  const versioned = Buffer.concat([Buffer.from([6 << 3]), rawPubKey]); // 0x30 = 'G' account
  const checksum = crc16Xmodem(versioned);
  return base32Encode(Buffer.concat([versioned, checksum]));
}
