import { createHmac, timingSafeEqual } from "node:crypto";

import { canonical, hashRecord } from "./immutable-audit.js";

export const auditBundleReportVersion = 1;
export const auditBundleSchemaVersion = 1;
export const auditBundleSignatureAlgorithm = "HMAC-SHA256";
export const auditBundleSigningKeyMinimumLength = 32;

const genesisHash = "0".repeat(64);
const sha256Pattern = /^[0-9a-f]{64}$/;
const auditBundleScopes = ["organization", "own_events"] as const;

export type AuditBundleScope = (typeof auditBundleScopes)[number];

export const auditBundleIssueCodes = {
  notAnObject: "NOT_AN_OBJECT",
  schemaVersionUnsupported: "SCHEMA_VERSION_UNSUPPORTED",
  scopeUnsupported: "SCOPE_UNSUPPORTED",
  signatureAlgorithmUnsupported: "SIGNATURE_ALGORITHM_UNSUPPORTED",
  manifestFieldInvalid: "MANIFEST_FIELD_INVALID",
  recordInvalid: "RECORD_INVALID",
  recordHashMismatch: "RECORD_HASH_MISMATCH",
  recordDuplicate: "RECORD_DUPLICATE",
  chainOrderInvalid: "CHAIN_ORDER_INVALID",
  chainSequenceInvalid: "CHAIN_SEQUENCE_INVALID",
  chainLinkMismatch: "CHAIN_LINK_MISMATCH",
  chainHeadMismatch: "CHAIN_HEAD_MISMATCH",
  crossTenantRecord: "CROSS_TENANT_RECORD",
  scopeActorMismatch: "SCOPE_ACTOR_MISMATCH",
  signatureMalformed: "SIGNATURE_MALFORMED",
  signatureMismatch: "SIGNATURE_MISMATCH",
} as const;

export interface AuditBundleIssue {
  code: string;
  message: string;
  recordIndex?: number;
  sequence?: number;
  field?: string;
}

export interface AuditBundleVerificationReport {
  reportVersion: number;
  ok: boolean;
  scope: AuditBundleScope | "unknown";
  recordCount: number;
  signatureVerified: boolean;
  recordHashesVerified: boolean;
  chainVerified: boolean;
  chainHeadVerified: boolean;
  scopeVerified: boolean;
  issues: AuditBundleIssue[];
}

interface AuditBundleRecord {
  id: string;
  organizationId: string;
  sequence: number;
  actorMemberId: string;
  eventType: string;
  data: Record<string, string | number | boolean | null>;
  createdAt: string;
  previousHash: string;
  recordHash: string;
}

const recordFields = [
  "id",
  "organizationId",
  "sequence",
  "actorMemberId",
  "eventType",
  "data",
  "createdAt",
  "previousHash",
  "recordHash",
] as const;
const manifestFields = [
  "schemaVersion",
  "organizationId",
  "requestedBy",
  "scope",
  "exportedAt",
  "verifiedChainHead",
  "records",
  "signatureAlgorithm",
  "signature",
  "integrityVerified",
] as const;
const signedExclusions = new Set([
  "signature",
  "signatureAlgorithm",
  "integrityVerified",
]);
const chainIssueCodes = new Set<string>([
  auditBundleIssueCodes.recordDuplicate,
  auditBundleIssueCodes.chainOrderInvalid,
  auditBundleIssueCodes.chainSequenceInvalid,
  auditBundleIssueCodes.chainLinkMismatch,
  auditBundleIssueCodes.chainHeadMismatch,
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAuditData(
  value: unknown,
): value is Record<string, string | number | boolean | null> {
  if (!isObject(value)) return false;
  return Object.values(value).every(
    (item) =>
      item === null ||
      typeof item === "string" ||
      typeof item === "number" ||
      typeof item === "boolean",
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function parseRecord(
  value: unknown,
  index: number,
  add: (issue: AuditBundleIssue) => void,
): AuditBundleRecord | undefined {
  if (!isObject(value)) {
    add({
      code: auditBundleIssueCodes.recordInvalid,
      message: `record ${index} is not an object`,
      recordIndex: index,
    });
    return undefined;
  }
  let valid = true;
  const invalid = (field: string) => {
    valid = false;
    add({
      code: auditBundleIssueCodes.recordInvalid,
      message: `record ${index} has an invalid ${field}`,
      recordIndex: index,
      field,
    });
  };
  for (const field of Object.keys(value))
    if (!(recordFields as readonly string[]).includes(field)) {
      invalid(field);
    }
  if (!isNonEmptyString(value.id)) invalid("id");
  if (!isNonEmptyString(value.organizationId)) invalid("organizationId");
  if (
    typeof value.sequence !== "number" ||
    !Number.isSafeInteger(value.sequence) ||
    value.sequence < 1
  )
    invalid("sequence");
  if (!isNonEmptyString(value.actorMemberId)) invalid("actorMemberId");
  if (!isNonEmptyString(value.eventType)) invalid("eventType");
  if (!isAuditData(value.data)) invalid("data");
  if (!isNonEmptyString(value.createdAt)) invalid("createdAt");
  if (
    typeof value.previousHash !== "string" ||
    !sha256Pattern.test(value.previousHash)
  )
    invalid("previousHash");
  if (
    typeof value.recordHash !== "string" ||
    !sha256Pattern.test(value.recordHash)
  )
    invalid("recordHash");
  if (!valid) return undefined;
  return value as unknown as AuditBundleRecord;
}

export function verifyAuditBundle(
  bundle: unknown,
  signingKey: string,
): AuditBundleVerificationReport {
  if (signingKey.length < auditBundleSigningKeyMinimumLength)
    throw new Error("Audit signing key must be at least 32 characters");
  const issues: AuditBundleIssue[] = [];
  const add = (issue: AuditBundleIssue) => {
    issues.push(issue);
  };
  const report = (
    overrides: Partial<AuditBundleVerificationReport> = {},
  ): AuditBundleVerificationReport => ({
    reportVersion: auditBundleReportVersion,
    ok: issues.length === 0,
    scope: "unknown",
    recordCount: 0,
    signatureVerified: false,
    recordHashesVerified: false,
    chainVerified: false,
    chainHeadVerified: false,
    scopeVerified: false,
    issues,
    ...overrides,
  });

  if (!isObject(bundle)) {
    add({
      code: auditBundleIssueCodes.notAnObject,
      message: "bundle is not a JSON object",
    });
    return report();
  }
  for (const field of Object.keys(bundle))
    if (!(manifestFields as readonly string[]).includes(field))
      add({
        code: auditBundleIssueCodes.manifestFieldInvalid,
        message: `manifest contains an unknown field ${field}`,
        field,
      });

  if (bundle.schemaVersion !== auditBundleSchemaVersion)
    add({
      code: auditBundleIssueCodes.schemaVersionUnsupported,
      message: `manifest schemaVersion must be ${auditBundleSchemaVersion}`,
      field: "schemaVersion",
    });
  const scope = auditBundleScopes.includes(bundle.scope as AuditBundleScope)
    ? (bundle.scope as AuditBundleScope)
    : "unknown";
  if (scope === "unknown")
    add({
      code: auditBundleIssueCodes.scopeUnsupported,
      message: "manifest scope must be organization or own_events",
      field: "scope",
    });
  if (bundle.signatureAlgorithm !== auditBundleSignatureAlgorithm)
    add({
      code: auditBundleIssueCodes.signatureAlgorithmUnsupported,
      message: `manifest signatureAlgorithm must be ${auditBundleSignatureAlgorithm}`,
      field: "signatureAlgorithm",
    });
  for (const field of ["organizationId", "requestedBy", "exportedAt"] as const)
    if (!isNonEmptyString(bundle[field]))
      add({
        code: auditBundleIssueCodes.manifestFieldInvalid,
        message: `manifest ${field} must be a non-empty string`,
        field,
      });
  if (
    typeof bundle.verifiedChainHead !== "string" ||
    !sha256Pattern.test(bundle.verifiedChainHead)
  )
    add({
      code: auditBundleIssueCodes.manifestFieldInvalid,
      message: "manifest verifiedChainHead must be a SHA-256 hex digest",
      field: "verifiedChainHead",
    });
  if (bundle.integrityVerified !== true)
    add({
      code: auditBundleIssueCodes.manifestFieldInvalid,
      message: "manifest integrityVerified must be true",
      field: "integrityVerified",
    });
  if (!Array.isArray(bundle.records))
    add({
      code: auditBundleIssueCodes.manifestFieldInvalid,
      message: "manifest records must be an array",
      field: "records",
    });

  let signatureVerified = false;
  if (
    typeof bundle.signature !== "string" ||
    !sha256Pattern.test(bundle.signature)
  )
    add({
      code: auditBundleIssueCodes.signatureMalformed,
      message: "manifest signature must be a lowercase SHA-256 hex digest",
      field: "signature",
    });
  else if (bundle.signatureAlgorithm === auditBundleSignatureAlgorithm) {
    const payload: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(bundle))
      if (!signedExclusions.has(key)) payload[key] = value;
    const expected = createHmac("sha256", signingKey)
      .update(canonical(payload))
      .digest();
    const claimed = Buffer.from(bundle.signature, "hex");
    signatureVerified =
      expected.length === claimed.length && timingSafeEqual(expected, claimed);
    if (!signatureVerified)
      add({
        code: auditBundleIssueCodes.signatureMismatch,
        message: "manifest signature does not match the signing key",
        field: "signature",
      });
  }

  const recordsValid = Array.isArray(bundle.records);
  const rawRecords: unknown[] = Array.isArray(bundle.records)
    ? bundle.records
    : [];
  let recordHashesVerified = recordsValid;
  let recordsParsed = true;
  let previous: AuditBundleRecord | undefined;
  const seenIds = new Set<string>();
  const seenSequences = new Set<number>();
  for (const [index, raw] of rawRecords.entries()) {
    const parsed = parseRecord(raw, index, add);
    if (!parsed) {
      recordHashesVerified = false;
      recordsParsed = false;
      continue;
    }
    const { recordHash, ...unsealed } = parsed;
    if (hashRecord(unsealed) !== recordHash) {
      recordHashesVerified = false;
      add({
        code: auditBundleIssueCodes.recordHashMismatch,
        message: `record ${index} (sequence ${parsed.sequence}) recordHash does not match its canonical hash`,
        recordIndex: index,
        sequence: parsed.sequence,
        field: "recordHash",
      });
    }
    if (seenIds.has(parsed.id))
      add({
        code: auditBundleIssueCodes.recordDuplicate,
        message: `record ${index} (sequence ${parsed.sequence}) repeats an earlier record id`,
        recordIndex: index,
        sequence: parsed.sequence,
        field: "id",
      });
    if (seenSequences.has(parsed.sequence))
      add({
        code: auditBundleIssueCodes.recordDuplicate,
        message: `record ${index} (sequence ${parsed.sequence}) repeats an earlier sequence`,
        recordIndex: index,
        sequence: parsed.sequence,
        field: "sequence",
      });
    seenIds.add(parsed.id);
    seenSequences.add(parsed.sequence);

    if (scope === "organization") {
      if (previous) {
        if (parsed.sequence <= previous.sequence)
          add({
            code: auditBundleIssueCodes.chainOrderInvalid,
            message: `record ${index} (sequence ${parsed.sequence}) is not ordered after sequence ${previous.sequence}`,
            recordIndex: index,
            sequence: parsed.sequence,
            field: "sequence",
          });
        else if (parsed.sequence !== previous.sequence + 1)
          add({
            code: auditBundleIssueCodes.chainSequenceInvalid,
            message: `record ${index} (sequence ${parsed.sequence}) follows sequence ${previous.sequence}; the organization chain must be contiguous`,
            recordIndex: index,
            sequence: parsed.sequence,
            field: "sequence",
          });
      } else if (parsed.sequence !== 1)
        add({
          code: auditBundleIssueCodes.chainSequenceInvalid,
          message: `the organization chain must start at sequence 1, not ${parsed.sequence}`,
          recordIndex: index,
          sequence: parsed.sequence,
          field: "sequence",
        });
      if (!previous && parsed.previousHash !== genesisHash)
        add({
          code: auditBundleIssueCodes.chainLinkMismatch,
          message: `record ${index} (sequence ${parsed.sequence}) does not link to the genesis hash`,
          recordIndex: index,
          sequence: parsed.sequence,
          field: "previousHash",
        });
    } else if (scope === "own_events") {
      if (previous && parsed.sequence <= previous.sequence)
        add({
          code: auditBundleIssueCodes.chainOrderInvalid,
          message: `record ${index} (sequence ${parsed.sequence}) is not ordered after sequence ${previous.sequence}`,
          recordIndex: index,
          sequence: parsed.sequence,
          field: "sequence",
        });
      if (parsed.sequence === 1 && parsed.previousHash !== genesisHash)
        add({
          code: auditBundleIssueCodes.chainLinkMismatch,
          message: `record ${index} does not link to the genesis hash`,
          recordIndex: index,
          sequence: parsed.sequence,
          field: "previousHash",
        });
    }
    if (
      previous &&
      parsed.sequence === previous.sequence + 1 &&
      parsed.previousHash !== previous.recordHash
    )
      add({
        code: auditBundleIssueCodes.chainLinkMismatch,
        message: `record ${index} (sequence ${parsed.sequence}) previousHash does not match record ${previous.sequence}`,
        recordIndex: index,
        sequence: parsed.sequence,
        field: "previousHash",
      });
    if (
      isNonEmptyString(bundle.organizationId) &&
      parsed.organizationId !== bundle.organizationId
    )
      add({
        code: auditBundleIssueCodes.crossTenantRecord,
        message: `record ${index} (sequence ${parsed.sequence}) belongs to a different organization`,
        recordIndex: index,
        sequence: parsed.sequence,
        field: "organizationId",
      });
    if (
      scope === "own_events" &&
      isNonEmptyString(bundle.requestedBy) &&
      parsed.actorMemberId !== bundle.requestedBy
    )
      add({
        code: auditBundleIssueCodes.scopeActorMismatch,
        message: `record ${index} (sequence ${parsed.sequence}) was not performed by the requested member`,
        recordIndex: index,
        sequence: parsed.sequence,
        field: "actorMemberId",
      });
    previous = parsed;
  }

  let chainHeadVerified = false;
  if (scope === "organization" && recordsValid && recordsParsed) {
    const claimedHead = isNonEmptyString(bundle.verifiedChainHead)
      ? bundle.verifiedChainHead
      : undefined;
    const actualHead = previous ? previous.recordHash : genesisHash;
    chainHeadVerified = claimedHead === actualHead;
    if (!chainHeadVerified)
      add({
        code: auditBundleIssueCodes.chainHeadMismatch,
        message: "manifest verifiedChainHead does not match the last record",
        field: "verifiedChainHead",
      });
  }

  const scopeVerified =
    recordsValid &&
    recordsParsed &&
    !issues.some(
      (issue) =>
        issue.code === auditBundleIssueCodes.crossTenantRecord ||
        issue.code === auditBundleIssueCodes.scopeActorMismatch,
    ) &&
    isNonEmptyString(bundle.organizationId);
  const chainVerified =
    recordsValid && !issues.some((issue) => chainIssueCodes.has(issue.code));

  return report({
    scope,
    recordCount: rawRecords.length,
    signatureVerified,
    recordHashesVerified,
    chainVerified,
    chainHeadVerified,
    scopeVerified,
  });
}
