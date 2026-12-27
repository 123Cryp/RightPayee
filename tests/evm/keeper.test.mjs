import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { Keeper, glancer } from "../../keeper/index.mjs";
import { COMPANIES } from "../../scripts/companies.mjs";
import { REGISTRY, SITES } from "../../scripts/net.mjs";
import { demoPages, fakeCourt } from "./fakes.mjs";
import { HOME, HOUR, start } from "./world.mjs";

let w;
let snap;
let court;
before(async () => { w = await start(8720); snap = [await w.gen.test.snapshot(), await w.arc.test.snapshot()]; });
after(() => w?.stop());
beforeEach(async () => {
  await w.gen.test.revert({ id: snap[0] });
  await w.arc.test.revert({ id: snap[1] });
  snap = [await w.gen.test.snapshot(), await w.arc.test.snapshot()];
  court = fakeCourt(w);
  court.pages = demoPages({ match: w.alder.account.address });
});

const web = async (url) => (court.pages[url] === undefined ? { ok: false, status: 404 } : { ok: true, json: async () => JSON.parse(court.pages[url]) });
const keeper = (o = {}) => new Keeper({
  read: (f, a) => w.read(w.issuer, f, a), now: () => w.time(), court, messages: async () => court.outbox, relay: (m) => w.relay(m),
  glance: glancer({ registry: REGISTRY, sites: SITES, get: web }), ...o,
});
const ask = async (who, over = {}) => w.ask(who, { ...HOME, identity: (await w.identity(who)).address, ...over });
const steps = (r, id) => r.filter((x) => !id || x.id === id).map((x) => x.step);

test("from request to claim without being told anything", async () => {
  const id = await ask(w.alder);
  const k = keeper();
  assert.deepEqual(steps(await k.tick(), id), ["look"]);
  assert.deepEqual(steps(await k.tick(), id), ["waiting"]);
  await w.pass(2 * HOUR + 120);
  assert.deepEqual(steps(await k.tick(), id), ["look"]);
  assert.deepEqual(steps(await k.tick(), id), ["awaiting-finality"]);
  assert.equal(court.looks, 2);
  await court.finalize();
  assert.deepEqual(steps(await k.tick()), ["delivered"]);
  assert.equal((await w.claim(id)).live, true);
  assert.deepEqual(await k.tick(), []);
});

test("a ruling whose message never came is sent again", async () => {
  const id = await ask(w.alder);
  const k = keeper();
  await k.tick();
  await w.pass(2 * HOUR + 120);
  await k.tick();
  await k.tick();
  await w.pass(2 * HOUR);
  assert.deepEqual(steps(await k.tick(), id), ["resend"]);
  assert.deepEqual(steps(await k.tick(), id), ["awaiting-finality"]);
  assert.equal(court.resends, 1);
});

test("junk requests cannot use up the budget of real ones", async () => {
  for (const i of [5, 7, 8]) await ask(w.arc.wallet(i));
  const id = await ask(w.alder);
  const report = await keeper({ maxLooks: 2 }).tick();
  assert.deepEqual(steps(report, id), ["look"]);
  assert.equal(court.looks, 2);
  assert.equal(report.filter((r) => r.step === "left-alone").length, 2);
});

test("strangers cannot make the keeper pay for one healthy claim without end, but a removal is always urgent", async () => {
  const { id } = await w.confirm(w.alder);
  const k = keeper();
  const again = async () => { await w.act(w.stranger, w.issuer, "recheck", [id]); const r = await k.tick(); await court.finalize(); await k.tick(); await w.pass(HOUR + 60); return steps(r); };
  assert.deepEqual(await again(), ["look"]);
  assert.deepEqual(await again(), ["left-alone"]);
  court.pages = demoPages({});
  assert.ok(steps(await k.tick()).includes("look"));
  await court.finalize();
  await k.tick();
  assert.equal((await w.claim(id)).live, false);
});

test("a failing court or relay does not stop the other work", async () => {
  const id = await ask(w.alder);
  court.case = async (x) => { if (x === id) throw new Error("node is down"); return null; };
  const other = await ask(w.norwick, { lei: COMPANIES.norwickIreland.lei, domain: "norwick-harbour.example", payPath: "/ireland/payments.json", legalPath: "/ireland/legal/" });
  const report = await keeper({ messages: async () => [{ id: "0x1", tx: "0x2" }], relay: async () => { throw new Error("no gas"); } }).tick();
  assert.deepEqual(steps(report, id), ["error"]);
  assert.equal(report.filter((r) => r.id === other).length, 1);
  assert.equal(report.filter((r) => r.error === "no gas").length, 1);
});
