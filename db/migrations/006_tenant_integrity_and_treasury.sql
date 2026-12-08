-- Tenant-safe normalized treasury storage; existing records remain intact.
ALTER TABLE members ADD CONSTRAINT members_tenant_identity UNIQUE(organization_id, id);
ALTER TABLE member_roles ADD CONSTRAINT roles_tenant_fk FOREIGN KEY(organization_id,member_id) REFERENCES members(organization_id,id);
ALTER TABLE approval_authorities ADD CONSTRAINT authorities_tenant_fk FOREIGN KEY(organization_id,member_id) REFERENCES members(organization_id,id);
ALTER TABLE organization_administration_events ADD CONSTRAINT events_actor_tenant_fk FOREIGN KEY(organization_id,actor_member_id) REFERENCES members(organization_id,id);
ALTER TABLE organization_administration_events ADD CONSTRAINT events_target_tenant_fk FOREIGN KEY(organization_id,target_member_id) REFERENCES members(organization_id,id);

CREATE TABLE organization_vaults (
 organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 vault_contract_id TEXT NOT NULL UNIQUE,
 PRIMARY KEY (organization_id,vault_contract_id)
);
CREATE TABLE allocations (
 id UUID PRIMARY KEY,
 organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 vault_contract_id TEXT NOT NULL,
 chain_allocation_id NUMERIC(39,0) NOT NULL CHECK(chain_allocation_id >= 0),
 owner_member_id UUID NOT NULL,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','expired','closed')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(organization_id,id), UNIQUE(vault_contract_id,chain_allocation_id),
 FOREIGN KEY(organization_id,vault_contract_id) REFERENCES organization_vaults(organization_id,vault_contract_id),
 FOREIGN KEY(organization_id,owner_member_id) REFERENCES members(organization_id,id)
);
CREATE TABLE allocation_rules (
 id UUID PRIMARY KEY, organization_id UUID NOT NULL, allocation_id UUID NOT NULL,
 recipient_address TEXT NOT NULL, maximum_amount NUMERIC(39,0) NOT NULL CHECK(maximum_amount > 0),
 valid_until TIMESTAMPTZ,
 FOREIGN KEY(organization_id,allocation_id) REFERENCES allocations(organization_id,id) ON DELETE CASCADE
);
CREATE TABLE payments (
 id UUID PRIMARY KEY, organization_id UUID NOT NULL, allocation_id UUID NOT NULL,
 requester_member_id UUID NOT NULL, recipient_address TEXT NOT NULL,
 amount NUMERIC(39,0) NOT NULL CHECK(amount > 0),
 chain_payment_id NUMERIC(39,0), status TEXT NOT NULL DEFAULT 'requested'
 CHECK(status IN ('requested','approved','executed','rejected')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(organization_id,id),
 FOREIGN KEY(organization_id,allocation_id) REFERENCES allocations(organization_id,id),
 FOREIGN KEY(organization_id,requester_member_id) REFERENCES members(organization_id,id)
);
CREATE TABLE payment_approvals (
 id UUID PRIMARY KEY, organization_id UUID NOT NULL, payment_id UUID NOT NULL,
 approver_member_id UUID NOT NULL,
 decision TEXT NOT NULL CHECK(decision IN ('approved','rejected')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(organization_id,payment_id,approver_member_id),
 FOREIGN KEY(organization_id,payment_id) REFERENCES payments(organization_id,id),
 FOREIGN KEY(organization_id,approver_member_id) REFERENCES members(organization_id,id)
);
CREATE FUNCTION prevent_self_payment_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM payments p WHERE p.organization_id=NEW.organization_id AND p.id=NEW.payment_id AND p.requester_member_id=NEW.approver_member_id)
 THEN RAISE EXCEPTION 'Requester cannot approve own payment' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER payment_separation_of_duties BEFORE INSERT OR UPDATE ON payment_approvals
 FOR EACH ROW EXECUTE FUNCTION prevent_self_payment_approval();
CREATE TABLE receipts (
 id UUID PRIMARY KEY, organization_id UUID NOT NULL, payment_id UUID NOT NULL,
 transaction_hash TEXT NOT NULL CHECK(transaction_hash ~ '^[a-fA-F0-9]{64}$'),
 ledger_sequence BIGINT CHECK(ledger_sequence >= 0), evidence JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(organization_id,payment_id,transaction_hash),
 FOREIGN KEY(organization_id,payment_id) REFERENCES payments(organization_id,id)
);
ALTER TABLE wallet_transaction_submissions ADD COLUMN organization_id UUID REFERENCES organizations(id);
CREATE INDEX submissions_tenant_hash_idx ON wallet_transaction_submissions(organization_id,transaction_hash);
CREATE INDEX allocations_tenant_idx ON allocations(organization_id,status);
CREATE INDEX payments_tenant_idx ON payments(organization_id,status);
CREATE INDEX approvals_tenant_idx ON payment_approvals(organization_id,payment_id);
CREATE INDEX receipts_tenant_idx ON receipts(organization_id,payment_id);
