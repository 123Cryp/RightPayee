import fs from "node:fs";
import path from "node:path";
import { formatEther, formatUnits, parseEther } from "viem";
import { ROOT, compile } from "./compile.mjs";
import { Court } from "./court.mjs";
import { ARC_DOMAIN, ARC_RPC, ARC_SCAN, GEN_DOMAIN, GEN_MAILBOX, MAX_PAYMENT, NETWORK, REGISTRY, SITES, USDC, VALIDATOR, arcClient, assertChains, create, genClient, loadDeployment, loadJson, log, mainKey, same, saveDeployment, send, walletOf } from "./net.mjs";
import { checkHyperlane, deployArc, deployHyperlane } from "./stack.mjs";
import { checkVendor } from "./vendor.mjs";

const gen = genClient();
const arc = arcClient();
await assertChains(gen, arc);
const { problems } = checkVendor();
if (problems.length) throw new Error(problems.join("\n"));
const genWallet = walletOf(mainKey(), "gen");
const arcWallet = walletOf(mainKey(), "arc");
const me = arcWallet.account.address;
const d = loadDeployment();
const [genBalance, arcBalance] = await Promise.all([gen.getBalance({ address: me }), arc.getBalance({ address: me })]);
log("deployer", me, formatEther(genBalance), "GEN,", formatUnits(arcBalance, 18), "USDC on Arc");
if (!d.complete) {
  if (genBalance < parseEther(process.env.MIN_GEN || "2")) throw new Error(`Send test GEN to ${me}: https://testnet-faucet.genlayer.foundation`);
  if (arcBalance < parseEther(process.env.MIN_USDC || "5")) throw new Error(`Send Arc Testnet USDC to ${me}: https://faucet.circle.com`);
}

const built = compile();
// Every finished step is saved, so running again continues where the last run stopped.
const noteOf = (key) => ({
  get hash() { return d.sent?.[key]; },
  save(hash) { (d.sent ??= {})[key] = hash; saveDeployment(d); },
});
const stepIn = (part) => async (name, run) => {
  d[part] ??= {};
  if (!d[part][name]) {
    d[part][name] = await run(noteOf(`${part}.${name}`));
    delete d.sent?.[`${part}.${name}`];
    saveDeployment(d);
    log(part, name, d[part][name].address ?? d[part][name].tx);
  }
  return d[part][name];
};
const pick = ({ address, tx, block }) => ({ address, tx, block });

if (!d.outbox) {
  d.outbox = pick(await create(gen, genWallet, built.outbox, [GEN_MAILBOX], noteOf("outbox")));
  saveDeployment(d);
}
log("outbox", d.outbox.address);

if (!d.hyperlane) {
  // Another project of the same owner may have put Hyperlane on Arc already. It is used only if its code and settings pass.
  const shared = loadJson(path.join(ROOT, "arc-hyperlane.json"), null);
  if (shared) await checkHyperlane(arc, built, shared);
  d.hyperlane = shared ?? (await deployHyperlane(arc, arcWallet, built, { domain: ARC_DOMAIN, validator: VALIDATOR, step: stepIn("hyperlaneSteps") }));
  saveDeployment(d);
}
if (d.hyperlane.domain !== ARC_DOMAIN || !same(d.hyperlane.validator, VALIDATOR)) throw new Error("This Hyperlane deployment trusts something else");
await checkHyperlane(arc, built, d.hyperlane);
fs.writeFileSync(path.join(ROOT, "deployments", "arc-hyperlane.json"), `${JSON.stringify(d.hyperlane, null, 2)}\n`);
log("hyperlane on Arc", d.hyperlane.mailbox);

const c = await deployArc(arc, arcWallet, built, {
  hyperlane: d.hyperlane, origin: GEN_DOMAIN, outbox: d.outbox.address, demo: true, registry: REGISTRY, usdc: USDC, maxPayment: MAX_PAYMENT, step: stepIn("arc"),
});

if (!d.court) {
  const court = new Court({ key: mainKey(), pub: gen });
  if (!d.courtTx) {
    const code = fs.readFileSync(path.join(ROOT, "contracts", "rightpayee_court.py"), "utf8");
    d.courtTx = await court.deploy(code, [d.outbox.address, c.issuer.address, ARC_RPC, REGISTRY, ".json", SITES]);
    saveDeployment(d);
  }
  // The issuer accepts a court only once, so its address is fixed only after finalization.
  try {
    d.court = { address: await court.addressFromDeploy(d.courtTx), tx: d.courtTx };
  } catch (e) {
    if (String(e.message).startsWith("Failed:")) {
      delete d.courtTx;
      saveDeployment(d);
    }
    throw e;
  }
  delete d.courtTx;
  saveDeployment(d);
}
log("court", d.court.address);
const config = await new Court({ address: d.court.address, pub: gen }).waitReadable();
if (!same(config.issuer, c.issuer.address) || !same(config.outbox, d.outbox.address) || config.registry !== REGISTRY) throw new Error("The court has other settings");
await stepIn("arc")("setCourt", async (note) => ({ tx: (await send(arc, arcWallet, { ...c.issuer, functionName: "setCourt", args: [d.court.address] }, note)).hash }));
if (!same(await arc.readContract({ ...c.issuer, functionName: "court" }), d.court.address)) throw new Error("The issuer has another court");
d.complete = true;
saveDeployment(d);

// The page reads its addresses and the creation code of the unmodified Identity from these files.
const page = {
  network: NETWORK, demo: true, registry: REGISTRY, sites: SITES, court: d.court.address, outbox: d.outbox.address, outboxBlock: d.outbox.block,
  mailbox: d.hyperlane.mailbox, issuer: c.issuer.address, pay: c.pay.address, registrar: c.registrar.address, token: c.token.address,
  identityRegistry: c.identityRegistry.address, fromBlock: d.arc.issuer.block,
};
fs.writeFileSync(path.join(ROOT, "deployment.json"), `${JSON.stringify(page, null, 2)}\n`);
log("done", `${ARC_SCAN}/address/${c.issuer.address}`);
