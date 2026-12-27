import type { AssetConfig, AssetSymbol } from './types.js';

export const STELLAR_DECIMALS = 7;
export const STROOPS_PER_UNIT = 10_000_000; // 10^7

export const DEFAULT_PRICE_PER_TOKEN_USDC = Number(process.env.PRICE_PER_TOKEN_USD ?? '0.00002');
export const DEFAULT_PRICE_PER_TOKEN_XLM = Number(process.env.PRICE_PER_TOKEN_XLM ?? '0.0001');
export const VOUCHER_INTERVAL_TOKENS = Math.max(1, Number(process.env.VOUCHER_INTERVAL_TOKENS ?? '5'));

export const ASSETS: Record<AssetSymbol, AssetConfig> = {
  XLM: {
    symbol: 'XLM',
    name: 'Stellar Lumens (Testnet Native SAC)',
    currencySign: '',
    pricePerToken: DEFAULT_PRICE_PER_TOKEN_XLM,
    pricePerTokenStroops: BigInt(Math.round(DEFAULT_PRICE_PER_TOKEN_XLM * STROOPS_PER_UNIT)),
    decimals: STELLAR_DECIMALS,
    sacAddress:
      process.env.XLM_SAC_ADDRESS ??
      'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    accentHex: '#75D6C2',
    description: 'Native XLM on Stellar Testnet via SEP-41 Soroban Asset Contract (Friendbot fundable)',
  },
  USDC: {
    symbol: 'USDC',
    name: 'USD Coin (Testnet SAC)',
    currencySign: '$',
    pricePerToken: DEFAULT_PRICE_PER_TOKEN_USDC,
    pricePerTokenStroops: BigInt(Math.round(DEFAULT_PRICE_PER_TOKEN_USDC * STROOPS_PER_UNIT)),
    decimals: STELLAR_DECIMALS,
    sacAddress:
      process.env.USDC_SAC_ADDRESS ??
      'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
    accentHex: '#2775CA',
    description: 'Circle USD Coin on Stellar Testnet (Soroban Asset Contract)',
  },
};

export const ASSET_SYMBOLS: AssetSymbol[] = ['XLM', 'USDC'];

export function getAssetConfig(symbol: string): AssetConfig {
  const upper = symbol.toUpperCase() as AssetSymbol;
  if (!(upper in ASSETS)) {
    throw new Error(`Unsupported asset "${symbol}". Expected one of: ${ASSET_SYMBOLS.join(', ')}`);
  }
  return ASSETS[upper];
}

export function unitsToStroops(amount: number): bigint {
  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error(`Invalid token amount: ${amount}`);
  }
  return BigInt(Math.round(amount * STROOPS_PER_UNIT));
}

export function stroopsToUnits(stroops: bigint): number {
  return Number(stroops) / STROOPS_PER_UNIT;
}
