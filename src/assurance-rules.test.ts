import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { Account } from "@stellar/stellar-sdk";
import type { Pool } from "pg";

import { AccessControl, AccessControlError } from "./access-control.js";
import {
  ComplianceError,
  ComplianceService,
  parseLegalEligibility,
} from "./compliance.js";
import type { AppConfig } from "./config.js";
import { OrganizationRepository } from "./organizations.js";
import { PrivacyError, PrivacyService } from "./privacy.js";
import {
  VaultTransactionError,
  VaultTransactionService,
} from "./vault-transaction-service.js";

const org = "9a86f1b9-71b8-4e1f-b50d-3fd2d7310c54";
const actor = "5e84b3b3-7345-49d2-bd65-4712e0f165aa";
const contractId = "CDCBXLMB3SEFBLAOVKCFTLXV53A2MAUDD2WQ2SHLLN5WMAY4ARRPBPRF";
const source = "GB6EJKARUFK3MOVF76LFGPM26TZVH5T5AAXK6Q2PHTZADLHRCB74D5HJ";
const config: AppConfig = {
  NODE_ENV: "test",
  HOST: "127.0.0.1",
  PORT: 3000,
  LOG_LEVEL: "fatal",
  STELLOC_NETWORK_MODE: "testnet",
  STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
  STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  STELLOC_VAULT_CONTRACT_ID: contractId,
  STELLOC_EVENT_START_LEDGER: 1,
};
const principal = { organizationId: org, memberId: actor };
const orgs = new OrganizationRepository();
orgs.addOrganization({ id: org, name: "Example" });
orgs.addMember({
  id: actor,
  organizationId: org,
  displayName: "Admin",
  stellarAddress: source,
});
orgs.grantRole(actor, "organization_admin");

test("rejects cross-tenant tokens before entering a protected workflow", async () => {
  const access = new AccessControl({
    ...config,
    STELLOC_ACCESS_TOKENS: JSON.stringify([
      { token: "secret-test-token", organizationId: org, memberId: actor },
    ]),
  });
  await assert.rejects(
    () => access.authenticate("Bearer secret-test-token", randomUUID()),
    (error: unknown) =>
      error instanceof AccessControlError &&
      error.code === "TENANT_SCOPE_FORBIDDEN",
  );
  await assert.rejects(
    () => access.authenticate("Bearer incorrect-token", org),
    (error: unknown) =>
      error instanceof AccessControlError &&
      error.code === "INVALID_ACCESS_TOKEN",
  );
  assert.deepEqual(
    await access.authenticate("Bearer secret-test-token", org),
    principal,
  );
});

test("rejects malformed and duplicate legal eligibility evidence", () => {
  assert.throws(() => parseLegalEligibility("not JSON"));
  const evidence = {
    organizationId: org,
    jurisdiction: "NG",
    organizationType: "ngo",
    approvedBy: "Compliance reviewer",
    approvedAt: "2026-12-08T00:00:00Z",
    evidenceUrl: "https://example.org/evidence",
    termsVersion: "1",
    privacyVersion: "1",
    disclosureVersion: "1",
  };
  assert.equal(parseLegalEligibility(JSON.stringify([evidence])).length, 1);
  assert.throws(() =>
    parseLegalEligibility(JSON.stringify([evidence, evidence])),
  );
});

test("a role in one organization cannot authorize privacy work for a different tenant", async () => {
  const db = {
    connect: async () => {
      throw new Error("should not connect");
    },
  } as unknown as Pool;
  const privacy = new PrivacyService(db, orgs);
  await assert.rejects(
    privacy.exportOrganization({
      organizationId: randomUUID(),
      memberId: actor,
    }),
    (error: unknown) =>
      error instanceof PrivacyError &&
      error.code === "ORGANIZATION_ADMIN_REQUIRED",
  );
});

test("compliance denies payment if legal eligibility is missing or policy is unapproved", async () => {
  const db = { query: async () => ({ rows: [] }) } as unknown as Pool;
  const withoutApproval = new ComplianceService(db, orgs, config);
  await assert.rejects(
    withoutApproval.requireAllowed(principal),
    (error: unknown) =>
      error instanceof ComplianceError &&
      error.code === "ORGANIZATION_NOT_ELIGIBLE",
  );
});

test("compliance detects stale acceptance following a policy update", async () => {
  const approved = {
    schemaVersion: 1,
    status: "approved",
    jurisdictions: ["NG"],
    organizationTypes: ["ngo"],
    custodyModel: "non-custodial",
    supportedTokenContractIds: [contractId],
    recordRetentionDays: 365,
    termsUrl: "https://example.org/terms",
    privacyUrl: "https://example.org/privacy",
    approvals: [
      "qualified_counsel",
      "product_owner",
      "security_lead",
      "compliance_owner",
      "treasury_owner",
    ].map((role) => ({
      role,
      approver: "Reviewer",
      approvedAt: "2026-12-08T00:00:00Z",
      evidenceUrl: "https://example.org/signoff",
      evidenceSha256: "a".repeat(64),
    })),
  };
  const value = JSON.stringify(approved);
  const db = {
    query: async () => ({ rows: [{ policy_sha256: "0".repeat(64) }] }),
  } as unknown as Pool;
  const compliance = new ComplianceService(db, orgs, {
    ...config,
    STELLOC_RELEASE_POLICY_JSON: value,
    STELLOC_COMPLIANCE_ELIGIBILITY_JSON: JSON.stringify([
      {
        organizationId: org,
        jurisdiction: "NG",
        organizationType: "ngo",
        approvedBy: "Counsel",
        approvedAt: "2026-12-08T00:00:00Z",
        evidenceUrl: "https://example.org/signoff",
        termsVersion: "1",
        privacyVersion: "1",
        disclosureVersion: "1",
      },
    ]),
  });
  await assert.rejects(
    compliance.requireAllowed(principal),
    (error: unknown) =>
      error instanceof ComplianceError &&
      error.code === "COMPLIANCE_ATTESTATION_REQUIRED",
  );
  assert.notEqual(
    createHash("sha256").update(value).digest("hex"),
    "0".repeat(64),
  );
});

test("privacy operations reject non-admins and self-anonymization without touching storage", async () => {
  const db = {
    connect: async () => {
      throw new Error("must not connect");
    },
  } as unknown as Pool;
  const privacy = new PrivacyService(db, orgs);
  const stranger = { organizationId: org, memberId: randomUUID() };
  await assert.rejects(
    privacy.exportOrganization(stranger),
    (error: unknown) =>
      error instanceof PrivacyError &&
      error.code === "ORGANIZATION_ADMIN_REQUIRED",
  );
  await assert.rejects(
    privacy.anonymizeMember(principal, actor),
    (error: unknown) =>
      error instanceof PrivacyError && error.code === "SELF_DELETION_FORBIDDEN",
  );
});

test("contract rule failures do not expose RPC error payloads", async () => {
  const vault = new VaultTransactionService(config, {
    getAccount: async () => new Account(source, "1"),
    prepareTransaction: async () => {
      throw new Error(
        "HostError: Error(Contract, #9); do not return sensitive simulator details",
      );
    },
  });
  await assert.rejects(
    vault.prepare({
      action: "request-payment",
      sourceAccount: source,
      allocationId: "1",
      recipient: source,
      amount: "1000",
      referenceHex: "aa".repeat(32),
    }),
    (error: unknown) =>
      error instanceof VaultTransactionError &&
      error.code === "PAYMENT_LIMIT_EXCEEDED" &&
      !error.message.includes("sensitive"),
  );
});
