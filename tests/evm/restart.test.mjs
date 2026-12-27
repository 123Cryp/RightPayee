// "Deploy and Prove can be restarted after any failure." Here every transaction loses its answer once: it is sent, and
// then the run dies before the result is saved.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Keeper } from "../../keeper/index.mjs";
import { REGISTRY, USDC, create, send } from "../../scripts/net.mjs";
import { runProof } from "../../scripts/proof.mjs";
import { deployArc, deployHyperlane } from "../../scripts/stack.mjs";
import { demoPages, fakeCourt } from "./fakes.mjs";
import { S, start } from "./world.mjs";

let w;
before(async () => { w = await start(8780); });
after(() => w?.stop());

/** A note that saves the hash and then, the first time, ends the run. */
const crashing = (saved, key, died) => ({
  get hash() { return saved[key]; },
  save(hash) { saved[key] = hash; if (!died.has(key)) { died.add(key); throw new Error("the run died here"); } },
});
const untilDone = async (run) => {
  for (let i = 0; i < 120; i++) try { return [await run(), i]; } catch (e) { if (!e.message.includes("the run died here")) throw e; }
  throw new Error("never finished");
};

test("a deployment that dies after every transaction still ends well, and sends nothing twice", async () => {
  const saved = {};
  const done = {};
  const died = new Set();
  const step = (part) => async (name, run) => (done[part + name] ??= await run(crashing(saved, part + name, died)));
  const before = await w.arc.pub.getTransactionCount({ address: w.payer.account.address });
  const [hyperlane, a] = await untilDone(() => deployHyperlane(w.arc.pub, w.payer, w.built, { domain: 5042002, validator: w.validator.address, step: step("h:") }));
  const [c, b] = await untilDone(() => deployArc(w.arc.pub, w.payer, w.built, { hyperlane, origin: 4221, outbox: w.outbox.address, demo: true, registry: REGISTRY, usdc: USDC, maxPayment: 1_000_000_000n, step: step("a:") }));
  assert.ok(a > 5 && b > 20, `${a} and ${b} deaths`);
  assert.equal((await w.arc.pub.getTransactionCount({ address: w.payer.account.address })) - before, Object.keys(done).length);
  assert.ok(c.issuer.address);
});

test("the proof survives a death after every transaction and a page that is still cached", async () => {
  const court = fakeCourt(w);
  const proof = {};
  const died = new Set();
  await w.fund(w.deployer.account.address, 10_000_000n);
  const companies = { match: w.alder, lookalike: w.stranger, posing: w.norwick, subsidiary: w.arc.wallet(7) };
  const wrap = (note) => note && { get hash() { return note.hash; }, save(hash) { note.save(hash); if (!died.has(hash)) { died.add(hash); throw new Error("the run died here"); } } };
  let fresh = null;
  const ctx = {
    arc: w.arc.pub, built: w.built, court, owner: w.deployer, company: (n) => companies[n], proof, save() {}, log() {},
    c: { ...w.c, registry: w.c.identityRegistry, usdc: w.usdc },
    send: (who, r, note) => send(w.arc.pub, who, r, wrap(note)),
    create: (who, a, args, note) => create(w.arc.pub, who, a, args, wrap(note)),
    fund: async (to, value) => { const hash = await w.deployer.sendTransaction({ to, value }); await w.arc.pub.waitForTransactionReceipt({ hash }); return { hash }; },
    // GitHub Pages keeps the old file for up to ten minutes at some of its places.
    publish: async (wallets) => { fresh = { pages: demoPages(wallets), from: (await w.time()) + 600 }; },
    makeKeeper: (state, extra) => new Keeper({
      state, read: (f, a) => w.read(w.issuer, f, a), now: () => w.time(), messages: async () => court.outbox, relay: (m) => w.relay(m), glance: async () => "good",
      court: { case: court.case, resend: court.resend, look: async (id) => { if (fresh && (await w.time()) >= fresh.from) court.pages = fresh.pages; return court.look(id); } }, ...extra,
    }),
    sleep: async (ms) => { await court.finalize(); await w.pass(Math.max(60, Math.ceil(ms / 1000))); },
    outOfTime: () => false,
  };
  const [out, deaths] = await untilDone(() => runProof(ctx));
  assert.equal(out, "", JSON.stringify(proof.checks));
  assert.ok(deaths > 10, `${deaths} deaths`);
  assert.equal(await w.read(w.c.pay, "payments"), 1n);
  assert.equal(proof.checks["the confirmed company received 1 USDC"]?.ok, true);
  const removal = Object.values(proof.messages).find((m) => m.request === proof.requests.removed);
  assert.equal(proof.tx.removed.hash, removal.arcTx);
  assert.equal((await w.request(proof.requests.removed)).state, S.Ended);
});

test("a node that does not answer does not end the keeper's run", async () => {
  const k = new Keeper({ read: (f, a) => w.read(w.issuer, f, a), now: () => w.time(), court: fakeCourt(w), messages: async () => { throw new Error("no answer"); }, relay: async () => null });
  assert.deepEqual((await k.tick()).filter((r) => r.error === "no answer").length, 1);
});
