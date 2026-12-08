# On-chain treasury reconciliation: operator playbook

This process is **read-only with respect to treasury balances and the Stellar ledger**. The service invokes Soroban `get_allocation` and `get_payment` through unsigned transaction simulation. It never requests a private key, submits an XDR, or automatically rewrites any allocation, payment or rule. Reconciliation records are append-only and restricted to the assigned organization vault.

## Enabling the five-minute scanner

Set `STELLOC_RECONCILIATION_SOURCE_ACCOUNT` to a **public** Stellar account on the configured network, then restart the backend with a migrated PostgreSQL database. Verify that the account exists on Stellar Testnet and the contract has the corresponding read methods. The application scans assigned organization-vault pairs every five minutes, without overlapping cycles. A dedicated operator can run `npm run reconcile:vault` with `DATABASE_URL` and the same public account; an exit code of 2 means drift or incomplete evidence. Set access controls on the operational runner and retain its output with the release ticket.

## Reading findings

```sql
SELECT organization_id, vault_contract_id, status, latest_ledger,
       indexed_ledger, findings, reason, checked_at
FROM vault_reconciliation_runs
ORDER BY checked_at DESC LIMIT 30;
```

**mismatch:** An indexed allocation exists without a matching database row, or its balance, recipients, rules or payment state differs from the contract. Notify the treasury and security owners. Stop new high-risk actions until an independent second operator validates a trusted RPC view and original Stellar transaction hashes.

**inconclusive:** Indexer scan watermark is stale, an approved/executed payment lacks a chain ID, missing event amounts prevent a reliable balance derivation, or RPC is unavailable. Restore indexer/contract read availability first, then run reconciliation again. Do not claim ledger convergence or release approval while any run is inconclusive.

**matched:** The supported allocation and payment attributes agree at the scanned ledger within the evidence window. This does not prove legal authority, absence of undiscovered on-chain records outside the event stream, or external security approval.

## Repair (never automatic)

1. Open an incident with the organization, vault, mismatched fields, Git SHA and affected chain identifiers.
2. Verify the source RPC network passphrase, event cursor and original Stellar explorer transaction hash; independently cross-check a second trusted RPC provider.
3. Determine whether the database projection or ledger is authoritative for the case. **The contract ledger remains authoritative for spendable balances.**
4. Obtain independent treasury and security approval before any corrective migration or resubmission. Never replay an ambiguous signed transaction.
5. Run a reviewed, auditable migration or controlled reindex, preserve original evidence, then rerun the scanner and attach the new `matched` result.
6. Resolve only after on-call and incident commander sign-off.

The `last_scanned_ledger` watermark advances only after all indexed events in the final RPC page are durable. The exact indexed ledger and latest observed network ledger are stored with each comparison.
