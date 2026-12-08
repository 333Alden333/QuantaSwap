import { hasStringFields, isRecord } from "./guards.js";
import { readFileSync } from "node:fs";
// Deployment profile selection. Unset QS_PROFILE loads the canonical
// config/protocol-v2.json (the Sepolia pair), so existing operators see no
// change. A named profile loads config/profiles/<name>.json; each profile is
// one EVM leg paired with QRL and forms its own portable V2 signing domain.
const profileName = process.env.QS_PROFILE ?? "";
if (profileName !== "" && !/^[a-z0-9][a-z0-9-]{0,47}$/.test(profileName))
  throw new Error("QS_PROFILE must be a plain profile name");
export const DEPLOYMENT_PROFILE = profileName === "" ? "default" : profileName;
const readConfig = (url: URL): unknown => JSON.parse(readFileSync(url, "utf8"));
const canonicalConfig = readConfig(
  new URL("../../config/protocol-v2.json", import.meta.url),
);
/** A profile names only its EVM leg. The QRL leg (chain, block 0, escrow)
 *  always comes from config/protocol-v2.json, so a QRL redeploy written
 *  there by scripts/set-qrl-htlc.mjs reaches every profile at once. */
const PROFILE_KEYS = ["networkName", "ethChainId", "ethHtlc"] as const;
function selectConfig(): unknown {
  if (profileName === "") return canonicalConfig;
  const overlay = readConfig(
    new URL(`../../config/profiles/${profileName}.json`, import.meta.url),
  );
  if (
    !hasStringFields(overlay, PROFILE_KEYS) ||
    Object.keys(overlay).length !== PROFILE_KEYS.length ||
    !isRecord(canonicalConfig)
  )
    throw new Error(
      "A deployment profile names exactly networkName, ethChainId and ethHtlc",
    );
  return { ...canonicalConfig, ...overlay };
}
const config: unknown = selectConfig();

const keys = [
  "version",
  "networkName",
  "ethChainId",
  "qrlChainId",
  "qrlGenesisHash",
  "htlcInterface",
  "ethHtlc",
  "qrlHtlc",
] as const;
if (
  !hasStringFields(config, keys) ||
  Object.keys(config).length !== keys.length
) {
  throw new Error("Invalid portable V2 deployment configuration");
}
export const protocolV2Config = config;

/** HTLC contract interface this build is written against. HTLCv3 adds the
 *  payout credit ledger (withdraw, withdrawAll, pushCredit, creditOf,
 *  deliveryGasPolicy), and a failed delivery leaves the amount as a credit
 *  while the claim stands. A client compiled for v3 refuses a v2 profile,
 *  because portable wire V2 signs both HTLC addresses into every order and
 *  the settlement gas rule differs. */
export const HTLC_INTERFACE = "v3";

/** EVM legs this build may pair with QRL: Ethereum Sepolia and Base
 *  Sepolia. Testnet only; mainnet chain IDs join after the real-value gates. */
export const SUPPORTED_ETH_CHAIN_IDS: readonly string[] = ["11155111", "84532"];
if (
  protocolV2Config.version !== "2" ||
  !SUPPORTED_ETH_CHAIN_IDS.includes(protocolV2Config.ethChainId) ||
  protocolV2Config.qrlChainId !== "3151910" ||
  protocolV2Config.qrlGenesisHash !==
    "0xf0866f8b77f56b0cc5e179300fd361a97e066df706f131a57dbb062f6f8a05ad3ccb7c4b3373565e75a8e5efff0d7d3fe06c6f3484058945d885e18b71089d10"
)
  throw new Error("Portable V2 deployment network mismatch");

if (protocolV2Config.htlcInterface !== HTLC_INTERFACE)
  throw new Error(
    `This build settles against HTLC interface ${HTLC_INTERFACE}; the deployment profile declares ${protocolV2Config.htlcInterface}`,
  );

if (
  (protocolV2Config.ethHtlc !== "" &&
    !/^0x[0-9a-fA-F]{40}$/.test(protocolV2Config.ethHtlc)) ||
  (protocolV2Config.qrlHtlc !== "" &&
    !/^Q[0-9a-fA-F]{128}$/.test(protocolV2Config.qrlHtlc))
)
  throw new Error("Invalid portable V2 HTLC address");
