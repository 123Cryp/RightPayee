# How RightPayee uses Arc and USDC

RightPayee answers one question before a USDC payment: does this address belong to the company on the invoice? The answer lives on Arc, because that is where the money moves.

**The check and the payment are one transaction.** `PayConfirmed` reads the claim and calls `transferFrom` on Arc's USDC (`0x3600…0000`). USDC goes from the payer straight to the company. The contract never holds money. If the claim ended a second earlier, the payment reverts.

**Costs are in the currency of the payment.** A finance team needs no second token: the payment, the claim and the new look are all paid for in USDC.

**Finality helps twice.** Arc blocks are final once they are included. GenLayer validators can therefore read a request at one fixed block and must get exactly the same bytes. The page can also say "done and final" after one block.

**What was built with Arc's rules in mind**

- Amounts use the 6 decimals of the ERC-20 interface. The 18 decimals of the native coin are never mixed in, and no contract accepts native value.
- A transfer with a blocklisted party reverts. No money waits in a contract, so one blocked company can never hold up another.
- Several blocks can share a timestamp. If two readings of a company's page carry the same second, the later ruling counts.
- Fee offers never go below 40 gwei, because Arc drops anything under 20 gwei without a receipt.
- Nothing depends on `PREVRANDAO`.

**What else runs on Arc:** unmodified ONCHAINID identities, unmodified ERC-3643 registries with a test token that only confirmed companies can receive, and our own deployment of the unmodified Hyperlane Mailbox and multisig ISM, because the public registry lists none for Arc Testnet.

State of the live deployment: see [STATUS](STATUS.md).
