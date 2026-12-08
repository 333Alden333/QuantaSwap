// Deployment profile selection: a profile names only its EVM leg and inherits
// the QRL leg from config/protocol-v2.json; the checks pin the allowed legs.

import { describe, expect, it } from "vitest";
import canonicalJson from "../../../config/protocol-v2.json";
import baseSepolia from "../../../config/profiles/base-sepolia.json";
import {
  PROFILE_KEYS,
  SUPPORTED_ETH_CHAIN_IDS,
  assertDeployment,
  protocolV2Config,
  selectDeploymentConfig,
} from "./protocol-v2-config";
import { ETH_LOG_CHUNK_BLOCKS } from "@/config";
import { CREDIT_LOG_CHUNK_BLOCKS, logChunkBlocks } from "./htlc";

const canonical: Record<string, string> = canonicalJson;
const BASE_HTLC = "0xe590ba141217b673b6dd0db3ac0cac0f064f7721";
const overlay = (fields: Record<string, unknown> = {}) => ({
  networkName: "Base Sepolia",
  ethChainId: "84532",
  ethHtlc: BASE_HTLC,
  ...fields,
});
const only = (profile: unknown) => (name: string) => (name === "pair" ? profile : undefined);
const resolve = (fields: Record<string, unknown> = {}) =>
  selectDeploymentConfig("pair", canonical, only(overlay(fields)));
const INHERITED_KEYS = [
  "version",
  "htlcInterface",
  "qrlChainId",
  "qrlGenesisHash",
  "qrlHtlc",
] as const;

describe("deployment profile selection", () => {
  it("loads the canonical profile when none is named", () => {
    const config = selectDeploymentConfig("", canonical, () => {
      throw new Error("no profile file is read for the default");
    });
    expect(config).toBe(canonical);
    assertDeployment(config);
    expect(config.ethChainId).toBe("11155111");
  });

  it("lays a profile over the canonical one: EVM leg from the profile, QRL leg inherited", () => {
    const config = resolve();
    assertDeployment(config);
    expect(config.ethChainId).toBe("84532");
    expect(config.ethHtlc).toBe(BASE_HTLC);
    for (const key of INHERITED_KEYS) expect(config[key]).toBe(canonical[key]);
  });

  it("follows a QRL redeploy written to the canonical profile only", () => {
    const moved = { ...canonical, qrlHtlc: `Q${"ab".repeat(64)}` };
    const config = selectDeploymentConfig("pair", moved, only(overlay()));
    assertDeployment(config);
    expect(config.qrlHtlc).toBe(moved.qrlHtlc);
  });

  it("ships a Base Sepolia profile that names only the EVM leg and passes the checks", () => {
    expect(Object.keys(baseSepolia).sort()).toEqual([...PROFILE_KEYS].sort());
    const config = selectDeploymentConfig("base-sepolia", canonical, (name) =>
      name === "base-sepolia" ? baseSepolia : undefined,
    );
    assertDeployment(config);
    expect(config.ethChainId).toBe("84532");
  });

  it("refuses a profile that carries any QRL-leg field", () => {
    for (const key of INHERITED_KEYS)
      expect(() => resolve({ [key]: canonical[key] })).toThrow(
        /names exactly networkName, ethChainId and ethHtlc/,
      );
  });

  it("refuses a profile with a missing or non-string EVM field", () => {
    const { ethHtlc: _dropped, ...missing } = overlay();
    expect(() => selectDeploymentConfig("pair", canonical, only(missing))).toThrow(/names exactly/);
    expect(() => resolve({ ethChainId: 84532 })).toThrow(/names exactly/);
  });

  it("refuses an unknown profile and a name that is not a plain profile name", () => {
    expect(() => selectDeploymentConfig("nope", canonical, only(overlay()))).toThrow(
      /Unknown deployment profile nope/,
    );
    for (const name of ["../protocol-v2", "Base", "-x", "a/b", "a".repeat(49), 7])
      expect(() => selectDeploymentConfig(name, canonical, () => overlay())).toThrow(
        /plain profile name/,
      );
  });
});

describe("deployment checks", () => {
  it("allows exactly Ethereum Sepolia and Base Sepolia as the EVM leg", () => {
    expect([...SUPPORTED_ETH_CHAIN_IDS]).toEqual(["11155111", "84532"]);
    for (const chain of ["1", "8453", "10", "84531"])
      expect(() => {
        assertDeployment(resolve({ ethChainId: chain }));
      }).toThrow(/network mismatch/);
  });

  it("refuses a malformed EVM HTLC address and accepts an empty one (not yet deployed)", () => {
    expect(() => {
      assertDeployment(resolve({ ethHtlc: "0x1234" }));
    }).toThrow(/Invalid portable V2 HTLC address/);
    expect(() => {
      assertDeployment(resolve({ ethHtlc: "" }));
    }).not.toThrow();
  });

  it("refuses another QRL network in the canonical profile", () => {
    expect(() => {
      assertDeployment({ ...canonical, qrlChainId: "3151909" });
    }).toThrow(/network mismatch/);
    expect(() => {
      assertDeployment({ ...canonical, extra: "x" });
    }).toThrow(/Invalid portable V2/);
  });
});

describe("log query width per leg", () => {
  it("uses the EVM leg's own cap: 5,000 on Sepolia, 200 on Base Sepolia; QRL stays 5,000", () => {
    expect(logChunkBlocks("qrl")).toBe(CREDIT_LOG_CHUNK_BLOCKS);
    expect(logChunkBlocks("eth")).toBe(ETH_LOG_CHUNK_BLOCKS);
    expect(ETH_LOG_CHUNK_BLOCKS).toBe(protocolV2Config.ethChainId === "84532" ? 200 : 5_000);
  });
});
