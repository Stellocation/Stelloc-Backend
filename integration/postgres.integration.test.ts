import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { Pool } from "pg";

import { ComplianceError, ComplianceService } from "../src/compliance.js";
import { AccessControl } from "../src/access-control.js";
import { buildApp } from "../src/app.js";
import { registerComplianceRoutes } from "../src/compliance-routes.js";
import { registerPrivacyRoutes } from "../src/privacy-routes.js";
import {
  applyMigrations,
  requiredMigrations,
  verifyMigrations,
} from "../src/migrations.js";
import { PostgresOrganizationRepository } from "../src/organizations.js";
import { PrivacyError, PrivacyService } from "../src/privacy.js";
import type { AppConfig } from "../src/config.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString)
  throw new Error(
    "DATABASE_URL must reference an isolated integration database",
  );
const database = new URL(connectionString);
if (!database.pathname.endsWith("/stelloc_test"))
  throw new Error("Refusing to reset a database not named stelloc_test");
const pool = new Pool({ connectionString });
const organizationId = randomUUID();
const anotherOrganizationId = randomUUID();
const adminId = randomUUID();
const subjectId = randomUUID();
const otherMemberId = randomUUID();
const contractId = "CDCBXLMB3SEFBLAOVKCFTLXV53A2MAUDD2WQ2SHLLN5WMAY4ARRPBPRF";
const principal = { organizationId, memberId: adminId };
const policy = {
  schemaVersion: 1,
  status: "approved",
  jurisdictions: ["NG"],
  organizationTypes: ["ngo"],
  custodyModel: "non-custodial",
  supportedTokenContractIds: [contractId],
  recordRetentionDays: 365,
  termsUrl: "https://stelloc.example/terms",
  privacyUrl: "https://stelloc.example/privacy",
  approvals: [
    "qualified_counsel",
    "product_owner",
    "security_lead",
    "compliance_owner",
    "treasury_owner",
  ].map((role) => ({
    role,
    approver: "Named reviewer",
    approvedAt: "2026-12-08T00:00:00Z",
    evidenceUrl: "https://example.org/evidence",
    evidenceSha256: "a".repeat(64),
  })),
};
const eligibility = [
  {
    organizationId,
    jurisdiction: "NG",
    organizationType: "ngo",
    approvedBy: "Named legal owner",
    approvedAt: "2026-12-08T00:00:00Z",
    evidenceUrl: "https://example.org/org-signoff",
    termsVersion: "2026-12",
    privacyVersion: "2026-12",
    disclosureVersion: "2026-12",
  },
];
const config = {
  NODE_ENV: "test",
  HOST: "127.0.0.1",
  PORT: 3000,
  LOG_LEVEL: "fatal",
  STELLOC_NETWORK_MODE: "testnet",
  STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
  STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  STELLOC_VAULT_CONTRACT_ID: contractId,
  STELLOC_EVENT_START_LEDGER: 1,
  STELLOC_RELEASE_POLICY_JSON: JSON.stringify(policy),
  STELLOC_COMPLIANCE_ELIGIBILITY_JSON: JSON.stringify(eligibility),
} as AppConfig;

test("PostgreSQL migrations, tenant constraints, privacy and compliance execute against a real database", async () => {
  try {
    // This reset is deliberately restricted to a disposable stelloc_test database.
    await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
    await pool.query("CREATE SCHEMA public");
    const applied = await applyMigrations(pool);
    assert.deepEqual(applied, await requiredMigrations());
    await verifyMigrations(pool);
    assert.deepEqual(await applyMigrations(pool), []);

    await pool.query(
      "INSERT INTO organizations (id,name) VALUES ($1,'Alpha'),($2,'Beta')",
      [organizationId, anotherOrganizationId],
    );
    await pool.query(
      "INSERT INTO members (id,organization_id,stellar_address,display_name) VALUES ($1,$4,'GADMIN','Admin'),($2,$4,'GSUBJECT','Subject'),($3,$5,'GOTHER','Other')",
      [
        adminId,
        subjectId,
        otherMemberId,
        organizationId,
        anotherOrganizationId,
      ],
    );
    await pool.query(
      "INSERT INTO member_roles (organization_id,member_id,role) VALUES ($1,$2,'organization_admin')",
      [organizationId, adminId],
    );

    await assert.rejects(
      pool.query(
        "INSERT INTO members (id,organization_id,stellar_address,display_name) VALUES ($1,$2,'GSUBJECT','Duplicate')",
        [randomUUID(), organizationId],
      ),
      { code: "23505" },
    );
    await assert.rejects(
      pool.query(
        "INSERT INTO member_roles (organization_id,member_id,role) VALUES ($1,$2,'requester')",
        [organizationId, otherMemberId],
      ),
      { code: "23503" },
    );
    await assert.rejects(
      pool.query(
        "INSERT INTO wallet_transaction_submissions (idempotency_key,transaction_hash,submission_status,confirmation_state) VALUES ($1,'hash','PENDING','invalid')",
        [randomUUID()],
      ),
      { code: "23514" },
    );

    // A failed transaction must roll back both the row and the attempted role.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "INSERT INTO member_roles (organization_id,member_id,role) VALUES ($1,$2,'requester')",
        [organizationId, subjectId],
      );
      await assert.rejects(
        client.query(
          "INSERT INTO member_roles (organization_id,member_id,role) VALUES ($1,$2,'requester')",
          [organizationId, subjectId],
        ),
        { code: "23505" },
      );
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    const rolledBack = await pool.query(
      "SELECT 1 FROM member_roles WHERE member_id = $1",
      [subjectId],
    );
    assert.equal(rolledBack.rowCount, 0);

    const organizations = new PostgresOrganizationRepository(pool);
    const compliance = new ComplianceService(pool, organizations, config);
    await assert.rejects(
      compliance.requireAllowed(principal),
      (error: unknown) =>
        error instanceof ComplianceError &&
        error.code === "COMPLIANCE_ATTESTATION_REQUIRED",
    );
    await assert.rejects(
      compliance.accept(principal, {
        termsAccepted: true,
        privacyAccepted: false,
        nonCustodialAccepted: true,
      }),
      (error: unknown) =>
        error instanceof ComplianceError &&
        error.code === "DISCLOSURE_ACCEPTANCE_REQUIRED",
    );
    const secured = {
      ...config,
      STELLOC_ACCESS_TOKENS: JSON.stringify([
        { organizationId, memberId: adminId, token: "integration-admin-token" },
        {
          organizationId,
          memberId: subjectId,
          token: "integration-subject-token",
        },
      ]),
    };
    const access = new AccessControl(secured);
    const apiPrivacy = new PrivacyService(pool, organizations, 30, 2555);
    const api = buildApp(secured, {
      accessControl: access,
      organizationStore: organizations,
      vaultTenantAccess: async () => true,
      compliance,
      readiness: async () => {
        await pool.query("SELECT 1");
      },
    });
    registerComplianceRoutes(api, access, compliance);
    registerPrivacyRoutes(api, access, apiPrivacy);
    const headers = {
      authorization: "Bearer integration-admin-token",
      "x-stelloc-organization-id": organizationId,
    };
    const blocked = await api.inject({
      method: "POST",
      url: "/v1/vault/transactions",
      headers,
      payload: {
        action: "approve-payment",
        sourceAccount:
          "GB6EJKARUFK3MOVF76LFGPM26TZVH5T5AAXK6Q2PHTZADLHRCB74D5HJ",
        paymentId: "1",
      },
    });
    assert.equal(blocked.statusCode, 403);
    assert.equal(blocked.json().error.code, "COMPLIANCE_ATTESTATION_REQUIRED");
    const consent = await api.inject({
      method: "POST",
      url: "/v1/compliance/accept",
      headers,
      payload: {
        termsAccepted: true,
        privacyAccepted: true,
        nonCustodialAccepted: true,
      },
    });
    assert.equal(consent.statusCode, 201);
    const noProvider = await api.inject({
      method: "POST",
      url: "/v1/vault/transactions",
      headers,
      payload: {
        action: "approve-payment",
        sourceAccount:
          "GB6EJKARUFK3MOVF76LFGPM26TZVH5T5AAXK6Q2PHTZADLHRCB74D5HJ",
        paymentId: "1",
      },
    });
    assert.ok([403, 503].includes(noProvider.statusCode));
    const scopedExport = await api.inject({
      method: "GET",
      url: "/v1/privacy/export",
      headers,
    });
    assert.equal(scopedExport.statusCode, 200);
    assert.equal(scopedExport.json().members.length, 2);
    assert.equal(scopedExport.headers["cache-control"], "no-store");
    const requestSubmitted = await api.inject({
      method: "POST",
      url: "/v1/privacy/requests",
      headers: {
        authorization: "Bearer integration-subject-token",
        "x-stelloc-organization-id": organizationId,
      },
      payload: { type: "export" },
    });
    assert.equal(requestSubmitted.statusCode, 201);
    await api.close();
    await compliance.requireAllowed(principal);
    assert.equal(
      (await pool.query("SELECT 1 FROM compliance_evidence_events")).rowCount,
      1,
    );
    const revised = new ComplianceService(pool, organizations, {
      ...config,
      STELLOC_RELEASE_POLICY_JSON: JSON.stringify({
        ...policy,
        recordRetentionDays: 366,
      }),
    });
    await assert.rejects(
      revised.requireAllowed(principal),
      (error: unknown) =>
        error instanceof ComplianceError &&
        error.code === "COMPLIANCE_ATTESTATION_REQUIRED",
    );

    const privacy = new PrivacyService(pool, organizations, 30, 2555);
    const exportBefore = await privacy.exportOrganization(principal);
    assert.equal(exportBefore.members.length, 2);
    assert.ok(
      (
        await pool.query(
          "SELECT 1 FROM privacy_operations WHERE operation = 'export'",
        )
      ).rowCount! >= 2,
    );
    assert.ok(
      exportBefore.members.every(
        (member: { organization_id: string }) =>
          member.organization_id === organizationId,
      ),
    );
    assert.deepEqual(exportBefore.excluded, [
      "vault_audit_events",
      "wallet_transaction_submissions",
    ]);
    const deletionRequestId = await privacy.submitRequest(
      { organizationId, memberId: subjectId },
      "delete",
    );
    const queue = await privacy.listRequests(principal);
    assert.equal(queue.length, 2);
    assert.equal(
      queue.find((row: { id: string }) => row.id === deletionRequestId)?.status,
      "pending",
    );
    await assert.rejects(
      privacy.processRequest(principal, {
        requestId: deletionRequestId,
        ownerMemberId: adminId,
        status: "completed",
        evidenceUrl: "https://example.org/proof-of-erasure",
      }),
      (error: unknown) =>
        error instanceof PrivacyError && error.code === "DELETION_NOT_EXECUTED",
    );
    await privacy.processRequest(principal, {
      requestId: deletionRequestId,
      ownerMemberId: adminId,
      status: "in_review",
    });
    const holdId = await privacy.addHold(
      principal,
      subjectId,
      "Pending compliance investigation",
    );
    await assert.rejects(
      privacy.anonymizeMember(principal, subjectId),
      (error: unknown) =>
        error instanceof PrivacyError && error.code === "LEGAL_HOLD_ACTIVE",
    );
    await privacy.releaseHold(principal, holdId);
    await privacy.anonymizeMember(principal, subjectId);
    await privacy.processRequest(principal, {
      requestId: deletionRequestId,
      ownerMemberId: adminId,
      status: "completed",
      evidenceUrl: "https://example.org/proof-of-erasure",
    });
    const completed = await privacy.listRequests(principal);
    assert.equal(
      completed.find((item: { id: string }) => item.id === deletionRequestId)
        ?.status,
      "completed",
    );
    await assert.rejects(
      privacy.processRequest(principal, {
        requestId: deletionRequestId,
        ownerMemberId: adminId,
        status: "in_review",
      }),
      (error: unknown) =>
        error instanceof PrivacyError &&
        error.code === "PRIVACY_REQUEST_FINALIZED",
    );
    const erased = await pool.query<{
      display_name: string;
      stellar_address: string;
      deleted_at: Date;
    }>(
      "SELECT display_name,stellar_address,deleted_at FROM members WHERE id = $1",
      [subjectId],
    );
    assert.equal(erased.rows[0]?.display_name, "Deleted member");
    assert.ok(erased.rows[0]?.stellar_address.startsWith("deleted:"));
    assert.ok(erased.rows[0]?.deleted_at);
    await assert.rejects(
      privacy.anonymizeMember(principal, adminId),
      (error: unknown) =>
        error instanceof PrivacyError &&
        error.code === "SELF_DELETION_FORBIDDEN",
    );
    await assert.rejects(
      privacy.anonymizeMember(principal, otherMemberId),
      (error: unknown) =>
        error instanceof PrivacyError && error.code === "MEMBER_NOT_FOUND",
    );
    const retained = await privacy.runRetention(principal);
    assert.equal(retained, 0);
    assert.ok(
      (await pool.query("SELECT 1 FROM privacy_operations")).rowCount! >= 4,
    );
  } catch (error) {
    await mkdir("integration/artifacts", { recursive: true });
    await writeFile(
      "integration/artifacts/postgres-failure.json",
      JSON.stringify(
        {
          error: String(error),
          stack: error instanceof Error ? error.stack : null,
        },
        null,
        2,
      ),
    );
    throw error;
  } finally {
    await pool.end();
  }
});
