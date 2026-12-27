// Random steps by several people. After every step the books must balance, and a few things must always be true.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { pad, toHex, zeroHash } from "viem";
import { HOME, HOUR, DAY, NAME, S, same, start } from "./world.mjs";

let w;
before(async () => { w = await start(8730); });
after(() => w?.stop());

function random(seed) {
  let x = seed;
  return (n) => { x = (Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; return x % n; };
}

for (const seed of (process.env.SEEDS || "11,29,47").split(",").map(Number)) {
  test(`random sequence ${seed}`, async () => {
    const snap = [await w.gen.test.snapshot(), await w.arc.test.snapshot()];
    const pick = random(seed);
    const people = [w.alder, w.norwick, w.stranger];
    const identities = await Promise.all([0, 1, 2].map(() => null));
    for (const i of [0, 1, 2]) identities[i] = await w.identity(people[i]);
    await w.fund(w.payer.account.address, 1_000_000_000n);
    await w.act(w.payer, w.usdc, "approve", [w.c.pay.address, 1_000_000_000n]);
    const held = async () => { let sum = 0n; for (const p of people) sum += await w.read(w.usdc, "balanceOf", [p.account.address]); return sum; };
    const start0 = await held();
    const all = [];
    let paid = 0n;
    let done = 0;
    for (let i = 0; i < Number(process.env.STEPS || 90); i++) {
      const n = pick(3);
      const p = people[n];
      const id = all.length ? all[pick(all.length)] : zeroHash;
      const steps = [
        async () => { all.push(await w.ask(p, { ...HOME, identity: identities[n].address })); },
        async () => { await w.rule(id, { outcome: [S.Confirmed, S.Refused, S.Unclear, S.StillGood, S.Ended, 9][pick(6)], reason: 15 + pick(6) }); },
        async () => { await w.rule(id); },
        async () => { await w.act(p, w.issuer, "recheck", [id]); all.push((await w.claim(id)).openCheck); },
        async () => { await w.act(p, w.issuer, "withdraw", [id]); },
        async () => { await w.act(p, w.issuer, "close", [id]); },
        async () => { await w.pass([60, HOUR, 2 * HOUR, 3 * HOUR, DAY, 8 * DAY, 95 * DAY][pick(7)]); },
        async () => {
          const ok = (await w.check(p.account.address)).answer === 1;
          let went = true;
          try { await w.act(w.payer, w.c.pay, "pay", await w.pay({ payee: p.account.address, amount: 10_000n, invoice: pad(toHex(i + 1)) })); } catch { went = false; }
          assert.equal(went, ok, "a payment goes through exactly when the check says confirmed");
          if (went) paid += 10_000n;
        },
      ];
      try { await steps[pick(steps.length)](); done++; } catch (e) { if (e.code === "ERR_ASSERTION") throw e; }
      const books = await w.balanced();
      assert.ok(books.ok, `the books do not balance after step ${i}`);
      assert.equal((await held()) - start0, paid);
      let live = 0;
      for (const claimId of (await w.read(w.issuer, "listClaims", [0n, 50n]))[1]) {
        const c = await w.claim(claimId);
        if (!c.live) continue;
        live++;
        assert.equal(await w.read(w.issuer, "currentClaim", [c.wallet]), claimId, "a live claim is the current one of its wallet");
        assert.ok(same(await w.read(w.issuer, "walletOf", [c.identity]), c.wallet));
        assert.ok(c.expiresAt <= c.confirmedAt + BigInt(90 * DAY));
        assert.equal((await w.check(c.wallet, NAME)).answer, 1);
      }
      assert.ok(live <= 3);
    }
    assert.ok(done > 20, `only ${done} steps did something`);
    await w.gen.test.revert({ id: snap[0] });
    await w.arc.test.revert({ id: snap[1] });
  });
}
