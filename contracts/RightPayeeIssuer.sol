// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC1271, IIdentityKeys} from "./Interfaces.sol";

/// @title RightPayeeIssuer
/// @notice Sits in the claim issuer's seat of ONCHAINID and ERC-3643. A claim says: this address was published by this
/// legal entity on its own site. A claim exists only if the RightPayee court on GenLayer confirmed it.
/// The contract holds no money, has no owner and cannot be upgraded.
contract RightPayeeIssuer {
    enum Kind {
        None,
        Confirm,
        Recheck
    }

    enum State {
        None,
        Open,
        Confirmed,
        Refused,
        Unclear,
        StillGood,
        Ended,
        Closed
    }

    struct Ask {
        address wallet;
        address identity;
        string lei;
        string domain;
        string payPath;
        string legalPath;
        uint256 nonce;
        uint256 deadline;
    }

    struct Request {
        Kind kind;
        State state;
        uint16 reason;
        uint64 openedAt;
        uint64 settledAt;
        address wallet;
        address identity;
        bytes32 claimId;
        string lei;
        string domain;
        string payPath;
        string legalPath;
    }

    struct Claim {
        address wallet;
        address identity;
        uint64 confirmedAt;
        uint64 expiresAt;
        uint64 checkedAt;
        uint64 endedAt;
        uint16 endReason;
        uint32 checks;
        uint64 nextCheckAt;
        bytes32 openCheck;
        bytes32 nameKey;
        bytes32 dataHash;
        string name;
        string country;
    }

    /// @notice The claim topic: "this wallet is a published payment address of this legal entity".
    uint256 public constant TOPIC = uint256(keccak256("rightpayee.payee-is-legal-entity.v1"));
    /// @notice ERC-735 scheme 3: the claim is verified by calling its issuer.
    uint256 public constant SCHEME = 3;

    uint256 public constant WAIT = 2 hours;
    uint256 public constant CONFIRM_WINDOW = 7 days;
    uint256 public constant CHECK_WINDOW = 2 days;
    uint256 public constant CHECK_GAP = 1 hours;
    uint256 public constant COOL_OFF = 1 days;
    uint256 public constant MAX_VALIDITY = 90 days;
    uint256 public constant MAX_RULING_AGE = 3 days;
    uint256 public constant MAX_SIGNATURE_LIFE = 1 days;
    uint256 public constant MAX_NAME = 200;
    uint256 public constant MAX_PATH = 120;
    uint256 public constant MAX_PAGE = 50;

    uint8 public constant ANSWER_CONFIRMED = 1;
    uint8 public constant ANSWER_NOT_CONFIRMED = 2;
    uint8 public constant ANSWER_EXPIRED = 3;
    uint8 public constant WHY_MATCH = 0;
    uint8 public constant WHY_NO_CLAIM = 1;
    uint8 public constant WHY_NAME_DIFFERS = 2;
    uint8 public constant WHY_COUNTRY_DIFFERS = 3;
    uint8 public constant WHY_CLAIM_ENDED = 4;
    uint8 public constant WHY_TIME_UP = 5;

    uint16 public constant REASON_DIFFERENT = 20;
    uint16 public constant REASON_NOT_PROVEN = 30;
    uint16 public constant REASON_KEY_LOST = 90;
    uint16 public constant REASON_WITHDRAWN = 91;
    uint16 public constant REASON_REPLACED = 92;

    bytes32 private constant ASK_TYPEHASH = keccak256(
        "Ask(address wallet,address identity,string lei,string domain,string payPath,string legalPath,uint256 nonce,uint256 deadline)"
    );
    /// @dev Enough for a real identity. Without a limit, a hostile one could burn all gas and make its ruling costly or undeliverable.
    uint256 private constant KEY_GAS = 200_000;
    uint256 private constant HALF_ORDER = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    address public immutable MAILBOX;
    address public immutable ISM;
    uint32 public immutable ORIGIN;
    bytes32 public immutable OUTBOX;
    address public immutable DEPLOYER;
    /// @notice True if this deployment reads a demo registry of invented companies.
    bool public immutable DEMO;
    /// @notice Where the court reads company records. Fixed at deployment.
    string public registrySource;
    address public court;

    mapping(bytes32 => Request) private requests;
    mapping(bytes32 => Claim) private claims;
    mapping(address => uint256) public nonces;
    mapping(address => bytes32) public openRequest;
    mapping(address => bytes32) public currentClaim;
    /// @notice An identity speaks for one wallet, for good. `isClaimValid` is not told the wallet, so an identity that
    /// moved to a second wallet would keep the first one verified in every ERC-3643 registry.
    mapping(address => address) public walletOf;
    mapping(bytes32 => uint256) public coolOffUntil;
    bytes32[] private requestIds;
    bytes32[] private openIds;
    mapping(bytes32 => uint256) private openIndex;
    bytes32[] private claimIds;
    mapping(State => uint256) private stateCount;
    uint256 private endedClaims;

    event CourtSet(address indexed court);
    event Requested(bytes32 indexed requestId, address indexed wallet, address indexed identity, string lei, string domain);
    event RecheckRequested(bytes32 indexed requestId, bytes32 indexed claimId, address indexed by);
    event Settled(bytes32 indexed requestId, State state, uint16 reason);
    event ClaimIssued(bytes32 indexed claimId, address indexed wallet, address indexed identity, string name, uint256 expiresAt);
    event ClaimEnded(bytes32 indexed claimId, address indexed wallet, uint16 reason);
    event RulingIgnored(bytes32 indexed requestId, uint8 outcome, string why);

    error BadConfig();
    error NotDeployer();
    error CourtAlreadySet();
    error CourtNotSet();
    error BadLei();
    error BadDomain();
    error BadPath();
    error BadNonce();
    error BadDeadline();
    error BadSignature();
    error NotIdentityManager();
    error IdentityBound();
    error StillOpen();
    error CoolingOff();
    error UnknownClaim();
    error ClaimNotLive();
    error TooSoon();
    error NotWallet();
    error NotOpen();
    error OnlyMailbox();
    error WrongOrigin();
    error WrongOutbox();
    error WrongCourt();
    error NoMoney();

    constructor(address mailbox, address ism, uint32 origin, address outbox, bool demo, string memory registry) {
        if (mailbox.code.length == 0 || ism.code.length == 0 || origin == 0 || outbox == address(0)) revert BadConfig();
        if (bytes(registry).length == 0) revert BadConfig();
        MAILBOX = mailbox;
        ISM = ism;
        ORIGIN = origin;
        OUTBOX = bytes32(uint256(uint160(outbox)));
        DEMO = demo;
        registrySource = registry;
        DEPLOYER = msg.sender;
    }

    /// @notice One time only. After this nobody, the deployer included, can change who rules.
    function setCourt(address court_) external {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (court != address(0)) revert CourtAlreadySet();
        if (court_ == address(0)) revert BadConfig();
        court = court_;
        emit CourtSet(court_);
    }

    /// @notice Hyperlane asks the recipient which security module to use. The Mailbox default is never used.
    function interchainSecurityModule() external view returns (address) {
        return ISM;
    }

    /* REQUESTS */

    /// @notice Asks for a claim. The wallet signs, so nobody can ask in its name. Anyone may send the transaction.
    function request(Ask calldata a, bytes calldata signature) external returns (bytes32 id) {
        if (court == address(0)) revert CourtNotSet();
        if (!validLei(a.lei)) revert BadLei();
        if (!validDomain(a.domain, DEMO)) revert BadDomain();
        if (!validPath(a.payPath) || !validPath(a.legalPath)) revert BadPath();
        if (block.timestamp > a.deadline || a.deadline > block.timestamp + MAX_SIGNATURE_LIFE) revert BadDeadline();
        if (a.nonce != nonces[a.wallet]) revert BadNonce();
        if (block.timestamp < coolOffUntil[_page(a.lei, a.domain, a.legalPath)]) revert CoolingOff();
        bytes32 before = openRequest[a.wallet];
        if (before != 0 && _open(requests[before])) revert StillOpen();
        if (!_signed(a.wallet, askDigest(a), signature)) revert BadSignature();
        if (!_manages(a.identity, a.wallet)) revert NotIdentityManager();
        address bound = walletOf[a.identity];
        if (bound != address(0) && bound != a.wallet) revert IdentityBound();

        if (before != 0) _closeIfLate(before);
        nonces[a.wallet] = a.nonce + 1;
        id = keccak256(abi.encode(Kind.Confirm, block.chainid, address(this), a));
        Request storage r = requests[id];
        r.kind = Kind.Confirm;
        r.openedAt = uint64(block.timestamp);
        r.wallet = a.wallet;
        r.identity = a.identity;
        r.claimId = id;
        r.lei = a.lei;
        r.domain = a.domain;
        r.payPath = a.payPath;
        r.legalPath = a.legalPath;
        openRequest[a.wallet] = id;
        _enter(id, r);
        emit Requested(id, a.wallet, a.identity, a.lei, a.domain);
    }

    /// @notice Anyone may ask the court to look at a live claim again. A second look can end a claim, never extend it.
    function recheck(bytes32 claimId) external returns (bytes32 id) {
        Claim storage c = claims[claimId];
        if (c.confirmedAt == 0) revert UnknownClaim();
        if (!_live(c)) revert ClaimNotLive();
        if (c.openCheck != 0 && _open(requests[c.openCheck])) revert StillOpen();
        if (block.timestamp < c.nextCheckAt) revert TooSoon();
        if (c.openCheck != 0) _closeIfLate(c.openCheck);
        c.checks += 1;
        id = keccak256(abi.encode(Kind.Recheck, block.chainid, address(this), claimId, c.checks));
        Request storage o = requests[claimId];
        Request storage r = requests[id];
        r.kind = Kind.Recheck;
        r.openedAt = uint64(block.timestamp);
        r.wallet = c.wallet;
        r.identity = c.identity;
        r.claimId = claimId;
        r.lei = o.lei;
        r.domain = o.domain;
        r.payPath = o.payPath;
        r.legalPath = o.legalPath;
        c.openCheck = id;
        _enter(id, r);
        emit RecheckRequested(id, claimId, msg.sender);
    }

    /// @notice Tidies up a request whose window passed without a ruling.
    function close(bytes32 id) external {
        Request storage r = requests[id];
        if (r.state != State.Open) revert NotOpen();
        if (_open(r)) revert StillOpen();
        _closeIfLate(id);
    }

    /// @notice The confirmed wallet can end its own claim at once.
    function withdraw(bytes32 claimId) external {
        Claim storage c = claims[claimId];
        if (c.confirmedAt == 0) revert UnknownClaim();
        if (msg.sender != c.wallet) revert NotWallet();
        if (!_live(c)) revert ClaimNotLive();
        _end(claimId, c, REASON_WITHDRAWN);
    }

    /* RULINGS */

    /// @notice Receives a ruling through Hyperlane. Four things are pinned: the Mailbox, the origin, the outbox and the court.
    function handle(uint32 origin, bytes32 sender, bytes calldata message) external payable {
        if (msg.sender != MAILBOX) revert OnlyMailbox();
        if (msg.value != 0) revert NoMoney();
        if (origin != ORIGIN) revert WrongOrigin();
        if (sender != OUTBOX) revert WrongOutbox();
        (uint8 version, address source,,, bytes memory payload) =
            abi.decode(message, (uint8, address, uint64, uint32, bytes));
        if (version != 1 || court == address(0) || source != court) revert WrongCourt();
        _rule(payload);
    }

    struct Ruling {
        uint8 version;
        bytes32 id;
        bytes32 factsHash;
        uint8 outcome;
        uint16 reason;
        uint64 readAt;
        uint64 renewBy;
        string name;
        string country;
    }

    function _rule(bytes memory payload) private {
        Ruling memory v;
        (v.version, v.id, v.factsHash, v.outcome, v.reason, v.readAt, v.renewBy, v.name, v.country) =
            abi.decode(payload, (uint8, bytes32, bytes32, uint8, uint16, uint64, uint64, string, string));
        Request storage r = requests[v.id];
        // A second look that missed its window may still end a claim: losing a correct "gone" would be worse than a late one.
        bool lateEnd = r.kind == Kind.Recheck && v.outcome == uint8(State.Ended)
            && (r.state == State.Open || r.state == State.Closed);
        if (v.version != 1 || r.kind == Kind.None) return _ignore(v, "UNKNOWN_REQUEST");
        if (!_open(r) && !lateEnd) return _ignore(v, "NOT_OPEN");
        if (v.factsHash != sha256(_facts(r))) return _ignore(v, "OTHER_FACTS");
        if (v.readAt < r.openedAt || v.readAt > block.timestamp) return _ignore(v, "BAD_TIME");
        if (!lateEnd && block.timestamp > v.readAt + MAX_RULING_AGE) return _ignore(v, "TOO_OLD");

        if (r.kind == Kind.Recheck) return _ruleCheck(v, r);
        if (v.outcome == uint8(State.Refused) || v.outcome == uint8(State.Unclear)) {
            if (v.reason == REASON_DIFFERENT || v.reason == REASON_NOT_PROVEN) {
                coolOffUntil[_page(r.lei, r.domain, r.legalPath)] = block.timestamp + COOL_OFF;
            }
            return _settle(v.id, r, State(v.outcome), v.reason);
        }
        if (v.outcome != uint8(State.Confirmed)) return _ignore(v, "BAD_OUTCOME");
        // The wait is enforced here as well, so even a forged message cannot skip it.
        if (v.readAt < r.openedAt + WAIT) return _ignore(v, "TOO_EARLY");
        if (nameKey(v.name) == 0 || !_country(v.country)) return _ignore(v, "BAD_NAME");
        if (v.renewBy <= block.timestamp) return _ignore(v, "LEI_LAPSED");
        address bound = walletOf[r.identity];
        if ((bound != address(0) && bound != r.wallet) || !_manages(r.identity, r.wallet)) {
            return _settle(v.id, r, State.Refused, REASON_KEY_LOST);
        }
        _issue(v, r);
    }

    function _issue(Ruling memory v, Request storage r) private {
        bytes32 old = currentClaim[r.wallet];
        if (old != 0 && _live(claims[old])) _end(old, claims[old], REASON_REPLACED);
        uint256 expiresAt = uint256(v.readAt) + MAX_VALIDITY;
        if (expiresAt > v.renewBy) expiresAt = v.renewBy;

        Claim storage c = claims[v.id];
        c.wallet = r.wallet;
        c.identity = r.identity;
        c.confirmedAt = uint64(block.timestamp);
        c.expiresAt = uint64(expiresAt);
        c.checkedAt = v.readAt;
        c.nameKey = nameKey(v.name);
        c.name = v.name;
        c.country = v.country;
        c.dataHash = keccak256(claimData(v.id));
        walletOf[r.identity] = r.wallet;
        currentClaim[r.wallet] = v.id;
        claimIds.push(v.id);
        _settle(v.id, r, State.Confirmed, v.reason);
        emit ClaimIssued(v.id, r.wallet, r.identity, v.name, expiresAt);
    }

    function _ruleCheck(Ruling memory v, Request storage r) private {
        Claim storage c = claims[r.claimId];
        if (v.outcome != uint8(State.StillGood) && v.outcome != uint8(State.Ended)) return _ignore(v, "BAD_OUTCOME");
        c.nextCheckAt = uint64(block.timestamp + CHECK_GAP);
        // The newest reading of the page wins, whatever order the messages arrive in. Arc blocks can share a timestamp, so
        // of two readings from the same second the later ruling counts.
        if (v.readAt < c.checkedAt) return _settle(v.id, r, State.Closed, v.reason);
        c.checkedAt = v.readAt;
        if (v.outcome == uint8(State.Ended) && _live(c)) _end(r.claimId, c, v.reason);
        _settle(v.id, r, State(v.outcome), v.reason);
    }

    function _ignore(Ruling memory v, string memory why) private {
        emit RulingIgnored(v.id, v.outcome, why);
    }

    /* THE CLAIM ISSUER'S SEAT */

    /// @notice Called by `Identity.addClaim` and by every `IdentityRegistry.isVerified`.
    /// @dev `sig` is the claim id, not a signature: the proof is this contract's own state.
    function isClaimValid(address identity, uint256 topic, bytes calldata sig, bytes calldata data)
        external
        view
        returns (bool)
    {
        if (topic != TOPIC || sig.length != 32) return false;
        Claim storage c = claims[bytes32(sig)];
        return _live(c) && c.identity == identity && keccak256(data) == c.dataHash;
    }

    function isClaimRevoked(bytes calldata sig) external view returns (bool) {
        return sig.length != 32 || !_live(claims[bytes32(sig)]);
    }

    /// @notice Everything the identity's manager passes to `Identity.addClaim`.
    function claimArguments(bytes32 claimId)
        external
        view
        returns (uint256 topic, uint256 scheme, address issuer, bytes memory sig, bytes memory data, string memory uri)
    {
        if (claims[claimId].confirmedAt == 0) revert UnknownClaim();
        return (TOPIC, SCHEME, address(this), abi.encodePacked(claimId), claimData(claimId), registrySource);
    }

    function claimData(bytes32 claimId) public view returns (bytes memory) {
        Claim storage c = claims[claimId];
        Request storage r = requests[claimId];
        return abi.encode(
            claimId, block.chainid, address(this), TOPIC, c.wallet, c.identity, c.expiresAt, r.lei, c.name, c.country, r.domain
        );
    }

    /* CHECKING AN ADDRESS */

    /// @notice The payee check. "Not confirmed" means that nobody proved it here. It does not mean fraud.
    /// @param country Two capital letters, or empty to leave the country out of the comparison.
    function check(address wallet, string calldata name, string calldata country)
        external
        view
        returns (uint8 answer, uint8 why, bytes32 claimId)
    {
        claimId = currentClaim[wallet];
        if (claimId == 0) return (ANSWER_NOT_CONFIRMED, WHY_NO_CLAIM, claimId);
        Claim storage c = claims[claimId];
        if (c.endedAt != 0) return (ANSWER_NOT_CONFIRMED, WHY_CLAIM_ENDED, claimId);
        if (nameKey(name) != c.nameKey) return (ANSWER_NOT_CONFIRMED, WHY_NAME_DIFFERS, claimId);
        if (bytes(country).length != 0 && keccak256(bytes(country)) != keccak256(bytes(c.country))) {
            return (ANSWER_NOT_CONFIRMED, WHY_COUNTRY_DIFFERS, claimId);
        }
        if (block.timestamp >= c.expiresAt) return (ANSWER_EXPIRED, WHY_TIME_UP, claimId);
        return (ANSWER_CONFIRMED, WHY_MATCH, claimId);
    }

    /// @notice Names are equal if they differ only in ASCII letter case and in the number of spaces. Nothing else is
    /// forgiven: a letter of another alphabet that looks the same is another name. Zero means the text is not a name.
    function nameKey(string memory name) public pure returns (bytes32) {
        bytes memory b = bytes(name);
        if (b.length == 0 || b.length > MAX_NAME) return 0;
        bytes memory out = new bytes(b.length);
        uint256 n;
        for (uint256 i; i < b.length; ++i) {
            bytes1 ch = b[i];
            if (ch < 0x20 || ch == 0x7f) return 0;
            if (ch == " ") {
                if (n == 0 || out[n - 1] == " ") continue;
            } else if (ch >= "A" && ch <= "Z") {
                ch = bytes1(uint8(ch) + 32);
            }
            out[n++] = ch;
        }
        if (n != 0 && out[n - 1] == " ") --n;
        if (n == 0) return 0;
        assembly ("memory-safe") {
            mstore(out, n)
        }
        return keccak256(out);
    }

    /* VIEWS */

    /// @notice What the court reads. The hash of `facts` must come back with the ruling.
    function courtView(bytes32 id) external view returns (uint256 open, bytes memory facts) {
        Request storage r = requests[id];
        open = _open(r) ? 1 : 0;
        facts = _facts(r);
    }

    function _facts(Request storage r) private view returns (bytes memory) {
        return abi.encode(uint256(r.kind), r.wallet, uint256(r.openedAt), r.lei, r.domain, r.payPath, r.legalPath);
    }

    function getRequest(bytes32 id) external view returns (Request memory r, bool open) {
        return (requests[id], _open(requests[id]));
    }

    function getClaim(bytes32 id) external view returns (Claim memory c, bool live) {
        return (claims[id], _live(claims[id]));
    }

    function isLive(bytes32 claimId) external view returns (bool) {
        return _live(claims[claimId]);
    }

    function identityOf(bytes32 claimId) external view returns (address) {
        return claims[claimId].identity;
    }

    function leiOf(bytes32 claimId) external view returns (string memory) {
        return requests[claimId].lei;
    }

    /// @notice Every request that has no ruling yet, oldest first within a page. Never cut: read on until `total`.
    function listOpen(uint256 offset, uint256 limit) external view returns (uint256 total, bytes32[] memory ids) {
        total = openIds.length;
        ids = new bytes32[](_pageSize(total, offset, limit));
        for (uint256 i; i < ids.length; ++i) {
            ids[i] = openIds[offset + i];
        }
    }

    /// @notice Newest first.
    function listRequests(uint256 offset, uint256 limit) external view returns (uint256 total, bytes32[] memory ids) {
        return _newest(requestIds, offset, limit);
    }

    /// @notice Newest first.
    function listClaims(uint256 offset, uint256 limit) external view returns (uint256 total, bytes32[] memory ids) {
        return _newest(claimIds, offset, limit);
    }

    /// @notice Every request is in exactly one state, and every confirmed request made one claim.
    function accounting()
        external
        view
        returns (uint256 total, uint256[8] memory byState, uint256 issued, uint256 ended, bool balanced)
    {
        total = requestIds.length;
        uint256 sum;
        for (uint256 i; i < 8; ++i) {
            byState[i] = stateCount[State(i)];
            sum += byState[i];
        }
        issued = claimIds.length;
        ended = endedClaims;
        balanced = sum == total && issued == byState[uint256(State.Confirmed)] && ended <= issued
            && openIds.length == byState[uint256(State.Open)];
    }

    function askDigest(Ask calldata a) public view returns (bytes32) {
        bytes32 body = keccak256(
            abi.encode(
                ASK_TYPEHASH,
                a.wallet,
                a.identity,
                keccak256(bytes(a.lei)),
                keccak256(bytes(a.domain)),
                keccak256(bytes(a.payPath)),
                keccak256(bytes(a.legalPath)),
                a.nonce,
                a.deadline
            )
        );
        return keccak256(abi.encodePacked(hex"1901", domainSeparator(), body));
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("RightPayee"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );
    }

    /* FORMAT CHECKS */

    /// @notice ISO 17442: 18 capital letters or digits, then two check digits by ISO 7064 MOD 97-10.
    function validLei(string memory lei) public pure returns (bool) {
        bytes memory b = bytes(lei);
        if (b.length != 20) return false;
        uint256 rest;
        for (uint256 i; i < 20; ++i) {
            uint8 ch = uint8(b[i]);
            if (ch >= 48 && ch <= 57) rest = (rest * 10 + ch - 48) % 97;
            else if (ch >= 65 && ch <= 90 && i < 18) rest = (rest * 100 + ch - 55) % 97;
            else return false;
        }
        return rest == 1;
    }

    /// @notice Lower-case ASCII letters, digits, dots and hyphens; two labels or more; the last one starts with a letter.
    /// A demo deployment takes only names under `.example`, which nobody can own, and a real one never takes them.
    function validDomain(string memory domain, bool demo) public pure returns (bool) {
        bytes memory h = bytes(domain);
        if (h.length < 4 || h.length > 100) return false;
        uint256 labels = 1;
        uint256 start;
        for (uint256 i; i < h.length; ++i) {
            bytes1 ch = h[i];
            if (ch == ".") {
                if (i == start || h[i - 1] == "-") return false;
                ++labels;
                start = i + 1;
            } else if (ch == "-") {
                if (i == start) return false;
            } else if ((ch < "a" || ch > "z") && (ch < "0" || ch > "9")) {
                return false;
            }
        }
        if (labels < 2 || start + 1 >= h.length || h[start] < "a" || h[h.length - 1] == "-") return false;
        bool reserved = h.length - start == 7 && h[start] == "e" && h[start + 1] == "x" && h[start + 2] == "a"
            && h[start + 3] == "m" && h[start + 4] == "p" && h[start + 5] == "l" && h[start + 6] == "e";
        return reserved == demo;
    }

    /// @notice One spelling per page: lower case, no empty or dotted segment. Only `/.well-known/` may start with a dot.
    function validPath(string memory path) public pure returns (bool) {
        bytes memory p = bytes(path);
        if (p.length == 0 || p.length > MAX_PATH || p[0] != "/") return false;
        for (uint256 i; i < p.length; ++i) {
            bytes1 ch = p[i];
            bool ok = (ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9") || ch == "-" || ch == "_" || ch == "."
                || ch == "/";
            if (!ok) return false;
            if (i != 0 && ch == "/" && p[i - 1] == "/") return false;
            if (ch == "." && (p[i - 1] == "." || (p[i - 1] == "/" && !_wellKnown(p, i)))) return false;
        }
        return true;
    }

    function _wellKnown(bytes memory p, uint256 at) private pure returns (bool) {
        bytes memory word = ".well-known/";
        if (p.length <= at + word.length) return false;
        for (uint256 i; i < word.length; ++i) {
            if (p[at + i] != word[i]) return false;
        }
        return true;
    }

    /* INTERNAL */

    function _open(Request storage r) private view returns (bool) {
        if (r.state != State.Open) return false;
        return block.timestamp < r.openedAt + (r.kind == Kind.Confirm ? CONFIRM_WINDOW : CHECK_WINDOW);
    }

    function _live(Claim storage c) private view returns (bool) {
        return c.confirmedAt != 0 && c.endedAt == 0 && block.timestamp < c.expiresAt;
    }

    function _end(bytes32 id, Claim storage c, uint16 reason) private {
        c.endedAt = uint64(block.timestamp);
        c.endReason = reason;
        ++endedClaims;
        emit ClaimEnded(id, c.wallet, reason);
    }

    function _enter(bytes32 id, Request storage r) private {
        r.state = State.Open;
        ++stateCount[State.Open];
        requestIds.push(id);
        openIds.push(id);
        openIndex[id] = openIds.length;
    }

    function _closeIfLate(bytes32 id) private {
        Request storage r = requests[id];
        if (r.state == State.Open) _settle(id, r, State.Closed, 0);
    }

    function _settle(bytes32 id, Request storage r, State next, uint16 reason) private {
        --stateCount[r.state];
        ++stateCount[next];
        r.state = next;
        r.reason = reason;
        r.settledAt = uint64(block.timestamp);
        uint256 at = openIndex[id];
        if (at != 0) {
            bytes32 last = openIds[openIds.length - 1];
            openIds[at - 1] = last;
            openIndex[last] = at;
            openIds.pop();
            delete openIndex[id];
        }
        emit Settled(id, next, reason);
    }

    /// @dev The model compared this company with this legal notice, so only this question has to rest.
    function _page(string memory lei, string memory domain, string memory path) private pure returns (bytes32) {
        return keccak256(abi.encode(lei, domain, path));
    }

    function _country(string memory country) private pure returns (bool) {
        bytes memory c = bytes(country);
        return c.length == 2 && c[0] >= "A" && c[0] <= "Z" && c[1] >= "A" && c[1] <= "Z";
    }

    /// @dev ONCHAINID purpose 1 is the management key. The answer of a hostile identity harms only that identity.
    function _manages(address identity, address wallet) private view returns (bool) {
        if (identity.code.length == 0) return false;
        try IIdentityKeys(identity).keyHasPurpose{gas: KEY_GAS}(keccak256(abi.encode(wallet)), 1) returns (bool yes) {
            return yes;
        } catch {
            return false;
        }
    }

    function _signed(address wallet, bytes32 digest, bytes calldata signature) private view returns (bool) {
        if (wallet.code.length != 0) {
            try IERC1271(wallet).isValidSignature(digest, signature) returns (bytes4 magic) {
                if (magic == IERC1271.isValidSignature.selector) return true;
            } catch {}
        }
        // An account with EIP-7702 code still has its own key.
        if (signature.length != 65) return false;
        uint256 s = uint256(bytes32(signature[32:64]));
        if (s > HALF_ORDER) return false;
        address signer = ecrecover(digest, uint8(signature[64]), bytes32(signature[:32]), bytes32(s));
        return signer != address(0) && signer == wallet;
    }

    function _pageSize(uint256 total, uint256 offset, uint256 limit) private pure returns (uint256 size) {
        if (offset >= total) return 0;
        size = total - offset;
        if (size > limit) size = limit;
        if (size > MAX_PAGE) size = MAX_PAGE;
    }

    function _newest(bytes32[] storage all, uint256 offset, uint256 limit)
        private
        view
        returns (uint256 total, bytes32[] memory ids)
    {
        total = all.length;
        ids = new bytes32[](_pageSize(total, offset, limit));
        for (uint256 i; i < ids.length; ++i) {
            ids[i] = all[total - 1 - offset - i];
        }
    }
}
