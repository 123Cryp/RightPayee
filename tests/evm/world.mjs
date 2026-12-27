// Two local chains: GenLayer Chain with an unmodified Mailbox and outbox, and Arc with an unmodified Mailbox, ISM,
// ONCHAINID and ERC-3643 registries. Rulings travel the whole way, signed by a test validator.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createTestClient, createWalletClient, defineChain, encodeAbiParameters, http, pad, parseAbiParameters, sha256, toFunctionSelector } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { ROOT, compile } from "../../scripts/compile.mjs";
import { checkpointHash, dispatched, relay, requestIdOf } from "../../scripts/hyper.mjs";
import { REGISTRY, SITES, USDC, create, same, send } from "../../scripts/net.mjs";
import { deployArc, deployHyperlane, signedAsk } from "../../scripts/stack.mjs";

export const HOUR = 3600;
export const DAY = 86400;
export const S = { None: 0, Open: 1, Confirmed: 2, Refused: 3, Unclear: 4, StillGood: 5, Ended: 6, Closed: 7 };
export const OK = { answer: 1, why: 0 };
const PAYLOAD = parseAbiParameters("uint8 version, bytes32 id, bytes32 factsHash, uint8 outcome, uint16 reason, uint64 readAt, uint64 renewBy, string name, string country");

export function leiOf(stem) {
  const s = stem.padEnd(18, "0");
  const rest = BigInt([...`${s}00`].map((c) => parseInt(c, 36)).join("")) % 97n;
  return s + String(98n - rest).padStart(2, "0");
}
export const ALDER = leiOf("DEMO00ALDERMOORGB");
export const NAME = "Aldermoor Demo Trading Ltd";
export const HOME = { lei: ALDER, domain: "aldermoor.example" };

async function node(id, port) {
  const bin = id === 5042002 && process.env.ARC_ANVIL ? process.env.ARC_ANVIL.split(" ") : ["anvil"];
  const child = spawn(bin[0], [...bin.slice(1), "--port", String(port), "--chain-id", String(id), "--silent"], { stdio: ["ignore", "ignore", "inherit"], detached: true });
  const chain = defineChain({ id, name: `local ${id}`, nativeCurrency: { name: "x", symbol: "x", decimals: 18 }, rpcUrls: { default: { http: [`http://127.0.0.1:${port}`] } } });
  const transport = http(`http://127.0.0.1:${port}`);
  const pub = createPublicClient({ chain, transport, pollingInterval: 15, cacheTime: 0 });
  const test = createTestClient({ chain, mode: "anvil", transport });
  const wallet = (i) => createWalletClient({ account: mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: i }), chain, transport });
  for (let i = 0; ; i++) {
    try { await pub.getBlockNumber(); break; } catch (e) { if (i > 150) throw e; await new Promise((r) => setTimeout(r, 100)); }
  }
  return { child, chain, pub, test, wallet, rpc: `http://127.0.0.1:${port}` };
}

export async function start(port) {
  const mutant = process.env.MUTANT ? JSON.parse(fs.readFileSync(process.env.MUTANT, "utf8")) : {};
  const built = { ...compile(), ...mutant };
  const [gen, arc] = await Promise.all([node(4221, port), node(5042002, port + 1)]);
  const stop = () => { for (const n of [gen, arc]) try { process.kill(-n.child.pid); } catch { /* already gone */ } };
  process.once("SIGTERM", () => { stop(); process.exit(1); });
  try {
    const w = { built, gen, arc, stop };
    const [deployer, alder, norwick, payer, stranger, courtArc] = [0, 2, 3, 4, 5, 6].map((i) => arc.wallet(i));
    Object.assign(w, { deployer, alder, norwick, payer, stranger, courtArc });
    w.validator = mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: 9 });
    w.courtGen = gen.wallet(6);
    const court = w.courtGen.account.address;

    const g = gen.wallet(0);
    w.genHyperlane = await deployHyperlane(gen.pub, g, built, { domain: 4221, validator: w.validator.address });
    w.outbox = { ...(await create(gen.pub, g, built.outbox, [w.genHyperlane.mailbox])), abi: built.outbox.abi };
    w.hyperlane = await deployHyperlane(arc.pub, deployer, built, { domain: 5042002, validator: w.validator.address });

    // On a plain EVM a test token stands at the address of Arc's USDC. Arc Foundry brings the real one.
    w.realUsdc = ((await arc.pub.getCode({ address: USDC })) ?? "0x").length > 4;
    if (!w.realUsdc) await arc.test.setCode({ address: USDC, bytecode: built.testUsdc.runtime });
    w.usdc = { address: USDC, abi: built.testUsdc.abi };
    w.fund = async (to, amount) => (w.realUsdc
      ? arc.test.setBalance({ address: to, value: (await arc.pub.getBalance({ address: to })) + amount * 10n ** 12n })
      : send(arc.pub, deployer, { ...w.usdc, functionName: "mint", args: [to, amount] }));

    w.c = await deployArc(arc.pub, deployer, built, {
      hyperlane: w.hyperlane, origin: 4221, outbox: w.outbox.address, demo: true, registry: REGISTRY, usdc: USDC, maxPayment: 1_000_000_000n,
    });
    w.issuer = w.c.issuer;
    w.read = (c, functionName, args = []) => arc.pub.readContract({ ...c, functionName, args });
    w.act = (who, c, functionName, args = []) => send(arc.pub, who, { ...c, functionName, args });
    await w.act(deployer, w.issuer, "setCourt", [court]);

    w.time = async () => Number((await arc.pub.getBlock()).timestamp);
    w.pass = async (seconds) => { for (const n of [arc, gen]) { await n.test.increaseTime({ seconds }); await n.test.mine({ blocks: 1 }); } };
    w.identity = async (owner) => ({ address: (await create(arc.pub, owner, built.identity, [owner.account.address, false])).address, abi: built.identity.abi });
    w.ask = async (who, over = {}, sender = w.stranger) => {
      const { message, signature } = await signedAsk(arc.pub, who, w.issuer, over);
      await w.act(sender, w.issuer, "request", [message, signature]);
      return w.read(w.issuer, "openRequest", [who.account.address]);
    };
    w.encode = async (id, over = {}) => {
      const [, facts] = await w.read(w.issuer, "courtView", [id]);
      const v = { version: 1, id, factsHash: sha256(facts), outcome: S.Confirmed, reason: 1, readAt: BigInt(await w.time()), renewBy: BigInt((await w.time()) + 400 * DAY), name: NAME, country: "GB", ...over };
      return encodeAbiParameters(PAYLOAD, PAYLOAD.map((p) => v[p.name]));
    };
    /** Outbox, dispatch, signature of the validator. Returns what the relay needs. */
    w.publish = async (payload, { from = w.courtGen, to = w.issuer.address, signer = w.validator, domain = 5042002 } = {}) => {
      const { receipt } = await send(gen.pub, from, { ...w.outbox, functionName: "publish", args: [domain, to, payload, from.account.address] });
      const [event] = await gen.pub.getContractEvents({ ...w.outbox, eventName: "Published", fromBlock: receipt.blockNumber, toBlock: receipt.blockNumber });
      const message = { id: event.args.messageId, tx: receipt.transactionHash, sequence: event.args.sequence };
      const hook = w.genHyperlane.merkleTreeHook;
      const sent = dispatched(receipt, built, message.id, hook);
      message.requestId = requestIdOf(sent.message);
      const root = await gen.pub.readContract({ address: hook, abi: built.merkleHook.abi, functionName: "root" });
      const signature = await signer.signMessage({ message: { raw: checkpointHash({ origin: 4221, hook, root, index: sent.index, id: message.id }) } });
      message.file = { value: { checkpoint: { merkle_tree_hook_address: pad(hook), mailbox_domain: 4221, root, index: sent.index }, message_id: message.id }, serialized_signature: signature };
      return message;
    };
    w.relay = (message, wallet = w.stranger, over = {}) => relay({
      gen: gen.pub, arc: arc.pub, wallet, built, hyperlane: w.hyperlane, message, hook: w.genHyperlane.merkleTreeHook, storage: "test:/",
      get: async () => (message.file ? { ok: true, status: 200, json: async () => message.file } : { ok: false, status: 404 }), ...over,
    });
    w.rule = async (id, over = {}, route = {}) => w.relay(await w.publish(await w.encode(id, over), route));
    w.request = async (id) => { const [r, open] = await w.read(w.issuer, "getRequest", [id]); return { ...r, open }; };
    w.claim = async (id) => { const [c, live] = await w.read(w.issuer, "getClaim", [id]); return { ...c, live }; };
    w.check = async (wallet, name = NAME, country = "GB") => { const [answer, why, claimId] = await w.read(w.issuer, "check", [wallet, name, country]); return { answer, why, claimId }; };
    w.confirm = async (who, over = {}, ruling = {}) => {
      const identity = over.identity ? { address: over.identity, abi: built.identity.abi } : await w.identity(who);
      const id = await w.ask(who, { ...HOME, ...over, identity: identity.address });
      await w.pass(2 * HOUR + 5);
      await w.rule(id, ruling);
      return { id, identity };
    };
    w.addClaim = async (who, identity, id) => w.act(who, identity, "addClaim", await w.read(w.issuer, "claimArguments", [id]));
    w.why = async () => {
      const { number } = await arc.pub.getBlock();
      const [e] = await arc.pub.getContractEvents({ ...w.issuer, eventName: "RulingIgnored", fromBlock: number, toBlock: number });
      return e?.args.why ?? null;
    };
    w.balanced = async () => { const [total, byState, issued, ended, ok] = await w.read(w.issuer, "accounting"); return { total, byState, issued, ended, ok }; };
    w.pay = async (over = {}) => {
      const claimId = over.claimId ?? (await w.read(w.issuer, "currentClaim", [over.payee ?? alder.account.address]));
      return [{ payee: alder.account.address, amount: 25_000_000n, name: NAME, country: "GB", invoice: pad("0x01"), deadline: BigInt((await w.time()) + HOUR), ...over, claimId }];
    };
    w.court = ({ id, pages, model = ["SAME", `Legal name: ${NAME}`, "This website is operated by Aldermoor Demo Trading Limited"], kept = null }) => {
      const run = spawnSync("python3", [path.join(ROOT, "tests", "run_court.py")], {
        input: JSON.stringify({ id, pages, model, case: kept, rpc: arc.rpc, outbox: w.outbox.address, issuer: w.issuer.address, registry: REGISTRY, sites: SITES }), encoding: "utf8",
      });
      if (run.status !== 0) throw new Error(run.stderr);
      return JSON.parse(run.stdout);
    };
    return w;
  } catch (e) {
    stop();
    throw e;
  }
}

/** Passes only if the contract refuses for the expected reason. */
export async function refused(expected, run) {
  try {
    await run();
  } catch (e) {
    const text = `${e.message} ${e.cause?.data?.errorName ?? ""}`;
    if (!text.includes(expected) && !(/^\w+$/.test(expected) && text.includes(toFunctionSelector(`${expected}()`)))) throw new Error(`Expected ${expected}, got: ${text.slice(0, 600)}`);
    return e.cause?.data?.args;
  }
  throw new Error(`Expected ${expected}, but it was accepted`);
}

export { same };
