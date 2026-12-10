import { createHmac } from "node:crypto";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  auditBundleIssueCodes,
  verifyAuditBundle,
  type AuditBundleVerificationReport,
} from "./audit-bundle-verifier.js";
import { canonical } from "./immutable-audit.js";
import {
  formatVerificationReport,
  parseVerificationArguments,
  runVerificationCli,
  verificationCliUsage,
  verificationExitCodes,
} from "./verify-audit-bundle.js";

const signingKey = "test-audit-signing-key-with-32-characters";
const fixtureUrl = (name: string) =>
  new URL(`../test/fixtures/audit-bundles/${name}`, import.meta.url);
const fixturePath = (name: string) => fileURLToPath(fixtureUrl(name));

async function loadFixture(name: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(fixtureUrl(name), "utf8")) as Record<
    string,
    unknown
  >;
}

function issueCodes(report: AuditBundleVerificationReport): string[] {
  return report.issues.map((issue) => issue.code);
}

function signManifest(
  manifest: Record<string, unknown>,
  key = signingKey,
): string {
  return createHmac("sha256", key).update(canonical(manifest)).digest("hex");
}

test("a complete organization-scope export verifies offline", async () => {
  const report = verifyAuditBundle(
    await loadFixture("valid-organization-scope.json"),
    signingKey,
  );
  assert.equal(report.ok, true);
  assert.deepEqual(report.issues, []);
  assert.equal(report.reportVersion, 1);
  assert.equal(report.scope, "organization");
  assert.equal(report.recordCount, 5);
  assert.equal(report.signatureVerified, true);
  assert.equal(report.recordHashesVerified, true);
  assert.equal(report.chainVerified, true);
  assert.equal(report.chainHeadVerified, true);
  assert.equal(report.scopeVerified, true);
  assert.deepEqual(Object.keys(report).sort(), [
    "chainHeadVerified",
    "chainVerified",
    "issues",
    "ok",
    "recordCount",
    "recordHashesVerified",
    "reportVersion",
    "scope",
    "scopeVerified",
    "signatureVerified",
  ]);
});

test("a filtered own_events export verifies while stating its chain limits", async () => {
  const report = verifyAuditBundle(
    await loadFixture("valid-own-events-scope.json"),
    signingKey,
  );
  assert.equal(report.ok, true);
  assert.equal(report.scope, "own_events");
  assert.equal(report.recordCount, 3);
  assert.equal(report.signatureVerified, true);
  assert.equal(report.chainVerified, true);
  assert.equal(report.chainHeadVerified, false);
  assert.equal(report.scopeVerified, true);
});

test("an empty organization chain anchored at genesis verifies", () => {
  const manifest = {
    schemaVersion: 1,
    organizationId: "f00dc82f-36eb-46cb-a12c-a12d92c140d2",
    requestedBy: "10e821fd-82b9-4abe-84d7-1f1453ad47bd",
    scope: "organization",
    exportedAt: "2026-12-02T09:00:00.000Z",
    verifiedChainHead: "0".repeat(64),
    records: [],
  };
  const report = verifyAuditBundle(
    {
      ...manifest,
      signatureAlgorithm: "HMAC-SHA256",
      signature: signManifest(manifest),
      integrityVerified: true,
    },
    signingKey,
  );
  assert.equal(report.ok, true);
  assert.equal(report.recordCount, 0);
  assert.equal(report.chainHeadVerified, true);
});

test("each tampered fixture fails with its stable diagnostic", async () => {
  const cases: Array<[string, string]> = [
    [
      "tampered-missing-record.json",
      auditBundleIssueCodes.chainSequenceInvalid,
    ],
    [
      "tampered-reordered-records.json",
      auditBundleIssueCodes.chainOrderInvalid,
    ],
    ["tampered-duplicated-record.json", auditBundleIssueCodes.recordDuplicate],
    ["tampered-modified-record.json", auditBundleIssueCodes.recordHashMismatch],
    ["tampered-cross-tenant.json", auditBundleIssueCodes.crossTenantRecord],
    [
      "tampered-own-events-actor.json",
      auditBundleIssueCodes.scopeActorMismatch,
    ],
    ["tampered-signature.json", auditBundleIssueCodes.signatureMismatch],
  ];
  for (const [name, expected] of cases) {
    const report = verifyAuditBundle(await loadFixture(name), signingKey);
    assert.equal(report.ok, false, `${name} must not verify`);
    assert.ok(
      issueCodes(report).includes(expected),
      `${name} must report ${expected}, got ${issueCodes(report).join(",")}`,
    );
    assert.equal(
      report.signatureVerified,
      name !== "tampered-signature.json",
      `${name} signature expectation`,
    );
  }
});

test("cross-tenant and record-content tampering fail without breaking the seal", async () => {
  const crossTenant = verifyAuditBundle(
    await loadFixture("tampered-cross-tenant.json"),
    signingKey,
  );
  assert.equal(crossTenant.signatureVerified, true);
  assert.equal(crossTenant.chainVerified, true);
  assert.equal(crossTenant.scopeVerified, false);

  const modified = verifyAuditBundle(
    await loadFixture("tampered-modified-record.json"),
    signingKey,
  );
  assert.equal(modified.signatureVerified, true);
  assert.equal(modified.recordHashesVerified, false);
  assert.equal(modified.chainVerified, true);
});

test("the verifier rejects broken manifests and record shapes", async () => {
  const valid = await loadFixture("valid-organization-scope.json");
  const cases: Array<[Record<string, unknown>, string, string | undefined]> = [
    [
      { ...valid, schemaVersion: 2 },
      auditBundleIssueCodes.schemaVersionUnsupported,
      "schemaVersion",
    ],
    [
      { ...valid, scope: "everything" },
      auditBundleIssueCodes.scopeUnsupported,
      "scope",
    ],
    [
      { ...valid, signatureAlgorithm: "none" },
      auditBundleIssueCodes.signatureAlgorithmUnsupported,
      "signatureAlgorithm",
    ],
    [
      { ...valid, organizationId: "" },
      auditBundleIssueCodes.manifestFieldInvalid,
      "organizationId",
    ],
    [
      { ...valid, verifiedChainHead: "abc" },
      auditBundleIssueCodes.manifestFieldInvalid,
      "verifiedChainHead",
    ],
    [
      { ...valid, records: "none" },
      auditBundleIssueCodes.manifestFieldInvalid,
      "records",
    ],
    [
      { ...valid, integrityVerified: false },
      auditBundleIssueCodes.manifestFieldInvalid,
      "integrityVerified",
    ],
    [
      { ...valid, extra: true },
      auditBundleIssueCodes.manifestFieldInvalid,
      "extra",
    ],
    [
      { ...valid, signature: "abcd" },
      auditBundleIssueCodes.signatureMalformed,
      "signature",
    ],
  ];
  for (const [bundle, code, field] of cases) {
    const report = verifyAuditBundle(bundle, signingKey);
    assert.equal(report.ok, false);
    assert.ok(
      report.issues.some(
        (issue) => issue.code === code && issue.field === field,
      ),
      `expected ${code}/${field} in ${issueCodes(report).join(",")}`,
    );
  }
});

test("invalid records are reported without trusting their contents", async () => {
  const valid = await loadFixture("valid-organization-scope.json");
  const records = (valid.records as Array<Record<string, unknown>>).map(
    (record) => ({ ...record }),
  );
  records[1]!.sequence = "2";
  const malformed = verifyAuditBundle({ ...valid, records }, signingKey);
  assert.equal(malformed.ok, false);
  assert.equal(malformed.recordHashesVerified, false);
  assert.ok(
    malformed.issues.some(
      (issue) =>
        issue.code === auditBundleIssueCodes.recordInvalid &&
        issue.field === "sequence",
    ),
  );

  const extraField = records.map((record) => ({ ...record }));
  extraField[0]!.extra = "x";
  const unexpected = verifyAuditBundle(
    { ...valid, records: extraField },
    signingKey,
  );
  assert.ok(
    unexpected.issues.some(
      (issue) =>
        issue.code === auditBundleIssueCodes.recordInvalid &&
        issue.field === "extra",
    ),
  );
});

test("a nonzero or mismatched chain head never verifies", async () => {
  const valid = await loadFixture("valid-organization-scope.json");
  const report = verifyAuditBundle(
    { ...valid, verifiedChainHead: "a".repeat(64) },
    signingKey,
  );
  assert.equal(report.ok, false);
  assert.equal(report.chainVerified, false);
  assert.equal(report.chainHeadVerified, false);
  assert.ok(
    issueCodes(report).includes(auditBundleIssueCodes.chainHeadMismatch),
  );
});

test("the wrong key or a missing key fails closed", async () => {
  const valid = await loadFixture("valid-organization-scope.json");
  const report = verifyAuditBundle(
    valid,
    "another-test-audit-signing-key-of-32-chars",
  );
  assert.equal(report.ok, false);
  assert.equal(report.signatureVerified, false);
  assert.ok(
    issueCodes(report).includes(auditBundleIssueCodes.signatureMismatch),
  );
  assert.throws(
    () => verifyAuditBundle(valid, "too-short"),
    /at least 32 characters/,
  );
});

test("non-object bundles are rejected", () => {
  for (const bundle of [null, [], "bundle", 42])
    assert.equal(
      issueCodes(verifyAuditBundle(bundle, signingKey)).includes(
        auditBundleIssueCodes.notAnObject,
      ),
      true,
    );
});

test("reports never include hidden record payload fields", async () => {
  const report = verifyAuditBundle(
    await loadFixture("tampered-modified-record.json"),
    signingKey,
  );
  const serialized = JSON.stringify(report);
  for (const secret of [
    "synthetic-payment",
    "synthetic-allocation",
    "targetMemberId",
    "f00dc82f-36eb-46cb-a12c-a12d92c140d2",
    "10e821fd-82b9-4abe-84d7-1f1453ad47bd",
  ])
    assert.equal(
      serialized.includes(secret),
      false,
      `report must not echo ${secret}`,
    );
});

test("human output distinguishes verified and failing bundles", async () => {
  const passing = formatVerificationReport(
    verifyAuditBundle(
      await loadFixture("valid-organization-scope.json"),
      signingKey,
    ),
  );
  assert.match(passing, /^Stelloc audit bundle verification: PASS$/m);
  assert.match(passing, /^chain head: verified$/m);

  const failing = formatVerificationReport(
    verifyAuditBundle(await loadFixture("tampered-signature.json"), signingKey),
  );
  assert.match(failing, /^Stelloc audit bundle verification: FAIL$/m);
  assert.match(failing, /- SIGNATURE_MISMATCH: /);
  assert.equal(failing.includes("synthetic"), false);

  const filtered = formatVerificationReport(
    verifyAuditBundle(
      await loadFixture("valid-own-events-scope.json"),
      signingKey,
    ),
  );
  assert.match(filtered, /filtered own_events export/);
});

test("CLI arguments and exit codes are stable", async () => {
  assert.deepEqual(parseVerificationArguments(["bundle.json", "--json"]), {
    bundlePath: "bundle.json",
    json: true,
    keyFile: undefined,
    help: false,
  });
  assert.throws(
    () => parseVerificationArguments([]),
    /audit bundle path is required/,
  );
  assert.throws(
    () => parseVerificationArguments(["a.json", "b.json"]),
    /exactly one audit bundle path/,
  );
  assert.throws(
    () => parseVerificationArguments(["--nope", "a.json"]),
    /unknown option/,
  );
  assert.deepEqual(parseVerificationArguments(["--help"]), {
    bundlePath: "",
    json: false,
    keyFile: undefined,
    help: true,
  });

  const env = { STELLOC_AUDIT_SIGNING_KEY: signingKey };
  const passing = await runVerificationCli(
    [fixturePath("valid-organization-scope.json")],
    env,
  );
  assert.equal(passing.exitCode, verificationExitCodes.ok);
  assert.match(passing.stdout, /verification: PASS/);
  assert.equal(passing.stderr, "");

  const failing = await runVerificationCli(
    [fixturePath("tampered-missing-record.json")],
    env,
  );
  assert.equal(failing.exitCode, verificationExitCodes.failed);
  assert.match(failing.stdout, /CHAIN_SEQUENCE_INVALID/);

  const machine = await runVerificationCli(
    [fixturePath("valid-own-events-scope.json"), "--json"],
    env,
  );
  assert.equal(machine.exitCode, verificationExitCodes.ok);
  const parsed = JSON.parse(machine.stdout) as AuditBundleVerificationReport;
  assert.equal(parsed.reportVersion, 1);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.scope, "own_events");

  const withoutKey = await runVerificationCli(
    [fixturePath("valid-organization-scope.json")],
    {},
  );
  assert.equal(withoutKey.exitCode, verificationExitCodes.usage);
  assert.match(withoutKey.stderr, /STELLOC_AUDIT_SIGNING_KEY/);

  const missing = await runVerificationCli([fixturePath("missing.json")], env);
  assert.equal(missing.exitCode, verificationExitCodes.usage);

  const help = await runVerificationCli(["--help"], env);
  assert.equal(help.exitCode, verificationExitCodes.ok);
  assert.equal(help.stdout, verificationCliUsage);
});
