# Stelloc Backend

[![CI](https://github.com/Stellocation/Stelloc-Backend/actions/workflows/ci.yml/badge.svg)](https://github.com/Stellocation/Stelloc-Backend/actions/workflows/ci.yml)
[![Supply-chain assurance](https://github.com/Stellocation/Stelloc-Backend/actions/workflows/supply-chain.yml/badge.svg)](https://github.com/Stellocation/Stelloc-Backend/actions/workflows/supply-chain.yml)
[![Public Testnet deployment](https://github.com/Stellocation/Stelloc-Backend/actions/workflows/public-deployment.yml/badge.svg)](https://github.com/Stellocation/Stelloc-Backend/actions/workflows/public-deployment.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Stellar](https://img.shields.io/badge/Stellar-Testnet-7B61FF)](https://developers.stellar.org/)

**The non-custodial API, transaction orchestration, and audit-indexing layer for purpose-bound treasuries on Stellar.**

Stelloc helps organisations keep money attached to its approved purpose. An NGO can separate an education grant from a healthcare grant; a public body can allocate funds by programme; and a business can enforce departmental budgets. The Soroban vault is the final financial authority. This backend adds the organisational records, wallet authentication, unsigned transaction preparation, submission tracking, event indexing, reconciliation, and operational controls needed to use that vault safely.

- Frontend: [stelloc-frontend.vercel.app](https://stelloc-frontend.vercel.app)
- Testnet API: [stelloc-backend-production.up.railway.app](https://stelloc-backend-production.up.railway.app/health)
- API contract: [openapi/v1.json](openapi/v1.json)
- Contract deployment evidence: [Stelloc-Contracts Testnet record](https://github.com/Stellocation/Stelloc-Contracts/blob/main/docs/deployments/testnet.md)
- Current release: [v0.1.0](https://github.com/Stellocation/Stelloc-Backend/releases/tag/v0.1.0)

## What is implemented

| Area         | Capability                                                                                                              |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Identity     | Wallet challenge-response login, short-lived revocable sessions, one-use organisation connection codes                  |
| Tenancy      | Organisation-scoped membership, five roles, allocation-specific approval authority, self-approval prevention            |
| Transactions | Strict action schemas, Soroban simulation, unsigned XDR preparation, wallet-signed relay, durable idempotency           |
| Audit        | Cursor-safe event indexing, allocation/payment history, append-only hash-chained application audit records              |
| Reliability  | RPC timeouts, circuit breakers, network-checked fallbacks, durable jobs, recovery by transaction hash                   |
| Operations   | PostgreSQL migrations, health/readiness, protected metrics, tracing, alerts, backups, restore rehearsal, reconciliation |
| Safety       | Explicit Testnet/Mainnet mode, fail-closed Mainnet release record, secret scanning, SBOM and dependency audit           |

The backend never accepts a seed phrase or treasury private key and never signs a treasury transaction. Wallets sign the exact XDR they reviewed. Off-chain roles cannot bypass the Soroban contract's owner, approver, recipient, limit, expiry, or balance rules.

## Architecture

```mermaid
flowchart LR
    U[Organisation member] --> F[Stelloc Frontend]
    F -->|wallet challenge and API requests| A[Fastify API]
    F -->|review and sign XDR| W[Stellar wallet]
    A -->|members, sessions, jobs, audit| P[(PostgreSQL)]
    A -->|simulate, submit, query events| R[Stellar RPC]
    W -->|signed transaction| A
    R --> C[Soroban allocation vault]
    C -->|policy-enforced events| R
    A --> O[Metrics, traces and alerts]

    classDef chain fill:#1f2937,color:#fff,stroke:#b8ff3d;
    class C,R chain;
```

The API prepares and relays; PostgreSQL preserves application state; Stellar RPC supplies chain state; and the Soroban vault enforces spending policy. See [the architecture and trust-boundary guide](docs/architecture.md) for the complete request and event flows.

## Allocation lifecycle

1. An authorised member defines an allocation's owner, independent approver, asset, allowed recipients, per-payment limit, and expiry.
2. The API validates the request and simulates `create_allocation`, returning unsigned XDR.
3. The member reviews and signs in their own Stellar wallet; the API relays the signed envelope with an idempotency key.
4. Funding is deposited into the allocation. A requester then prepares a payment for an allowed recipient and within the limit.
5. A different authorised approver reviews and signs approval. The contract rejects self-approval and invalid policy combinations.
6. Execution settles the approved payment. The indexer records contract events and reconciliation compares indexed history with on-chain state.

Supported contract actions are `create_allocation`, `deposit`, `request_payment`, `approve_payment`, and `execute_payment`.

## Release evidence

| Evidence                                                                      | Where to verify                                                                                                              |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Cross-platform build, typecheck, unit tests, formatting, OpenAPI and coverage | [CI workflow](https://github.com/Stellocation/Stelloc-Backend/actions/workflows/ci.yml)                                      |
| Fresh/upgrade migrations and PostgreSQL integration                           | CI `PostgreSQL fresh and upgrade migrations` job                                                                             |
| Dependency audit and CycloneDX SBOM                                           | [Supply-chain workflow](https://github.com/Stellocation/Stelloc-Backend/actions/workflows/supply-chain.yml)                  |
| Disposable staging, migration and Testnet smoke                               | [Isolated staging workflow](https://github.com/Stellocation/Stelloc-Backend/actions/workflows/staging-smoke.yml)             |
| Backup and clean restore rehearsal                                            | [Operations rehearsal](https://github.com/Stellocation/Stelloc-Backend/actions/workflows/operations-rehearsal.yml)           |
| Public HTTPS, readiness, CORS, auth boundary and Testnet-only gate            | [Public deployment workflow](https://github.com/Stellocation/Stelloc-Backend/actions/workflows/public-deployment.yml)        |
| Deployed vault, matching Wasm and `AllocationCreated` event                   | [Public contract deployment record](https://github.com/Stellocation/Stelloc-Contracts/blob/main/docs/deployments/testnet.md) |
| Funded allocation, deposit, independent approval and settlement               | [v0.1.0 funded Testnet evidence](docs/testnet-release-v0.1.0.md)                                                             |

The public verifier fails if the service exposes development mode, readiness is unhealthy, the frontend origin is not allowed, an untrusted origin is reflected, protected routes permit anonymous access, or Mainnet is enabled. Real funded lifecycle evidence is accepted only as confirmed public transaction hashes; skipped or synthetic results cannot pass `npm run test:testnet`.

This release is deliberately Testnet-scoped. Mainnet remains `NO_GO` until the independent security, legal, treasury, operational, and cost approvals in [the production-readiness gate](docs/production-readiness.md) are complete.

## API overview

| Method | Route                                 | Purpose                                          |
| ------ | ------------------------------------- | ------------------------------------------------ |
| `GET`  | `/health`                             | Process liveness                                 |
| `GET`  | `/ready`                              | PostgreSQL-backed deployment readiness           |
| `GET`  | `/policy`                             | Public network and release-policy scope          |
| `GET`  | `/release`                            | Redacted Mainnet decision                        |
| `POST` | `/v1/auth/challenge`                  | Create wallet-signing challenge                  |
| `POST` | `/v1/auth/sessions`                   | Exchange valid signature for short-lived session |
| `POST` | `/v1/vault/transactions`              | Prepare strict, unsigned Soroban XDR             |
| `POST` | `/v1/vault/transactions/submit`       | Relay wallet-signed XDR idempotently             |
| `GET`  | `/v1/vault/transactions/:hash/status` | Refresh transaction confirmation                 |
| `POST` | `/v1/audit/index`                     | Index the next contract-event page               |
| `GET`  | `/v1/audit/allocations/:id`           | Allocation event history                         |
| `GET`  | `/v1/audit/payments/:id`              | Payment event history                            |

The versioned, machine-readable contract is [openapi/v1.json](openapi/v1.json). [API versioning and typed-client guidance](docs/api-versioning.md) explains compatibility policy and wallet login.

## Run locally

Requirements: Node.js 22 or newer and PostgreSQL 16 for persistence-backed tests.

```sh
git clone https://github.com/Stellocation/Stelloc-Backend.git
cd Stelloc-Backend
cp .env.example .env
npm ci
npm run migrate
npm run dev
```

On Windows PowerShell, use `copy .env.example .env` and `npm.cmd` if the local execution policy blocks `npm.ps1`.

Required Stellar settings are `STELLAR_RPC_URL`, `STELLAR_NETWORK_PASSPHRASE`, and `STELLOC_VAULT_CONTRACT_ID`. Production additionally requires durable PostgreSQL, exact frontend origins, protected metrics, audit signing, and an alert receiver. See [.env.example](.env.example) and [the deployment runbook](docs/deployment.md). Never place database credentials, bearer tokens, signing keys, or wallet secrets in browser code or Git.

## Quality commands

```sh
npm run check
npm run test:db
npm run test:integration
npm run deployment:verify -- https://api.example.org https://app.example.org
npm run verify:audit -- audit-bundle.json --key-file audit-signing-key.txt
```

Auditors can verify an exported immutable-audit manifest fully offline; see [offline audit-bundle verification](docs/audit-bundle-verification.md) for the bundle format, trusted key distribution, exit codes and limitations.

`npm run check` runs formatting, typechecking, unit tests, build, OpenAPI verification, and coverage thresholds. The real Testnet evidence reader is separate by design:

```sh
npm run test:testnet
```

It requires the deployed vault ID and confirmed transaction hashes described in [the Testnet rehearsal](docs/testnet-release-rehearsal.md).

## Repository map

- `src/` — API, auth, access control, RPC orchestration, indexing, reconciliation, observability and tests.
- `db/migrations/` — 15 ordered PostgreSQL migrations; production startup rejects unapplied migrations.
- `integration/` — PostgreSQL/privacy and real-Testnet evidence tests.
- `openapi/` — checked-in API v1 contract.
- `deploy/` — isolated staging containers and reverse-proxy example.
- `monitoring/` — Prometheus alerts and Grafana dashboard.
- `scripts/` — deployment, backup, restore, tabletop and reconciliation tools.
- `docs/` — architecture, security, operations and release evidence.

## Contributing

The next-wave backlog contains independent, labelled issues with deliverables, acceptance criteria, and testing expectations. Start with an issue marked [`good first issue`](https://github.com/Stellocation/Stelloc-Backend/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22), or browse all [`wave:next`](https://github.com/Stellocation/Stelloc-Backend/issues?q=is%3Aissue+is%3Aopen+label%3A%22wave%3Anext%22) work.

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request and follow [SECURITY.md](SECURITY.md) for vulnerability reports. Every financial-path change needs tests for both successful and rejected behaviour. Never include real credentials, raw signed XDR, personal data, or private wallet material in issues or pull requests.

## Licence

[Apache License 2.0](LICENSE) © Stellocation contributors.
