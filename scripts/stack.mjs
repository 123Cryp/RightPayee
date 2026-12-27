// Sets up the unmodified third-party contracts and RightPayee on Arc. Used by the deployment and by the tests, so the
// tests run the same steps. `step(name, run)` lets the deployment skip what an earlier run
// finished; it gives `run` a note that remembers a transaction that was sent but not confirmed yet.
import { keccak256, zeroAddress } from "viem";
import { blank } from "./compile.mjs";
import { create, same, send } from "./net.mjs";

export const now = async (_name, run) => run();
const at = (built, name, address, as) => ({ address, abi: built[as ?? name].abi });

/** An unmodified Mailbox and a message-ID multisig ISM that trusts the given GenLayer validator. Nobody owns them afterwards. */
export async function deployHyperlane(pub, wallet, built, { domain, validator, step = now }) {
  const me = wallet.account.address;
  const make = (name, args) => step(name, (note) => create(pub, wallet, built[name], args, note));
  const call = (name, contract, functionName, args = []) => step(name, async (note) => ({ tx: (await send(pub, wallet, { ...contract, functionName, args }, note)).hash }));
  const mailbox = await make("mailbox", [domain]);
  const hook = await make("merkleHook", [mailbox.address]);
  const factory = await make("ismFactory", []);
  const box = at(built, "mailbox", mailbox.address);
  const maker = at(built, "ismFactory", factory.address);
  await call("ismMade", maker, "deploy", [[validator], 1]);
  const ism = await pub.readContract({ ...maker, functionName: "getAddress", args: [[validator], 1] });
  await call("mailboxInit", box, "initialize", [me, ism, hook.address, hook.address]);
  const announce = await make("validatorAnnounce", [mailbox.address]);
  await call("mailboxOwnerless", box, "renounceOwnership");
  const out = { domain, validator, mailbox: mailbox.address, ism, merkleTreeHook: hook.address, ismFactory: factory.address, validatorAnnounce: announce.address };
  await checkHyperlane(pub, built, out);
  return out;
}

/** Code and settings of a Hyperlane deployment, whoever made it. */
export async function checkHyperlane(pub, built, h) {
  const box = at(built, "mailbox", h.mailbox);
  const read = (c, functionName, args = []) => pub.readContract({ ...c, functionName, args });
  const sameCode = async (name, address) => {
    const code = (await pub.getCode({ address })) ?? "0x";
    if (blank(code, built[name].holes) !== built[name].runtime) throw new Error(`${name} at ${address} is not the vendored code`);
  };
  await sameCode("mailbox", h.mailbox);
  if (Number(await read(box, "localDomain")) !== h.domain) throw new Error("The Mailbox has another domain");
  if ((await read(box, "owner")) !== zeroAddress) throw new Error("The Mailbox still has an owner");
  await sameCode("ismFactory", h.ismFactory);
  // The factory derives the address from the validator set, so this address can only hold this set.
  const ism = await read(at(built, "ismFactory", h.ismFactory), "getAddress", [[h.validator], 1]);
  if (!same(ism, h.ism) || !(await pub.getCode({ address: h.ism }))) throw new Error("The ISM is not the one of this factory and validator");
  const [validators, threshold] = await read(at(built, "ism", h.ism), "validatorsAndThreshold", ["0x"]);
  if (validators.length !== 1 || !same(validators[0], h.validator) || Number(threshold) !== 1) throw new Error("The ISM trusts other validators");
}

/** The seat, the payment contract, and an ERC-3643 token whose registry trusts only RightPayee. Nobody owns them afterwards. */
export async function deployArc(pub, wallet, built, { hyperlane, origin, outbox, demo, registry, usdc, maxPayment, step = now }) {
  const me = wallet.account.address;
  const make = (name, args = []) => step(name, (note) => create(pub, wallet, built[name], args, note));
  const c = {};
  const call = (key, name, functionName, args = []) => step(key, async (note) => ({ tx: (await send(pub, wallet, { ...c[name], functionName, args }, note)).hash }));
  for (const [name, args] of [
    ["issuer", [hyperlane.mailbox, hyperlane.ism, origin, outbox, demo, registry]],
    ["trustedIssuers", []], ["claimTopics", []], ["identityStorage", []], ["identityRegistry", []], ["compliance", []], ["token", []],
  ]) c[name] = at(built, name, (await make(name, args)).address);
  c.pay = at(built, "pay", (await make("pay", [usdc, c.issuer.address, maxPayment])).address);

  for (const name of ["trustedIssuers", "claimTopics", "identityStorage", "compliance"]) await call(`${name}Init`, name, "init");
  await call("identityRegistryInit", "identityRegistry", "init", [c.trustedIssuers.address, c.claimTopics.address, c.identityStorage.address]);
  await call("storageBound", "identityStorage", "bindIdentityRegistry", [c.identityRegistry.address]);
  await call("tokenInit", "token", "init", [c.identityRegistry.address, c.compliance.address, "RightPayee Demo Supplier Credit", "RPDEMO", 6, zeroAddress]);
  const topic = await pub.readContract({ ...c.issuer, functionName: "TOPIC" });
  await call("topicAdded", "claimTopics", "addClaimTopic", [topic]);
  await call("issuerTrusted", "trustedIssuers", "addTrustedIssuer", [c.issuer.address, [topic]]);
  c.registrar = at(built, "registrar", (await make("registrar", [c.issuer.address, c.identityRegistry.address, c.token.address, keccak256(built.identity.runtime)])).address);
  await call("registryAgent", "identityRegistry", "addAgent", [c.registrar.address]);
  await call("tokenAgentSelf", "token", "addAgent", [me]);
  await call("tokenUnpaused", "token", "unpause");
  await call("tokenAgent", "token", "addAgent", [c.registrar.address]);
  await call("tokenAgentGone", "token", "removeAgent", [me]);
  for (const name of ["trustedIssuers", "claimTopics", "identityStorage", "identityRegistry", "compliance", "token"]) await call(`${name}Ownerless`, name, "renounceOwnership");

  const read = (name, functionName, args = []) => pub.readContract({ ...c[name], functionName, args });
  for (const name of ["trustedIssuers", "claimTopics", "identityStorage", "identityRegistry", "compliance", "token"]) {
    if ((await read(name, "owner")) !== zeroAddress) throw new Error(`${name} still has an owner`);
  }
  const issuers = await read("trustedIssuers", "getTrustedIssuers");
  const topics = await read("claimTopics", "getClaimTopics");
  if (issuers.length !== 1 || !same(issuers[0], c.issuer.address) || topics.length !== 1 || topics[0] !== topic) throw new Error("The registry trusts something else");
  if ((await read("token", "isAgent", [me])) || (await read("identityRegistry", "isAgent", [me]))) throw new Error("The deployer is still an agent");
  return c;
}

export const ASK_TYPES = {
  Ask: [
    { name: "wallet", type: "address" }, { name: "identity", type: "address" }, { name: "lei", type: "string" },
    { name: "domain", type: "string" }, { name: "payPath", type: "string" }, { name: "legalPath", type: "string" },
    { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" },
  ],
};

export async function signedAsk(pub, wallet, issuer, ask) {
  const nonce = await pub.readContract({ ...issuer, functionName: "nonces", args: [wallet.account.address] });
  const { timestamp } = await pub.getBlock();
  const message = { wallet: wallet.account.address, nonce, deadline: timestamp + 3600n, payPath: "/.well-known/rightpayee.json", legalPath: "/legal/", ...ask };
  const domain = { name: "RightPayee", version: "1", chainId: await pub.getChainId(), verifyingContract: issuer.address };
  return { message, signature: await wallet.signTypedData({ account: wallet.account, domain, types: ASK_TYPES, primaryType: "Ask", message }) };
}
