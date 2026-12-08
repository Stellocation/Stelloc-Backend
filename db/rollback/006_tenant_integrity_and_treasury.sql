-- Destructive: take a verified backup before manual rollback.
ALTER TABLE wallet_transaction_submissions DROP COLUMN IF EXISTS organization_id;
DROP TABLE IF EXISTS receipts;
DROP TABLE IF EXISTS payment_approvals;
DROP FUNCTION IF EXISTS prevent_self_payment_approval();
DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS allocation_rules;
DROP TABLE IF EXISTS allocations;
DROP TABLE IF EXISTS organization_vaults;
ALTER TABLE organization_administration_events DROP CONSTRAINT IF EXISTS events_target_tenant_fk;
ALTER TABLE organization_administration_events DROP CONSTRAINT IF EXISTS events_actor_tenant_fk;
ALTER TABLE approval_authorities DROP CONSTRAINT IF EXISTS authorities_tenant_fk;
ALTER TABLE member_roles DROP CONSTRAINT IF EXISTS roles_tenant_fk;
ALTER TABLE members DROP CONSTRAINT IF EXISTS members_tenant_identity;
