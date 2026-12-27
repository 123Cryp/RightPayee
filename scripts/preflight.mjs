// Needs no key and spends nothing. Checks every network assumption that can be checked before a deployment.
import fs from "node:fs";
import path from "node:path";
import { abi as gl } from "genlayer-js";
import { decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeDeployData, formatEther, formatGwei, pad, zeroAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ROOT, compile } from "./compile.mjs";
import { Court } from "./court.mjs";
import { storageOf } from "./hyper.mjs";
import { ARC_DOMAIN, ARC_RPC, GEN_DOMAIN, GEN_MAILBOX, GEN_MERKLE_HOOK, GEN_RPC, NETWORK, NODE_RPC, REGISTRY, SITES, USDC, VALIDATOR, arcClient, assertChains, genClient, json, loadDeployment, same } from "./net.mjs";
import { checkVendor } from "./vendor.mjs";

const gen = genClient();
const arc = arcClient();
const key = generatePrivateKey();
const account = privateKeyToAccount(key).address;
const lines = [];
let failed = 0;
const say = (text) => { console.log(text); lines.push(text); };
const check = async (name, run) => {
  try {
    say(`PASS ${name}: ${(await run()) ?? "ok"}`);
  } catch (e) {
    failed++;
    say(`FAIL ${name}: ${String(e.shortMessage ?? e.message).slice(0, 600)}`);
  }
};
const info = async (name, run) => { try { say(`INFO ${name}: ${await run()}`); } catch (e) { say(`INFO ${name}: ${e.message}`); } };
// Multicall3, listed in Arc's docs. The constructors only want to see code at these addresses.
const SOME_CODE = "0xcA11bde05977b3631167028862bE2a173976CA11";
const must = (ok, text) => { if (!ok) throw new Error(text); };

say(`${NETWORK} ${GEN_RPC} ${NODE_RPC[NETWORK]} ${ARC_RPC}`);
await check("both chains answer with the expected identity", () => assertChains(gen, arc));
await check("gas prices", async () => `${formatGwei(await gen.getGasPrice())} gwei on GenLayer Chain, ${formatGwei((await arc.getBlock()).baseFeePerGas)} gwei base fee on Arc`);
await check("event logs on both chains", async () => {
  for (const pub of [gen, arc]) {
    const latest = await pub.getBlockNumber();
    await pub.getLogs({ fromBlock: latest > 8_999n ? latest - 8_999n : 0n, toBlock: latest, address: account });
  }
});
await check("third-party sources are unmodified", () => {
  const { count, problems } = checkVendor();
  must(!problems.length, problems.join("; "));
  return `${count} files`;
});
let built;
await check("contracts compile", () => {
  built = compile();
  must(Object.values(built).every((a) => a.runtimeBytes <= 24576), "a contract is over the 24,576 byte limit");
  return Object.entries(built).map(([n, a]) => `${n} ${a.runtimeBytes}`).join(", ");
});
if (!built) process.exit(1);

// Each of these runs the real creation code on the chain in a simulated call. Nothing is sent.
const runs = (pub, name, artifact, args = []) => check(`${name} can be created on ${pub === arc ? "Arc" : "GenLayer Chain"}`, async () => {
  const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, args });
  const [out, gas] = await Promise.all([pub.call({ account, data }), pub.estimateGas({ account, data }).catch(() => null)]);
  const size = ((out.data?.length ?? 2) - 2) / 2;
  must(size === artifact.runtimeBytes, `${size} bytes instead of ${artifact.runtimeBytes}`);
  return `${size} bytes, ${gas ?? "no estimate for the"} gas`;
});
await runs(gen, "GenLayerOutbox", built.outbox, [GEN_MAILBOX]);
await runs(arc, "Hyperlane Mailbox", built.mailbox, [ARC_DOMAIN]);
await runs(arc, "message-ID multisig ISM factory", built.ismFactory);
await runs(arc, "ONCHAINID Identity", built.identity, [account, false]);
for (const n of ["identityRegistry", "identityStorage", "claimTopics", "trustedIssuers", "compliance", "token"]) await runs(arc, `ERC-3643 ${n}`, built[n]);
await runs(arc, "RightPayeeIssuer", built.issuer, [SOME_CODE, SOME_CODE, GEN_DOMAIN, account, true, REGISTRY]);
await runs(arc, "PayConfirmed", built.pay, [USDC, SOME_CODE, 1_000_000_000n]);

await check("USDC on Arc has 6 decimals as an ERC-20", async () => {
  const n = await arc.readContract({ address: USDC, abi: built.testUsdc.abi, functionName: "decimals" });
  must(Number(n) === 6, String(n));
  return `${((await arc.getCode({ address: USDC }))?.length ?? 2) / 2 - 1} bytes of code at its address`;
});
const mailbox = { address: GEN_MAILBOX, abi: built.mailbox.abi };
await check("the GenLayer Mailbox is domain 4221", async () => must(Number(await gen.readContract({ ...mailbox, functionName: "localDomain" })) === GEN_DOMAIN, "another domain"));
await check("its default hook is the merkle tree the validator signs", async () => must(same(await gen.readContract({ ...mailbox, functionName: "defaultHook" }), GEN_MERKLE_HOOK), "another hook"));
await check(`a Hyperlane quote for domain ${ARC_DOMAIN}`, async () => {
  const fee = await gen.readContract({ ...mailbox, functionName: "quoteDispatch", args: [ARC_DOMAIN, pad(account), "0x1234"] });
  must(fee === 0n, `the fee is ${formatEther(fee)} GEN; the outbox would store the message until somebody pays it`);
  return "0 GEN";
});
await check("the validator announced a place for its signatures, and it can be read", async () => {
  const base = await storageOf(gen, VALIDATOR);
  const res = await fetch(`${base}checkpoint_latest_index.json`);
  must(res.ok, `${base} answered ${res.status}`);
  return `${base}, latest index ${(await res.text()).trim()}`;
});
await info("an official Hyperlane deployment on Arc Testnet", async () => {
  const res = await fetch("https://raw.githubusercontent.com/hyperlane-xyz/hyperlane-registry/main/chains/arctestnet/addresses.yaml");
  return res.ok ? `there is one now, read it before deploying: ${(await res.text()).slice(0, 300)}` : "none in the public registry";
});

const node = async (method, params) => {
  const res = await fetch(NODE_RPC[NETWORK], { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return res.json();
};
await check("GenLayer node answers", async () => json(await node("eth_chainId", [])).replace(/\s+/g, " "));
const court = new Court({ key, pub: gen });
await check("fee estimate for the court deployment", async () => `${formatEther((await court.fees()).feeValue)} GEN`);
await check("fee estimate for a ruling with its external message", async () => {
  const f = await court.fees("0x000000000000000000000000000000000000dEaD");
  return `${formatEther(f.feeValue)} GEN, allocations ${f.messageAllocations?.length ?? "none returned"}`;
});
const code = fs.readFileSync(path.join(ROOT, "contracts", "rightpayee_court.py"), "utf8");
await check("court loads in the live GenVM", async () => {
  const { result, error } = await node("gen_getContractSchema", [{ code: Buffer.from(code).toString("base64") }]);
  if (!result) throw new Error(error?.message);
  return Object.keys(result.methods).join(", ");
});
// Simulated deployments run the court's own code in the live GenVM. Nothing is sent.
const simulate = (body) => {
  const source = `${code.slice(0, code.indexOf("class RightPayeeCourt"))}${body}`;
  const args = gl.calldata.encode(gl.calldata.makeCalldataObject(undefined, [], undefined));
  const data = gl.transactions.serialize([source, args, false]);
  return node("gen_call", [{ type: "deploy", from: account, to: zeroAddress, data, value: "0x0", transaction_hash_variant: "latest-nonfinal" }]);
};
const PAYLOAD = [{ type: "uint8" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint8" }, { type: "uint16" }, { type: "uint64" }, { type: "uint64" }, { type: "string" }, { type: "string" }];
await check("the ruling message is encoded as the outbox and the issuer expect", async () => {
  const { result, error } = await simulate(`
class C(gl.contract.Contract):
    a: str

    def __init__(self):
        payload = encode_ruling("0x" + "ab" * 32, "cd" * 32, 2, 1, 7, 9, "Soci\\u00e9t\\u00e9 Demo", "FR")
        Outbox(Address("${GEN_MAILBOX}")).emit().publish(u32(ARC_CHAIN), Address("${USDC}"), payload, Address("${GEN_MAILBOX}"))
`);
  if (!result) throw new Error(error?.message);
  const { functionName, args } = decodeFunctionData({ abi: built.outbox.abi, data: result.messages?.[0]?.data });
  must(functionName === "publish" && Number(args[0]) === ARC_DOMAIN && same(args[1], USDC), json(args));
  const want = [1, `0x${"ab".repeat(32)}`, `0x${"cd".repeat(32)}`, 2, 1, 7n, 9n, "Soci\u00e9t\u00e9 Demo", "FR"];
  must(json(decodeAbiParameters(PAYLOAD, args[2])) === json(want) && args[2] === encodeAbiParameters(PAYLOAD, want), "another payload");
});
await info("GenVM reads Arc by JSON-RPC inside a nondeterministic block", async () => {
  const { result, error } = await simulate(`
class C(gl.contract.Contract):
    a: str

    def __init__(self):
        def run():
            return int(rpc("${ARC_RPC}", "eth_chainId", []), 16)

        got = gl.vm.run_nondet(run, lambda r: True)
        raise gl.vm.UserError("chain=" + str(got))
`);
  const text = Buffer.from(error?.data ?? "", "hex").toString("latin1");
  return text.includes(`chain=${ARC_DOMAIN}`) ? "yes" : `not shown by a simulated call: ${error?.message ?? json(result).slice(0, 200)}`;
});

// Real company records are read here and nowhere else, and nothing about them is published.
await check("GLEIF: a record has the fields the court reads", async () => {
  const res = await fetch("https://api.gleif.org/api/v1/lei-records/506700GE1G29325QX363", { headers: { accept: "application/vnd.api+json" } });
  const a = (await res.json()).data.attributes;
  const e = a.entity;
  must(a.lei && e.legalName.name && Array.isArray(e.otherNames) && e.status && e.legalAddress.country && "registeredAs" in e && "jurisdiction" in e && a.registration.status && /Z$/.test(a.registration.nextRenewalDate), "a field is missing");
  must(!("officialWebsite" in a), "GLEIF has a website field now, so the demo extension may be dropped");
  return `status ${e.status}/${a.registration.status}; no website field, as documented in README`;
});
await check("GLEIF: a missing record is a 404", async () => {
  const res = await fetch("https://api.gleif.org/api/v1/lei-records/5493001KJTIIGC8Y1R13", { headers: { accept: "application/vnd.api+json" } });
  must(res.status === 404, `status ${res.status}`);
  return (await res.text()).slice(0, 160);
});
await info("the demo registry and sites on GitHub Pages", async () => {
  const urls = [`${REGISTRY}DEMO00ALDERMOORGB038.json`, `${SITES}aldermoor.example/legal/`, `${SITES}aldermoor.example/.well-known/rightpayee.json`];
  return (await Promise.all(urls.map(async (u) => `${(await fetch(u)).status} ${u}`))).join(", ");
});
if (loadDeployment().complete) say("INFO this network already has a finished deployment");
say(failed ? `${failed} checks failed` : "all checks passed");
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${lines.join("\n")}\n\`\`\`\n`);
process.exit(failed ? 1 : 0);
