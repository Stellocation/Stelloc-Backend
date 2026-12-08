import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  ConfigurationError,
  readConfig,
  STELLAR_MAINNET_PASSPHRASE,
} from "./config.js";
import {
  requiredReleaseApprovalRoles,
  requiredReleaseGates,
} from "./mainnet-release.js";

const validEnvironment = {
  STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
  STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  STELLOC_VAULT_CONTRACT_ID:
    "CDCBXLMB3SEFBLAOVKCFTLXV53A2MAUDD2WQ2SHLLN5WMAY4ARRPBPRF",
};

const approvedPolicyJson = JSON.stringify({
  schemaVersion: 1,
  status: "approved",
  jurisdictions: ["NG"],
  organizationTypes: ["ngo", "government"],
  custodyModel: "non-custodial",
  supportedTokenContractIds: [
    "CDCBXLMB3SEFBLAOVKCFTLXV53A2MAUDD2WQ2SHLLN5WMAY4ARRPBPRF",
  ],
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
    approver: `Test ${role}`,
    approvedAt: "2026-12-06T12:00:00.000Z",
    evidenceUrl: `https://records.example/${role}`,
    evidenceSha256: "a".repeat(64),
  })),
});

const approvedReleaseJson = JSON.stringify({
  schemaVersion: 1,
  releaseId: "stelloc-2026-12-mainnet",
  status: "APPROVED_FOR_MAINNET",
  backendRevision: "b".repeat(40),
  vaultContractId: "CDCBXLMB3SEFBLAOVKCFTLXV53A2MAUDD2WQ2SHLLN5WMAY4ARRPBPRF",
  contractWasmSha256: "c".repeat(64),
  legalPolicySha256: createHash("sha256")
    .update(approvedPolicyJson)
    .digest("hex"),
  frontendOrigins: ["https://app.example.org"],
  budget: {
    quotedAt: "2026-12-06T12:00:00.000Z",
    validUntil: "2027-01-06T12:00:00.000Z",
    currency: "USD",
    xlmUsdRate: 0.25,
    stellarBaseReserveXlm: 0.5,
    estimatedOneTimeReserveXlm: 10,
    estimatedMonthlyFeesXlm: 2,
    rpcMonthlyUsd: 25,
    databaseMonthlyUsd: 20,
    backendHostingMonthlyUsd: 10,
    frontendHostingMonthlyUsd: 0,
    monitoringMonthlyUsd: 10,
    contingencyMonthlyUsd: 15,
    approvedMonthlyUsdCap: 100,
    approvedOneTimeXlmCap: 25,
    assumptionsUrl: "https://records.example/budget",
  },
  rollback: {
    planUrl: "https://records.example/rollback",
    planSha256: "e".repeat(64),
    testedAt: "2026-12-06T12:00:00.000Z",
  },
  evidence: requiredReleaseGates.map((gate) => ({
    id: `evidence-${gate}`,
    gate,
    owner: `Test ${gate}`,
    approvedAt: "2026-12-06T12:00:00.000Z",
    url: `https://records.example/gates/${gate}`,
    sha256: "f".repeat(64),
  })),
  approvals: requiredReleaseApprovalRoles.map((role) => ({
    role,
    approver: `Test ${role}`,
    approvedAt: "2026-12-06T12:00:00.000Z",
    evidenceUrl: `https://records.example/approvals/${role}`,
    evidenceSha256: "1".repeat(64),
  })),
  escalationContacts: [
    "security",
    "platform_on_call",
    "incident_commander",
    "treasury",
  ].map((role) => ({
    role,
    owner: `Test ${role}`,
    privateContactReference: `https://records.example/contacts/${role}`,
  })),
});

test("reads a valid configuration and applies safe local defaults", () => {
  assert.deepEqual(readConfig(validEnvironment), {
    NODE_ENV: "development",
    HOST: "127.0.0.1",
    PORT: 3000,
    LOG_LEVEL: "info",
    STELLOC_NETWORK_MODE: "testnet",
    STELLOC_EVENT_START_LEDGER: 1,
    ...validEnvironment,
  });
});

test("reports missing Stellar configuration", () => {
  assert.throws(
    () => readConfig({}),
    (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.match(error.issues.join("\n"), /STELLAR_RPC_URL/);
      assert.match(error.issues.join("\n"), /STELLAR_NETWORK_PASSPHRASE/);
      assert.match(error.issues.join("\n"), /STELLOC_VAULT_CONTRACT_ID/);
      return true;
    },
  );
});

test("rejects Testnet configuration when Mainnet is requested", () => {
  assert.throws(
    () =>
      readConfig({
        ...validEnvironment,
        NODE_ENV: "production",
        STELLOC_NETWORK_MODE: "mainnet",
        DATABASE_URL: "postgresql://user:password@db.example/stelloc",
        STELLOC_ACCESS_TOKENS:
          '[{"token":"not-a-real-secret","organizationId":"org","memberId":"member"}]',
        STELLOC_ALLOWED_ORIGINS: "https://app.example.org",
        STELLOC_METRICS_TOKEN: "a-secure-monitoring-token-with-32-characters",
        STELLOC_ALERT_WEBHOOK_URL: "https://alerts.example.org/stelloc",
        STELLOC_AUDIT_SIGNING_KEY:
          "a-long-dedicated-audit-signing-secret-key-for-tests",
      }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.match(error.issues.join("\n"), /Mainnet passphrase/);
      assert.match(error.issues.join("\n"), /Testnet RPC/);
      return true;
    },
  );
});

test("accepts explicit Mainnet production configuration", () => {
  const config = readConfig({
    ...validEnvironment,
    NODE_ENV: "production",
    STELLOC_NETWORK_MODE: "mainnet",
    STELLAR_RPC_URL: "https://soroban-rpc.mainnet.example",
    STELLAR_NETWORK_PASSPHRASE: STELLAR_MAINNET_PASSPHRASE,
    DATABASE_URL: "postgresql://user:password@db.example/stelloc",
    STELLOC_ACCESS_TOKENS:
      '[{"token":"not-a-real-secret","organizationId":"org","memberId":"member"}]',
    STELLOC_ALLOWED_ORIGINS: "https://app.example.org",
    STELLOC_METRICS_TOKEN: "a-secure-monitoring-token-with-32-characters",
    STELLOC_ALERT_WEBHOOK_URL: "https://alerts.example.org/stelloc",
    STELLOC_AUDIT_SIGNING_KEY:
      "a-long-dedicated-audit-signing-secret-key-for-tests",
    STELLOC_RELEASE_POLICY_JSON: approvedPolicyJson,
    STELLOC_MAINNET_RELEASE_JSON: approvedReleaseJson,
    STELLOC_BACKEND_REVISION: "b".repeat(40),
    STELLOC_CONTRACT_WASM_SHA256: "c".repeat(64),
  });
  assert.equal(config.NODE_ENV, "production");
});

test("keeps a production deployment on Testnet unless Mainnet is explicit", () => {
  const config = readConfig({
    ...validEnvironment,
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://user:password@db.example/stelloc",
    STELLOC_ACCESS_TOKENS:
      '[{"token":"not-a-real-secret","organizationId":"org","memberId":"member"}]',
    STELLOC_ALLOWED_ORIGINS: "https://app.example.org",
    STELLOC_METRICS_TOKEN: "a-secure-monitoring-token-with-32-characters",
    STELLOC_ALERT_WEBHOOK_URL: "https://alerts.example.org/stelloc",
    STELLOC_AUDIT_SIGNING_KEY:
      "a-long-dedicated-audit-signing-secret-key-for-tests",
  });
  assert.equal(config.STELLOC_NETWORK_MODE, "testnet");
  assert.equal(config.NODE_ENV, "production");
});

test("requires an explicit browser origin allowlist in production", () => {
  assert.throws(() =>
    readConfig({
      ...validEnvironment,
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://user:password@db.example/stelloc",
      STELLOC_ACCESS_TOKENS: "[]",
      STELLOC_METRICS_TOKEN: "a-secure-monitoring-token-with-32-characters",
      STELLOC_ALERT_WEBHOOK_URL: "https://alerts.example.org/stelloc",
      STELLOC_AUDIT_SIGNING_KEY:
        "a-long-dedicated-audit-signing-secret-key-for-tests",
    }),
  );
});
test("rejects wildcard, path-bearing and insecure production CORS origins", () => {
  for (const origins of [
    "*",
    "https://app.example.org/path",
    "http://app.example.org",
  ]) {
    assert.throws(
      () =>
        readConfig({
          ...validEnvironment,
          NODE_ENV: "production",
          STELLOC_ALLOWED_ORIGINS: origins,
        }),
      (error: unknown) =>
        error instanceof ConfigurationError &&
        error.issues.some((issue) => issue.includes("STELLOC_ALLOWED_ORIGINS")),
    );
  }
});

test("rejects plaintext production OTLP endpoints", () => {
  assert.throws(
    () =>
      readConfig({
        ...validEnvironment,
        NODE_ENV: "production",
        STELLOC_OTLP_TRACES_URL: "http://collector.example/v1/traces",
      }),
    (error: unknown) =>
      error instanceof ConfigurationError &&
      error.issues.some((issue) => issue.includes("STELLOC_OTLP_TRACES_URL")),
  );
});
