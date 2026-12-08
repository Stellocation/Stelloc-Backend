-- Eliminate cross-tenant references that independent single-column FKs permit.
ALTER TABLE members ADD CONSTRAINT members_tenant_id_unique UNIQUE (organization_id, id);
ALTER TABLE member_roles ADD CONSTRAINT member_roles_tenant_member_fk
  FOREIGN KEY (organization_id, member_id) REFERENCES members (organization_id, id);
ALTER TABLE approval_authorities ADD CONSTRAINT approval_authorities_tenant_member_fk
  FOREIGN KEY (organization_id, member_id) REFERENCES members (organization_id, id);
ALTER TABLE organization_administration_events ADD CONSTRAINT administration_actor_tenant_fk
  FOREIGN KEY (organization_id, actor_member_id) REFERENCES members (organization_id, id);
ALTER TABLE organization_administration_events ADD CONSTRAINT administration_target_tenant_fk
  FOREIGN KEY (organization_id, target_member_id) REFERENCES members (organization_id, id);
ALTER TABLE member_privacy_holds ADD CONSTRAINT privacy_holds_tenant_member_fk
  FOREIGN KEY (organization_id, member_id) REFERENCES members (organization_id, id);
ALTER TABLE member_privacy_holds ADD CONSTRAINT privacy_holds_placer_tenant_fk
  FOREIGN KEY (organization_id, placed_by) REFERENCES members (organization_id, id);
ALTER TABLE privacy_operations ADD CONSTRAINT privacy_operations_actor_tenant_fk
  FOREIGN KEY (organization_id, actor_member_id) REFERENCES members (organization_id, id);
ALTER TABLE organization_compliance_attestations ADD CONSTRAINT compliance_attestations_actor_tenant_fk
  FOREIGN KEY (organization_id, actor_member_id) REFERENCES members (organization_id, id);
ALTER TABLE compliance_evidence_events ADD CONSTRAINT compliance_evidence_actor_tenant_fk
  FOREIGN KEY (organization_id, actor_member_id) REFERENCES members (organization_id, id);

CREATE TABLE privacy_requests (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id),
  subject_member_id UUID NOT NULL,
  submitted_by UUID NOT NULL,
  request_type TEXT NOT NULL CHECK (request_type IN ('export','delete')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_review','completed','rejected')),
  owner_member_id UUID,
  outcome_evidence_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ,
  FOREIGN KEY (organization_id, subject_member_id) REFERENCES members (organization_id, id),
  FOREIGN KEY (organization_id, submitted_by) REFERENCES members (organization_id, id),
  FOREIGN KEY (organization_id, owner_member_id) REFERENCES members (organization_id, id),
  CHECK ((status IN ('completed','rejected') AND closed_at IS NOT NULL)
      OR (status IN ('pending','in_review') AND closed_at IS NULL)),
  CHECK (status <> 'completed' OR outcome_evidence_url IS NOT NULL)
);
CREATE INDEX privacy_requests_queue_idx
  ON privacy_requests (organization_id, status, created_at);
