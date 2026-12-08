# Architecture and trust boundaries

Stelloc Backend coordinates organisational workflows around a purpose-bound Soroban vault. It is intentionally non-custodial: the API can prepare and relay transactions, but it cannot sign them and cannot override contract policy.

## System view

```mermaid
flowchart TB
    subgraph Browser[User-controlled browser]
      UI[Stelloc Frontend]
      Wallet[Stellar wallet extension]
    end
    subgraph Backend[Stelloc Backend]
      API[Fastify API]
      Auth[Wallet auth and tenant access]
      Tx[Transaction preparation and relay]
      Indexer[Event indexer and reconciliation]
      Worker[Durable job worker]
    end
    DB[(PostgreSQL)]
    RPC[Stellar RPC]
    Vault[Soroban allocation vault]
    Ops[Metrics, traces, alert receiver]

    UI -->|challenge and public wallet address| Auth
    Wallet -->|sign challenge locally| UI
    UI -->|short-lived bearer session| API
    API --> Auth
    API --> Tx
    Tx -->|simulate unsigned XDR| RPC
    Tx -->|return exact unsigned XDR| UI
    UI -->|review| Wallet
    Wallet -->|signed XDR only| UI
    UI -->|signed XDR and idempotency key| Tx
    Tx -->|submit envelope| RPC
    RPC --> Vault
    Vault -->|contract events| RPC
    RPC --> Indexer
    Indexer --> DB
    Auth --> DB
    Worker --> DB
    API --> Ops
    Indexer --> Ops
```

## Authority model

| Concern                               | Authority                                          | Backend responsibility                                            |
| ------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------- |
| Allocation balance and restrictions   | Soroban vault                                      | Validate input, prepare calls, index results                      |
| Transaction signature                 | User's Stellar wallet                              | Never receive or store private keys                               |
| Organisation membership and app roles | PostgreSQL                                         | Enforce tenant and role scope before preparation                  |
| Independent payment approval          | Wallet plus Soroban vault                          | Reject self-approval early; contract verifies final authorisation |
| Transaction confirmation              | Stellar ledger via RPC                             | Track lifecycle and recover by hash                               |
| Searchable history                    | Contract events plus indexed PostgreSQL records    | Preserve cursor and event idempotency                             |
| Mainnet enablement                    | Signed external release evidence plus runtime gate | Fail startup unless every approved value matches                  |

## Wallet authentication flow

1. The frontend requests `/v1/auth/challenge` with an organisation and member identifier.
2. The backend loads the registered member wallet and returns a unique, expiring message containing the organisation, member, network, nonce, and expiry.
3. The wallet signs the exact UTF-8 message locally. No transaction and no funds are involved.
4. `/v1/auth/sessions` consumes the challenge once, verifies the signature against the registered public key, and returns a random short-lived access token.
5. Protected routes require that token and the matching `X-Stelloc-Organization-Id`. Tokens are stored only as hashes and can be revoked.

Static managed bearer tokens remain available for server-to-server migration, but browser integrations should use wallet sessions. Neither method grants contract authority.

## Financial transaction flow

Every financial request uses a strict schema and organisation-scoped idempotency. Preparation simulates against the configured vault and returns unsigned XDR. The wallet must show and sign that XDR. Submission validates the envelope and records ambiguous outcomes rather than blindly retrying them. The Soroban contract independently checks allocation owner, approver, asset, recipients, limit, expiry, payment state, and available balance.

## Failure boundaries

- PostgreSQL unavailable: `/ready` fails; production financial application records are not silently replaced with memory state.
- Stellar RPC degraded: reads use bounded retries and network-checked fallbacks; ambiguous writes are recovered by hash, not resubmitted blindly.
- Indexer interruption: event cursor and events commit together, allowing idempotent resumption.
- Browser origin mismatch: CORS rejects the request before protected processing.
- Missing or stale Mainnet approval: configuration fails closed and `/release` remains `NO_GO`.
- Reconciliation mismatch: the finding is append-only and requires human investigation; no automatic balance repair occurs.

## Deployment units

The API and worker use the same immutable source revision and migrations but run as separate processes. PostgreSQL must use persistent storage and TLS outside a private container network. The public API sits behind HTTPS; metrics require a separate bearer token; alert delivery and traces use dedicated outbound endpoints. See [deployment.md](deployment.md), [operations-runbook.md](operations-runbook.md), and [reconciliation-operator-playbook.md](reconciliation-operator-playbook.md).
