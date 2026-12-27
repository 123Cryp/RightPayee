// What a relayer controls: the gas and the value of the delivery. Neither may change a ruling.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { dispatched, metadataOf } from "../../scripts/hyper.mjs";
import { HOME, HOUR, S, refused, start } from "./world.mjs";

let w;
before(async () => { w = await start(8770); });
after(() => w?.stop());

async function parcel() {
  const id = await w.ask(w.alder, { ...HOME, identity: (await w.identity(w.alder)).address });
  await w.pass(2 * HOUR + 5);
  const m = await w.publish(await w.encode(id));
  const hook = w.genHyperlane.merkleTreeHook;
  const { message, index } = dispatched(await w.gen.pub.getTransactionReceipt({ hash: m.tx }), w.built, m.id, hook);
  const metadata = metadataOf({ hook, root: m.file.value.checkpoint.root, index, signature: m.file.serialized_signature });
  return { id, call: { address: w.hyperlane.mailbox, abi: w.built.mailbox.abi, functionName: "process", args: [metadata, message] } };
}

test("with any amount of gas a delivery either fails as a whole or confirms the claim", async () => {
  const { id, call } = await parcel();
  let failed = 0;
  for (let gas = 120_000n; ; gas += 15_000n) {
    assert.ok(gas < 1_500_000n, "never delivered");
    try {
      const hash = await w.stranger.writeContract({ ...call, gas });
      await w.arc.pub.waitForTransactionReceipt({ hash });
    } catch { /* refused before it was mined */ }
    const { state } = await w.request(id);
    if (state === S.Open) { failed++; continue; }
    assert.equal(state, S.Confirmed);
    break;
  }
  assert.ok(failed > 3, `${failed} deliveries failed first`);
});

test("a delivery that carries money is refused", async () => {
  await w.act(w.alder, w.issuer, "withdraw", [await w.read(w.issuer, "currentClaim", [w.alder.account.address])]);
  const { call } = await parcel();
  await refused("NoMoney", () => w.arc.pub.simulateContract({ ...call, value: 1n, account: w.stranger.account }));
  assert.equal(await w.arc.pub.getBalance({ address: w.issuer.address }), 0n);
});
