import { Keeper, glancer } from "../keeper/index.mjs";
import { compile } from "./compile.mjs";
import { Court } from "./court.mjs";
import { relay, relayWithCli, sentByCourt } from "./hyper.mjs";
import { REGISTRY, SITES, USDC, arcClient, assertChains, genClient, loadDeployment, log, mainKey, walletOf } from "./net.mjs";

/** The deployed contracts with their ABIs. */
export function contractsOf(d, built) {
  const at = (name, address = d.arc[name].address) => ({ address, abi: built[name].abi });
  return {
    issuer: at("issuer"), pay: at("pay"), registrar: at("registrar"), registry: at("identityRegistry"), token: at("token"),
    usdc: { address: USDC, abi: built.testUsdc.abi }, outbox: at("outbox", d.outbox.address),
  };
}

export async function connect({ readOnly = false } = {}) {
  const gen = genClient();
  const arc = arcClient();
  await assertChains(gen, arc);
  const d = loadDeployment();
  if (!d.complete) throw new Error("Run 1 Deploy first; the deployment file is not complete");
  const built = compile();
  const key = readOnly ? null : mainKey();
  return {
    gen, arc, d, built, c: contractsOf(d, built),
    owner: key && walletOf(key, "arc"),
    court: new Court({ key, address: d.court.address, pub: gen }),
  };
}

export function keeperFor({ gen, arc, d, built, c, court, owner }, state, extra = {}) {
  const cli = process.env.HYPERLANE_CLI === "off" ? null : relayWithCli(d.hyperlane, mainKey());
  return new Keeper({
    state, log,
    read: (functionName, args) => arc.readContract({ ...c.issuer, functionName, args }),
    now: async () => Number((await arc.getBlock()).timestamp),
    court: {
      case: (id) => court.case(id),
      look: (id) => court.write("look", id, c.outbox.address),
      resend: (id) => court.write("resend", id, c.outbox.address),
    },
    messages: () => sentByCourt({ gen, outbox: c.outbox, court: d.court.address, fromBlock: d.outbox.block, built, memory: (state.memory ??= {}) }),
    relay: (message) => relay({ gen, arc, wallet: owner, built, hyperlane: d.hyperlane, message, cli }),
    glance: glancer({ registry: REGISTRY, sites: SITES }),
    ...extra,
  });
}
