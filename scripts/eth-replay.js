// Helpers for deploy-eth.js: the selected deployment profile and the replay
// of an already-qualified HTLC deployment onto another EVM leg.
//
// A replay sends the exact creation input of a deployment that was already
// checked (for HTLCv3: the Sepolia deploy) instead of a fresh compile, so the
// new leg runs the same qualified bytes. The pinned EVM compiler is not a
// public release, so a recompile could not reproduce the artifact anyway.

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { getCreateAddress } = require("ethers");

const configDir = path.join(__dirname, "..", "config");
const PROFILE_KEYS = ["networkName", "ethChainId", "ethHtlc"];

/** The deployment the selected profile resolves to, by the same rules as the
 *  three packages: QS_PROFILE unset is config/protocol-v2.json; a named
 *  profile overlays exactly its EVM leg (networkName, ethChainId, ethHtlc). */
function loadDeployment(profileName = process.env.QS_PROFILE ?? "", dir = configDir) {
  const canonical = JSON.parse(fs.readFileSync(path.join(dir, "protocol-v2.json"), "utf8"));
  if (profileName === "") return { profile: "default", deployment: canonical };
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(profileName)) {
    throw new Error("QS_PROFILE must be a plain profile name");
  }
  const file = path.join(dir, "profiles", `${profileName}.json`);
  if (!fs.existsSync(file)) throw new Error(`Unknown deployment profile ${profileName}`);
  const overlay = JSON.parse(fs.readFileSync(file, "utf8"));
  const keys = Object.keys(overlay);
  if (
    keys.length !== PROFILE_KEYS.length ||
    !PROFILE_KEYS.every((key) => typeof overlay[key] === "string")
  ) {
    throw new Error("A deployment profile names exactly networkName, ethChainId and ethHtlc");
  }
  return { profile: profileName, deployment: { ...canonical, ...overlay } };
}

function sha256Hex(hex) {
  if (!/^0x([0-9a-fA-F]{2})*$/.test(hex)) throw new Error("not canonical hexadecimal");
  return createHash("sha256").update(Buffer.from(hex.slice(2), "hex")).digest("hex");
}

/** Where the source creation put its contract. Some public RPCs keep
 *  transactions but prune old receipts (the publicnode Sepolia endpoint in
 *  .env.example does), so without a receipt the address is derived from the
 *  sender and nonce; code at that address then shows the creation succeeded. */
function creationAddress(tx, receipt) {
  if (tx === null) throw new Error("source transaction not found");
  if (tx.to !== null) throw new Error("source transaction is not a contract creation");
  if (receipt !== null) {
    if (receipt.status !== 1 || !receipt.contractAddress) {
      throw new Error("source contract creation did not succeed");
    }
    return receipt.contractAddress;
  }
  return getCreateAddress({ from: tx.from, nonce: tx.nonce });
}

/** Check the source code that is still in place and return what the replay
 *  must reproduce. */
function replaySource(tx, receipt, runtime, expectRuntimeSha256) {
  const sourceAddress = creationAddress(tx, receipt);
  if (typeof runtime !== "string" || runtime === "0x") {
    throw new Error(`source contract ${sourceAddress} has no code (failed, self-destructed or wrong chain)`);
  }
  const runtimeSha256 = sha256Hex(runtime);
  if (expectRuntimeSha256 !== undefined && runtimeSha256 !== expectRuntimeSha256.toLowerCase()) {
    throw new Error(`source runtime SHA-256 ${runtimeSha256} differs from the expected ${expectRuntimeSha256}`);
  }
  return {
    creationInput: tx.data,
    sourceAddress,
    runtime: runtime.toLowerCase(),
    runtimeSha256,
  };
}

/** The replayed runtime must equal the source runtime byte for byte. */
function assertSameRuntime(source, candidate, what) {
  if (typeof candidate !== "string" || candidate.toLowerCase() !== source.runtime) {
    throw new Error(`${what} differs from the source runtime`);
  }
}

function parseArgs(argv) {
  const args = { replay: undefined, dryRun: false, expectRuntimeSha256: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--replay") args.replay = argv[(i += 1)] ?? "";
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--expect-runtime-sha256") args.expectRuntimeSha256 = argv[(i += 1)] ?? "";
    else throw new Error(`unknown argument ${arg}`);
  }
  if (args.replay !== undefined && !/^0x[0-9a-fA-F]{64}$/.test(args.replay)) {
    throw new Error("--replay takes the 32-byte hash of the source deploy transaction");
  }
  if (args.expectRuntimeSha256 !== undefined && !/^[0-9a-fA-F]{64}$/.test(args.expectRuntimeSha256)) {
    throw new Error("--expect-runtime-sha256 takes 64 hexadecimal characters");
  }
  if ((args.dryRun || args.expectRuntimeSha256 !== undefined) && args.replay === undefined) {
    throw new Error("--dry-run and --expect-runtime-sha256 apply to --replay only");
  }
  return args;
}

module.exports = { assertSameRuntime, creationAddress, loadDeployment, parseArgs, replaySource, sha256Hex };
