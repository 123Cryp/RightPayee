import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Keeper } from "../../keeper/index.mjs";
import { create, send } from "../../scripts/net.mjs";
import { runProof } from "../../scripts/proof.mjs";
import { demoPages, fakeCourt } from "./fakes.mjs";
import { start } from "./world.mjs";

let w;
before(async () => { w = await start(8710); });
after(() => w?.stop());

test("the steps of the live proof, stopped and started again on the way", async () => {
  const court = fakeCourt(w);
  const proof = {};
  await w.fund(w.deployer.account.address, 10_000_000n);
  const companies = { match: w.alder, lookalike: w.stranger, posing: w.norwick, subsidiary: w.arc.wallet(7) };
  let patience = 3;
  const ctx = {
    arc: w.arc.pub, built: w.built, court, owner: w.deployer, company: (n) => companies[n], proof, save() {}, log() {},
    c: { ...w.c, registry: w.c.identityRegistry, usdc: w.usdc },
    send: (who, r) => send(w.arc.pub, who, r),
    create: (who, a, args) => create(w.arc.pub, who, a, args),
    fund: async (to, value) => { const hash = await w.deployer.sendTransaction({ to, value }); await w.arc.pub.waitForTransactionReceipt({ hash }); return { hash }; },
    publish: async (wallets) => { court.pages = demoPages(wallets); },
    makeKeeper: (state, extra) => new Keeper({ state, read: (f, a) => w.read(w.issuer, f, a), now: () => w.time(), court, messages: async () => court.outbox, relay: (m) => w.relay(m), glance: async () => "good", ...extra }),
    // Waiting is where time passes: messages become final, and the clock moves on.
    sleep: async () => { await court.finalize(); await w.pass(600); },
    outOfTime: () => patience-- < 0,
  };
  let runs = 0;
  for (let out = "first"; out; runs++) {
    patience = 6;
    out = await runProof(ctx);
    assert.ok(runs < 20 && !out.startsWith("Some"), `${out} ${JSON.stringify(proof.checks)}`);
  }
  assert.ok(runs > 1, "the proof was interrupted at least once");
  assert.deepEqual(Object.entries(proof.checks).filter(([, c]) => !c.ok), []);
  assert.ok(Object.keys(proof.checks).length >= 23, String(Object.keys(proof.checks).length));
  const [claim] = await w.read(w.issuer, "getClaim", [proof.requests.match]);
  assert.equal(claim.endReason, 15);
  assert.equal(await w.read(w.c.pay, "payments"), 1n);
});
