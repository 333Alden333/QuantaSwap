import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  PROFILE_KEYS,
  SUPPORTED_ETH_CHAIN_IDS,
  type ProtocolV2Deployment,
  assertDeployment,
  selectDeploymentConfig,
} from "./protocol-v2-config.js";
import { DEFAULT_LOG_CHUNK_BLOCKS, defaultLogChunkBlocks } from "./htlc.js";

const readJson = (path: string): unknown =>
  JSON.parse(
    readFileSync(new URL(`../../config/${path}`, import.meta.url), "utf8"),
  );
function deployment(value: unknown): ProtocolV2Deployment {
  assertDeployment(value);
  return value;
}
const INHERITED_KEYS = [
  "version",
  "htlcInterface",
  "qrlChainId",
  "qrlGenesisHash",
  "qrlHtlc",
] as const;
const canonical = deployment(readJson("protocol-v2.json"));
const baseSepolia = readJson("profiles/base-sepolia.json");
const BASE_HTLC = "0xba5e000000000000000000000000000000000001";
const overlay = (fields: Record<string, string>) => ({
  networkName: "Base Sepolia",
  ethChainId: "84532",
  ethHtlc: BASE_HTLC,
  ...fields,
});
const only =
  (profile: unknown) =>
  (name: string): unknown =>
    name === "pair" ? profile : undefined;

void describe("deployment profile selection", async () => {
  await it("loads the canonical profile when none is named", () => {
    const config = selectDeploymentConfig("", canonical, () => {
      throw new Error("no profile file is read for the default");
    });
    assert.equal(config, canonical);
    assertDeployment(config);
    assert.equal(config.ethChainId, "11155111");
  });

  await it("lays a profile over the canonical one: EVM leg from the profile, QRL leg inherited", () => {
    const config = selectDeploymentConfig("pair", canonical, only(overlay({})));
    assertDeployment(config);
    assert.equal(config.ethChainId, "84532");
    assert.equal(config.ethHtlc, BASE_HTLC);
    assert.equal(config.networkName, "Base Sepolia");
    for (const key of INHERITED_KEYS)
      assert.equal(config[key], canonical[key], key);
  });

  await it("follows a QRL redeploy written to the canonical profile only", () => {
    const moved = { ...canonical, qrlHtlc: `Q${"ab".repeat(64)}` };
    const config = selectDeploymentConfig("pair", moved, only(overlay({})));
    assertDeployment(config);
    assert.equal(config.qrlHtlc, moved.qrlHtlc);
  });

  await it("ships a Base Sepolia profile that names only the EVM leg and passes the checks", () => {
    assert.ok(typeof baseSepolia === "object" && baseSepolia !== null);
    assert.deepEqual(Object.keys(baseSepolia).sort(), [...PROFILE_KEYS].sort());
    const config = selectDeploymentConfig("base-sepolia", canonical, (name) =>
      name === "base-sepolia" ? baseSepolia : undefined,
    );
    assertDeployment(config);
    assert.equal(config.ethChainId, "84532");
  });

  await it("refuses a profile that carries any QRL-leg field", () => {
    for (const key of INHERITED_KEYS)
      assert.throws(
        () =>
          selectDeploymentConfig(
            "pair",
            canonical,
            only(overlay({ [key]: canonical[key] })),
          ),
        /names exactly networkName, ethChainId and ethHtlc/,
        key,
      );
  });

  await it("refuses a profile with a missing or non-string EVM field", () => {
    const { ethHtlc: _dropped, ...missing } = overlay({});
    assert.throws(
      () => selectDeploymentConfig("pair", canonical, only(missing)),
      /names exactly/,
    );
    assert.throws(
      () =>
        selectDeploymentConfig(
          "pair",
          canonical,
          only({ ...overlay({}), ethChainId: 84532 }),
        ),
      /names exactly/,
    );
  });

  await it("refuses an unknown profile and a name that is not a plain profile name", () => {
    assert.throws(
      () => selectDeploymentConfig("nope", canonical, only(overlay({}))),
      /Unknown deployment profile nope/,
    );
    for (const name of ["../protocol-v2", "Base", "-x", "a/b", "a".repeat(49)])
      assert.throws(
        () => selectDeploymentConfig(name, canonical, () => overlay({})),
        /plain profile name/,
        name,
      );
  });
});

void describe("deployment checks", async () => {
  await it("allows exactly Ethereum Sepolia and Base Sepolia as the EVM leg", () => {
    assert.deepEqual([...SUPPORTED_ETH_CHAIN_IDS], ["11155111", "84532"]);
    for (const chain of ["1", "8453", "10", "84531"])
      assert.throws(
        () => {
          assertDeployment(
            selectDeploymentConfig(
              "pair",
              canonical,
              only(overlay({ ethChainId: chain })),
            ),
          );
        },
        /network mismatch/,
        chain,
      );
  });

  await it("refuses a malformed EVM HTLC address and accepts an empty one (not yet deployed)", () => {
    assert.throws(() => {
      assertDeployment(
        selectDeploymentConfig(
          "pair",
          canonical,
          only(overlay({ ethHtlc: "0x1234" })),
        ),
      );
    }, /Invalid portable V2 HTLC address/);
    assertDeployment(
      selectDeploymentConfig("pair", canonical, only(overlay({ ethHtlc: "" }))),
    );
  });

  await it("refuses another QRL network in the canonical profile", () => {
    assert.throws(() => {
      assertDeployment({ ...canonical, qrlChainId: "3151909" });
    }, /network mismatch/);
    assert.throws(() => {
      assertDeployment({ ...canonical, extra: "x" });
    }, /Invalid portable V2/);
  });
});

void describe("log query width per EVM leg", async () => {
  await it("narrows to the 200-block cap of the public Base Sepolia RPC and keeps 5,000 elsewhere", () => {
    assert.equal(defaultLogChunkBlocks("84532"), 200);
    assert.equal(defaultLogChunkBlocks("11155111"), DEFAULT_LOG_CHUNK_BLOCKS);
    assert.equal(DEFAULT_LOG_CHUNK_BLOCKS, 5_000);
  });
});
