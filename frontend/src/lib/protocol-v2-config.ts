import { isRecord } from "@/utils/guards";
import defaultConfig from "../../../config/protocol-v2.json";

// Deployment profile selection (build time). Unset VITE_QS_PROFILE builds
// against the canonical config/protocol-v2.json (the Sepolia pair). A named
// profile selects config/profiles/<name>.json; each profile is one EVM leg
// paired with QRL and forms its own portable V2 signing domain.
const profileFiles: Record<string, unknown> = import.meta.glob("../../../config/profiles/*.json", {
  eager: true,
  import: "default",
});
const requestedProfile: unknown = import.meta.env.VITE_QS_PROFILE ?? "";
if (
  typeof requestedProfile !== "string" ||
  (requestedProfile !== "" && !/^[a-z0-9][a-z0-9-]{0,47}$/.test(requestedProfile))
)
  throw new Error("VITE_QS_PROFILE must be a plain profile name");
const profileName: string = requestedProfile;
export const DEPLOYMENT_PROFILE = profileName === "" ? "default" : profileName;
/** A profile names only its EVM leg. The QRL leg (chain, block 0, escrow)
 *  always comes from config/protocol-v2.json, so a QRL redeploy written
 *  there by scripts/set-qrl-htlc.mjs reaches every profile at once. */
const PROFILE_KEYS = ["networkName", "ethChainId", "ethHtlc"] as const;
function selectConfig(): unknown {
  if (profileName === "") return defaultConfig;
  const overlay = profileFiles[`../../../config/profiles/${profileName}.json`];
  if (overlay === undefined) throw new Error(`Unknown deployment profile ${profileName}`);
  if (
    !isRecord(overlay) ||
    Object.keys(overlay).length !== PROFILE_KEYS.length ||
    !PROFILE_KEYS.every((key) => typeof overlay[key] === "string")
  )
    throw new Error("A deployment profile names exactly networkName, ethChainId and ethHtlc");
  return { ...defaultConfig, ...overlay };
}
const rawConfig: unknown = selectConfig();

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
function isDeployment(value: unknown): value is Record<(typeof keys)[number], string> {
  return (
    isRecord(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => typeof value[key] === "string")
  );
}
const config: unknown = rawConfig;
if (!isDeployment(config)) throw new Error("Invalid portable V2 deployment configuration");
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
  protocolV2Config.qrlChainId !== "32382" ||
  protocolV2Config.qrlGenesisHash !==
    "0x880e3f8219e3973925460db9301c8a7c5a749ba112bf53d2cf147753d9a95aab5b9daea6da1e87e9d55ec622db2e98bf71b6728e1b8a65585d7a59b93785b1e7"
)
  throw new Error("Portable V2 deployment network mismatch");

if (protocolV2Config.htlcInterface !== HTLC_INTERFACE)
  throw new Error(
    `This build settles against HTLC interface ${HTLC_INTERFACE}; the deployment profile declares ${protocolV2Config.htlcInterface}`,
  );

if (
  (protocolV2Config.ethHtlc !== "" && !/^0x[0-9a-fA-F]{40}$/.test(protocolV2Config.ethHtlc)) ||
  (protocolV2Config.qrlHtlc !== "" && !/^Q[0-9a-fA-F]{128}$/.test(protocolV2Config.qrlHtlc))
)
  throw new Error("Invalid portable V2 HTLC address");
