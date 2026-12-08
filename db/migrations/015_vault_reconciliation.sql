-- Append-only operator evidence. Never mutate treasury or chain balances.
-- Store scan watermarks only after complete event pages are committed.
ALTER TABLE vault_event_cursors ADD COLUMN last_scanned_ledger BIGINT;
CREATE TABLE vault_reconciliation_runs (
 id UUID PRIMARY KEY,
 organization_id UUID NOT NULL,
 vault_contract_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('matched','mismatch','inconclusive')),
 latest_ledger BIGINT NOT NULL,
 indexed_ledger BIGINT,
 findings JSONB NOT NULL,
 reason TEXT,
 checked_at TIMESTAMPTZ NOT NULL,
 FOREIGN KEY(organization_id,vault_contract_id)
 REFERENCES organization_vaults(organization_id,vault_contract_id)
);
CREATE INDEX vault_reconciliation_recent_idx
 ON vault_reconciliation_runs(organization_id,vault_contract_id,checked_at DESC);
