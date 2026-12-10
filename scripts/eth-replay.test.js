const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { getCreateAddress } = require("ethers");
const { assertSameRuntime, creationAddress, loadDeployment, parseArgs, replaySource, sha256Hex } = require("./eth-replay");

const TX = `0x${"ab".repeat(32)}`;
const RUNTIME = "0x6080604052AbCd";
const creation = { to: null, data: "0x60806040", from: "0x00000000000000000000000000000000000000f0", nonce: 61 };
const mined = { status: 1, contractAddress: "0x00000000000000000000000000000000000000c0" };

test("replaySource returns the creation input and the runtime to reproduce", () => {
  const source = replaySource(creation, mined, RUNTIME);
  assert.equal(source.creationInput, creation.data);
  assert.equal(source.runtime, RUNTIME.toLowerCase());
  assert.equal(source.runtimeSha256, sha256Hex(RUNTIME));
  assert.equal(replaySource(creation, mined, RUNTIME, source.runtimeSha256.toUpperCase()).runtimeSha256, source.runtimeSha256);
});

test("replaySource refuses anything that is not a live, successful creation", () => {
  assert.throws(() => replaySource(null, mined, RUNTIME), /not found/);
  assert.throws(() => replaySource({ ...creation, to: mined.contractAddress }, mined, RUNTIME), /not a contract creation/);
  assert.throws(() => replaySource(creation, { ...mined, status: 0 }, RUNTIME), /did not succeed/);
  assert.throws(() => replaySource(creation, { status: 1, contractAddress: null }, RUNTIME), /did not succeed/);
  assert.throws(() => replaySource(creation, mined, "0x"), /no code/);
  assert.throws(() => replaySource(creation, null, "0x"), /no code/);
  assert.throws(() => replaySource(creation, mined, RUNTIME, "00".repeat(32)), /differs from the expected/);
});

test("creationAddress derives the address when the RPC has pruned the receipt", () => {
  assert.equal(creationAddress(creation, mined), mined.contractAddress);
  assert.equal(creationAddress(creation, null), getCreateAddress({ from: creation.from, nonce: 61 }));
  assert.equal(replaySource(creation, null, RUNTIME).sourceAddress, getCreateAddress({ from: creation.from, nonce: 61 }));
});

test("assertSameRuntime accepts only a byte-identical runtime", () => {
  const source = replaySource(creation, mined, RUNTIME);
  assertSameRuntime(source, RUNTIME.toUpperCase().replace("0X", "0x"), "candidate");
  assert.throws(() => assertSameRuntime(source, `${RUNTIME}00`, "candidate"), /candidate differs/);
  assert.throws(() => assertSameRuntime(source, "0x", "candidate"), /differs/);
});

test("parseArgs takes a replay hash with optional dry run and expected hash", () => {
  assert.deepEqual(parseArgs([]), { replay: undefined, dryRun: false, expectRuntimeSha256: undefined });
  assert.deepEqual(parseArgs(["--replay", TX, "--dry-run"]), { replay: TX, dryRun: true, expectRuntimeSha256: undefined });
  assert.equal(parseArgs(["--replay", TX, "--expect-runtime-sha256", "ff".repeat(32)]).expectRuntimeSha256, "ff".repeat(32));
  assert.throws(() => parseArgs(["--replay", "0x12"]), /32-byte hash/);
  assert.throws(() => parseArgs(["--replay"]), /32-byte hash/);
  assert.throws(() => parseArgs(["--dry-run"]), /apply to --replay only/);
  assert.throws(() => parseArgs(["--replay", TX, "--expect-runtime-sha256", "zz"]), /64 hexadecimal/);
  assert.throws(() => parseArgs(["--force"]), /unknown argument/);
});

test("loadDeployment overlays only the EVM leg of a named profile", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-profile-"));
  fs.mkdirSync(path.join(dir, "profiles"));
  const canonical = { version: "2", networkName: "c", ethChainId: "11155111", ethHtlc: "0x1", qrlChainId: "3151910", qrlHtlc: "Q1" };
  fs.writeFileSync(path.join(dir, "protocol-v2.json"), JSON.stringify(canonical));
  fs.writeFileSync(path.join(dir, "profiles", "pair.json"), JSON.stringify({ networkName: "b", ethChainId: "84532", ethHtlc: "" }));
  fs.writeFileSync(path.join(dir, "profiles", "qrl.json"), JSON.stringify({ networkName: "b", ethChainId: "84532", ethHtlc: "", qrlHtlc: "Q2" }));
  assert.deepEqual(loadDeployment("", dir), { profile: "default", deployment: canonical });
  assert.deepEqual(loadDeployment("pair", dir).deployment, { ...canonical, networkName: "b", ethChainId: "84532", ethHtlc: "" });
  assert.throws(() => loadDeployment("qrl", dir), /names exactly/);
  assert.throws(() => loadDeployment("nope", dir), /Unknown deployment profile/);
  assert.throws(() => loadDeployment("../protocol-v2", dir), /plain profile name/);
});

test("the shipped Base Sepolia profile resolves to chain 84532 with the canonical QRL leg", () => {
  const canonical = loadDeployment("").deployment;
  const { deployment } = loadDeployment("base-sepolia");
  assert.equal(deployment.ethChainId, "84532");
  assert.equal(deployment.qrlChainId, canonical.qrlChainId);
  assert.equal(deployment.qrlHtlc, canonical.qrlHtlc);
});
