// EVM-leg asset registry, an embedded mirror of config/tokens.json, per
// supported chain (Sepolia 11155111, Base Sepolia 84532). The prod deploy tars only marketmaker/*, so
// this package can never read the repo-level registry at runtime: keep
// the two in sync by hand, registry file first. The order book never
// carries token addresses; the maker resolves symbol -> address here and
// verifies on-chain escrow token addresses against it, never against
// anything book-provided.

import { protocolV2Config } from "./protocol-v2-config.js";

const ALL_ASSET_SYMBOLS = ["ETH", "USDC", "tUSDT"] as const;
export type AssetSymbol = (typeof ALL_ASSET_SYMBOLS)[number];

/** ERC-20 addresses per EVM chain. null: no deployment on that chain, so
 *  the symbol is unavailable there (it is never treated as native). */
const TOKEN_ADDRESSES: Record<
  string,
  Record<"USDC" | "tUSDT", string | null>
> = {
  "11155111": {
    USDC: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    tUSDT: "0x027847Dc41C7a3198a28B9c7B27B5a0BC5bD23A0",
  },
  "84532": {
    USDC: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    tUSDT: null,
  },
};
const CHAIN_TOKENS = TOKEN_ADDRESSES[protocolV2Config.ethChainId];
if (CHAIN_TOKENS === undefined)
  throw new Error(
    `No asset registry for EVM chain ${protocolV2Config.ethChainId}`,
  );

/** Symbols available on the active profile's EVM chain. */
export const ASSET_SYMBOLS: readonly AssetSymbol[] = ALL_ASSET_SYMBOLS.filter(
  (s) => s === "ETH" || CHAIN_TOKENS[s] !== null,
);

export interface AssetQuirks {
  /** Nonzero -> nonzero approve reverts; reset the allowance to 0 first. */
  approvalRace: boolean;
  /** approve/transfer return no data; check receipt status, never decode
   *  return data. */
  noReturnValue: boolean;
  /** The issuer can freeze addresses, which can strand a leg mid-swap. */
  issuerBlocklist: boolean;
}

export interface AssetInfo {
  symbol: AssetSymbol;
  /** ERC-20 contract address on the active EVM chain, or null for the
   *  native coin (unavailable symbols are excluded from ASSET_SYMBOLS). */
  tokenAddress: string | null;
  decimals: number;
  /** Dust floor for a lock, in the asset's base units. */
  minBaseUnits: bigint;
  quirks: AssetQuirks;
  /** Ids for the USD price sources (MEXC primary, Biconomy / CoinGecko /
   *  CoinPaprika fallbacks); null means no feed exists and the asset cannot
   *  be stocked (enforced at config load). */
  priceIds: PriceIds | null;
}

export interface PriceIds {
  mexc: string;
  biconomy: string;
  coingecko: string;
  coinpaprika: string;
}

const NO_QUIRKS: AssetQuirks = {
  approvalRace: false,
  noReturnValue: false,
  issuerBlocklist: false,
};

export const ASSETS: Record<AssetSymbol, AssetInfo> = {
  ETH: {
    symbol: "ETH",
    tokenAddress: null,
    decimals: 18,
    minBaseUnits: 10n ** 15n, // 0.001 ETH
    quirks: NO_QUIRKS,
    priceIds: {
      mexc: "ETHUSDT",
      biconomy: "ETH_USDT",
      coingecko: "ethereum",
      coinpaprika: "eth-ethereum",
    },
  },
  USDC: {
    symbol: "USDC",
    tokenAddress: CHAIN_TOKENS.USDC,
    decimals: 6,
    minBaseUnits: 10n ** 6n, // 1 USDC
    quirks: { ...NO_QUIRKS, issuerBlocklist: true },
    priceIds: {
      mexc: "USDCUSDT",
      biconomy: "USDC_USDT",
      coingecko: "usd-coin",
      coinpaprika: "usdc-usd-coin",
    },
  },
  tUSDT: {
    symbol: "tUSDT",
    tokenAddress: CHAIN_TOKENS.tUSDT,
    decimals: 6,
    minBaseUnits: 10n ** 6n, // 1 tUSDT
    quirks: { ...NO_QUIRKS, approvalRace: true, noReturnValue: true },
    priceIds: null, // test-only faucet token; no feed, not stockable
  },
};

export function isAssetSymbol(value: string): value is AssetSymbol {
  return ASSET_SYMBOLS.some((s) => s === value);
}

export function assetInfo(symbol: AssetSymbol): AssetInfo {
  return ASSETS[symbol];
}
