# RightPayee

**Before you send USDC to a company, know that the address really belongs to that company.**

Banks check the payee's name before a transfer. A stablecoin address says nothing about its owner, and invoice fraud lives from that. RightPayee gives an address an owner: a claim, issued only after GenLayer validators confirmed that the company itself published the address.

| | |
|---|---|
| The real protocol | [ONCHAINID](https://github.com/onchain-id/solidity) and the [ERC-3643](https://github.com/TokenySolutions/T-REX) registries, unmodified, pinned by commit and checked by hash |
| The seat | **Trusted claim issuer.** `Identity.addClaim` and every `IdentityRegistry.isVerified` call `isClaimValid` on [`RightPayeeIssuer`](contracts/RightPayeeIssuer.sol) |
| Why GenLayer | Whether a register entry and a legal notice name the *same legal entity* is a question of language: trading names, former names, legal forms, parent and subsidiary. Validators read both, must agree, and store both quotes word for word |
| Why Arc | The claim guards USDC. [`PayConfirmed`](contracts/PayConfirmed.sol) checks the claim and moves USDC in one transaction, and gas is paid in USDC too |
| Live proof | Not run yet. `2 Prove` writes it to `results/proof.json`, and the page shows it. See [STATUS](docs/STATUS.md) |

**Trust limits, in plain words**

- The route from GenLayer to Arc rests on **one** Hyperlane validator key on testnet. Whoever holds it could forge a ruling.
- Hyperlane on Arc Testnet is our own deployment of the unmodified contracts, unless an official one appears.
- **This version cannot confirm a real company.** GLEIF records contain no website, so nothing independent ties a domain to an LEI. Without that tie, anyone could copy a company's legal notice to a site of their own. The court therefore refuses every domain that the registry does not link. The demo registry has the link as an extra field; a real deployment needs a source for it first.
- A confirmation says who published the address. It does not say that an invoice is right. "Not confirmed" does not mean fraud.
- Testnet only. Not audited.

## How it works

```
Arc Testnet: RightPayeeIssuer <- Mailbox + 1-of-1 ISM <- relayed message        validators read Arc by JSON-RPC
      |            |                                          ^                          |
 PayConfirmed   ONCHAINID / ERC-3643                          |                          v
GenLayer:                                   GenLayerOutbox <- finalized message <- RightPayeeCourt
```

1. The company lists its address in a small file on its site. Its wallet signs a request with the LEI, the domain, the file and the legal notice.
2. **Code** checks the hard facts: LEI check digits, active company, LEI not lapsed, domain linked to the LEI, exact address and chain id in the file. The page address is built from the claimed domain, so another host is impossible.
3. **Validators** answer one question: do the register entry and the legal notice describe the same legal entity? `SAME`, `DIFFERENT` or `UNCLEAR`. Only `SAME` goes on.
4. Two hours later everything is read again. Only then does a ruling leave GenLayer, and only once it is final. The issuer on Arc enforces the same wait.
5. The claim names entity, address, chain, topic and expiry, at most 90 days and never beyond the LEI's renewal date.
6. Anyone can ask for a new look. If the address is gone, the claim ends, and with it every ERC-3643 check and every payment. A site that is down ends a claim only after three looks, six hours apart. The model is never asked in this step, so it can never end a claim.

The payment file:

```json
{ "rightpayee": 1, "lei": "…", "payments": [{ "chainId": 5042002, "address": "0x…" }] }
```

## Use the claim in your own contract

```solidity
(uint8 answer, uint8 why, bytes32 claimId) = issuer.check(payee, "Registered Name Ltd", "GB"); // 1 = confirmed
```

Or add the issuer and its `TOPIC()` to any ERC-3643 `TrustedIssuersRegistry`. Two things to know: register the wallet that the claim names, and let only real ONCHAINID code into the registry, because `isVerified` trusts the issuer address that the identity returns. [`ConfirmedRegistrar`](contracts/ConfirmedRegistrar.sol) does both.

`isClaimValid` is the only entry point that ONCHAINID and the registries call on an outside issuer. `isClaimRevoked` is there for tools. The keys and execution functions of `IClaimIssuer` are left out: this issuer has no keys.

## What a wrong or forged ruling can do

It can confirm a wrong company for an address whose wallet asked for it, on a request that is at least two hours old, for at most 90 days. It cannot invent a request, change the LEI or the domain, move money, or touch another claim. One payment is capped at 1,000 USDC. Nothing is upgradeable, and after deployment nobody owns the issuer, the payment contract, the registries, the token or the Mailbox.

The two-hour wait stops a short website hack. It does not stop a long one.

## Demo companies

Every company is invented, has "Demo" in its name, a domain under `.example`, which nobody can register, and an LEI that starts with `DEMO`. The registry source is fixed at deployment and shown on the page. A demo deployment takes only `.example` names, and a real one refuses them.

## How it differs

[PayeeProof](https://github.com/omarakhmedov-web/payeeproof) checks payout routes with a normal backend. [Vouch](https://github.com/Ritapossible/Vouch) checks that a counterparty exists before one agent payment. [Beacon](https://github.com/Elinajafari/beacon) releases one payment after a challenge on a page. RightPayee issues a reusable claim about a *legal entity* inside an identity standard that other contracts already read, and takes it back when the company does.

## Run it

```
npm install --ignore-scripts
npm run test:court && npm run compile && npm run test:evm && npm run test:page   # needs Foundry's anvil
```

The workflows `0 Preflight`, `1 Deploy`, `2 Prove` and `Keeper` are started by hand. Deploy and Prove continue where they stopped. They need one secret, `RIGHTPAYEE_PRIVATE_KEY`, the key of a new test-only wallet.

[What has run](docs/STATUS.md) · [Internal review](docs/REVIEW.md) · [Arc and USDC](docs/ARC.md)

## Licence

Own code: MIT. `vendor/` keeps its own licences: GPL-3.0 (ONCHAINID, ERC-3643), Apache-2.0 or MIT (Hyperlane), MIT (OpenZeppelin, genlayer-hyperlane). `identity.json` is compiled ONCHAINID code, GPL-3.0.
