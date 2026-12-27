import path from "node:path";
import { ROOT } from "./compile.mjs";
import { writeDemo } from "./companies.mjs";
import { NETWORK, companyKey, create, loadJson, log, saveJson, send, sleep, transfer, walletOf } from "./net.mjs";
import { runProof } from "./proof.mjs";
import { publishDemo } from "./publish.mjs";
import { connect, keeperFor } from "./setup.mjs";

export const FILE = path.join(ROOT, "results", "proof.json");
const ctx = await connect();
const { arc, owner, c, d } = ctx;
const proof = loadJson(FILE, { network: NETWORK, issuer: c.issuer.address, court: d.court.address, pay: c.pay.address });
if (proof.issuer !== c.issuer.address) throw new Error("results/proof.json belongs to another deployment. Delete it to start a new proof.");
const deadline = Date.now() + Number(process.env.PROVE_MINUTES || 290) * 60_000;

const open = await runProof({
  ...ctx, proof, log, sleep,
  company: (name) => walletOf(companyKey(name), "arc"),
  send: (who, request, note) => send(arc, who, request, note),
  create: (who, artifact, args, note) => create(arc, who, artifact, args, note),
  fund: (to, value, note) => transfer(arc, owner, { to, value }, note),
  publish: (wallets, message) => publishDemo(writeDemo(wallets), message),
  makeKeeper: (state, extra) => keeperFor(ctx, state, extra),
  save: () => saveJson(FILE, proof),
  outOfTime: () => Date.now() > deadline,
});
if (open) log(open);
if (open.startsWith("Some")) process.exit(1);
