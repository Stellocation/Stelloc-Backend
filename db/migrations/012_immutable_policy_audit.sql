-- Application role/policy/payment evidence is append-only, independently
-- scoped to a tenant, and hash-chained. Never store secrets or signed XDR.
CREATE TABLE immutable_audit_records (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id),
  sequence BIGINT NOT NULL CHECK(sequence > 0),
  actor_member_id UUID NOT NULL REFERENCES members(id),
  event_type TEXT NOT NULL,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  previous_hash TEXT NOT NULL CHECK(previous_hash ~ '^[[:xdigit:]]{64}$'),
  record_hash TEXT NOT NULL CHECK(record_hash ~ '^[[:xdigit:]]{64}$'),
  UNIQUE (organization_id, sequence),
  UNIQUE (organization_id, record_hash)
);
CREATE FUNCTION reject_immutable_audit_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Immutable audit history cannot be changed';
END;
$$;
CREATE TRIGGER immutable_audit_no_mutations
  BEFORE UPDATE OR DELETE ON immutable_audit_records
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_audit_mutation();
CREATE INDEX immutable_audit_actor_idx
  ON immutable_audit_records (organization_id, actor_member_id, sequence);