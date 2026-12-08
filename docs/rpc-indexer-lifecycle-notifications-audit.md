# Backend reliability, delivery and audit operations

This document covers issues #41–#45 for the Stelloc Backend. Operations remain **Stellar Testnet only** unless the existing Mainnet release gates are separately satisfied.

## Stellar RPC resilience (#41)

- Configure `STELLAR_RPC_URL` as the primary, and optionally `STELLAR_RPC_FALLBACK_URLS` as a comma-separated list of HTTPS standby providers for **read-only** operations.
- `STELLAR_RPC_TIMEOUT_MS` bounds each operation (default 8 seconds). Each provider is checked with `getNetwork` to compare its passphrase with `STELLAR_NETWORK_PASSPHRASE` before it is used.
- Provider responses must have the expected shape. Repeated failures open a per-provider circuit breaker (three failures, 30-second cooldown). Read-only operations can fail over and degraded providers can recover after cooldown.
- **Never automatically retransmit a signed envelope to a second provider.** The relay reserves a unique hash/idempotency key in the database before broadcasting. On an ambiguous timeout it returns `UNKNOWN_RPC_RESULT`. Check the transaction hash and ledger evidence rather than trying to broadcast it again.
- `/ready` performs a non-mutating `getLatestLedger` health probe; RPC failures also increment `stelloc_dependency_failures_total` and reach the existing alert sink.

## Soroban event indexing (#42)

- The indexer uses cursor pagination; `sync()` processes one page, and `syncAll(maxPages)` backfills up to 100 pages. The administrative `POST /v1/audit/index` endpoint continues to trigger one page per request.
- Each event carries `schemaVersion: 1` and is indexed by its immutable event ID. Event replay cannot duplicate records; conflicting data for an existing in-memory event ID is rejected.
- PostgreSQL writes **events and cursor in one transaction**. A crash before commit replays the page; a crash after commit resumes from its cursor. The last indexed ledger is checkpointed, and progress/lag appear in `stelloc_indexer_events_total`, `stelloc_indexer_pages_total`, and `stelloc_indexer_lag_ledgers`.
- If provider history retention has pruned the required cursor range, pause indexing, restore an appropriate archive/backfill source, and validate the ledger interval before advancing. Never skip a gap silently.
- Event-derived notifications are enqueued _before_ committing the cursor, using unique event delivery IDs to make replay idempotent.

## Durable transaction lifecycle (#43)

- The backend records `prepared → signed → submitted → pending → confirmed/failed/expired`; terminal states cannot be overwritten by stale polls.
- Lifecycle records include the hash, timestamp, action and tenant when available, optional envelope expiry, and a Stellar Expert receipt URL for finalized transactions. Records are backed by PostgreSQL in production.
- `GET /v1/vault/lifecycle/:transactionHash` returns only the authenticated tenant's record, so the UI can recover after tab closure when given the hash.
- `GET /v1/vault/transactions/:transactionHash/status` remains for backward compatibility and refreshes chain confirmation. A `NOT_FOUND` RPC result is not automatically a failure. Once the signed envelope's time bound has passed without final evidence, lifecycle may transition to `expired`.
- Treat `UNKNOWN_RPC_RESULT` as an **ambiguous submission**, not a confirmed failure or a reason to rebroadcast.

## Opt-in notifications (#44)

- Users enroll or disable each channel at `POST /v1/notifications/preferences`; read their in-app feed via `GET /v1/notifications/inbox`. Authenticated tenant/member IDs always come from the access token, not from the request body.
- `in_app` is delivered internally. Email and SMS are sent to configured HTTPS adapter webhooks via `STELLOC_NOTIFICATION_EMAIL_WEBHOOK_URL` and `STELLOC_NOTIFICATION_SMS_WEBHOOK_URL`. These adapters are external services and must be deployed/configured before external delivery works.
- Roles: approval requests → approvers; rejections → requesters; expiry → allocation owners/admins; settlement → requesters/approvers/allocation owners.
- Indexing emits approval-request and settlement events when `STELLOC_VAULT_ORGANIZATION_ID` identifies the owner tenant of the configured vault. Organisation administrators can enqueue verified rejection/expiry events via `POST /v1/notifications/events`; use an authoritative policy engine to determine these events.
- A worker processes due jobs every 30 seconds. A unique delivery ID is reused as the webhook idempotency key. Up to five attempts use exponential backoff before a failed/dead-letter state. Track `stelloc_notification_delivery_total`; failed jobs require operator review.
- Templates deliberately contain **no payment amounts, recipient addresses or private treasury metadata**. Do not put these details into webhook URLs, logs or SMS templates.
- For **multi-tenant vault deployments**, replace the single `STELLOC_VAULT_ORGANIZATION_ID` mapping with a verified contract-to-tenant lookup before enabling event-driven delivery.

## Immutable audit and exports (#45)

- `immutable_audit_records` is **append-only**: a database trigger rejects normal `UPDATE`/`DELETE`; application APIs expose no mutation method.
- Each organisation's records are monotonically sequenced under a PostgreSQL advisory transaction lock. Each entry includes the SHA-256 digest of the previous record, and a canonical hash of its own data. Raw secrets, signed XDR and financial amounts are rejected from audit payload fields.
- `GET /v1/audit/immutable/export` verifies the _entire tenant chain_ before returning an HMAC-SHA256-signed evidence manifest. Admins and auditors see their organisation's full records; other assigned roles see only actions they performed. Non-members are rejected.
- Configure `STELLOC_AUDIT_SIGNING_KEY` to a random 32+ character secret (required in production). Store it in your secrets manager; rotate by maintaining a signed key-version inventory for archival verification. A shared HMAC key is an operator-verifiable seal, **not a public-key signature**.
- Retention: follow the approved jurisdiction-specific record-retention policy. **Do not delete or rewrite chain rows in place.** Before archived partitions/records are retired, preserve an immutable signed export, chain head, signing-key version, scope, retention authorization, and restoration evidence. Maintain off-site backups and periodically compare export digests.
- This is evidence of application events, not a replacement for Stellar ledger proofs or an external independently operated audit.

## Validation and rollout

Run `npm ci`, `npm run check`, `npm run build`, and `npm run migrate` against a disposable PostgreSQL test database. Rehearse an RPC outage, a restart during event indexing, a duplicate notification, a browser-close transaction lookup, and a corrupted audit record. Review all CI and secret-scanning checks before merging. Start external notification adapters only after receiving explicit user opt-in and confirming providers' data processing terms.
