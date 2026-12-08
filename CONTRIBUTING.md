# Contributing to Stelloc Backend

Thank you for helping build purpose-bound treasury infrastructure on Stellar. Contributions should preserve the project's non-custodial and allocation-first model.

## Choose an issue

Each `wave:next` issue is independently scoped and includes deliverables, acceptance criteria, and test expectations. Comment before starting so maintainers can confirm that nobody else is implementing the same work. Do not bundle unrelated issues into one pull request.

Difficulty labels are guidance:

- `difficulty:beginner` — contained documentation, validation, or testing work with clear patterns.
- `difficulty:intermediate` — changes across a service boundary or persistence layer.
- `difficulty:advanced` — financial, Stellar RPC, concurrency, security, or operational behaviour.

## Development workflow

1. Fork the repository and branch from current `main`.
2. Install with `npm ci`; copy `.env.example` only for local configuration.
3. Add tests before or with the implementation. Cover the success case and important rejection/failure cases.
4. Run `npm run check`. Database work must also run `npm run test:db` and relevant integration tests.
5. Update OpenAPI and operator documentation when a public contract, migration, metric, or deployment setting changes.
6. Open a focused pull request linked to its issue. Include risk, migration/rollback impact, and exact test evidence.

## Financial and security rules

- Never accept, log, persist, or request a wallet secret key or seed phrase.
- Never add backend transaction signing. Wallets remain the signers.
- Never treat PostgreSQL state as authority for an on-chain balance or contract permission.
- Keep every read and write tenant-scoped.
- Financial retries require durable idempotency; uncertain submissions must recover by transaction hash.
- Reject unknown fields and preserve explicit Testnet/Mainnet configuration.
- Do not weaken the Mainnet fail-closed gates to make a test or deployment pass.

## Migrations

Create the next ordered file in `db/migrations/`. Prefer expand/migrate/contract sequencing. Migrations must be transactional where PostgreSQL permits, safe on a fresh database, and safe when upgrading every existing migration. Add rollback guidance; do not rely on destructive automatic rollback in production.

## Pull-request evidence

Include the issue link, commands and results, API/OpenAPI changes, database migration and rollback impact, and security/privacy/tenant-isolation impact. Screenshots should add operational evidence and contain no secrets or personal data.

Maintainers may ask for an independent review on auth, transaction, migration, release, or reconciliation changes.
