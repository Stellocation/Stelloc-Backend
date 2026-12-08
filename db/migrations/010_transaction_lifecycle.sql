-- The prepared transaction hash is stable across wallet signatures.
CREATE TABLE transaction_lifecycle (
  transaction_hash TEXT PRIMARY KEY CHECK (transaction_hash ~ '^[[:xdigit:]]{64}$'),
  organization_id UUID REFERENCES organizations(id),
  stage TEXT NOT NULL CHECK (stage IN ('prepared','signed','submitted','pending','confirmed','failed','expired')),
  stage_rank INTEGER NOT NULL CHECK (stage_rank BETWEEN 0 AND 4),
  action TEXT,
  contract_id TEXT,
  receipt_url TEXT,
  confirmed_ledger BIGINT,
  expires_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX transaction_lifecycle_updated_idx ON transaction_lifecycle(updated_at DESC);