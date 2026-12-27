"""Offline stand-in for the parts of the GenVM v0.4 SDK that the court uses. Not a GenVM."""
import inspect as _inspect
import types as _t
from . import types, storage


class _Rollback(Exception):
    pass


class UserError(Exception):
    def __init__(self, data):
        super().__init__(data)
        self.data = data


class Return:
    def __init__(self, calldata):
        self.calldata = calldata


class Disagree(Exception):
    pass


world = _t.SimpleNamespace(pages={}, validator_pages=None, llm=None, validator_llm=None,
                           contracts={}, sent=[], role="leader", tamper=None, fetched=[], prompts=[],
                           http=None, validator_http=None, nested=0)


class Response:
    """The live SDK answers with `status`; older ones used `status_code`. The world may hand out either."""
    def __init__(self, status, body, old=False):
        setattr(self, "status_code" if old else "status", status)
        self.body = body
        self.headers = {}


def _inside():
    assert world.nested == 1, "web and model calls work only inside the nondeterministic block"


def _outside():
    assert world.nested == 0, "contract calls work only outside the nondeterministic block"


def _run_nondet(leader_fn, validator_fn, /):
    _outside()
    world.nested = 1
    try:
        return _consensus(leader_fn, validator_fn)
    finally:
        world.nested = 0


def _consensus(leader_fn, validator_fn):
    world.role = "leader"
    out = leader_fn()
    if world.tamper:
        out = world.tamper(out)
    world.role = "validator"
    try:
        ok = validator_fn(Return(out))
    finally:
        world.role = "leader"
    if not ok:
        raise Disagree()
    return out


def _request(url, /, *, method, body=None, headers={}, sign=False):
    _inside()
    world.fetched.append((world.role, url, method))
    fn = world.validator_http if world.role == "validator" and world.validator_http else world.http
    return fn(url, method, body)


def _render(url, /, *, mode="text", wait_after_loaded=None):
    _inside()
    pages = world.pages
    if world.role == "validator" and world.validator_pages is not None:
        pages = world.validator_pages
    world.fetched.append((world.role, url, mode))
    page = pages.get(url)
    if isinstance(page, dict):
        page = page.get(mode)
    if page is None:
        raise RuntimeError("WEBPAGE_LOAD_FAILED")
    return page


def _exec_prompt(prompt, *, response_format="text"):
    _inside()
    world.prompts.append((world.role, prompt))
    fn = world.validator_llm if world.role == "validator" and world.validator_llm else world.llm
    return fn(prompt)


vm = _t.SimpleNamespace(UserError=UserError, Return=Return, run_nondet=_run_nondet)
nondet = _t.SimpleNamespace(web=_t.SimpleNamespace(render=_render, request=_request), exec_prompt=_exec_prompt)
message = _t.SimpleNamespace(sender_address=None)


class _Write:
    def __call__(self, fn):
        return fn

    def payable(self, fn):
        return fn


public = _t.SimpleNamespace(view=lambda fn: fn, write=_Write())


class _Contract:
    def __new__(cls, *a, **k):
        self = super().__new__(cls)
        for name, hint in cls.__annotations__.items():
            if hasattr(hint, "zero"):
                setattr(self, name, hint.zero())
        return self


contract = _t.SimpleNamespace(Contract=_Contract)


def _contract_interface(decl):
    # The live v0.4 SDK refuses to load an interface whose parameters are not positional-only.
    for part in (decl.View, decl.Write):
        for name, fn in vars(part).items():
            if not name.startswith("_"):
                kinds = {p.kind for p in _inspect.signature(fn).parameters.values()}
                assert kinds <= {_inspect.Parameter.POSITIONAL_ONLY}, name
    write_names = {n for n in vars(decl.Write) if not n.startswith("_")}

    class Sender:
        def __init__(self, address):
            self.address = address

        def __getattr__(self, name):
            assert name in write_names, name
            return lambda *args: world.sent.append((self.address.as_hex, name, args))

    class Proxy:
        def __init__(self, address):
            self.address = address

        def view(self):
            _outside()
            return world.contracts[self.address.as_hex]

        def emit(self, *, value=0):
            _outside()
            return Sender(self.address)

    return Proxy


evm = _t.SimpleNamespace(contract_interface=_contract_interface)
