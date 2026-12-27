"""Runs the real court code for the end-to-end test. Pages come from stdin; Arc is read over HTTP from the local node."""
import json
import pathlib
import sys
import urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from court_env import C, RPC, gl, model  # noqa: E402

job = json.load(sys.stdin)


def http(url, method, body):
    if url == RPC:
        ask = urllib.request.Request(job["rpc"], body.encode(), {"content-type": "application/json"})
        with urllib.request.urlopen(ask) as answer:
            return gl.Response(answer.status, answer.read())
    page = job["pages"].get(url)
    return gl.Response(404, b"") if page is None else gl.Response(200, page.encode())


gl.world.http, gl.world.pages, gl.world.llm = http, job["pages"], model(*job["model"])
gl.message.sender_address = C.Address("0x" + "11" * 20)
court = C.RightPayeeCourt(job["outbox"], job["issuer"], RPC, job["registry"], ".json", job["sites"])
if job["case"]:
    court.cases[job["id"]] = json.dumps(job["case"])
try:
    case = json.loads(court.look(job["id"]))
    out = {"case": case, "sent": ["0x" + args[2].hex() for _, _, args in gl.world.sent]}
except gl.vm.UserError as e:
    out = {"error": e.data}
print(json.dumps(out))
