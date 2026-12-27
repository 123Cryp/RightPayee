// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20Min, IRightPayee} from "./Interfaces.sol";

/// @title PayConfirmed
/// @notice Sends USDC from the payer straight to a company, and only if the address is confirmed for the name and the
/// country the payer typed. The check and the payment are one transaction. This contract never holds money.
contract PayConfirmed {
    struct Payment {
        address payee;
        uint256 amount;
        string name;
        string country;
        /// The claim the payer looked at. If another claim replaced it in the meantime, nothing is sent.
        bytes32 claimId;
        /// The payer's own invoice reference. One reference pays one payee once.
        bytes32 invoice;
        uint256 deadline;
    }

    struct Receipt {
        bytes32 claimId;
        address payer;
        address payee;
        uint64 paidAt;
        uint128 amount;
        bytes32 invoice;
    }

    /// @dev Amounts use the 6 decimals of USDC's ERC-20 interface, never the 18 of the native gas coin.
    uint256 public constant MIN_PAYMENT = 10_000;
    uint256 public immutable MAX_PAYMENT;
    IERC20Min public immutable USDC;
    IRightPayee public immutable ISSUER;

    mapping(bytes32 => bool) public paid;
    Receipt[] private receipts;
    uint256 public volume;

    event Paid(
        bytes32 indexed claimId, address indexed payer, address indexed payee, uint256 amount, bytes32 invoice, string name
    );

    error BadConfig();
    error BadAmount();
    error TooLate();
    error CountryNeeded();
    error InvoiceNeeded();
    error SelfPayment();
    error AlreadyPaid();
    error NotConfirmed(uint8 answer, uint8 why);
    error OtherClaim(bytes32 current);
    error TransferFailed();

    constructor(address usdc, address issuer, uint256 maxPayment) {
        // On Arc, USDC is part of the chain itself, so this does not insist on contract code at its address.
        if (usdc == address(0) || issuer.code.length == 0 || maxPayment < MIN_PAYMENT || maxPayment > type(uint128).max) revert BadConfig();
        USDC = IERC20Min(usdc);
        ISSUER = IRightPayee(issuer);
        MAX_PAYMENT = maxPayment;
    }

    function invoiceKey(address payer, address payee, bytes32 invoice) public pure returns (bytes32) {
        return keccak256(abi.encode(payer, payee, invoice));
    }

    function payments() external view returns (uint256) {
        return receipts.length;
    }

    /// @notice Newest first, at most 50 at a time.
    function listPayments(uint256 offset, uint256 limit) external view returns (uint256 total, Receipt[] memory page) {
        total = receipts.length;
        uint256 size = offset < total ? total - offset : 0;
        if (size > limit) size = limit;
        if (size > 50) size = 50;
        page = new Receipt[](size);
        for (uint256 i; i < size; ++i) {
            page[i] = receipts[total - 1 - offset - i];
        }
    }

    function pay(Payment calldata p) external {
        if (block.timestamp > p.deadline) revert TooLate();
        if (p.amount < MIN_PAYMENT || p.amount > MAX_PAYMENT) revert BadAmount();
        if (p.payee == msg.sender) revert SelfPayment();
        // Two companies in two countries can have the same registered name.
        if (bytes(p.country).length == 0) revert CountryNeeded();
        if (p.invoice == 0) revert InvoiceNeeded();
        bytes32 key = invoiceKey(msg.sender, p.payee, p.invoice);
        if (paid[key]) revert AlreadyPaid();
        (uint8 answer, uint8 why, bytes32 current) = ISSUER.check(p.payee, p.name, p.country);
        if (answer != 1) revert NotConfirmed(answer, why);
        if (current != p.claimId) revert OtherClaim(current);

        paid[key] = true;
        receipts.push(Receipt(current, msg.sender, p.payee, uint64(block.timestamp), uint128(p.amount), p.invoice));
        volume += p.amount;
        emit Paid(current, msg.sender, p.payee, p.amount, p.invoice, p.name);
        if (!USDC.transferFrom(msg.sender, p.payee, p.amount)) revert TransferFailed();
    }
}
