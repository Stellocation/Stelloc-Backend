# v0.1.0 funded Testnet release evidence

On December 8, 2026, the complete purpose-bound payment lifecycle was exercised against the public Stellar Testnet using separate owner, approver, and recipient accounts. The identities are Testnet-only and their signing material stayed in the operating-system secure store. No secret key, seed phrase, signed XDR, bearer token, or personal information is recorded here.

## Scope

| Field                 | Public value                                                                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vault                 | [`CDSVXKRXTOEN7AMWKFNF75DCU2K7T5OUFJM5SOWNDDRHCRI27UHCQOBP`](https://lab.stellar.org/r/testnet/contract/CDSVXKRXTOEN7AMWKFNF75DCU2K7T5OUFJM5SOWNDDRHCRI27UHCQOBP) |
| Native asset contract | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`                                                                                                        |
| Allocation            | `120826`                                                                                                                                                          |
| Owner                 | `GB6UOJRWG27USRVEDZSMLHPLDEBVSYZE237HB26XP3KOUN43XPMCRV5U`                                                                                                        |
| Independent approver  | `GAHYLFSBQX43TJJPS75SQHMB7WAUK7PREBM74HUZOVDGQY2XPO7C36SF`                                                                                                        |
| Recipient             | `GAD5QSAQNKIC2VPJRVF7SODIQLZ4WB5Z5XHAFNDMEGT6KLLPUC76VJU4`                                                                                                        |
| Deposit               | 2 XLM (`20,000,000` stroops)                                                                                                                                      |
| Payment limit         | 1 XLM (`10,000,000` stroops)                                                                                                                                      |
| Executed payment      | 0.5 XLM (`5,000,000` stroops)                                                                                                                                     |

The owner, approver, and recipient are three different public accounts. The post-execution allocation readback reported a `15,000,000` stroop balance, and payment `1` reported `approved: true` and `executed: true` for the intended recipient and amount.

## Confirmed lifecycle

| Step                    | Transaction                                                                                                                                                                       | Observed contract event                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Create allocation       | [`33f3acbd34ae121b3d33fd1e2f1dcbd145a51fff5c23b414430d337521c3ee3e`](https://stellar.expert/explorer/testnet/tx/33f3acbd34ae121b3d33fd1e2f1dcbd145a51fff5c23b414430d337521c3ee3e) | `AllocationCreated`                                |
| Deposit 2 XLM           | [`86a59cabcad3d2e1ea95216216162a3582084a492ef5602461ccd92f38168edd`](https://stellar.expert/explorer/testnet/tx/86a59cabcad3d2e1ea95216216162a3582084a492ef5602461ccd92f38168edd) | `FundsDeposited` and native transfer               |
| Request 0.5 XLM payment | [`3330a9cb0b727603fa589ba7fde202b9286608be50c4c9d1e3b8624480f10ac8`](https://stellar.expert/explorer/testnet/tx/3330a9cb0b727603fa589ba7fde202b9286608be50c4c9d1e3b8624480f10ac8) | `PaymentRequested`, payment `1`                    |
| Independent approval    | [`eb8cf9e3e182217c5212fcbf4073b982dcad2bff256b52b090d67b8e6f45da73`](https://stellar.expert/explorer/testnet/tx/eb8cf9e3e182217c5212fcbf4073b982dcad2bff256b52b090d67b8e6f45da73) | `PaymentApproved` by the designated approver       |
| Execute payment         | [`7e9e45767619d004859d9c78eb387ca0a2399e165567ce4f588ff35d8be9defa`](https://stellar.expert/explorer/testnet/tx/7e9e45767619d004859d9c78eb387ca0a2399e165567ce4f588ff35d8be9defa) | `PaymentExecuted` and native transfer to recipient |

The [`Real Testnet lifecycle evidence`](../.github/workflows/testnet-evidence.yml) workflow independently asks Stellar RPC for each transaction and its matching event. It fails if a hash is absent, a transaction is not successful, the contract differs, or the expected event is missing. Its JSON artifact contains only public chain evidence.

## Rejection evidence

The same allocation was simulated against invalid requests before release:

| Case                                                     | Result                                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Recipient outside the allocation allowlist               | Rejected by contract error `#8` before submission                              |
| Amount above the 1 XLM per-payment limit                 | Rejected by contract error `#9` before submission                              |
| Duplicate execution of already executed payment `1`      | Rejected by contract error `#13` before submission                             |
| Owner attempts to approve instead of designated approver | CLI refused to submit because the designated approver's signing key was absent |

The failed simulations produced no transaction and moved no funds. A subsequent one-stroop request confirmed the independent-approver path and was completed normally after the owner-only approval attempt failed.

## Attestation

- The backend and repository received no private wallet material.
- The contract, transaction hashes, accounts, amounts, and events above are public Testnet data.
- Mainnet stayed disabled and `/release` remained `NO_GO` throughout the rehearsal.
