// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IIdentityRegistryAgent, IRightPayee, ITokenAgent} from "./Interfaces.sol";

/// @title ConfirmedRegistrar
/// @notice The only agent of an unmodified ERC-3643 identity registry and of its test token. It has no owner.
/// It links a wallet to an identity only if RightPayee confirmed exactly that pair.
contract ConfirmedRegistrar {
    uint256 public constant WELCOME = 100e6;

    IRightPayee public immutable ISSUER;
    IIdentityRegistryAgent public immutable REGISTRY;
    ITokenAgent public immutable TOKEN;
    /// @dev `isVerified` trusts the issuer address that the identity itself returns. A home-made identity could name a
    /// friendly issuer, so only the runtime code of the unmodified ONCHAINID Identity is let in.
    bytes32 public immutable IDENTITY_CODE;

    mapping(bytes32 => bool) public welcomed;

    event Joined(address indexed wallet, address indexed identity, bytes32 indexed claimId);

    error BadConfig();
    error NoLiveClaim();
    error NotOnchainId();
    error ClaimNotAdded();

    constructor(address issuer, address registry, address token, bytes32 identityCode) {
        if (issuer.code.length == 0 || registry.code.length == 0 || token.code.length == 0 || identityCode == 0) {
            revert BadConfig();
        }
        ISSUER = IRightPayee(issuer);
        REGISTRY = IIdentityRegistryAgent(registry);
        TOKEN = ITokenAgent(token);
        IDENTITY_CODE = identityCode;
    }

    /// @notice Registers a confirmed company and gives it test tokens, once per legal entity. Anyone may send this.
    function join(address wallet) external {
        bytes32 claimId = ISSUER.currentClaim(wallet);
        if (claimId == 0 || !ISSUER.isLive(claimId)) revert NoLiveClaim();
        address identity = ISSUER.identityOf(claimId);
        if (identity.codehash != IDENTITY_CODE) revert NotOnchainId();
        if (!REGISTRY.contains(wallet)) REGISTRY.registerIdentity(wallet, identity, 0);
        else if (REGISTRY.identity(wallet) != identity) REGISTRY.updateIdentity(wallet, identity);
        if (!REGISTRY.isVerified(wallet)) revert ClaimNotAdded();
        emit Joined(wallet, identity, claimId);
        bytes32 entity = keccak256(bytes(ISSUER.leiOf(claimId)));
        if (!welcomed[entity]) {
            welcomed[entity] = true;
            TOKEN.mint(wallet, WELCOME);
        }
    }
}
