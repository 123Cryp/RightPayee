import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, defineChain, http, keccak256, parseGwei, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ROOT, compile } from "./compile.mjs";

export const NETWORK = process.env.GENLAYER_NETWORK || "bradbury";
export const NODE_RPC = {
  bradbury: "https://rpc.bradbury.genlayer.com",
  clarke: "https://rpc.clarke.genlayer.com",
};
if (!NODE_RPC[NETWORK]) throw new Error(`Unknown network ${NETWORK}`);

export const GEN_RPC = process.env.GEN_RPC || "https://rpc.testnet-chain.genlayer.com";
export const ARC_RPC = process.env.ARC_RPC || "https://rpc.testnet.arc.io";
export const GEN_SCAN = "https://scan.testnet-chain.genlayer.com";
export const ARC_SCAN = "https://testnet.arcscan.app";
// Both GenLayer testnets answer with chain id 4221, and so did retired deployments. Block zero tells them apart.
const GEN_GENESIS = "0x17d89764d4f4f963158fc4c5e8f2cb670c2837740b35f37081c12860c3df97e4";

export const GEN_DOMAIN = 4221;
export const ARC_DOMAIN = 5042002;
export const GEN_MAILBOX = "0x6Ee210B4c78D03cE422da56ccfA7f89e7bCfDc38";
export const GEN_MERKLE_HOOK = "0x667DE0814C8f9B8e25a10182933dD573A6C21bbE";
export const GEN_ANNOUNCE = "0xD9f49f81e03521cF3B258BeED26aDaDAbDA370D4";
export const VALIDATOR = "0xDdbA11D7654D35750294515f6a708cF2E1A115EF";
export const USDC = "0x3600000000000000000000000000000000000000";
export const PAGES = process.env.PAGES_URL || "https://123cryp.github.io/RightPayee/";
export const REGISTRY = `${PAGES}demo/registry/`;
export const SITES = `${PAGES}demo/sites/`;
export const MAX_PAYMENT = 1_000_000_000n;
export const DEPLOYMENT_FILE = path.join(ROOT, "deployments", `${NETWORK}.json`);

const chain = (id, name, rpc, symbol) => defineChain({ id, name, nativeCurrency: { name: symbol, symbol, decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
export const genChain = chain(GEN_DOMAIN, "GenLayer Chain Testnet", GEN_RPC, "GEN");
export const arcChain = chain(ARC_DOMAIN, "Arc Testnet", ARC_RPC, "USDC");

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
export const json = (v) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);
export const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

const reader = (c, url) => createPublicClient({ chain: c, transport: http(url, { retryCount: 5, timeout: 60_000 }) });
export const genClient = () => reader(genChain, GEN_RPC);
export const arcClient = () => reader(arcChain, ARC_RPC);

export async function assertChains(gen, arc) {
  const [id, block, arcId] = await Promise.all([gen.getChainId(), gen.getBlock({ blockNumber: 0n }), arc.getChainId()]);
  if (id !== GEN_DOMAIN || block.hash !== GEN_GENESIS) throw new Error(`Wrong GenLayer chain: id ${id}, block zero ${block.hash}`);
  if (arcId !== ARC_DOMAIN) throw new Error(`Wrong Arc chain: id ${arcId}`);
}

export function mainKey() {
  const raw = (process.env.RIGHTPAYEE_PRIVATE_KEY || "").trim();
  const key = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("Set the repository secret RIGHTPAYEE_PRIVATE_KEY to the key of a new, test-only wallet");
  return key;
}

/** Test wallets of the invented companies, derived from the one secret. */
export const companyKey = (name) => keccak256(`${mainKey()}${stringToHex(name).slice(2)}`);

export const walletOf = (key, which) => {
  const [c, url] = which === "arc" ? [arcChain, ARC_RPC] : [genChain, GEN_RPC];
  return createWalletClient({ account: privateKeyToAccount(key), chain: c, transport: http(url, { retryCount: 0, timeout: 60_000 }) });
};

export const loadJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback);
export function saveJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${json(value)}\n`);
}
export const loadDeployment = () => loadJson(DEPLOYMENT_FILE, { network: NETWORK });
export const saveDeployment = (d) => saveJson(DEPLOYMENT_FILE, d);

/** Arc drops a transaction that offers less than 20 gwei without a receipt, so the offer never goes below 40. */
export async function gasOf(pub) {
  if (pub.chain?.id !== ARC_DOMAIN) return {};
  const { baseFeePerGas } = await pub.getBlock();
  const tip = parseGwei("1");
  const offer = (baseFeePerGas ?? 0n) * 2n + tip;
  const least = parseGwei("40");
  return { maxFeePerGas: offer > least ? offer : least, maxPriorityFeePerGas: tip };
}

/**
 * Sends a transaction once, even if the run dies before the answer is saved. `note` keeps the hash between runs:
 * { hash, save(hash) }. A hash that the chain does not know after a minute was dropped, and is sent again.
 */
async function sentOnce(pub, note, broadcast) {
  if (note?.hash) {
    const old = await pub.waitForTransactionReceipt({ hash: note.hash, timeout: 60_000 }).catch(() => null);
    if (old?.status === "success") return old;
  }
  const hash = await broadcast();
  note?.save(hash);
  return pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
}

export async function transfer(pub, wallet, { to, value }, note) {
  const receipt = await sentOnce(pub, note, async () => wallet.sendTransaction({ to, value, ...(await gasOf(pub)) }));
  if (receipt.status !== "success") throw new Error(`Funding ${to} failed: ${receipt.transactionHash}`);
  return { hash: receipt.transactionHash, receipt };
}

export async function send(pub, wallet, request, note) {
  const receipt = await sentOnce(pub, note, async () => {
    const { request: ready } = await pub.simulateContract({ ...request, account: wallet.account });
    return wallet.writeContract({ ...ready, ...(await gasOf(pub)) });
  });
  const hash = receipt.transactionHash;
  if (receipt.status !== "success") throw new Error(`${request.functionName} reverted: ${hash}`);
  return { hash, receipt };
}

export async function create(pub, wallet, artifact, args = [], note = undefined) {
  const receipt = await sentOnce(pub, note, async () => wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode, args, ...(await gasOf(pub)) }));
  const hash = receipt.transactionHash;
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`Deployment reverted: ${hash}`);
  return { address: receipt.contractAddress, tx: hash, block: receipt.blockNumber.toString() };
}

export async function logsOf(pub, contract, eventName, fromBlock, args) {
  const latest = await pub.getBlockNumber({ cacheTime: 0 });
  const out = [];
  // A block that arrives while this runs is read next time, so nothing is skipped.
  for (let from = BigInt(fromBlock); from <= latest; from += 9_000n) {
    const to = from + 8_999n > latest ? latest : from + 8_999n;
    out.push(...(await pub.getContractEvents({ ...contract, eventName, args, fromBlock: from, toBlock: to, strict: true })));
  }
  return out;
}

export { compile };
