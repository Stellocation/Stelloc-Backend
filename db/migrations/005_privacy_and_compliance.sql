-- Keep financial and chain evidence separate from personal account erasure.
ALTER TABLE members ADD COLUMN deleted_at TIMESTAMPTZ;

CREATE TABLE member_privacy_holds (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id),
  member_id UUID NOT NULL REFERENCES members(id),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 1000),
  placed_by UUID NOT NULL REFERENCES members(id),
  placed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  released_by UUID REFERENCES members(id),
  released_at TIMESTAMPTZ,
  CHECK ((released_at IS NULL AND released_by IS NULL) OR (released_at IS NOT NULL AND released_by IS NOT NULL))
);
CREATE INDEX member_privacy_holds_active_idx
  ON member_privacy_holds (organization_id, member_id) WHERE released_at IS NULL;

CREATE TABLE privacy_operations (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id),
  actor_member_id UUID NOT NULL REFERENCES members(id),
  subject_member_id UUID REFERENCES members(id),
  operation TEXT NOT NULL CHECK (operation IN ('export', 'member_anonymized', 'hold_placed', 'hold_released', 'retention_executed', 'request_submitted', 'request_updated')),
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX privacy_operations_tenant_idx
  ON privacy_operations (organization_id, created_at);

CREATE TABLE organization_compliance_attestations (
  organization_id UUID PRIMARY KEY REFERENCES organizations(id),
  actor_member_id UUID NOT NULL REFERENCES members(id),
  policy_sha256 TEXT NOT NULL CHECK (policy_sha256 ~ '^[a-f0-9]{64}$'),
  jurisdiction TEXT NOT NULL CHECK (jurisdiction ~ '^[A-Z]{2}$'),
  organization_type TEXT NOT NULL,
  terms_version TEXT NOT NULL,
  privacy_version TEXT NOT NULL,
  disclosure_version TEXT NOT NULL,
  legal_evidence_url TEXT NOT NULL,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE compliance_evidence_events (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id),
  actor_member_id UUID NOT NULL REFERENCES members(id),
  event_type TEXT NOT NULL,
  policy_sha256 TEXT NOT NULL,
  evidence JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX compliance_evidence_events_org_idx
  ON compliance_evidence_events (organization_id, created_at);
