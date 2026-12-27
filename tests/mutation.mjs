// Breaks the contracts on purpose, one line at a time. Every break must make at least one test fail.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { OWN_UNIT, ROOT, compileUnit } from "../scripts/compile.mjs";

const I = "RightPayeeIssuer.sol";
const P = "PayConfirmed.sol";
const R = "ConfirmedRegistrar.sol";
const C = "rightpayee_court.py";
const MUTANTS = [
  ["anyone can deliver a ruling", I, "if (msg.sender != MAILBOX) revert OnlyMailbox();", ""],
  ["any outbox is heard", I, "if (sender != OUTBOX) revert WrongOutbox();", ""],
  ["any contract on GenLayer can rule", I, "|| source != court) revert WrongCourt();", ") revert WrongCourt();"],
  ["the court can be replaced", I, "if (court != address(0)) revert CourtAlreadySet();", ""],
  ["the default module of the mailbox is used", I, "        return ISM;", "        return address(0);"],
  ["a forged ruling skips the wait", I, `if (v.readAt < r.openedAt + WAIT) return _ignore(v, "TOO_EARLY");`, ""],
  ["facts are not bound to the ruling", I, `if (v.factsHash != sha256(_facts(r))) return _ignore(v, "OTHER_FACTS");`, ""],
  ["a reading from the future counts", I, "|| v.readAt > block.timestamp)", ")"],
  ["an old ruling counts", I, `if (!lateEnd && block.timestamp > v.readAt + MAX_RULING_AGE) return _ignore(v, "TOO_OLD");`, ""],
  ["a settled request is ruled again", I, `if (!_open(r) && !lateEnd) return _ignore(v, "NOT_OPEN");`, ""],
  ["a late 'gone' is lost", I, "bool lateEnd = r.kind == Kind.Recheck", "bool lateEnd = r.kind == Kind.None"],
  ["an older reading beats a newer one", I, "if (v.readAt < c.checkedAt) return _settle(v.id, r, State.Closed, v.reason);", ""],
  ["a second look can confirm", I, `if (v.outcome != uint8(State.StillGood) && v.outcome != uint8(State.Ended)) return _ignore(v, "BAD_OUTCOME");`, ""],
  ["the claim outlives the LEI", I, "if (expiresAt > v.renewBy) expiresAt = v.renewBy;", ""],
  ["a lapsed LEI is accepted", I, `if (v.renewBy <= block.timestamp) return _ignore(v, "LEI_LAPSED");`, ""],
  ["an unreadable name is accepted", I, "if (nameKey(v.name) == 0 || !_country(v.country))", "if (!_country(v.country))"],
  ["the identity is not read again on arrival", I, "|| !_manages(r.identity, r.wallet)) {", ") {"],
  ["the binding is not read again on arrival", I, "if ((bound != address(0) && bound != r.wallet) || !_manages", "if (!_manages"],
  ["an identity moves to a second wallet", I, "if (bound != address(0) && bound != a.wallet) revert IdentityBound();", ""],
  ["the old claim stays beside the new one", I, "if (old != 0 && _live(claims[old])) _end(", "if (old != 0 && old == v.id && _live(claims[old])) _end("],
  ["a claim works for another identity", I, "&& c.identity == identity &&", "&&"],
  ["a claim works with changed data", I, " && keccak256(data) == c.dataHash;", ";"],
  ["a claim works for another topic", I, "if (topic != TOPIC || sig.length != 32) return false;", "if (sig.length != 32) return false;"],
  ["an ended claim stays valid", I, "c.confirmedAt != 0 && c.endedAt == 0 && block.timestamp", "c.confirmedAt != 0 && block.timestamp"],
  ["a claim never expires", I, "c.endedAt == 0 && block.timestamp < c.expiresAt;", "c.endedAt == 0;"],
  ["anyone asks in the name of a wallet", I, "if (!_signed(a.wallet, askDigest(a), signature)) revert BadSignature();", ""],
  ["a signature works twice", I, "if (a.nonce != nonces[a.wallet]) revert BadNonce();", ""],
  ["a signature has a twin", I, "if (s > HALF_ORDER) return false;", ""],
  ["a signature lives for ever", I, "|| a.deadline > block.timestamp + MAX_SIGNATURE_LIFE) revert", ") revert"],
  ["a foreign identity is accepted", I, "if (!_manages(a.identity, a.wallet)) revert NotIdentityManager();", ""],
  ["LEI check digits are ignored", I, "return rest == 1;", "return rest < 97;"],
  ["a hexadecimal address is a domain", I, `|| h[start] < "a" ||`, "||"],
  ["demo and real names mix", I, "return reserved == demo;", "return true;"],
  ["a page has two spellings", I, `if (i != 0 && ch == "/" && p[i - 1] == "/") return false;`, ""],
  ["two dots in a row are accepted", I, `if (ch == "." && (p[i - 1] == "." ||`, `if (ch == "." && (`],
  ["a path climbs out of the site", I, `if (ch == "." && (p[i - 1] == "." || (p[i - 1] == "/" && !_wellKnown(p, i)))) return false;`, ""],
  ["the model is asked again until it errs", I, "coolOffUntil[_page(r.lei, r.domain, r.legalPath)] = block.timestamp + COOL_OFF;", ""],
  ["a stranger can freeze a company", I, "if (v.reason == REASON_DIFFERENT || v.reason == REASON_NOT_PROVEN) {", "{"],
  ["checks can be asked without a pause", I, "if (block.timestamp < c.nextCheckAt) revert TooSoon();", ""],
  ["anyone ends a claim", I, "if (msg.sender != c.wallet) revert NotWallet();", ""],
  ["an open request is closed early", I, "        if (_open(r)) revert StillOpen();\n        _closeIfLate(id);", "        _closeIfLate(id);"],
  ["the open list keeps settled requests", I, "            openIds.pop();\n", ""],
  ["counting drifts", I, "--stateCount[r.state];", ""],
  ["pages are not bounded", I, "if (size > limit) size = limit;", ""],
  ["a hostile identity burns all gas", I, "{gas: KEY_GAS}", ""],
  ["a posing subsidiary blocks its parent", I, "return keccak256(abi.encode(lei, domain, path));", "return keccak256(abi.encode(lei, domain));"],
  ["the country is ignored", I, "if (bytes(country).length != 0 && keccak256", "if (false && keccak256"],
  ["letter case makes another name", I, `ch >= "A" && ch <= "Z") {\n                ch =`, `ch >= "Z" && ch <= "Z") {\n                ch =`],
  ["pay without a confirmed claim", P, "if (answer != 1) revert NotConfirmed(answer, why);", ""],
  ["pay an expired claim", P, "if (answer != 1) revert", "if (answer == 2) revert"],
  ["pay another claim than the one shown", P, "if (current != p.claimId) revert OtherClaim(current);", ""],
  ["pay without a country", P, "if (bytes(p.country).length == 0) revert CountryNeeded();", ""],
  ["pay one invoice twice", P, "if (paid[key]) revert AlreadyPaid();", ""],
  ["pay any amount", P, "p.amount < MIN_PAYMENT || p.amount > MAX_PAYMENT", "p.amount < MIN_PAYMENT"],
  ["pay after the deadline", P, "if (block.timestamp > p.deadline) revert TooLate();", ""],
  ["the money stops at the contract", P, "USDC.transferFrom(msg.sender, p.payee, p.amount)", "USDC.transferFrom(msg.sender, address(this), p.amount)"],
  ["a home-made identity joins", R, "if (identity.codehash != IDENTITY_CODE) revert NotOnchainId();", ""],
  ["join without a live claim", R, "if (claimId == 0 || !ISSUER.isLive(claimId)) revert NoLiveClaim();", ""],
  ["join before the claim is in the identity", R, "if (!REGISTRY.isVerified(wallet)) revert ClaimNotAdded();", "if (!REGISTRY.isVerified(wallet)) return;"],
  ["test tokens without end", R, "welcomed[entity] = true;", ""],
  ["the domain need not be linked to the LEI", C, `if record["website"] != arc["domain"]:`, "if False:"],
  ["another chain id is accepted", C, `and entry["chainId"] == ARC_CHAIN:`, "and True:"],
  ["a file of another company counts", C, `    if lei != arc["lei"]:`, "    if False:"],
  ["a lapsed status is accepted", C, `record["registration"] not in ("ISSUED", "PENDING_TRANSFER", "PENDING_ARCHIVAL") or`, "False or"],
  ["a lapsed date is accepted", C, ` or record["renew_by"] <= arc["time"]:`, ":"],
  ["look-alike letters in names", C, `if arc["kind"] == CONFIRM and not supported_name(record["name"]):`, "if False:"],
  ["one look is enough", C, `if not case["first_at"] or case["first_name"] != entity:`, "if False:"],
  ["the second look comes at once", C, `if job["first_at"] and arc["time"] < job["first_at"] + WAIT:`, "if False:"],
  ["one outage ends a claim", C, `if case["strikes"] < MAX_STRIKES:`, "if False:"],
  ["outages are counted without a pause", C, `if case["strike_at"] and found["time"] < case["strike_at"] + STRIKE_GAP:`, "if False:"],
  ["a file too long proves the address", C, `code in STRIKES or (code == "FILE_TOO_LONG" and found["kind"] == RECHECK)`, "code in STRIKES"],
  ["a long notice is cut in silence", C, "if len(whole) > MAX_NOTICE_CHARS:", "if False:"],
  ["another LEI in the notice is overlooked", C, `if named and arc["lei"] not in named:`, "if False:"],
  ["quotes are not looked for", C, `if verdict == "UNCLEAR" or not quotes_count(verdict, first, second, texts):`, `if verdict == "UNCLEAR":`],
  ["any sentence supports SAME", C, `return verdict != "SAME" or names_entity(notice_quote, record)`, "return True"],
  ["instructions count as evidence", C, "return not ADDRESSES_THE_JUDGE.search(quote) and quote in text", "return quote in text"],
  ["words of the link count as evidence", C, `citable(whole, arc["legal_path"])`, "whole"],
  ["a page can write a marker", C, `re.sub(r"[<>]+", " ", plain(text))`, "plain(text)"],
  ["the leader's facts are not compared", C, "if any(mine[k] != theirs[k] for k in facts):", "if False:"],
  ["the leader's verdict is not compared", C, "if verdict != wanted or texts is None:", "if texts is None:"],
  ["the leader's quotes are not checked", C, "if not quotes_count(wanted, quotes[0], quotes[1], texts):\n                return False", "pass"],
  ["a quote need not support the verdict", C, `return as_object(answer).get("supports") is True`, "return True"],
  ["extra fields are stored", C, "or set(found) != FOUND_KEYS", ""],
  ["an old block is accepted", C, " or abs(latest_time - time) > MAX_BLOCK_AGE", ""],
  ["the chain id is not read", C, `if int(rpc(job["arc_rpc"], "eth_chainId", []), 16) != ARC_CHAIN:`, "if False:"],
  ["a request is ruled twice", C, `if case["outcome"]:\n            raise gl.vm.UserError("ALREADY_RULED")`, "pass"],
  ["an attack of two hours on the site ends a claim", C, "STRIKE_GAP = 21600", "STRIKE_GAP = 3600"],
  ["a resend changes the message", C, `            raise gl.vm.UserError("NOT_RULED")\n`, `            raise gl.vm.UserError("NOT_RULED")\n        case["found"]["time"] += 1\n`],
];

const tmp = path.join(ROOT, "build", "mutant");
fs.mkdirSync(tmp, { recursive: true });
/** True if a test fails. The first failure is enough, so the rest of that run is skipped. */
const fails = (cmd, args, env) => new Promise((done) => {
  const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "ignore"] });
  const timer = setTimeout(() => child.kill("SIGTERM"), 400_000);
  let text = "";
  let seen = false;
  child.stdout.on("data", (d) => {
    text = (text + d).slice(-4000);
    if (!seen && /^\s*not ok /m.test(text)) { seen = true; child.kill("SIGTERM"); }
  });
  child.on("close", (code) => { clearTimeout(timer); done(seen || code !== 0); });
});
// "2/4" runs the second quarter, for parallel jobs. Any other word picks breaks by name or by file.
const [, part, parts] = /^(\d+)\/(\d+)$/.exec(process.argv[2] ?? "") ?? [];
const only = part ? "" : process.argv[2];
const evm = async (env) => {
  // Each file runs in this process tree directly, so stopping it also stops its local chains.
  for (const t of ["rightpayee", "review"]) if (await fails("node", ["--test-reporter=tap", `tests/evm/${t}.test.mjs`], env)) return true;
  return false;
};
// A break counts only if the unbroken contracts pass the same run, before and after.
const control = async () => { if (await evm({})) { console.log("the unbroken contracts fail, so nothing here means anything"); process.exit(1); } };
let survived = 0;
let tried = 0;
// Every break has to match one place and compile, or it would prove nothing.
if (process.env.COMPILE_ONLY) {
  let bad = 0;
  for (const [name, file, from, to] of MUTANTS) {
    const source = fs.readFileSync(path.join(ROOT, "contracts", file), "utf8");
    if (source.split(from).length !== 2) { bad++; console.log("NO SINGLE MATCH", name); continue; }
    if (file !== C) try { compileUnit(OWN_UNIT, { [`contracts/${file}`]: source.replace(from, () => to) }); } catch (e) { bad++; console.log("DOES NOT COMPILE", name, e.message.slice(0, 90)); }
  }
  console.log(`${MUTANTS.length} breaks, ${bad} unusable`);
  process.exit(bad ? 1 : 0);
}
await control();
for (const [i, [name, file, from, to]] of MUTANTS.entries()) {
  if (part && i % Number(parts) !== Number(part) - 1) continue;
  if (only && !name.includes(only) && file !== only) continue;
  const source = fs.readFileSync(path.join(ROOT, "contracts", file), "utf8");
  if (source.split(from).length !== 2) throw new Error(`"${name}" must match exactly one place in ${file}`);
  const broken = source.replace(from, () => to);
  tried++;
  let caught;
  if (file === C) {
    fs.writeFileSync(path.join(tmp, C), broken);
    caught = await fails("python3", ["-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"], { COURT_FILE: path.join(tmp, C) });
  } else {
    fs.writeFileSync(path.join(tmp, "own.json"), JSON.stringify(compileUnit(OWN_UNIT, { [`contracts/${file}`]: broken })));
    caught = await evm({ MUTANT: path.join(tmp, "own.json") });
  }
  if (!caught) survived++;
  console.log(caught ? "caught  " : "SURVIVED", name);
}
await control();
console.log(survived ? `${survived} of ${tried} breaks were not caught` : `all ${tried} breaks were caught`);
process.exit(survived ? 1 : 0);
