import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { getAddress, pad, zeroAddress, zeroHash } from "viem";
import { REGISTRY, SITES, USDC, create } from "../../scripts/net.mjs";
import { signedAsk } from "../../scripts/stack.mjs";
import { ALDER, DAY, HOME, HOUR, NAME, S, leiOf, refused, same, start } from "./world.mjs";

let w;
let snap;
let me;
before(async () => { w = await start(8700); me = w.alder.account.address; snap = [await w.gen.test.snapshot(), await w.arc.test.snapshot()]; });
after(() => w?.stop());
beforeEach(async () => {
  await w.gen.test.revert({ id: snap[0] });
  await w.arc.test.revert({ id: snap[1] });
  snap = [await w.gen.test.snapshot(), await w.arc.test.snapshot()];
});

describe("the seat in ONCHAINID and ERC-3643", () => {
  test("a confirmed company adds the claim, joins the registry and gets test tokens", async () => {
    const { id, identity } = await w.confirm(w.alder);
    assert.equal(await w.read(w.c.identityRegistry, "isVerified", [me]), false);
    await refused("ClaimNotAdded", () => w.act(w.stranger, w.c.registrar, "join", [me]));
    await w.addClaim(w.alder, identity, id);
    await w.act(w.stranger, w.c.registrar, "join", [me]);
    assert.equal(await w.read(w.c.identityRegistry, "isVerified", [me]), true);
    assert.equal(await w.read(w.c.token, "balanceOf", [me]), 100_000_000n);
    await w.act(w.stranger, w.c.registrar, "join", [me]);
    assert.equal(await w.read(w.c.token, "balanceOf", [me]), 100_000_000n, "test tokens come once per entity");
    await refused("Transfer not possible", () => w.act(w.alder, w.c.token, "transfer", [w.payer.account.address, 1n]));
  });

  test("the real Identity refuses a claim that was not confirmed", async () => {
    const identity = await w.identity(w.alder);
    const topic = await w.read(w.issuer, "TOPIC");
    for (const sig of ["0x", pad("0x01"), zeroHash, `0x${"11".repeat(65)}`]) {
      await refused("invalid claim", () => w.act(w.alder, identity, "addClaim", [topic, 3n, w.issuer.address, sig, "0x", ""]));
    }
  });

  test("a claim cannot be copied to another identity, changed, or used for another topic", async () => {
    const { id, identity } = await w.confirm(w.alder);
    const thief = await w.identity(w.stranger);
    await refused("invalid claim", () => w.addClaim(w.stranger, thief, id));
    const [topic, scheme, issuer, sig, data, uri] = await w.read(w.issuer, "claimArguments", [id]);
    const changed = data.replace(me.slice(2).toLowerCase(), w.stranger.account.address.slice(2).toLowerCase());
    assert.notEqual(changed, data);
    await refused("invalid claim", () => w.act(w.alder, identity, "addClaim", [topic, scheme, issuer, sig, changed, uri]));
    await refused("invalid claim", () => w.act(w.alder, identity, "addClaim", [topic + 1n, scheme, issuer, sig, data, uri]));
  });

  test("when the claim ends, the registry stops at once and nobody has to touch the identity", async () => {
    const { id, identity } = await w.confirm(w.alder);
    await w.addClaim(w.alder, identity, id);
    await w.act(w.stranger, w.c.registrar, "join", [me]);
    const check = await recheck(id);
    await w.rule(check, { outcome: S.Ended, reason: 15, name: "", country: "", renewBy: 0n });
    assert.equal(await w.read(w.c.identityRegistry, "isVerified", [me]), false);
    assert.equal(await w.read(w.issuer, "isClaimRevoked", [id]), true);
    await refused("NoLiveClaim", () => w.act(w.stranger, w.c.registrar, "join", [me]));
  });

  test("the claim expires in the registry too", async () => {
    const { id, identity } = await w.confirm(w.alder);
    await w.addClaim(w.alder, identity, id);
    await w.act(w.stranger, w.c.registrar, "join", [me]);
    await w.pass(90 * DAY);
    assert.equal(await w.read(w.c.identityRegistry, "isVerified", [me]), false);
    const got = await w.check(me);
    assert.deepEqual([got.answer, got.why], [3, 5]);
  });

  test("a home-made identity that names a friendly issuer is not let into the registry", async () => {
    const fake = await create(w.arc.pub, w.stranger, w.built.hostileIdentity, [w.issuer.address]);
    const id = await w.ask(w.stranger, { ...HOME, identity: fake.address });
    await w.pass(2 * HOUR + 5);
    await w.rule(id);
    assert.equal((await w.claim(id)).live, true);
    await refused("NotOnchainId", () => w.act(w.stranger, w.c.registrar, "join", [w.stranger.account.address]));
  });

  test("one identity speaks for one wallet, for good", async () => {
    const { identity } = await w.confirm(w.alder);
    const other = w.norwick.account.address;
    await w.act(w.alder, identity, "addKey", [await key(other), 1n, 1n]);
    await refused("IdentityBound", () => w.ask(w.norwick, { ...HOME, identity: identity.address }));
  });

  test("two wallets asked for one identity at the same time: only the first is bound", async () => {
    const identity = await w.identity(w.alder);
    await w.act(w.alder, identity, "addKey", [await key(w.norwick.account.address), 1n, 1n]);
    const a = await w.ask(w.alder, { ...HOME, identity: identity.address });
    const b = await w.ask(w.norwick, { ...HOME, identity: identity.address });
    await w.pass(2 * HOUR + 5);
    await w.rule(a);
    await w.rule(b);
    assert.equal((await w.request(b)).reason, 90);
    assert.equal((await w.claim(b)).live, false);
    assert.equal((await w.claim(a)).live, true);
  });

  test("nobody owns the registries, the token, the compliance or the mailbox", async () => {
    for (const name of ["trustedIssuers", "claimTopics", "identityStorage", "identityRegistry", "compliance", "token"]) assert.equal(await w.read(w.c[name], "owner"), zeroAddress);
    assert.equal(await w.read({ address: w.hyperlane.mailbox, abi: w.built.mailbox.abi }, "owner"), zeroAddress);
  });
});

const key = async (address) => { const { encodeAbiParameters, keccak256 } = await import("viem"); return keccak256(encodeAbiParameters([{ type: "address" }], [address])); };
async function recheck(id, who = w.stranger) {
  await w.act(who, w.issuer, "recheck", [id]);
  return (await w.claim(id)).openCheck;
}
const gone = { outcome: S.Ended, reason: 15, name: "", country: "", renewBy: 0n };
const good = { outcome: S.StillGood, reason: 1, name: "", country: "", renewBy: 0n };

describe("requests", () => {
  const ask = async (over, who = w.alder) => w.ask(who, { ...HOME, identity: (await w.identity(who)).address, ...over });

  test("bad links, domains and codes are refused", async () => {
    for (const lei of ["", ALDER.toLowerCase(), `${ALDER.slice(0, 18)}00`, `${ALDER}0`, "5493001KJTIIGC8Y1R13"]) await refused("BadLei", () => ask({ lei }));
    for (const domain of ["aldermoor.com", "example", "aldermoor.example.", "Aldermoor.example", "\u017faldermoor.example", "\u212aaldermoor.example", "a..example", "-a.example",
      "user@a.example", "a.example:443", "a.example/x", "127.0.0.1", "127.0.0.0x1", "a_b.example", ""]) await refused("BadDomain", () => ask({ domain }));
    for (const payPath of ["", "legal", "//legal", "/a//b", "/a/./b", "/a/../b", "/a..b", "/A", "/a?b=1", "/a#b", "/a%2e", "/.hidden/x", "/a b", `/${"a".repeat(120)}`, "/.well-known", "/a\\b"]) await refused("BadPath", () => ask({ payPath }));
    await refused("BadPath", () => ask({ legalPath: "/Legal" }));
  });

  test("a real deployment never takes demo names, and the other way round", async () => {
    const valid = (d, demo) => w.read(w.issuer, "validDomain", [d, demo]);
    assert.deepEqual(await Promise.all([valid("bloomberg.com", false), valid("bloomberg.com", true), valid("a.example", true), valid("a.example", false), valid("example.com", false), valid("127.0.0.0x1", false), valid("a.xexample", false)]),
      [true, false, true, false, true, false, true]);
  });

  test("the LEI check follows ISO 17442", async () => {
    assert.equal(await w.read(w.issuer, "validLei", ["5493001KJTIIGC8Y1R12"]), true);
    assert.equal(await w.read(w.issuer, "validLei", ["5493001KJTIIGC8Y1R21"]), false);
  });

  test("only the wallet can ask for itself, once per signature", async () => {
    const identity = await w.identity(w.alder);
    const { message, signature } = await signedAsk(w.arc.pub, w.alder, w.issuer, { ...HOME, identity: identity.address });
    const say = (m, s) => w.act(w.stranger, w.issuer, "request", [m, s]);
    await refused("BadSignature", () => say({ ...message, domain: "other.example" }, signature));
    await refused("BadSignature", () => say({ ...message, wallet: w.norwick.account.address }, signature));
    const { signature: forged } = await signedAsk(w.arc.pub, w.stranger, w.issuer, { ...HOME, identity: identity.address });
    await refused("BadSignature", () => say(message, forged));
    await refused("BadSignature", () => say(message, "0x"));
    const v = signature.endsWith("1b") ? "1c" : "1b";
    const high = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n - BigInt(`0x${signature.slice(66, 130)}`);
    await refused("BadSignature", () => say(message, `${signature.slice(0, 66)}${high.toString(16).padStart(64, "0")}${v}`));
    await say(message, signature);
    await refused("BadNonce", () => say(message, signature));
  });

  test("a signature does not live long and works on one chain and one contract", async () => {
    const identity = (await w.identity(w.alder)).address;
    const now = await w.time();
    await refused("BadDeadline", () => ask({ identity, deadline: BigInt(now + 2 * DAY) }));
    await refused("BadDeadline", () => ask({ identity, deadline: BigInt(now - 10) }));
    const { message } = await signedAsk(w.arc.pub, w.alder, w.issuer, { ...HOME, identity });
    const { ASK_TYPES } = await import("../../scripts/stack.mjs");
    for (const domain of [{ chainId: 1, verifyingContract: w.issuer.address }, { chainId: 5042002, verifyingContract: me }]) {
      const signature = await w.alder.signTypedData({ domain: { name: "RightPayee", version: "1", ...domain }, types: ASK_TYPES, primaryType: "Ask", message });
      await refused("BadSignature", () => w.act(w.stranger, w.issuer, "request", [message, signature]));
    }
  });

  test("the identity must be managed by the wallet", async () => {
    const other = await w.identity(w.norwick);
    await refused("NotIdentityManager", () => ask({ identity: other.address }));
    await refused("NotIdentityManager", () => ask({ identity: w.stranger.account.address }));
    await refused("NotIdentityManager", () => ask({ identity: USDC }));
  });

  test("one open request per wallet; after its window another one is possible", async () => {
    const first = await ask({});
    await refused("StillOpen", () => ask({}));
    await refused("StillOpen", () => w.act(w.stranger, w.issuer, "close", [first]));
    await w.pass(7 * DAY);
    assert.equal((await w.request(first)).open, false);
    const second = await ask({});
    assert.notEqual(first, second);
    assert.equal((await w.request(first)).state, S.Closed);
    await refused("NotOpen", () => w.act(w.stranger, w.issuer, "close", [first]));
    assert.equal((await w.balanced()).ok, true);
  });

  test("after a verdict of the model the same company and legal notice must wait a day", async () => {
    const id = await ask({});
    await w.rule(id, { outcome: S.Refused, reason: 20 });
    await refused("CoolingOff", () => ask({}, w.norwick));
    await w.pass(DAY + 1);
    await ask({}, w.norwick);
  });

  test("a stranger with a foreign address cannot freeze the company", async () => {
    const id = await ask({}, w.stranger);
    await w.rule(id, { outcome: S.Refused, reason: 15 });
    await ask({});
  });
});

describe("rulings", () => {
  const open = async (who = w.alder) => { const identity = await w.identity(who); return { identity, id: await w.ask(who, { ...HOME, identity: identity.address }) }; };

  test("the claim names the entity, address, chain, topic and expiry", async () => {
    const { id, identity } = await w.confirm(w.alder);
    const c = await w.claim(id);
    assert.deepEqual([c.name, c.country, c.live, same(c.wallet, me), same(c.identity, identity.address)], [NAME, "GB", true, true, true]);
    assert.equal(c.expiresAt, c.checkedAt + BigInt(90 * DAY));
    const data = await w.read(w.issuer, "claimData", [id]);
    for (const part of [id.slice(2), (5042002).toString(16).padStart(64, "0"), (await w.read(w.issuer, "TOPIC")).toString(16), Buffer.from(ALDER).toString("hex")]) assert.ok(data.includes(part));
  });

  test("the claim never outlives the LEI", async () => {
    const until = BigInt((await w.time()) + 10 * DAY);
    const { id } = await w.confirm(w.alder, {}, { renewBy: until });
    assert.equal((await w.claim(id)).expiresAt, until);
  });

  test("a forged ruling cannot skip the wait", async () => {
    const { id } = await open();
    await w.pass(2 * HOUR - 60);
    await w.rule(id);
    assert.equal(await w.why(), "TOO_EARLY");
    assert.equal((await w.request(id)).state, S.Open);
    await w.pass(120);
    await w.rule(id);
    assert.equal((await w.claim(id)).live, true);
  });

  test("a ruling about other facts, another time or another request is ignored", async () => {
    const { id } = await open();
    await w.pass(2 * HOUR + 5);
    for (const [over, why] of [
      [{ factsHash: pad("0x01") }, "OTHER_FACTS"], [{ readAt: BigInt((await w.time()) + 500) }, "BAD_TIME"], [{ readAt: 5n }, "BAD_TIME"], [{ version: 2 }, "UNKNOWN_REQUEST"],
      [{ outcome: 9 }, "BAD_OUTCOME"], [{ outcome: S.Ended }, "BAD_OUTCOME"], [{ name: "" }, "BAD_NAME"], [{ name: "x".repeat(201) }, "BAD_NAME"], [{ name: "a\nb" }, "BAD_NAME"],
      [{ country: "gb" }, "BAD_NAME"], [{ country: "GBR" }, "BAD_NAME"], [{ renewBy: 5n }, "LEI_LAPSED"],
    ]) {
      await w.rule(id, over);
      assert.equal(await w.why(), why, JSON.stringify(over, (_, x) => (typeof x === "bigint" ? `${x}` : x)));
      assert.equal((await w.request(id)).state, S.Open);
    }
    const payload = (await w.encode(id)).replace(id.slice(2), "77".repeat(32));
    await w.relay(await w.publish(payload));
    assert.equal(await w.why(), "UNKNOWN_REQUEST");
  });

  test("a second ruling and a late ruling change nothing", async () => {
    const { id } = await w.confirm(w.alder);
    await w.rule(id, { outcome: S.Refused, reason: 20 });
    assert.equal(await w.why(), "NOT_OPEN");
    assert.equal((await w.claim(id)).live, true);
    const other = await open(w.norwick);
    await w.pass(3 * HOUR);
    const early = await w.publish(await w.encode(other.id));
    await w.pass(3 * DAY + 60);
    await w.relay(early);
    assert.equal(await w.why(), "TOO_OLD");
    await w.pass(4 * DAY);
    await w.rule(other.id);
    assert.equal(await w.why(), "NOT_OPEN");
  });

  test("facts are read again on arrival: the wallet must still manage the identity", async () => {
    const { id, identity } = await open();
    await w.act(w.alder, identity, "addKey", [await key(w.norwick.account.address), 1n, 1n]);
    await w.act(w.norwick, identity, "removeKey", [await key(me), 1n]);
    await w.pass(2 * HOUR + 5);
    await w.rule(id);
    assert.equal((await w.request(id)).reason, 90);
    assert.equal(await w.read(w.issuer, "currentClaim", [me]), zeroHash);
  });

  test("a new claim replaces the old one", async () => {
    const a = await w.confirm(w.alder);
    const b = await w.confirm(w.alder, { identity: a.identity.address });
    assert.deepEqual([(await w.claim(a.id)).live, (await w.claim(a.id)).endReason, (await w.claim(b.id)).live], [false, 92, true]);
    assert.equal((await w.balanced()).ok, true);
  });

  test("the wallet can end its own claim, and nobody else can", async () => {
    const { id } = await w.confirm(w.alder);
    await refused("NotWallet", () => w.act(w.stranger, w.issuer, "withdraw", [id]));
    await w.act(w.alder, w.issuer, "withdraw", [id]);
    assert.equal((await w.check(me)).why, 4);
    await refused("ClaimNotLive", () => w.act(w.alder, w.issuer, "withdraw", [id]));
  });
});

describe("the road from GenLayer", () => {
  test("only the mailbox, the pinned outbox and the pinned court are heard", async () => {
    const { id } = await w.confirm(w.alder);
    const payload = await w.encode(id);
    await refused("OnlyMailbox", () => w.act(w.deployer, w.issuer, "handle", [4221, pad(w.outbox.address), payload]));
    const forged = await w.publish(payload, { from: w.gen.wallet(5) });
    await refused("WrongCourt", () => w.relay(forged));
    const other = { ...(await create(w.gen.pub, w.courtGen, w.built.outbox, [w.genHyperlane.mailbox])), abi: w.built.outbox.abi };
    const keep = w.outbox;
    w.outbox = other;
    try { const m = await w.publish(payload); await refused("WrongOutbox", () => w.relay(m)); } finally { w.outbox = keep; }
  });

  test("a message needs the signature of the pinned validator", async () => {
    const { id } = await w.confirm(w.alder);
    const check = await recheck(id);
    const wrong = await w.publish(await w.encode(check, gone), { signer: w.stranger.account });
    await refused("not signed by the pinned validator", () => w.relay(wrong));
    const { metadataOf, dispatched } = await import("../../scripts/hyper.mjs");
    const receipt = await w.gen.pub.getTransactionReceipt({ hash: wrong.tx });
    const hook = w.genHyperlane.merkleTreeHook;
    const { message, index } = dispatched(receipt, w.built, wrong.id, hook);
    const metadata = metadataOf({ hook, root: wrong.file.value.checkpoint.root, index, signature: wrong.file.serialized_signature });
    await refused("!threshold", () => w.act(w.stranger, { address: w.hyperlane.mailbox, abi: w.built.mailbox.abi }, "process", [metadata, message]));
    assert.equal((await w.claim(id)).live, true);
  });

  test("the seat names its own security module, not the default of the mailbox", async () => {
    const mailbox = { address: w.hyperlane.mailbox, abi: w.built.mailbox.abi };
    assert.ok(same(await w.read(mailbox, "recipientIsm", [w.issuer.address]), w.hyperlane.ism));
    assert.ok(same(await w.read(w.issuer, "interchainSecurityModule"), w.hyperlane.ism));
  });

  test("a message is delivered once, by anyone, and a missing signature only delays it", async () => {
    const { id } = await w.confirm(w.alder);
    const check = await recheck(id);
    const m = await w.publish(await w.encode(check, gone));
    const file = m.file;
    m.file = null;
    assert.equal(await w.relay(m), null);
    m.file = file;
    assert.equal((await w.relay(m, w.payer)).by, "direct");
    assert.equal((await w.relay(m)).by, "someone else");
    assert.equal((await w.claim(id)).live, false);
  });

  test("the court is set once, by the deployer", async () => {
    await refused("CourtAlreadySet", () => w.act(w.deployer, w.issuer, "setCourt", [me]));
    await refused("NotDeployer", () => w.act(w.stranger, w.issuer, "setCourt", [me]));
  });
});

describe("looking again", () => {
  test("anyone can ask; a good answer changes nothing but the date", async () => {
    const { id } = await w.confirm(w.alder);
    const before = await w.claim(id);
    await w.pass(HOUR);
    const check = await recheck(id);
    await refused("StillOpen", () => recheck(id));
    await w.rule(check, good);
    const c = await w.claim(id);
    assert.deepEqual([c.live, c.expiresAt], [true, before.expiresAt]);
    assert.ok(c.checkedAt > before.checkedAt);
    await refused("TooSoon", () => recheck(id));
    await w.pass(HOUR + 1);
    await recheck(id);
  });

  test("a second look cannot be used to confirm or to refuse", async () => {
    const { id } = await w.confirm(w.alder);
    const check = await recheck(id);
    for (const outcome of [S.Confirmed, S.Refused, S.Unclear]) {
      await w.rule(check, { ...gone, outcome });
      assert.equal(await w.why(), "BAD_OUTCOME");
    }
  });

  test("a late 'gone' still ends the claim, a late 'good' does nothing", async () => {
    const { id } = await w.confirm(w.alder);
    const first = await recheck(id);
    await w.pass(2 * DAY + 60);
    await w.rule(first, good);
    assert.equal(await w.why(), "NOT_OPEN");
    await w.rule(first, gone);
    assert.equal((await w.claim(id)).live, false);
    assert.equal((await w.balanced()).ok, true);
  });

  test("the newest reading wins when messages arrive in the wrong order", async () => {
    const { id } = await w.confirm(w.alder);
    const first = await recheck(id);
    const old = await w.publish(await w.encode(first, gone));
    await w.pass(2 * DAY + 60);
    const second = await recheck(id);
    await w.rule(second, good);
    await w.relay(old);
    assert.equal((await w.claim(id)).live, true, "the page showed the address again after the older reading");
    assert.equal((await w.balanced()).ok, true);
  });

  test("a check for an old claim cannot end the newer one", async () => {
    const a = await w.confirm(w.alder);
    const check = await recheck(a.id);
    const b = await w.confirm(w.alder, { identity: a.identity.address });
    await w.rule(check, gone);
    assert.equal((await w.claim(b.id)).live, true);
    assert.deepEqual((await w.check(me)).answer, 1);
  });

  test("ended, expired and unknown claims cannot be checked again", async () => {
    await refused("UnknownClaim", () => w.act(w.stranger, w.issuer, "recheck", [zeroHash]));
    const { id } = await w.confirm(w.alder);
    await w.pass(90 * DAY);
    await refused("ClaimNotLive", () => w.act(w.stranger, w.issuer, "recheck", [id]));
  });
});

describe("checking an address", () => {
  test("names: case and spaces do not matter, everything else does", async () => {
    await w.confirm(w.alder);
    for (const same of [NAME, "aldermoor demo trading ltd", "  ALDERMOOR   Demo Trading LTD "]) assert.equal((await w.check(me, same)).answer, 1, same);
    for (const other of ["Aldermoor Demo Trading Limited", "Aldermoor Demo Trading", "\u0410ldermoor Demo Trading Ltd", "Aldermoor Demo Tradlng Ltd", "", "Aldermoor\u00a0Demo Trading Ltd", "Aldermoor Demo Trading Ltd."]) {
      const got = await w.check(me, other);
      assert.deepEqual([got.answer, got.why], [2, 2], other);
    }
  });

  test("the same name in another country, and an address nobody asked about", async () => {
    await w.confirm(w.alder);
    assert.deepEqual([(await w.check(me, NAME, "IE")).why, (await w.check(me, NAME, "")).answer], [3, 1]);
    const got = await w.check(w.stranger.account.address);
    assert.deepEqual([got.answer, got.why, got.claimId], [2, 1, zeroHash]);
  });
});

describe("PayConfirmed", () => {
  const ready = async () => {
    await w.fund(w.payer.account.address, 5_000_000_000n);
    await w.act(w.payer, w.usdc, "approve", [w.c.pay.address, 2_000_000_000n]);
  };
  const balance = (a) => w.read(w.usdc, "balanceOf", [a]);

  test("USDC goes straight to a confirmed company, once per invoice", async () => {
    await w.confirm(w.alder);
    await ready();
    const before = await balance(me);
    await w.act(w.payer, w.c.pay, "pay", await w.pay());
    assert.equal((await balance(me)) - before, 25_000_000n);
    assert.equal(await balance(w.c.pay.address), 0n);
    await refused("AlreadyPaid", async () => w.act(w.payer, w.c.pay, "pay", await w.pay()));
    await w.act(w.payer, w.c.pay, "pay", await w.pay({ invoice: pad("0x02") }));
    assert.deepEqual([await w.read(w.c.pay, "payments"), await w.read(w.c.pay, "volume")], [2n, 50_000_000n]);
  });

  test("wrong name, country, claim, amount, time and payee", async () => {
    const { id } = await w.confirm(w.alder);
    await ready();
    const go = async (over) => w.act(w.payer, w.c.pay, "pay", await w.pay(over));
    assert.deepEqual(await refused("NotConfirmed", () => go({ name: "\u0410ldermoor Demo Trading Ltd" })), [2, 2]);
    assert.deepEqual(await refused("NotConfirmed", () => go({ country: "IE" })), [2, 3]);
    assert.deepEqual(await refused("NotConfirmed", () => go({ payee: w.stranger.account.address })), [2, 1]);
    await refused("CountryNeeded", () => go({ country: "" }));
    await refused("OtherClaim", () => go({ claimId: pad("0x05") }));
    await refused("InvoiceNeeded", () => go({ invoice: zeroHash }));
    await refused("BadAmount", () => go({ amount: 9_999n }));
    await refused("BadAmount", () => go({ amount: 1_000_000_001n }));
    await refused("TooLate", () => go({ deadline: 5n }));
    await refused("SelfPayment", async () => w.act(w.alder, w.c.pay, "pay", await w.pay()));
    assert.equal(await w.read(w.c.pay, "payments"), 0n);
    assert.ok(id);
  });

  test("after the claim ends or expires the next payment reverts", async () => {
    const { id } = await w.confirm(w.alder);
    await ready();
    const args = await w.pay();
    await w.rule(await recheck(id), gone);
    assert.deepEqual(await refused("NotConfirmed", () => w.act(w.payer, w.c.pay, "pay", args)), [2, 4]);
    const n = await w.confirm(w.norwick);
    await w.pass(90 * DAY);
    assert.deepEqual(await refused("NotConfirmed", async () => w.act(w.payer, w.c.pay, "pay", await w.pay({ payee: w.norwick.account.address, claimId: n.id }))), [3, 5]);
  });

  test("a blocked payee stops only its own payment", async (t) => {
    if (w.realUsdc) return t.skip("the real USDC has its own blocklist");
    await w.confirm(w.alder);
    await w.confirm(w.norwick);
    await ready();
    await w.act(w.deployer, w.usdc, "setBlocked", [me, true]);
    await refused("Blocked address", async () => w.act(w.payer, w.c.pay, "pay", await w.pay()));
    await w.act(w.payer, w.c.pay, "pay", await w.pay({ payee: w.norwick.account.address }));
    assert.equal(await w.read(w.c.pay, "payments"), 1n);
  });
});

describe("the court's own code against the contracts", () => {
  const pages = (over = {}) => ({
    [`${REGISTRY}${ALDER}.json`]: JSON.stringify({ data: { attributes: { lei: ALDER, officialWebsite: "aldermoor.example", entity: { legalName: { name: NAME }, otherNames: [], status: "ACTIVE", jurisdiction: "GB", registeredAs: "09876543", legalAddress: { addressLines: ["1 Sample Quay"], city: "Demo Town", postalCode: "DM1", country: "GB" } }, registration: { status: "ISSUED", nextRenewalDate: "2030-01-01T00:00:00Z" } } } }),
    [`${SITES}aldermoor.example/.well-known/rightpayee.json`]: JSON.stringify({ rightpayee: 1, lei: ALDER, payments: [{ chainId: 5042002, address: getAddress(me) }] }),
    [`${SITES}aldermoor.example/legal/`]: "This website is operated by Aldermoor Demo Trading Limited, company number 09876543.",
    ...over,
  });

  test("two looks, one message, one live claim, one payment, one removal", async () => {
    const identity = await w.identity(w.alder);
    const id = await w.ask(w.alder, { ...HOME, identity: identity.address });
    const mine = async () => { for (let i = 0; i < 6; i++) await w.arc.test.mine({ blocks: 1 }); };
    await mine();
    const one = w.court({ id, pages: pages() });
    assert.deepEqual([one.case.outcome, one.sent.length], [0, 0]);
    assert.equal(w.court({ id, pages: pages(), kept: one.case }).error, "TOO_EARLY");
    await w.pass(2 * HOUR + 30);
    await mine();
    const two = w.court({ id, pages: pages(), kept: one.case });
    assert.equal(two.case.outcome_name, "CONFIRMED");
    await w.relay(await w.publish(two.sent[0]));
    assert.deepEqual([(await w.claim(id)).live, (await w.claim(id)).name], [true, NAME]);

    const check = await recheck(id);
    await mine();
    const gonePages = pages({ [`${SITES}aldermoor.example/.well-known/rightpayee.json`]: JSON.stringify({ rightpayee: 1, lei: ALDER, payments: [] }) });
    const three = w.court({ id: check, pages: gonePages });
    assert.equal(three.case.outcome_name, "ENDED");
    await w.relay(await w.publish(three.sent[0]));
    assert.equal((await w.check(me)).why, 4);
  });
});

test("lists: open requests are never cut", async () => {
  const id = await w.ask(w.alder, { ...HOME, identity: (await w.identity(w.alder)).address });
  await w.ask(w.norwick, { ...HOME, lei: leiOf("DEMO00NORWICKIE"), identity: (await w.identity(w.norwick)).address });
  const [total, ids] = await w.read(w.issuer, "listOpen", [0n, 1n]);
  assert.deepEqual([total, ids], [2n, [id]]);
  assert.equal((await w.read(w.issuer, "listOpen", [1n, 500n]))[1].length, 1);
  assert.equal((await w.read(w.issuer, "listOpen", [9n, 5n]))[1].length, 0);
  assert.equal((await w.read(w.issuer, "listRequests", [0n, 5n]))[1].length, 2);
});
