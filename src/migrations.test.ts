import assert from "node:assert/strict";
import test from "node:test";

import { requiredMigrations } from "./migrations.js";

test("discovers the complete ordered production migration set", async () => {
  assert.deepEqual(await requiredMigrations(), [
    "001_organizations_roles.sql",
    "002_vault_audit_events.sql",
    "003_wallet_transaction_submissions.sql",
    "004_organization_administration_audit.sql",
    "005_privacy_and_compliance.sql",
    "006_tenant_constraints_and_privacy_requests.sql",
  ]);
});
