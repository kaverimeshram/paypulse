import type { AssetConfig, AssetSymbol } from './types.js';

export const STELLAR_DECIMALS = 7;
export const STROOPS_PER_UNIT = 10_000_000; // 10^7

export const DEFAULT_PRICE_PER_TOKEN_USD = Number(process.env.PRICE_PER_TOKEN_USD ?? '0.00002');
export const VOUCHER_INTERVAL_TOKENS = Math.max(1, Number(process.env.VOUCHER_INTERVAL_TOKENS ?? '5'));

export const ASSETS: Record<AssetSymbol, AssetConfig> = {
  USDC: {
    symbol: 'USDC',
    name: 'USD Coin',
    currencySign: '$',
    pricePerToken: DEFAULT_PRICE_PER_TOKEN_USD,
    pricePerTokenStroops: BigInt(Math.round(DEFAULT_PRICE_PER_TOKEN_USD * STROOPS_PER_UNIT)),
    decimals: STELLAR_DECIMALS,
    sacAddress:
      process.env.USDC_SAC_ADDRESS ??
      'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
    accentHex: '#2775CA',
    description: 'Circle USD Coin on Stellar Testnet (Soroban Asset Contract)',
  },
  EURC: {
    symbol: 'EURC',
    name: 'Euro Coin',
    currencySign: '€',
    pricePerToken: Number((DEFAULT_PRICE_PER_TOKEN_USD * 0.92).toFixed(7)),
    pricePerTokenStroops: BigInt(Math.round(DEFAULT_PRICE_PER_TOKEN_USD * 0.92 * STROOPS_PER_UNIT)),
    decimals: STELLAR_DECIMALS,
    sacAddress:
      process.env.EURC_SAC_ADDRESS ??
      'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
    accentHex: '#6366F1',
    description: 'Circle Euro Coin on Stellar Testnet (Soroban Asset Contract)',
  },
  USDT0: {
    symbol: 'USDT0',
    name: 'Tether USD₮0',
    currencySign: '$',
    pricePerToken: DEFAULT_PRICE_PER_TOKEN_USD,
    pricePerTokenStroops: BigInt(Math.round(DEFAULT_PRICE_PER_TOKEN_USD * STROOPS_PER_UNIT)),
    decimals: STELLAR_DECIMALS,
    sacAddress:
      process.env.USDT0_SAC_ADDRESS ??
      'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    accentHex: '#26A17B',
    description: 'Omnichain USD₮0 stablecoin on Stellar Testnet (SAC)',
  },
};

export const ASSET_SYMBOLS: AssetSymbol[] = ['USDC', 'EURC', 'USDT0'];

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
