// Carries a signed message from GenLayer Chain to Arc. The Hyperlane CLI does it first. If the CLI fails, the same call
// is made directly: it hands the validator's published signature to the Mailbox. Neither path can change a message.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { concat, decodeAbiParameters, decodeEventLog, encodePacked, keccak256, numberToHex, pad, parseAbi, recoverMessageAddress } from "viem";
import { ARC_DOMAIN, ARC_RPC, ARC_SCAN, GEN_ANNOUNCE, GEN_DOMAIN, GEN_MAILBOX, GEN_MERKLE_HOOK, GEN_RPC, GEN_SCAN, log, logsOf, same, send } from "./net.mjs";

const HYPERLANE_CLI = "@hyperlane-xyz/cli@46.0.0";
const ANNOUNCE = parseAbi(["function getAnnouncedStorageLocations(address[] validators) view returns (string[][])"]);

export function checkpointHash({ origin, hook, root, index, id }) {
  const domainHash = keccak256(encodePacked(["uint32", "bytes32", "string"], [origin, pad(hook), "HYPERLANE"]));
  return keccak256(encodePacked(["bytes32", "bytes32", "uint32", "bytes32"], [domainHash, root, index, id]));
}

/** The format of MessageIdMultisigIsmMetadata.sol: hook, root, index, signatures. */
export const metadataOf = ({ hook, root, index, signature }) => concat([pad(hook), root, numberToHex(index, { size: 4 }), signature]);

/** The request that a ruling message answers, or null if the message is something else. */
export function requestIdOf(message) {
  try {
    const envelope = `0x${message.slice(2 + 77 * 2)}`;
    const [, , , , payload] = decodeAbiParameters([{ type: "uint8" }, { type: "address" }, { type: "uint64" }, { type: "uint32" }, { type: "bytes" }], envelope);
    return payload.length >= 130 ? `0x${payload.slice(66, 130)}` : null;
  } catch {
    return null;
  }
}

/** What a dispatch transaction put into the Mailbox and into the merkle tree. */
export function dispatched(receipt, built, id, hook) {
  let message;
  let index;
  for (const l of receipt.logs) {
    for (const abi of [built.mailbox.abi, built.merkleHook.abi]) {
      try {
        const { eventName, args } = decodeEventLog({ abi, data: l.data, topics: l.topics });
        if (eventName === "Dispatch" && keccak256(args.message) === id) message = args.message;
        if (eventName === "InsertedIntoTree" && args.messageId === id && same(l.address, hook)) index = Number(args.index);
      } catch { /* an event of another contract */ }
    }
  }
  if (!message || index === undefined) throw new Error(`No dispatch of ${id} in ${receipt.transactionHash}`);
  return { id, message, index };
}

/** Every message that our court sent through the outbox, oldest first. `memory` saves reading old blocks again. */
export async function sentByCourt({ gen, outbox, court, fromBlock, built, hook = GEN_MERKLE_HOOK, memory = {} }) {
  memory.sent ??= [];
  const latest = await gen.getBlockNumber({ cacheTime: 0 });
  for (const l of await logsOf(gen, outbox, "Published", memory.next ?? fromBlock, { source: court })) {
    const receipt = await gen.getTransactionReceipt({ hash: l.transactionHash });
    const { message } = dispatched(receipt, built, l.args.messageId, hook);
    if (!memory.sent.some((m) => m.id === l.args.messageId)) memory.sent.push({ id: l.args.messageId, tx: l.transactionHash, requestId: requestIdOf(message) });
  }
  memory.next = String(latest + 1n);
  return memory.sent;
}

export async function storageOf(gen, validator) {
  const [[...all]] = await gen.readContract({ address: GEN_ANNOUNCE, abi: ANNOUNCE, functionName: "getAnnouncedStorageLocations", args: [[validator]] });
  const place = all.at(-1);
  const [, bucket, region, folder = ""] = /^s3:\/\/([^/]+)\/([^/]+)\/?(.*)$/.exec(place ?? "") ?? [];
  if (!bucket) throw new Error(`Unknown checkpoint storage: ${place}`);
  return `https://${bucket}.s3.${region}.amazonaws.com/${folder ? `${folder}/` : ""}`;
}

/** The validator's signature for one message, checked here before it is used. Null if it is not there yet. */
export async function signatureFor(base, { id, index }, { hook, validator, origin }, get = fetch) {
  const res = await get(`${base}checkpoint_${index}_with_id.json`);
  if (res.status === 404 || res.status === 403) return null;
  if (!res.ok) throw new Error(`The checkpoint storage answered ${res.status}`);
  const file = await res.json();
  const { checkpoint, message_id: signedId } = file.value;
  const s = file.signature;
  const signature = file.serialized_signature ?? concat([pad(s.r), pad(s.s), numberToHex(Number(s.v), { size: 1 })]);
  if (!same(signedId, id) || Number(checkpoint.index) !== index) throw new Error("The checkpoint is about another message");
  const raw = checkpointHash({ origin, hook, root: checkpoint.root, index, id });
  if (!same(await recoverMessageAddress({ message: { raw }, signature }), validator)) throw new Error("The checkpoint is not signed by the pinned validator");
  return { hook, root: checkpoint.root, index, signature };
}

const yaml = (o) => `${Object.entries(o).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")}\n`;

export function writeRegistry(dir, hyperlane) {
  const chains = {
    genlayertestnet: [
      { blocks: { confirmations: 1, estimateBlockTime: 12, reorgPeriod: 5 }, chainId: GEN_DOMAIN, displayName: "GenLayer Chain Testnet", domainId: GEN_DOMAIN, isTestnet: true, name: "genlayertestnet", nativeToken: { decimals: 18, name: "GenLayer", symbol: "GEN" }, protocol: "ethereum", rpcUrls: [{ http: GEN_RPC }], blockExplorers: [{ apiUrl: GEN_SCAN, family: "other", name: "GenLayer", url: GEN_SCAN }], technicalStack: "arbitrumnitro" },
      { mailbox: GEN_MAILBOX, merkleTreeHook: GEN_MERKLE_HOOK, validatorAnnounce: GEN_ANNOUNCE, staticMessageIdMultisigIsmFactory: "0xaA36B87F2BC72F03F360DA47543fC12fA79c0960" },
    ],
    arctestnet: [
      { blocks: { confirmations: 1, estimateBlockTime: 1, reorgPeriod: 0 }, chainId: ARC_DOMAIN, displayName: "Arc Testnet", domainId: ARC_DOMAIN, isTestnet: true, name: "arctestnet", nativeToken: { decimals: 18, name: "USDC", symbol: "USDC" }, protocol: "ethereum", rpcUrls: [{ http: ARC_RPC }], blockExplorers: [{ apiUrl: `${ARC_SCAN}/api`, family: "blockscout", name: "Arcscan", url: ARC_SCAN }], technicalStack: "other", transactionOverrides: { maxFeePerGas: 80_000_000_000, maxPriorityFeePerGas: 1_000_000_000 } },
      { mailbox: hyperlane.mailbox, merkleTreeHook: hyperlane.merkleTreeHook, validatorAnnounce: hyperlane.validatorAnnounce, staticMessageIdMultisigIsmFactory: hyperlane.ismFactory },
    ],
  };
  for (const [name, [metadata, addresses]] of Object.entries(chains)) {
    fs.mkdirSync(path.join(dir, "chains", name), { recursive: true });
    fs.writeFileSync(path.join(dir, "chains", name, "metadata.yaml"), yaml(metadata));
    fs.writeFileSync(path.join(dir, "chains", name, "addresses.yaml"), yaml(Object.fromEntries(Object.entries(addresses).filter(([, v]) => v))));
  }
  return dir;
}

export function relayWithCli(hyperlane, key) {
  const dir = writeRegistry(fs.mkdtempSync(path.join(os.tmpdir(), "registry-")), hyperlane);
  return ({ tx, id }) => {
    // The key travels in the environment, so it does not show up in the process list or in the log.
    const run = spawnSync("npx", ["-y", HYPERLANE_CLI, "status", "--registry", dir, "--origin", "genlayertestnet", "--id", id, "--dispatchTx", tx, "--relay"],
      { env: { ...process.env, HYP_KEY: key }, encoding: "utf8", timeout: 240_000, input: "" });
    const out = `${run.stdout ?? ""}${run.stderr ?? ""}`.replaceAll(key, "***").trim().split("\n").slice(-4).join(" | ").slice(0, 400);
    if (out) log("hyperlane cli:", out);
  };
}

/** Returns the Arc transaction that delivered the message, or null if the validator has not signed it yet. */
export async function relay({ gen, arc, wallet, built, hyperlane, message, hook = GEN_MERKLE_HOOK, origin = GEN_DOMAIN, storage, cli, get }) {
  const mailbox = { address: hyperlane.mailbox, abi: built.mailbox.abi };
  const delivered = () => arc.readContract({ ...mailbox, functionName: "delivered", args: [message.id] });
  if (!(await delivered())) {
    const receipt = await gen.getTransactionReceipt({ hash: message.tx });
    const sent = dispatched(receipt, built, message.id, hook);
    const proof = await signatureFor(storage ?? (await storageOf(gen, hyperlane.validator)), sent, { hook, validator: hyperlane.validator, origin }, get);
    if (!proof) return null;
    if (cli) try { cli(message); } catch (e) { log("hyperlane cli failed:", e.message); }
    if (!(await delivered())) {
      const { hash } = await send(arc, wallet, { ...mailbox, functionName: "process", args: [metadataOf(proof), sent.message] });
      return { tx: hash, by: "direct" };
    }
    message.by = "cli";
  }
  const at = await arc.readContract({ ...mailbox, functionName: "processedAt", args: [message.id] });
  const [found] = await arc.getContractEvents({ ...mailbox, eventName: "ProcessId", args: { messageId: message.id }, fromBlock: BigInt(at), toBlock: BigInt(at) });
  return { tx: found?.transactionHash ?? null, by: message.by ?? "someone else" };
}
