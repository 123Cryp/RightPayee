import path from "node:path";
import { ROOT } from "./compile.mjs";
import { NETWORK, loadJson, log, saveJson, sleep } from "./net.mjs";
import { connect, keeperFor } from "./setup.mjs";

const FILE = path.join(ROOT, "build", `keeper-${NETWORK}.json`);
const state = loadJson(FILE, {});
const keeper = keeperFor(await connect(), state, { maxLooks: Number(process.env.MAX_LOOKS || 6) });
const deadline = Date.now() + Number(process.env.KEEPER_MINUTES || 40) * 60_000;
// The budget is for the whole run, not for every round of it.
for (let left = keeper.maxLooks; ;) {
  keeper.maxLooks = left;
  const report = await keeper.tick();
  saveJson(FILE, state);
  left -= report.filter((r) => ["look", "resend"].includes(r.step)).length;
  keeper.maxDoubtful = 0;
  const waiting = report.some((r) => ["look", "awaiting-finality", "waiting-for-signature", "error"].includes(r.step) || (r.step === "queued" && left > 0));
  if (!waiting || Date.now() > deadline) break;
  await sleep(60_000);
}
log("keeper is done for this run");
