# What has run and what has not

27 December 2026.

## Ran here, on the build machine

| What | Result |
|---|---|
| Court logic on an offline stand-in of the GenLayer SDK | 64 tests pass |
| Contracts, bridge, keeper and the steps of the live proof, on two local chains with the unmodified ONCHAINID, ERC-3643 and Hyperlane code | 66 tests pass, three of them random sequences with a balance check after every step |
| Page: encoder against genlayer-js 2.2.0, ABIs, typed data, allowances, wording | 7 tests pass |
| Deliberate breaks | 88, all caught. The full run caught 86 of 87. One test was then extended and one break added, and those two were run on their own. After the second review pass only those of the court were run again; the Solidity contracts did not change |
| Deploy and Prove, killed after every single transaction and started again, on the local chains | Both finish, and the deployment sends nothing twice |
| Page in Chromium, 320 to 1440 px, light and dark, with data of a local proof | No overflow, no touch target under 36 px, no script errors |
| Paying, paying twice, removing an allowance, creating an identity, in Chromium against the local chains | Worked |
| Third-party sources against the original commits | 75 files are identical |

The local chains were not Foundry's anvil. They were a small JSON-RPC server around the EVM of ethereumjs, because this machine could not install packages. The contracts were built with the native Solidity compilers of the versions that CI uses. The model's answers and all web pages were scripted. USDC was a test token at Arc's USDC address.

## Ran in CI

Nothing yet.

## Never ran

- All workflows: Tests, 0 Preflight, 1 Deploy, 2 Prove, Keeper, Unzip.
- Anything on Arc Testnet, on GenLayer or on its validators. There is no deployment and no live transaction.
- The court in the real GenVM, with real web reads and real model answers.
- The Hyperlane CLI and the real validator's signatures. The direct delivery path was tested locally with a test validator.
- Arc Foundry. Its CI job may fail without failing the workflow. If it does, nothing was tested against Arc's own USDC.
- A browser wallet extension. The browser walk used a test key in the page.
- An external audit.
