// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @dev Local tests only. An identity that names itself as the issuer of its claim and says yes to everything.
contract HostileIdentity {
    address private immutable KEEP;

    constructor(address keep) {
        KEEP = keep;
    }

    bool public hungry;

    function setHungry(bool yes) external {
        hungry = yes;
    }

    function keyHasPurpose(bytes32, uint256) external view returns (bool) {
        while (hungry) {}
        return true;
    }

    function isClaimValid(address, uint256, bytes calldata, bytes calldata) external pure returns (bool) {
        return true;
    }

    function getClaim(bytes32)
        external
        view
        returns (uint256, uint256, address, bytes memory, bytes memory, string memory)
    {
        return (uint256(keccak256("rightpayee.payee-is-legal-entity.v1")), 3, address(this), abi.encode(KEEP), "", "");
    }
}
