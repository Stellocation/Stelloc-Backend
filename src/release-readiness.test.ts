import assert from "node:assert/strict";
import test from "node:test";
import { ReleaseBlocked, verifyReleaseReadiness } from "./release-readiness.js";

const revision = "a".repeat(40);
const reference = {
  reference: "https://example.com/evidence",
  capturedAt: "2026-12-08T09:00:00Z",
  sha256: "b".repeat(64),
};
const record = {
  schemaVersion: 1,
  environment: "testnet",
  revision,
  capturedAt: "2026-12-08T10:00:00Z",
  availability: 0.9995,
  p95LatencyMs: 220,
  indexerLagSeconds: 12,
  observedRequests: 1000,
  alertDeliveryVerified: true,
  smoke: reference,
  reconciliation: reference,
  reconciliationStatus: "matched",
  backupRestore: reference,
  incidentExercise: reference,
  dashboard: reference,
  testnetTransactionHashes: ["c".repeat(64)],
  criticalAlertsFiring: 0,
  owners: [
    "platform_on_call",
    "security_lead",
    "incident_commander",
    "treasury_owner",
    "communications_owner",
  ].map((role) => ({
    role,
    name: "Named " + role,
    contactReference: "https://example.com/contacts",
  })),
};
const now = new Date("2026-12-08T12:00:00Z");
test("allows complete and fresh Testnet evidence", () => {
  assert.equal(
    verifyReleaseReadiness(record, revision, now).environment,
    "testnet",
  );
});
test("blocks deployment on degraded SLO, stale evidence, missing contacts or conflicting commit", () => {
  for (const change of [
    { availability: 0.9 },
    { p95LatencyMs: 751 },
    { indexerLagSeconds: 61 },
    { criticalAlertsFiring: 1 },
    { owners: [] },
    { revision: "d".repeat(40) },
    { capturedAt: "2026-12-01T10:00:00Z" },
  ]) {
    assert.throws(
      () => verifyReleaseReadiness({ ...record, ...change }, revision, now),
      ReleaseBlocked,
    );
  }
});
test("Mainnet is blocked without independent external approval", () => {
  assert.throws(
    () =>
      verifyReleaseReadiness(
        { ...record, environment: "mainnet" },
        revision,
        now,
      ),
    /Release is blocked/,
  );
});
test("rejects missing proof and fabricated empty samples", () => {
  assert.throws(
    () =>
      verifyReleaseReadiness({ ...record, observedRequests: 0 }, revision, now),
    ReleaseBlocked,
  );
});
