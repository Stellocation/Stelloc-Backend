-- Backward-compatible event schema metadata and cursor checkpointing.
ALTER TABLE vault_audit_events
  ADD COLUMN schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version > 0);
ALTER TABLE vault_event_cursors
  ADD COLUMN last_indexed_ledger BIGINT,
  ADD COLUMN schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version > 0);
CREATE INDEX vault_audit_events_ledger_idx
  ON vault_audit_events (vault_contract_id, ledger_sequence, event_id);