// Regression tests of docs/REVIEW.md. Each one failed on the code it was written against.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { Keeper, glancer } from "../../keeper/index.mjs";
import { COMPANIES } from "../../scripts/companies.mjs";
import { requestIdOf } from "../../scripts/hyper.mjs";
import { REGISTRY, SITES, create } from "../../scripts/net.mjs";
import { demoPages, fakeCourt } from "./fakes.mjs";
import { DAY, HOME, HOUR, S, refused, same, start } from "./world.mjs";

let w;
let snap;
before(async () => { w = await start(8760); snap = [await w.gen.test.snapshot(), await w.arc.test.snapshot()]; });
after(() => w?.stop());
beforeEach(async () => {
  await w.gen.test.revert({ id: snap[0] });
  await w.arc.test.revert({ id: snap[1] });
  snap = [await w.gen.test.snapshot(), await w.arc.test.snapshot()];
});

test("R1 an identity that burns all gas cannot make its ruling expensive or impossible to deliver", async () => {
  const fake = { ...(await create(w.arc.pub, w.stranger, w.built.hostileIdentity, [w.issuer.address])), abi: w.built.hostileIdentity.abi };
  const id = await w.ask(w.stranger, { ...HOME, identity: fake.address });
  await w.act(w.stranger, fake, "setHungry", [true]);
  await w.pass(2 * HOUR + 5);
  const { tx } = await w.rule(id);
  assert.equal((await w.request(id)).reason, 90);
  // Without the limit, a node with a high block limit still delivers it, but the relayer pays for a whole block.
  const { gasUsed } = await w.arc.pub.getTransactionReceipt({ hash: tx });
  assert.ok(gasUsed < 1_000_000n, `${gasUsed} gas`);
});

test("R2 a posing subsidiary does not block its parent on the same domain", async () => {
  const parent = { lei: COMPANIES.norwickGroup.lei, domain: "norwick-harbour.example" };
  const id = await w.ask(w.stranger, { ...parent, payPath: "/ireland/group-payments.json", legalPath: "/ireland/legal/", identity: (await w.identity(w.stranger)).address });
  await w.rule(id, { outcome: S.Refused, reason: 20 });
  await w.ask(w.norwick, { ...parent, identity: (await w.identity(w.norwick)).address });
  await refused("CoolingOff", async () => w.ask(w.alder, { ...parent, legalPath: "/ireland/legal/", identity: (await w.identity(w.alder)).address }));
});

const keeperOf = (court, o = {}) => new Keeper({
  read: (f, a) => w.read(w.issuer, f, a), now: () => w.time(), court, messages: async () => court.outbox, relay: (m) => w.relay(m),
  glance: glancer({ registry: REGISTRY, sites: SITES, get: async (u) => (court.pages[u] ? { ok: true, json: async () => JSON.parse(court.pages[u]) } : { ok: false, status: 404 }) }), ...o,
});

test("R3 copies of a ruling do not cost the keeper anything and do not hold up a real one", async () => {
  const court = fakeCourt(w);
  const a = await w.ask(w.alder, { ...HOME, identity: (await w.identity(w.alder)).address });
  const b = await w.ask(w.norwick, { ...HOME, identity: (await w.identity(w.norwick)).address });
  await w.pass(2 * HOUR + 5);
  const payload = await w.encode(a);
  for (let i = 0; i < 4; i++) court.outbox.push(await w.publish(payload));
  court.outbox.push(await w.publish(await w.encode(b)));
  for (const m of court.outbox) assert.ok(m.requestId, "every message says which request it answers");
  const sent = [];
  const k = keeperOf(court, { maxRelays: 2, relay: async (m) => { sent.push(m.requestId); return w.relay(m); } });
  await k.tick();
  assert.deepEqual(sent, [a, b]);
  assert.deepEqual([(await w.claim(a)).live, (await w.claim(b)).live], [true, true]);
  await k.tick();
  assert.equal(sent.length, 2);
});

test("R4 messages that cannot be delivered do not use up the budget of the others", async () => {
  const court = fakeCourt(w);
  const ids = [];
  for (const i of [5, 7, 8]) ids.push(await w.ask(w.arc.wallet(i), { ...HOME, identity: (await w.identity(w.arc.wallet(i))).address }));
  const good = await w.ask(w.alder, { ...HOME, identity: (await w.identity(w.alder)).address });
  await w.pass(2 * HOUR + 5);
  for (const id of [...ids, good]) court.outbox.push(await w.publish(await w.encode(id)));
  const k = keeperOf(court, { maxRelays: 2, relay: async (m) => { if (ids.includes(m.requestId)) throw new Error("reverts"); return w.relay(m); } });
  await k.tick();
  assert.equal((await w.claim(good)).live, true);
});

test("R5 the request id is read from the message itself", async () => {
  const id = await w.ask(w.alder, { ...HOME, identity: (await w.identity(w.alder)).address });
  const { dispatched } = await import("../../scripts/hyper.mjs");
  const m = await w.publish(await w.encode(id));
  const receipt = await w.gen.pub.getTransactionReceipt({ hash: m.tx });
  assert.equal(requestIdOf(dispatched(receipt, w.built, m.id, w.genHyperlane.merkleTreeHook).message), id);
  assert.equal(requestIdOf("0x1234"), null);
  const { sentByCourt } = await import("../../scripts/hyper.mjs");
  const memory = {};
  const list = () => sentByCourt({ gen: w.gen.pub, outbox: w.outbox, court: w.courtGen.account.address, fromBlock: 0, built: w.built, hook: w.genHyperlane.merkleTreeHook, memory });
  await w.publish("0x00", { from: w.gen.wallet(5) });
  assert.deepEqual((await list()).map((x) => [x.id, x.requestId]), [[m.id, id]], "messages of others are not on the list");
  await w.publish(await w.encode(id));
  assert.equal((await list()).length, 2);
  assert.equal((await list()).length, 2);
});

test("R6 payments can be listed from the contract, newest first, without reading logs", async () => {
  const { id } = await w.confirm(w.alder);
  await w.fund(w.payer.account.address, 100_000_000n);
  await w.act(w.payer, w.usdc, "approve", [w.c.pay.address, 100_000_000n]);
  await w.act(w.payer, w.c.pay, "pay", await w.pay({ amount: 10_000n }));
  await w.act(w.payer, w.c.pay, "pay", await w.pay({ amount: 20_000n, invoice: `0x${"07".repeat(32)}` }));
  const [total, list] = await w.read(w.c.pay, "listPayments", [0n, 10n]);
  assert.deepEqual([total, list.map((p) => p.amount), list[0].claimId], [2n, [20_000n, 10_000n], id]);
  assert.ok(same(list[0].payer, w.payer.account.address) && Number(list[0].paidAt) > 0);
  assert.equal((await w.read(w.c.pay, "listPayments", [1n, 1n]))[1].length, 1);
  assert.equal((await w.read(w.c.pay, "listPayments", [5n, 1n]))[1].length, 0);
});

test("R7 the keeper asks for a second copy of a ruling as often as needed", async () => {
  const court = fakeCourt(w);
  court.pages = demoPages({ match: w.alder.account.address });
  const id = await w.ask(w.alder, { ...HOME, identity: (await w.identity(w.alder)).address });
  court.cases[id] = { outcome: 2, first_at: 1 };
  const k = keeperOf(court);
  await k.tick();
  for (let i = 0; i < 7; i++) { await w.pass(2 * HOUR); await k.tick(); }
  assert.equal(court.resends, 7);
  assert.ok(DAY > 0);
});
