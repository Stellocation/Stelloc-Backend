# Offline verification of immutable-audit exports

`GET /v1/audit/immutable/export` returns an HMAC-SHA256-sealed manifest of an
organization's append-only application audit chain. Auditors who receive that
JSON file can verify it without database, API, or Stellar RPC access by running
the bundled verifier. The verifier is a read-only tool: it reads one local file
and a signing key, prints a report, and exits.

## What the export contains

Schema version 1 of the export is a canonical JSON object with these fields:

| Field                | Meaning                                                                       |
| -------------------- | ----------------------------------------------------------------------------- |
| `schemaVersion`      | Always `1`.                                                                   |
| `organizationId`     | Tenant whose chain was exported.                                              |
| `requestedBy`        | Member who requested the export.                                              |
| `scope`              | `organization` (full chain) or `own_events` (only the requester's actions).   |
| `exportedAt`         | When the backend produced the export. This is self-asserted, not notarized.   |
| `verifiedChainHead`  | Last record hash of the tenant's full chain at export time.                   |
| `records`            | Ordered audit records, each with `sequence`, `previousHash` and `recordHash`. |
| `signatureAlgorithm` | Always `HMAC-SHA256`.                                                         |
| `signature`          | HMAC-SHA256 of the canonical manifest.                                        |
| `integrityVerified`  | Self-asserted exporter status. Informational only; not part of the signature. |

The signature covers the canonical form of every field except `signature`,
`signatureAlgorithm` and `integrityVerified`, matching `ImmutableAuditService`
in `src/immutable-audit.ts`. Each record's `recordHash` is the SHA-256 of that
record's canonical fields excluding `recordHash`, and `previousHash` links to
the preceding record (the all-zero genesis hash for sequence 1).

## Run the verifier

Node.js 22 or newer is required. Install once, then verify the file:

```sh
npm ci
npm run verify:audit -- ./stelloc-immutable-audit.json --key-file ./stelloc-audit-signing-key.txt
```

The key can alternatively be supplied in `STELLOC_AUDIT_SIGNING_KEY`. Do not
pass the key as a command-line value: process arguments are visible to other
users and often retained in shell history. A key file must be readable only by
the verifier's account.

Add `--json` for the stable machine-readable report. `--help` prints usage.

| Exit code | Meaning                                                          |
| --------- | ---------------------------------------------------------------- |
| `0`       | Every configured check passed.                                   |
| `1`       | The bundle failed verification; `issues` lists the reasons.      |
| `2`       | Usage or input error (bad arguments, unreadable file, bad JSON). |

The report is versioned (`reportVersion: 1`) and contains only booleans,
counts, the scope and an `issues` array. Each issue has a stable `code`, a
message, and optionally `recordIndex`, `sequence` and `field`.

## Checks performed

- The file is a JSON object with exactly the schema-version-1 manifest fields.
- `schemaVersion`, `scope` and `signatureAlgorithm` are supported.
- The HMAC-SHA256 seal matches the supplied trusted key.
- Every record has the documented fields and types, with no unknown fields.
- Every record's canonical SHA-256 matches its `recordHash`.
- Sequences ascend without duplicates or gaps in an `organization` export.
- `previousHash` links to the preceding record and sequence 1 links to genesis.
- The organization chain is contiguous from sequence 1 and `verifiedChainHead`
  equals the last record hash.
- Every record belongs to the manifest's `organizationId`.
- In an `own_events` export every record's `actorMemberId` equals `requestedBy`.

Issue codes:

| Code                              | Failure                                                                      |
| --------------------------------- | ---------------------------------------------------------------------------- |
| `NOT_AN_OBJECT`                   | The bundle is not a JSON object.                                             |
| `SCHEMA_VERSION_UNSUPPORTED`      | `schemaVersion` is not `1`.                                                  |
| `SCOPE_UNSUPPORTED`               | `scope` is neither `organization` nor `own_events`.                          |
| `SIGNATURE_ALGORITHM_UNSUPPORTED` | `signatureAlgorithm` is not `HMAC-SHA256`.                                   |
| `MANIFEST_FIELD_INVALID`          | A manifest field is missing, mistyped, unknown or not `true` where required. |
| `RECORD_INVALID`                  | A record is not an object or has a missing, mistyped or unknown field.       |
| `RECORD_HASH_MISMATCH`            | A record's content does not match its `recordHash`.                          |
| `RECORD_DUPLICATE`                | A record id or sequence appears more than once.                              |
| `CHAIN_ORDER_INVALID`             | Sequences do not strictly ascend.                                            |
| `CHAIN_SEQUENCE_INVALID`          | An organization chain has a gap or does not start at sequence 1.             |
| `CHAIN_LINK_MISMATCH`             | `previousHash` does not link to the preceding record or genesis.             |
| `CHAIN_HEAD_MISMATCH`             | `verifiedChainHead` does not equal the last record hash.                     |
| `CROSS_TENANT_RECORD`             | A record belongs to another organization.                                    |
| `SCOPE_ACTOR_MISMATCH`            | A record in an `own_events` export belongs to another member.                |
| `SIGNATURE_MALFORMED`             | `signature` is not a lowercase SHA-256 hex digest.                           |
| `SIGNATURE_MISMATCH`              | The seal does not match the trusted key.                                     |

## Trusted key distribution

`STELLOC_AUDIT_SIGNING_KEY` is a shared HMAC secret of at least 32 characters.
The verifier must receive the same secret that the exporting backend used. It
is distributed out of band by the operator, for example through a secrets
manager, an access-controlled key file, or a signed operations record, and
must never be shipped inside an audit bundle, a support ticket, or a public
repository.

The manifest has no key id or key version. During rotation, keep retired keys
in a versioned key inventory and record which export was produced with which
key; an auditor may then try the candidate key for the relevant period. The
verifier reports only whether the seal matches, never the key itself.

HMAC is a symmetric seal, not a public-key signature. Anyone who holds the key
can create or rewrite a bundle that verifies. The seal therefore establishes
that a bundle was produced or approved by someone with access to the key, and
that it has not been modified by anyone without the key. It does not prove who
within the operator's organisation produced it, and it does not prevent a key
holder from withholding or forging evidence.

## Application audit proof versus on-chain confirmation

A valid export proves the application-level audit chain is internally
consistent: records are ordered, linked, tenant-scoped and covered by the
operator's seal. It is evidence of what the backend recorded, not of what the
Stellar network executed.

Contract events and ledger state are authoritative for financial actions.
This verifier does not check Soroban contract events, transaction success,
payment settlement, balances or ledger inclusion, and it deliberately does not
replace `vault-reconciliation.ts` or the real Testnet evidence reader. Keep the
confirmed transaction hashes and ledger evidence separately, and treat any
disagreement between an audit export and chain state as an incident to
investigate rather than assuming either side is correct.

The export also does not prove freshness, continuous operation, or that no
records were withheld before the export was generated.

## Limitations

- `own_events` exports are filtered subsets. Gaps in sequence numbers are
  expected, `previousHash` linkage is only checked for adjacent exported
  records, and `verifiedChainHead` cannot be recomputed from the subset. A
  deleted record that leaves no adjacent pair is undetectable in this scope.
  Only an `organization`-scope export makes completeness claims.
- An `organization`-scope export is complete only relative to the tenant chain
  that existed when the backend produced it. Truncation plus re-sealing is
  detectable only against an independently retained chain head or copy.
- `exportedAt` is self-asserted. There is no external timestamp, transparency
  log or notarization.
- The verifier supports schema version 1 and rejects unknown manifest fields.
  A future schema needs a new verifier version; the fail-closed rejection is
  intentional.
- No key is stored in the bundle, so verification always requires a trusted
  out-of-band key.

## Privacy

Verification reports never include record `data`, event types, tenant ids,
member ids or event payload values. Diagnostics identify the record by array
index and sequence number and name the failing field, so a failing bundle can
be triaged without printing hidden payload fields. `integrityVerified` is
excluded from the signature and is treated only as a manifest-shape claim.

All fixtures under `test/fixtures/audit-bundles/` contain synthetic identifiers
and timestamps. Their signing key is the public test constant in
`src/audit-bundle-verifier.test.ts` and must never be used outside tests.
