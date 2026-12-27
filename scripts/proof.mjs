// The live proof, written so that the tests can run the same steps on local chains. Everything it did is saved in
// `proof`, and a step that a former run finished is skipped.
import { encodeAbiParameters, keccak256, pad, parseEther, stringToHex, toFunctionSelector } from "viem";
import { COMPANIES, SCENARIOS } from "./companies.mjs";
import { signedAsk } from "./stack.mjs";

export const STATES = ["None", "Open", "Confirmed", "Refused", "Unclear", "StillGood", "Ended", "Closed"];
export const REASON = { DOMAIN_NOT_LINKED: 14, ADDRESS_NOT_PUBLISHED: 15, DIFFERENT_ENTITY: 20, GOOD: 1 };
export const WANT = {
  match: { state: "Confirmed", reason: REASON.GOOD },
  lookalike: { state: "Refused", reason: REASON.DOMAIN_NOT_LINKED },
  posing: { state: "Refused", reason: REASON.DIFFERENT_ENTITY },
  subsidiary: { state: "Confirmed", reason: REASON.GOOD },
};
export const AMOUNT = 1_000_000n;
/** Holds the request id, so a new proof with the same wallets has invoices of its own. */
export const invoiceOf = (name, requestId) => keccak256(stringToHex(`rightpayee-proof-${name}-${requestId}`));
/** GitHub Pages serves an old copy for up to ten minutes. */
const CACHE = 720;
const CHECK_GAP = 3600;

export async function runProof(ctx) {
  const { arc, c, built, owner, company, court, send, create, makeKeeper, publish, proof, save, log, sleep, outOfTime } = ctx;
  for (const k of ["tx", "checks", "requests", "identities", "wallets", "messages", "looks", "keeper", "sent"]) proof[k] ??= {};
  const read = (contract, functionName, args = []) => arc.readContract({ ...contract, functionName, args });
  // Remembers a transaction that was sent, in case the run dies before its result is saved.
  const noteOf = (name) => ({ get hash() { return proof.sent[name]; }, save(hash) { proof.sent[name] = hash; save(); } });
  const once = async (name, run) => {
    if (proof.tx[name]) return;
    proof.tx[name] = { chain: "arc", hash: (await run(noteOf(name))).hash };
    delete proof.sent[name];
    save();
    log("arc tx", name, proof.tx[name].hash);
  };
  const act = (name, who, contract, functionName, args = []) => once(name, (note) => send(who, { ...contract, functionName, args }, note));
  const check = (name, ok, detail = "") => {
    proof.checks[name] = { ok: Boolean(ok), detail: String(detail) };
    save();
    log(ok ? "PASS" : "FAIL", name, detail);
  };
  // An attack passes only if the contract refuses it for the expected reason.
  const refused = async (name, expected, who, contract, functionName, args) => {
    if (proof.checks[name]?.ok) return;
    try {
      await arc.simulateContract({ ...contract, functionName, args, account: who.account });
      check(name, false, "was accepted");
    } catch (e) {
      const seen = `${e.message} ${e.cause?.data?.errorName ?? ""}`;
      const coded = /^\w+$/.test(expected) && seen.includes(toFunctionSelector(`${expected}()`));
      check(name, seen.includes(expected) || coded, expected);
    }
  };
  const names = Object.keys(SCENARIOS);
  const who = Object.fromEntries(names.map((n) => [n, company(n)]));
  for (const n of names) proof.wallets[n] = who[n].account.address;
  const requestOf = async (id) => { const [r, open] = await read(c.issuer, "getRequest", [id]); return { ...r, open, stateName: STATES[r.state] }; };
  const time = async () => Number((await arc.getBlock()).timestamp);
  const identity = (n) => ({ address: proof.identities[n], abi: built.identity.abi });

  // 1. Four invented parties, each with its own wallet and its own unmodified ONCHAINID identity.
  for (const n of names) {
    await once(`fund:${n}`, (note) => ctx.fund(who[n].account.address, parseEther("0.3"), note));
    if (!proof.identities[n]) {
      const made = await create(owner, built.identity, [who[n].account.address, false], noteOf(`identity:${n}`));
      proof.identities[n] = made.address;
      delete proof.sent[`identity:${n}`];
      proof.tx[`identity:${n}`] = { chain: "arc", hash: made.tx };
      save();
    }
  }
  // 2. Each publishes its address on its demo site.
  if (!proof.published) {
    await publish(proof.wallets, "Demo sites: publish the test addresses");
    proof.published = await time();
    save();
  }
  const shownSince = async (at) => {
    while ((await time()) < at + CACHE) {
      if (outOfTime()) return false;
      await sleep(60_000);
    }
    return true;
  };
  const later = "Not finished yet. Run 2 Prove again to continue.";
  if (!(await shownSince(proof.published))) return later;
  // 3. Each signs a request. The payer's wallet sends it, so the companies need no gas for this.
  for (const n of names) {
    if (proof.requests[n]) continue;
    const s = SCENARIOS[n];
    await once(`request:${n}`, async (note) => {
      const { message, signature } = await signedAsk(arc, who[n], c.issuer, { identity: proof.identities[n], lei: COMPANIES[s.company].lei, domain: s.domain, payPath: s.payPath, legalPath: s.legalPath });
      return send(owner, { ...c.issuer, functionName: "request", args: [message, signature] }, note);
    });
    proof.requests[n] = await read(c.issuer, "openRequest", [who[n].account.address]);
    save();
    log("request", n, proof.requests[n]);
  }

  const settle = async (ids) => {
    const keeper = makeKeeper(proof.keeper, { only: new Set(ids), maxDoubtful: 9, maxLooks: 9 });
    for (;;) {
      if ((await Promise.all(ids.map(requestOf))).every((r) => !r.open)) return true;
      if (outOfTime()) return false;
      const report = await keeper.tick();
      for (const r of report) {
        if (r.step === "look" || r.step === "resend") (proof.looks[r.id] ??= []).push({ step: r.step, tx: r.tx, at: await time() });
        if (r.step === "delivered") proof.messages[r.message] = { request: r.request, genTx: r.sentIn, arcTx: r.tx, by: r.by };
      }
      save();
      const busy = report.some((r) => ["look", "delivered", "resend"].includes(r.step));
      await sleep(busy ? 3_000 : 60_000);
    }
  };

  // 4. The court rules on all four. A match needs two looks, two hours apart.
  if (!(await settle(Object.values(proof.requests)))) return later;
  for (const n of names) {
    const r = await requestOf(proof.requests[n]);
    check(`${n}: ${WANT[n].state}`, r.stateName === WANT[n].state && r.reason === WANT[n].reason, `state ${r.stateName}, reason ${r.reason}`);
    const kase = await court.case(proof.requests[n]);
    proof.cases = { ...proof.cases, [n]: kase };
    if (WANT[n].state === "Confirmed") check(`${n}: confirmed only after the wait`, kase.found.time >= kase.first_at + 7200, `${kase.found.time - kase.first_at} s between the looks`);
  }
  save();
  const bad = Object.entries(proof.checks).filter(([, v]) => !v.ok);
  if (bad.length) return `Some checks failed: ${bad.map(([k]) => k).join("; ")}`;

  // 5. The claim enters the real identity, and the real ERC-3643 registry lets the company in.
  for (const n of ["match", "subsidiary"]) {
    const args = await read(c.issuer, "claimArguments", [proof.requests[n]]);
    await act(`addClaim:${n}`, who[n], identity(n), "addClaim", args);
    await act(`join:${n}`, owner, c.registrar, "join", [who[n].account.address]);
  }
  if (!proof.removal) {
    check("ERC-3643: both confirmed companies are verified and hold test tokens", (await read(c.registry, "isVerified", [proof.wallets.match])) && (await read(c.registry, "isVerified", [proof.wallets.subsidiary]))
      && (await read(c.token, "balanceOf", [proof.wallets.match])) > 0n);
    await refused("attack: the claim is copied to another identity", "invalid claim", who.subsidiary, identity("subsidiary"), "addClaim", await read(c.issuer, "claimArguments", [proof.requests.match]));
    await refused("attack: a look-alike joins the token", "NoLiveClaim", owner, c.registrar, "join", [proof.wallets.lookalike]);
  }

  // 6. USDC moves only to the confirmed company.
  const legal = COMPANIES.aldermoor;
  const pay = async (n, over = {}) => [{ payee: proof.wallets[n], amount: AMOUNT, name: legal.name, country: legal.country, claimId: proof.requests.match, invoice: invoiceOf(n, proof.requests.match), deadline: BigInt((await time()) + 1800), ...over }];
  await act("approve", owner, c.usdc, "approve", [c.pay.address, AMOUNT * 2n]);
  await act("paid", owner, c.pay, "pay", await pay("match"));
  if (!proof.checks["the confirmed company received 1 USDC"]?.ok) {
    // The balance just before and just after the block of the payment, so this also works in a later run.
    const { blockNumber } = await arc.getTransactionReceipt({ hash: proof.tx.paid.hash });
    const at = (block) => arc.readContract({ ...c.usdc, functionName: "balanceOf", args: [proof.wallets.match], blockNumber: block });
    check("the confirmed company received 1 USDC", (await at(blockNumber)) - (await at(blockNumber - 1n)) === AMOUNT);
  }
  if (!proof.removal) {
    await refused("the look-alike gets nothing", "NotConfirmed", owner, c.pay, "pay", await pay("lookalike"));
    await refused("the subsidiary cannot be paid as its parent", "NotConfirmed", owner, c.pay, "pay", await pay("subsidiary", { name: COMPANIES.norwickGroup.name, country: "GB" }));
    await refused("a Cyrillic letter in the name is another name", "NotConfirmed", owner, c.pay, "pay", await pay("match", { name: `\u0410${legal.name.slice(1)}`, invoice: pad("0x02") }));
    await refused("the same name in another country is another company", "NotConfirmed", owner, c.pay, "pay", await pay("match", { country: "IE", invoice: pad("0x02") }));
    await refused("one invoice is paid once", "AlreadyPaid", owner, c.pay, "pay", await pay("match"));
  }
  await refused("attack: a stranger rules", "OnlyMailbox", owner, c.issuer, "handle", [4221, pad("0x01"), encodeAbiParameters([{ type: "uint8" }], [1])]);
  await refused("attack: the deployer swaps the court", "CourtAlreadySet", owner, c.issuer, "setCourt", [owner.account.address]);

  // 7. The company takes the address off its page. Anyone may ask for a new look, and the claim ends.
  if (!proof.removal) {
    await publish({ ...proof.wallets, match: null }, "Demo sites: Aldermoor removes its address");
    proof.removal = { at: await time() };
    save();
  }
  if (!(await shownSince(proof.removal.at))) return later;
  // A validator may still have seen an old copy of the page. Then the honest answer is "still there", and we ask again.
  for (let i = 1; i <= 3; i++) {
    const name = i === 1 ? "recheck" : `recheck:${i}`;
    if (!proof.tx[name]) {
      while (i > 1 && !proof.sent[name] && (await time()) <= Number((await requestOf(proof.requests.removed)).settledAt) + CHECK_GAP) {
        if (outOfTime()) return later;
        await sleep(60_000);
      }
      await act(name, owner, c.issuer, "recheck", [proof.requests.match]);
      delete proof.requests.removed;
    }
    proof.requests.removed ??= (await read(c.issuer, "getClaim", [proof.requests.match]))[0].openCheck;
    save();
    if (!(await settle([proof.requests.removed]))) return later;
    if ((await requestOf(proof.requests.removed)).stateName !== "StillGood") break;
  }
  const [claim, live] = await read(c.issuer, "getClaim", [proof.requests.match]);
  check("removed address: the claim ended", !live && claim.endedAt > 0n && claim.endReason === REASON.ADDRESS_NOT_PUBLISHED, `reason ${claim.endReason}`);
  proof.cases.removed = await court.case(proof.requests.removed);
  proof.tx.removed ??= { chain: "arc", hash: Object.values(proof.messages).find((m) => m.request === proof.requests.removed)?.arcTx ?? null };
  await refused("removed address: the next payment reverts", "NotConfirmed", owner, c.pay, "pay", await pay("match", { invoice: pad("0x03") }));
  check("removed address: ERC-3643 no longer verifies the wallet", !(await read(c.registry, "isVerified", [proof.wallets.match])));
  check("the subsidiary keeps its own claim", await read(c.issuer, "isLive", [proof.requests.subsidiary]));

  const books = await read(c.issuer, "accounting");
  check("accounting: every request is in exactly one state", books[4], `${books[0]} requests, ${books[2]} claims`);
  check("RightPayee holds no USDC", (await arc.getBalance({ address: c.issuer.address })) === 0n && (await arc.getBalance({ address: c.pay.address })) === 0n);
  await act("approvalRemoved", owner, c.usdc, "approve", [c.pay.address, 0n]);

  const all = Object.values(proof.checks);
  proof.summary = `${all.filter((x) => x.ok).length}/${all.length}`;
  proof.finishedAt ??= new Date().toISOString();
  save();
  log("result", proof.summary);
  return all.every((x) => x.ok) ? "" : "Some checks failed.";
}
