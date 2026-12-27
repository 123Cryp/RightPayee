# Internal review, 27 December 2026

A self-review with an AI assistant, not an independent audit. Method: assume that every sentence of the README is false and try to prove it. A finding counts only with a failing test, or a line in a real protocol's source.

R1 to R8 were written as tests first and run against the code before the fixes, where they failed. They are in `tests/evm/review.test.mjs` and `tests/test_court.py`. The others were found while building; their tests and deliberate breaks are named.

## Findings

High: money could go to the wrong company, or a removed address could stay confirmed.

| # | Severity | Finding | Fix | Proof |
|---|---|---|---|---|
| D1 | High | **The design itself.** A GLEIF record has no website. An attacker can take a real company's LEI, copy its legal notice word for word to a domain of their own, and the honest answer to "same legal entity?" is SAME | The registry must link the domain to the LEI. Without the link nothing is confirmed, so this version cannot confirm real companies | `test_a_real_lei_with_an_attackers_domain`; preflight checks that GLEIF still has no such field |
| D2 | High | `IdentityRegistry.isVerified` calls the issuer address that the *identity* returns, not the trusted one. A home-made identity can name itself and is verified | The registrar lets only the runtime code of the unmodified `Identity` in | T-REX `IdentityRegistry.sol`, `isVerified`: `IClaimIssuer(issuer).isClaimValid`; test "a home-made identity" |
| D3 | High | `isClaimValid` is not told the wallet. If an identity moved to a second wallet, the first one would stay verified in ERC-3643 although its address was removed | One identity speaks for one wallet, for good | Test "one identity speaks for one wallet" |
| D4 | Medium | Two companies in two countries can share a registered name, so a name alone can match the wrong one | `PayConfirmed` also needs the country and the claim id the payer saw | Test "wrong name, country, claim" |
| D5 | Medium | A reading from the same second as an earlier one was thrown away. Arc blocks can share a timestamp, so a removal could be lost | Only strictly older readings lose | Test "when the claim ends" failed before |
| D6 | Medium | In a second look, a file too long to read counted as "address still there". A hacker could keep an address by padding the file | It counts as an outage, and three of those end the claim | `test_a_file_too_long_to_read...` |
| D7 | Low | The leader could store a sentence about "a software demonstration" as proof, because "demo" was found inside another word | Whole words only | `test_quotes_must_be_word_for_word` failed before |
| D8 | Low | The page said "nobody has asked about this address" for a look-alike that had asked and been refused | It says that a claim was asked for and why it was not given | Seen in the browser walk; no automatic test |
| D9 | Low | Paying the same invoice again first asked for an allowance, then failed, and the allowance stayed | The page reads `paid` before it asks for anything | Page test |
| R1 | Medium | An identity that burns all gas made its own ruling cost a whole block of gas, or impossible to deliver, depending on the gas limits of the chain. The keeper would have paid, or tried for ever | The call to the identity has a gas limit | EVM test |
| R2 | Medium | A subsidiary that posed as its parent put the parent's own request on hold for a day, again and again | The pause covers one legal notice, not the whole domain | EVM test |
| R3 | High | Anyone could make the court send copies of a ruling, and the keeper paid to deliver each one, oldest first. Real rulings waited behind them | One message per open request | EVM test |
| R4 | Low | Messages that fail used up the keeper's budget | They go last and have a small limit of their own | EVM test |
| R5 | Medium | The keeper could not tell which request a message answers | It reads the request id from the message | EVM test |
| R6 | Low | The page looked for payments in logs. Arc makes about two blocks a second, so after two days they were out of reach | The contract lists its payments | EVM test |
| R7 | High | The court sent a ruling at most five more times. A stranger could use these up with copies that carry no fee, and a removed address would have stayed confirmed | No limit. Whoever asks for a copy pays for it | `test_resend_repeats...` and EVM test |
| R8 | High | Outages were counted one hour apart, so blocking a company's site for two hours ended its claim | Six hours apart, so at least twelve hours in all | `test_an_attack_of_two_hours...` |

### Second pass: the scripts that only run live

The first pass looked at the contracts. This one looked at code that no test had run the way the network runs it. S1 to S3 were tests first and failed on the old code; they are in `tests/evm/restart.test.mjs`.

| # | Severity | Finding | Fix |
|---|---|---|---|
| S1 | High | GitHub Pages serves old copies for up to ten minutes. The proof asked the court right after publishing, so the honest company could be refused, and the proof would have stayed failed | It waits twelve minutes. If a new look still finds the removed address, it asks again after an hour, at most three times |
| S2 | High | A run that died after sending a transaction and before saving it sent the same one again later. An owner that is already gone or an invoice that is already paid reverts, so Deploy or Prove could never finish | The hash is saved when the transaction is sent, and the next run looks for it first |
| S3 | Medium | One failed answer from the GenLayer RPC ended the keeper's or the proof's whole run | It is reported, and the next round tries again |
| S4 | Low | `verify` failed if a visitor also paid the demo company | It counts the invoice of the proof only |
| S5 | Low | The proof could name the wrong Arc transaction as the removal, or skip the check of the received amount after a restart | It finds the message by its request and reads the balance around the payment's block |

R3, R5 and R7 belong together: they are three sides of the same attack.

## The attacks named in the brief

| Attack | Result | Where |
|---|---|---|
| Look-alike domain | Refused, the registry does not link it | `rightpayee_court.py` line 256 |
| Unicode letters in the name | Names outside Latin letters are not confirmed; on Arc another letter is another name; the page names the letter | `supported_name` line 107, `nameKey` line 433 |
| A real LEI with an attacker's domain | Refused without asking the model | as above |
| A subsidiary that claims to be the parent | Left to the model: DIFFERENT. A scripted model answer in the tests; the first real answer comes in `2 Prove` | `build_prompt` line 310 |
| A hacked page for one hour | Two looks two hours apart, enforced on both chains | court line 431, issuer line 325 |
| A claim copied to another identity | `addClaim` of the real Identity reverts | `isClaimValid` line 378 |
| A claim used on another chain | The file must name chain 5042002, the claim data holds the chain id, the signature is bound to chain and contract | `read_payments` line 262, `domainSeparator` line 543 |
| A replayed signature | Nonce, deadline of at most one day, low `s` only | `request` line 200 |
| A lapsed LEI | Refused, ends a live claim, and no claim outlives the renewal date | court line 254 |
| The same name in another country | Another company for `PayConfirmed` | `check` line 414 |

## The 35 points

Fixed: the danger exists here and is closed. Not present: the design leaves no room for it. Lines are of this commit.

| # | State | Where |
|---|---|---|
| 1 | Fixed | ASCII ranges only: `validDomain` line 573; U+017F and U+212A are in the tests |
| 2 | Fixed | The last label starts with a letter, same function; the page address is built from the domain, `page_url` line 214 |
| 3 | Does not apply | Sources are never counted as independent |
| 4 | Fixed | `validPath` line 597 |
| 5 | Fixed | `citable` line 298 |
| 6 | Fixed | `fenced` line 97 |
| 7 | Fixed | `plain` line 90, `registry_text` line 286 |
| 8 | Fixed | The prompt holds every register fact, line 310 |
| 9 | Not present | The model answers one question about identity. Time, order and money are code |
| 10 | Fixed | `well_formed` line 446, `validator_fn` line 464 |
| 11 | Not present | No thresholds between leader and validators; every value must be equal |
| 12 | Fixed | `NOTICE_TOO_LONG`, `FILE_TOO_LONG`; open requests are read to the end, `keeper/index.mjs` line 32 |
| 13 | Fixed | Three looks, `_outcome` line 555 |
| 14 | Fixed | A file that disappears ends the claim after three looks; the company bears that risk |
| 15 | Fixed | Strict UTF-8, line 179; unreadable text never becomes a name |
| 16 | Fixed | Every length and time has limits, issuer lines 76 to 86 |
| 17 | Fixed | `listOpen` line 490; the page keeps claims and proof beside the newest requests |
| 18 | Fixed | R2, R7; hard refusals never pause anybody, `_rule` line 302 |
| 19 | Fixed | R3, R4 and the budgets in `keeper/index.mjs` line 90 |
| 20 | Fixed | The id covers every signed fact; `factsHash` is compared on arrival, line 312 |
| 21 | Not present | Nobody has to answer anybody. The company can ask again at any time |
| 22 | Fixed | `_open` line 622 is one strict comparison |
| 23 | Not present | Only messages of final rulings reach Arc |
| 24 | Fixed on purpose | A late "gone" still ends a claim, a late "confirmed" does nothing, line 308 |
| 25 | Fixed | Signature one day, request seven, check two, claim 90 at most; the allowance is exact |
| 26 | Fixed | `MIN_PAYMENT` in `PayConfirmed.sol` line 32 |
| 27 | Fixed | One reference pays one payee once, line 92 |
| 28 | Does not apply | No stakes and no forfeits |
| 29 | Not present | No contract holds money for anybody; test "a blocked payee" |
| 30 | Fixed | The court sends no value, and `handle` refuses it, line 281. What GenLayer does with an underfunded message is not known, see below |
| 31 | Fixed | `accounting` line 509, `tests/evm/sequence.test.mjs` |
| 32 | Fixed | Addresses come from `deployment.json` only; page test "no link and no setting" |
| 33 | Fixed | `decimals` is read from the token; page test |
| 34 | Fixed | Exact allowance, shown, with a button to remove it; page test |
| 35 | Fixed | Encoder against genlayer-js 2.2.0 and ABIs against the compiled contracts; page test |

## Checked and rejected

| Idea | Why it fails |
|---|---|
| A dishonest Arc RPC shows the validators another LEI for a request | The hash of the facts travels with the ruling, and the issuer compares it with its own storage |
| A relayer gives the ruling too little gas, so that the identity check fails and the claim is refused | Too little for the check leaves too little for the rest, and the whole delivery reverts. `tests/evm/gas.test.mjs` tries every amount |
| Asking for a check just before the address is removed, to block the next one | The open check reads the page when it is judged, not when it was asked for |
| A forged ruling with a future or an old reading time | `BAD_TIME`, `TOO_OLD`, `TOO_EARLY` |
| Claiming an identity of another company | The wallet must hold the identity's management key, at the request and again on arrival |
| Using up a payer's allowance | `pay` moves money of `msg.sender` only |

## Left open

- One validator key secures the route on testnet. The issuer limits what a forged message can do, not whether it can be sent.
- All validators read Arc through one RPC address. If it is down, rulings wait.
- What GenLayer does with an external message whose fee is too small is not documented. A copy can be sent at any time, and the outbox stores a message that Hyperlane does not take.
- A wallet that is confirmed and then sold with its key stays confirmed until the company removes it or 90 days pass.
- If a company sells its domain and the new owner keeps the file, a second look does not notice. The notice is compared only when a claim is made.
- The page is read twice, not watched. An address that is gone in between is not noticed.
- Tokens that a company already holds stay in its wallet after the claim ends. It only cannot receive more.
- Names in other alphabets cannot be confirmed yet.
- Real web reads, real model answers and the whole route have not run on the live networks.
