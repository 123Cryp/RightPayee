// Needs no key. Rebuilds every claim from public chain data instead of trusting results/proof.json.
import path from "node:path";
import { ROOT, blank } from "./compile.mjs";
import { COMPANIES } from "./companies.mjs";
import { REGISTRY, SITES, loadJson, same } from "./net.mjs";
import { AMOUNT, REASON, STATES, WANT, invoiceOf } from "./proof.mjs";
import { connect } from "./setup.mjs";
import { checkHyperlane } from "./stack.mjs";

const { gen, arc, d, built, c, court } = await connect({ readOnly: true });
const proof = loadJson(path.join(ROOT, "results", "proof.json"), null);
if (!proof?.finishedAt) throw new Error("There is no finished proof");
let failed = 0;
const say = (name, ok, detail = "") => { if (!ok) failed++; console.log(ok ? "PASS" : "FAIL", name, detail); };
const read = (contract, functionName, args = []) => arc.readContract({ ...contract, functionName, args });

for (const [pub, name, address] of [[gen, "outbox", d.outbox.address], ...["issuer", "pay", "registrar", "identityRegistry", "identityStorage", "claimTopics", "trustedIssuers", "compliance", "token"].map((n) => [arc, n, d.arc[n].address])]) {
  say(`${name} runs the code of this repository`, blank((await pub.getCode({ address })) ?? "0x", built[name].holes) === blank(built[name].runtime, built[name].holes), address);
}
await checkHyperlane(arc, built, d.hyperlane).then(() => say("Hyperlane on Arc: code, owner, validator and threshold", true), (e) => say("Hyperlane on Arc", false, e.message));
say("the issuer listens to this court only", same(await read(c.issuer, "court"), d.court.address));

const config = JSON.parse(await court.read("get_config"));
say("the court reads the registry that the issuer names, and the demo sites", config.registry === REGISTRY && (await read(c.issuer, "registrySource")) === REGISTRY && config.site_root === SITES && (await read(c.issuer, "DEMO")) === true);

for (const [name, want] of Object.entries(WANT)) {
  const [r] = await read(c.issuer, "getRequest", [proof.requests[name]]);
  say(`${name} ended as ${want.state}`, STATES[r.state] === want.state && r.reason === want.reason);
  const kase = await court.case(proof.requests[name]);
  say(`${name}: the court says the same`, kase?.outcome === r.state, kase?.found.code);
}
const [claim, live] = await read(c.issuer, "getClaim", [proof.requests.match]);
say("the claim of the removed address ended", !live && claim.endReason === REASON.ADDRESS_NOT_PUBLISHED);
const [total] = await read(c.pay, "listPayments", [0n, 1n]);
const paid = [];
for (let at = 0n; at < total; at += 50n) paid.push(...(await read(c.pay, "listPayments", [at, 50n]))[1].filter((p) => p.claimId === proof.requests.match && p.invoice === invoiceOf("match", proof.requests.match)));
say("the invoice of the proof was paid exactly once, to the confirmed company", paid.length === 1 && paid[0].amount === AMOUNT && same(paid[0].payee, proof.wallets.match), proof.tx.paid.hash);
say("the payment came before the claim ended", paid[0] && paid[0].paidAt < claim.endedAt);
for (const n of ["lookalike", "posing"]) say(`${n} never got a claim`, /^0x0+$/.test(await read(c.issuer, "currentClaim", [proof.wallets[n]])));
say("the look-alike is not verified in ERC-3643", !(await read(c.registry, "isVerified", [proof.wallets.lookalike])));
say("the confirmed name is the registered one", claim.name === COMPANIES.aldermoor.name);
say("accounting is balanced", (await read(c.issuer, "accounting"))[4]);
for (const [name, { chain, hash }] of Object.entries(proof.tx)) {
  if (!hash) continue;
  const receipt = await (chain === "arc" ? arc : gen).getTransactionReceipt({ hash }).catch(() => null);
  if (receipt?.status !== "success") say(`transaction ${name}`, false, hash);
}
console.log(failed ? `${failed} claims failed` : "every claim holds");
process.exit(failed ? 1 : 0);
