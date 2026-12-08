// EVM-leg asset registry, per supported chain (Sepolia 11155111, Base
// Sepolia 84532); the active deployment profile selects the chain.
//
// SYNC NOTE: hand-mirrored from ../../config/tokens.json (the repo-level
// registry). Vite's dev server cannot import files outside the package
// root without widening server.fs.allow, so the three enabled assets are
// mirrored here as typed constants instead. Any change to addresses,
// decimals, minLockAmount or quirks in config/tokens.json must be
// reflected here, and vice versa.
//
// Asset identity on the wire and in persistence is the SYMBOL string;
// an absent field (old clients, old persisted rows) means "ETH". The
// order book never carries token addresses: this compiled-in registry is
// the only source clients resolve a symbol against, and on-chain escrow
// token addresses are verified against it, never against anything
// book-provided.

import { protocolV2Config } from "./protocol-v2-config";

export type EthAssetSymbol = "ETH" | "USDC" | "tUSDT";

/** ERC-20 addresses per EVM chain. null: the token has no deployment on
 *  that chain, so the symbol is unavailable there (not native). */
const TOKEN_ADDRESSES: Record<string, Record<"USDC" | "tUSDT", string | null>> = {
  // Circle Sepolia USDC (faucet.circle.com); QuantaSwap Test USDT
  // (TestStable.hyp faucet token, deployed 2026-07-12)
  "11155111": {
    USDC: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    tUSDT: "0x027847Dc41C7a3198a28B9c7B27B5a0BC5bD23A0",
  },
  // Circle Base Sepolia USDC (faucet.circle.com); no tUSDT deployment yet
  "84532": {
    USDC: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    tUSDT: null,
  },
};
const CHAIN_TOKENS = TOKEN_ADDRESSES[protocolV2Config.ethChainId];
if (CHAIN_TOKENS === undefined)
  throw new Error(`No asset registry for EVM chain ${protocolV2Config.ethChainId}`);

export interface EthAssetQuirks {
  /** Changing a nonzero allowance to another nonzero value reverts
   *  (USDT-style); reset the allowance to 0 first. */
  readonly approvalRace: boolean;
  /** approve/transfer return no data (USDT-style); never decode their
   *  return values, judge success by the receipt status only. */
  readonly noReturnValue: boolean;
  /** The issuer can blocklist addresses, which can strand a leg. */
  readonly issuerBlocklist: boolean;
}

export interface EthAsset {
  readonly symbol: EthAssetSymbol;
  /** ERC-20 contract address on Sepolia, or null for the native coin. */
  readonly address: string | null;
  readonly decimals: number;
  /** Order-book dust floor in base units (tokens.json minLockAmount). */
  readonly minBaseUnits: bigint;
  readonly quirks: EthAssetQuirks;
}

const NO_QUIRKS: EthAssetQuirks = {
  approvalRace: false,
  noReturnValue: false,
  issuerBlocklist: false,
};

export const ETH_ASSETS: Record<EthAssetSymbol, EthAsset> = {
  ETH: {
    symbol: "ETH",
    address: null,
    decimals: 18,
    // 0.001 ETH
    minBaseUnits: 10n ** 15n,
    quirks: NO_QUIRKS,
  },
  USDC: {
    symbol: "USDC",
    address: CHAIN_TOKENS.USDC,
    decimals: 6,
    // 1 USDC
    minBaseUnits: 10n ** 6n,
    quirks: { approvalRace: false, noReturnValue: false, issuerBlocklist: true },
  },
  tUSDT: {
    symbol: "tUSDT",
    address: CHAIN_TOKENS.tUSDT,
    decimals: 6,
    // 1 tUSDT
    minBaseUnits: 10n ** 6n,
    quirks: { approvalRace: true, noReturnValue: true, issuerBlocklist: false },
  },
};

/** Stable UI/order iteration order for the pairs. */
export const ETH_ASSET_SYMBOLS: readonly EthAssetSymbol[] = (
  ["ETH", "USDC", "tUSDT"] as const
).filter((symbol) => symbol === "ETH" || CHAIN_TOKENS[symbol] !== null);

/** Normalizes a wire/persisted asset field: absent means the legacy
 *  native pair ("ETH"); anything the registry does not know is null so
 *  callers fail closed instead of silently treating junk as ETH. */
export function ethAssetSymbolOrNull(raw: string | undefined): EthAssetSymbol | null {
  if (raw === undefined) return "ETH";
  return ETH_ASSET_SYMBOLS.find((symbol) => symbol === raw) ?? null;
}

/** Resolves an on-chain ERC-20 address to a registry asset, or null for
 *  tokens this build does not know (callers must not render those as any
 *  known asset). */
export function ethAssetByAddress(address: string): EthAsset | null {
  const needle = address.toLowerCase();
  for (const symbol of ETH_ASSET_SYMBOLS) {
    const asset = ETH_ASSETS[symbol];
    if (asset.address !== null && asset.address.toLowerCase() === needle) return asset;
  }
  return null;
}
