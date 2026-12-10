import { isRecord } from "@/utils/guards";
import defaultConfig from "../../../config/protocol-v2.json";

// Deployment profile selection (build time). Unset VITE_QS_PROFILE builds
// against the canonical config/protocol-v2.json (the Sepolia pair). A named
// profile selects config/profiles/<name>.json; each profile is one EVM leg
// paired with QRL and forms its own portable V2 signing domain.

/** A profile names only its EVM leg. The QRL leg (chain, block 0, escrow)
 *  always comes from config/protocol-v2.json, so a QRL redeploy written
 *  there by scripts/set-qrl-htlc.mjs reaches every profile at once. */
export const PROFILE_KEYS = ["networkName", "ethChainId", "ethHtlc"] as const;

/** Resolve the deployment for a profile name. "" is the canonical profile.
 *  readProfile returns the parsed profile file, or undefined when no such
 *  profile exists. Pure, so the selection rules are testable. */
export function selectDeploymentConfig(
  profileName: unknown,
  canonical: unknown,
  readProfile: (name: string) => unknown,
): unknown {
  if (profileName === "") return canonical;
  if (typeof profileName !== "string" || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(profileName))
    throw new Error("VITE_QS_PROFILE must be a plain profile name");
  const overlay = readProfile(profileName);
  if (overlay === undefined) throw new Error(`Unknown deployment profile ${profileName}`);
  if (
    !isRecord(overlay) ||
    Object.keys(overlay).length !== PROFILE_KEYS.length ||
    !PROFILE_KEYS.every((key) => typeof overlay[key] === "string") ||
    !isRecord(canonical)
  )
    throw new Error("A deployment profile names exactly networkName, ethChainId and ethHtlc");
  return { ...canonical, ...overlay };
}

const profileFiles: Record<string, unknown> = import.meta.glob("../../../config/profiles/*.json", {
  eager: true,
  import: "default",
});
const requestedProfile: unknown = import.meta.env.VITE_QS_PROFILE ?? "";
const rawConfig: unknown = selectDeploymentConfig(
  requestedProfile,
  defaultConfig,
  (name) => profileFiles[`../../../config/profiles/${name}.json`],
);
export const DEPLOYMENT_PROFILE =
  typeof requestedProfile === "string" && requestedProfile !== "" ? requestedProfile : "default";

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
export type ProtocolV2Deployment = Record<(typeof keys)[number], string>;
function isDeployment(value: unknown): value is ProtocolV2Deployment {
  return (
    isRecord(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => typeof value[key] === "string")
  );
}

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

/** Every check a resolved deployment must pass before this build uses it. */
export function assertDeployment(value: unknown): asserts value is ProtocolV2Deployment {
  if (!isDeployment(value)) throw new Error("Invalid portable V2 deployment configuration");
  if (
    value.version !== "2" ||
    !SUPPORTED_ETH_CHAIN_IDS.includes(value.ethChainId) ||
    value.qrlChainId !== "3151910" ||
    value.qrlGenesisHash !==
      "0xf0866f8b77f56b0cc5e179300fd361a97e066df706f131a57dbb062f6f8a05ad3ccb7c4b3373565e75a8e5efff0d7d3fe06c6f3484058945d885e18b71089d10"
  )
    throw new Error("Portable V2 deployment network mismatch");
  if (value.htlcInterface !== HTLC_INTERFACE)
    throw new Error(
      `This build settles against HTLC interface ${HTLC_INTERFACE}; the deployment profile declares ${value.htlcInterface}`,
    );
  if (
    (value.ethHtlc !== "" && !/^0x[0-9a-fA-F]{40}$/.test(value.ethHtlc)) ||
    (value.qrlHtlc !== "" && !/^Q[0-9a-fA-F]{128}$/.test(value.qrlHtlc))
  )
    throw new Error("Invalid portable V2 HTLC address");
}
assertDeployment(rawConfig);
export const protocolV2Config: ProtocolV2Deployment = rawConfig;
