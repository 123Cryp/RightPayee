"""Loads the court on the offline SDK stand-in and gives it a small world: an Arc node, a registry and web sites."""
import copy
import importlib.util
import json
import os
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests" / "stub"))
import genlayer as gl  # noqa: E402
from genlayer.types import Address  # noqa: E402

COURT_FILE = pathlib.Path(os.environ.get("COURT_FILE", ROOT / "contracts" / "rightpayee_court.py"))
spec = importlib.util.spec_from_file_location("rightpayee_court", COURT_FILE)
court_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(court_module)
C = court_module

RPC = "https://rpc.testnet.arc.io"
REGISTRY = "https://123cryp.github.io/RightPayee/demo/registry/"
SITES = "https://123cryp.github.io/RightPayee/demo/sites/"
OUTBOX, ISSUER = "0x" + "a1" * 20, "0x" + "b2" * 20
WALLET = "0x" + "c3" * 20
RID, RID2 = "0x" + "01" * 32, "0x" + "02" * 32
START = 1_800_000_000


def lei_of(stem):
    stem = stem.ljust(18, "0")
    rest = int("".join(str(int(c, 36)) for c in stem + "00")) % 97
    return stem + format(98 - rest, "02d")


ALDER, ALDER_IE = lei_of("DEMO00ALDERMOORGB"), lei_of("DEMO00ALDERMOORIE")
NORWICK, NORWICK_IE = lei_of("DEMO00NORWICKGROUP"), lei_of("DEMO00NORWICKIE")


def pad(raw):
    return len(raw).to_bytes(32, "big") + raw + b"\x00" * (-len(raw) % 32)


def encode_facts(case):
    texts = [pad(case[k].encode()) for k in ("lei", "domain", "pay_path", "legal_path")]
    head = [case["kind"], int(case["wallet"], 16), case["opened"]]
    at = 7 * 32
    for t in texts:
        head.append(at)
        at += len(t)
    return b"".join(x.to_bytes(32, "big") for x in head) + b"".join(texts)


def record(lei, name, website, number="09876543", country="GB", status="ACTIVE", registration="ISSUED",
           renew="2027-12-01T00:00:00Z", others=()):
    return {"data": {"type": "lei-records", "id": lei, "attributes": {
        "lei": lei, "demo": True, "officialWebsite": website,
        "entity": {"legalName": {"name": name, "language": "en"},
                   "otherNames": [{"type": t, "name": n, "language": "en"} for t, n in others],
                   "legalAddress": {"addressLines": ["1 Sample Quay"], "city": "Demo Town", "country": country, "postalCode": "DM1 1AA"},
                   "jurisdiction": country, "registeredAs": number, "status": status, "legalForm": {"id": "H0PO"}},
        "registration": {"status": registration, "nextRenewalDate": renew}}}}


class World:
    """One view of the outside. Tests give the validator a changed copy to make the two sides disagree."""

    def __init__(self):
        self.time, self.height, self.chain = START + 60, 1000, 5042002
        self.cases, self.web, self.notices, self.down, self.old = {}, {}, {}, set(), False

    def case(self, rid, kind=1, wallet=WALLET, lei=ALDER, domain="aldermoor.example", opened=START,
             pay="/.well-known/rightpayee.json", legal="/legal/", is_open=True):
        self.cases[rid] = dict(kind=kind, wallet=wallet, opened=opened, lei=lei, domain=domain, pay_path=pay,
                               legal_path=legal, open=is_open)

    def registry(self, lei, *args, **kw):
        self.web[REGISTRY + lei + ".json"] = json.dumps(record(lei, *args, **kw)).encode()

    def file(self, domain, lei, payments, path="/.well-known/rightpayee.json"):
        self.web[SITES + domain + path] = json.dumps({"rightpayee": 1, "lei": lei, "payments": payments}).encode()

    def clone(self):
        return copy.deepcopy(self)

    def http(self, url, method, body):
        if url in self.down:
            raise RuntimeError("no route")
        if url != RPC:
            assert method == "GET"
            got = self.web.get(url)
            return gl.Response(404, b"Not found", self.old) if got is None else gl.Response(200, got, self.old)
        assert method == "POST"
        ask = json.loads(body)
        result = getattr(self, ask["method"])(*ask["params"])
        return gl.Response(200, json.dumps({"jsonrpc": "2.0", "id": 1, "result": result}).encode(), self.old)

    def eth_chainId(self):
        return hex(self.chain)

    def eth_getBlockByNumber(self, tag, _full):
        number = self.height if tag == "latest" else int(tag, 16)
        if number > self.height:
            return None
        return {"number": hex(number), "timestamp": hex(self.time - (self.height - number))}

    def eth_call(self, call, tag):
        assert int(tag, 16) <= self.height and call["to"].lower() == ISSUER and call["data"].startswith(C.COURT_VIEW)
        case = self.cases["0x" + call["data"][10:]]
        facts = encode_facts(case)
        return "0x" + (int(case["open"]).to_bytes(32, "big") + (64).to_bytes(32, "big") + pad(facts)).hex()


NOTICE = ("Legal notice. This website is operated by Aldermoor Demo Trading Limited, registered in England under company "
          "number 09876543. Registered office: 1 Sample Quay, Demo Town. Fictional company for a software demonstration.")
QUOTE = "This website is operated by Aldermoor Demo Trading Limited, registered in England under company number 09876543."


def model(verdict="SAME", registry_quote="Legal name: Aldermoor Demo Trading Ltd", notice_quote=QUOTE, supports=True):
    def run(prompt):
        if "NOTICE_QUOTE>>>" in prompt:
            return {"supports": supports}
        return {"verdict": verdict, "registry_quote": registry_quote, "notice_quote": notice_quote}
    return run


def install(world, validator=None):
    w = gl.world
    w.http, w.validator_http = world.http, validator.http if validator else None
    w.pages, w.validator_pages = world.notices, validator.notices if validator else None


def fresh():
    w = gl.world
    w.validator_llm, w.tamper, w.sent, w.fetched, w.prompts, w.role, w.nested = None, None, [], [], [], "leader", 0
    w.llm = model()
    gl.message.sender_address = Address("0x" + "11" * 20)
    world = World()
    world.registry(ALDER, "Aldermoor Demo Trading Ltd", "aldermoor.example")
    world.file("aldermoor.example", ALDER, [{"chainId": 5042002, "address": WALLET}])
    world.notices[SITES + "aldermoor.example/legal/"] = NOTICE
    world.case(RID)
    install(world)
    return world, C.RightPayeeCourt(OUTBOX, ISSUER, RPC, REGISTRY, ".json", SITES)
