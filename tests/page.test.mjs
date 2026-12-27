// The page talks to the GenLayer node with its own small encoder. It must agree with the official SDK.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { abi } from "genlayer-js";
import { bytesToHex, hexToBytes, toRlp } from "viem";
import { compile } from "../scripts/compile.mjs";
import { ASK_TYPES } from "../scripts/stack.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const cut = (from, to) => html.slice(html.indexOf(from), html.indexOf(to));
const own = html.replace(/<!-- lib -->[\s\S]*<!-- \/abi -->/, "");

test("court reads are encoded and decoded like the SDK does it", () => {
  const { glEncode, glText, glCall } = new Function("RP", `${cut("function glEncode", "async function courtRead")} return { glEncode, glText, glCall }`)({ hexToBytes });
  for (const [method, args] of [["list_cases", [0, 50]], ["get_case", [`0x${"ab".repeat(32)}`]], ["get_config", []], ["get_case", ["\u00e9"]]]) {
    const mine = new Uint8Array(glEncode(glCall(method, args)));
    const theirs = abi.calldata.encode(abi.calldata.makeCalldataObject(method, args, undefined));
    assert.deepEqual([...mine], [...theirs]);
    assert.equal(toRlp([bytesToHex(mine), "0x00"]), abi.transactions.serialize([theirs, false]));
  }
  const text = JSON.stringify({ quote: "\u201cx\u201d".repeat(400) });
  assert.equal(glText(bytesToHex(abi.calldata.encode(text))), text);
});

test("the ABIs and the identity code in the page are those of the compiled contracts", () => {
  const page = JSON.parse(cut("const ABI=", ";</script>\n<!-- /abi -->").slice("const ABI=".length));
  const built = compile();
  const names = { usdc: "testUsdc", registry: "identityRegistry" };
  for (const [name, items] of Object.entries(page)) {
    const all = new Set(built[names[name] ?? name].abi.map((x) => JSON.stringify(x)));
    for (const item of items) assert.ok(all.has(JSON.stringify(item)), `${name}.${item.name} is out of date, run npm run page`);
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "identity.json"), "utf8")).bytecode, built.identity.bytecode);
});

test("the page signs the same typed data as the scripts", () => {
  const types = new Function(`${cut("const TYPES=", "const leiOk")} return TYPES`)();
  assert.deepEqual(types, ASK_TYPES);
});

test("no link and no setting can choose a contract or a chain", () => {
  for (const m of own.matchAll(/Q\.get\(([^)]*)\)/g)) assert.equal(m[1], "k", "only localRpc reads the address bar");
  assert.equal([...own.matchAll(/store\.get\(([^)]*)\)/g)].map((m) => m[1]).join(), '"theme"');
  assert.match(own, /\["127\.0\.0\.1","localhost"\]\.includes\(location\.hostname\)/);
});

test("approvals are for the exact amount and decimals come from the token", () => {
  assert.equal([...own.matchAll(/"approve",\[([^\]]*)\]/g)].map((m) => m[1]).sort().join("|"), "C.pay,0n|C.pay,amount");
  assert.match(own, /read\(NET\.usdc,"usdc","decimals"\)/);
  assert.ok(own.indexOf('"pay","paid"') < own.indexOf('"approve",[C.pay,amount]'), "a paid invoice is noticed before the allowance");
  assert.ok(!/maxUint|2n\*\*256n|f{64}/i.test(own));
});

test("letters that only look Latin are named", () => {
  const { oddLetters } = new Function(`${cut("function oddLetters", "function lettersNote")} return { oddLetters }`)();
  assert.deepEqual(oddLetters("\u0410ldermoor").map((x) => [x.i, x.hex, x.latin]), [[1, "U+0410", false]]);
  assert.deepEqual(oddLetters("M\u00fcller").map((x) => x.latin), [true]);
  assert.deepEqual(oddLetters("Aldermoor Demo Trading Ltd"), []);
});

test("not confirmed never reads as fraud, and nothing loads from elsewhere", () => {
  assert.match(own, /Not confirmed is not a warning about fraud/);
  assert.ok(!/score|suspicious|scam|unsafe/i.test(own));
  assert.ok(!/<script[^>]+src=|<link[^>]+stylesheet|@import/i.test(html));
  assert.ok(!/\u2014|lorem|TODO/i.test(own));
});
