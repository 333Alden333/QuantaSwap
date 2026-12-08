// Deploy an HTLC to the EVM leg of the selected deployment profile
// (QS_PROFILE; unset is config/protocol-v2.json, the Sepolia pair).
//
// Default: deploy the target-bound EVM artifact compiled from the shared
// Hyperion source. Run scripts/compile.js first.
//   Required env (.env): ETH_RPC_URL, ETH_PRIVATE_KEY
//
// Replay: deploy the exact creation input of an already-qualified deployment
// (for HTLCv3, the Sepolia deploy) on this leg, and prove the runtime is
// byte-identical. A dry run (eth_call, nothing sent, no key) runs first in
// every replay; --dry-run stops after it. No compile is needed.
//   node scripts/deploy-eth.js --replay <source deploy tx hash> [--dry-run]
//        [--expect-runtime-sha256 <hex>]
//   Required env: SOURCE_ETH_RPC_URL (the chain of the source transaction),
//   ETH_RPC_URL (the target leg), ETH_PRIVATE_KEY (unless --dry-run)

require("dotenv").config();
const { ethers } = require("ethers");
const { loadArtifact } = require("./artifacts");
const { assertSameRuntime, creationAddress, loadDeployment, parseArgs, replaySource } = require("./eth-replay");

function fail(message) {
  console.error(message);
  process.exit(1);
}

let args;
let selected;
try {
  args = parseArgs(process.argv.slice(2));
  selected = loadDeployment();
} catch (err) {
  fail(err.message);
}
const { profile, deployment } = selected;

const rpc = process.env.ETH_RPC_URL;
const key = process.env.ETH_PRIVATE_KEY;
if (!rpc || (!key && !args.dryRun)) {
  fail("ETH_RPC_URL and ETH_PRIVATE_KEY are required (see .env.example)");
}

async function targetProvider() {
  const provider = new ethers.JsonRpcProvider(rpc);
  const { chainId } = await provider.getNetwork();
  if (chainId !== BigInt(deployment.ethChainId)) {
    throw new Error(
      `Ethereum endpoint is chain ${chainId}; profile ${profile} pins ${deployment.ethChainId}`,
    );
  }
  return { provider, chainId };
}

async function deployArtifact() {
  // HTLC_CONTRACT selects the qualified contract: HTLC (the deployed v2
  // interface, the default) or HTLCv3 (payout credits, issue #47).
  const contractName = process.env.HTLC_CONTRACT ?? "HTLC";
  if (contractName !== "HTLC" && contractName !== "HTLCv3") {
    throw new Error("HTLC_CONTRACT must be HTLC or HTLCv3");
  }
  const { abi, bytecode, deployedBytecode } = loadArtifact("evm", contractName);
  const { provider, chainId } = await targetProvider();
  const wallet = new ethers.Wallet(key, provider);
  console.log(`[deploy-eth] deployer ${wallet.address} on chain ${chainId} (profile ${profile})`);
  console.log(`[deploy-eth] balance ${ethers.formatEther(await provider.getBalance(wallet.address))} ETH`);

  const factory = new ethers.ContractFactory(abi, bytecode, wallet);
  const contract = await factory.deploy({ chainId });
  console.log(`[deploy-eth] tx ${contract.deploymentTransaction().hash}`);
  await contract.waitForDeployment();

  const address = await contract.getAddress();
  console.log(`[deploy-eth] ${contractName} deployed at ${address}`);
  const code = await provider.getCode(address);
  if (code.toLowerCase() !== deployedBytecode.toLowerCase()) {
    throw new Error("deployed Ethereum runtime differs from the qualified artifact");
  }
  console.log(`[deploy-eth] getCode ok (${(code.length - 2) / 2} bytes)`);
}

async function replay() {
  const sourceRpc = process.env.SOURCE_ETH_RPC_URL;
  if (!sourceRpc) throw new Error("SOURCE_ETH_RPC_URL is required for --replay");
  // The target leg is checked first, so a wrong endpoint fails before any work.
  const { provider, chainId } = await targetProvider();
  const sourceProvider = new ethers.JsonRpcProvider(sourceRpc);
  const sourceChain = (await sourceProvider.getNetwork()).chainId;
  const [tx, receipt] = await Promise.all([
    sourceProvider.getTransaction(args.replay),
    sourceProvider.getTransactionReceipt(args.replay),
  ]);
  const runtime = await sourceProvider.getCode(creationAddress(tx, receipt));
  const source = replaySource(tx, receipt, runtime, args.expectRuntimeSha256);
  console.log(
    `[deploy-eth] source ${source.sourceAddress} on chain ${sourceChain}: ` +
      `creation input ${(source.creationInput.length - 2) / 2} bytes, ` +
      `runtime ${(source.runtime.length - 2) / 2} bytes, SHA-256 ${source.runtimeSha256}`,
  );

  const from = key ? new ethers.Wallet(key).address : ethers.ZeroAddress;
  const simulated = await provider.call({ from, data: source.creationInput });
  assertSameRuntime(source, simulated, `dry run on chain ${chainId}`);
  const gas = await provider.estimateGas({ from, data: source.creationInput });
  console.log(`[deploy-eth] dry run on chain ${chainId} (profile ${profile}): runtime identical, gas ${gas}`);
  if (args.dryRun) return;

  const wallet = new ethers.Wallet(key, provider);
  console.log(
    `[deploy-eth] deployer ${wallet.address}, balance ${ethers.formatEther(await provider.getBalance(wallet.address))} ETH`,
  );
  const sent = await wallet.sendTransaction({ data: source.creationInput, chainId });
  console.log(`[deploy-eth] tx ${sent.hash}`);
  const mined = await sent.wait();
  if (mined === null || mined.status !== 1 || !mined.contractAddress) {
    throw new Error("replayed contract creation did not succeed");
  }
  const code = await provider.getCode(mined.contractAddress);
  assertSameRuntime(source, code, "deployed runtime");
  console.log(`[deploy-eth] replayed at ${mined.contractAddress}: getCode identical to the source runtime`);
  console.log(`[deploy-eth] set "ethHtlc": "${mined.contractAddress}" in the ${profile} profile`);
}

(args.replay === undefined ? deployArtifact() : replay()).catch((err) => {
  console.error(err);
  process.exit(1);
});
