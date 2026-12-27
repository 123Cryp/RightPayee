// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// Minimal interfaces, written for this repository. The third-party code itself stays in vendor/.

interface IIdentityKeys {
    function keyHasPurpose(bytes32 key, uint256 purpose) external view returns (bool);
}

interface IIdentityRegistryAgent {
    function contains(address wallet) external view returns (bool);
    function identity(address wallet) external view returns (address);
    function isVerified(address wallet) external view returns (bool);
    function registerIdentity(address wallet, address identity, uint16 country) external;
    function updateIdentity(address wallet, address identity) external;
}

interface ITokenAgent {
    function mint(address to, uint256 amount) external;
}

interface IERC1271 {
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4);
}

interface IERC20Min {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IRightPayee {
    function check(address wallet, string calldata name, string calldata country)
        external
        view
        returns (uint8 answer, uint8 why, bytes32 claimId);
    function currentClaim(address wallet) external view returns (bytes32);
    function isLive(bytes32 claimId) external view returns (bool);
    function identityOf(bytes32 claimId) external view returns (address);
    function leiOf(bytes32 claimId) external view returns (string memory);
}
