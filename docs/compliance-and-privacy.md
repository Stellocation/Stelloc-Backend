# Compliance and privacy operations (Testnet baseline)

This is an executable service baseline, **not legal advice or Mainnet sign-off**. A qualified legal owner must review the jurisdiction, license requirements, customer disclosures, and privacy-retention policy before production. A green CI run never grants legal approval.

## Compliance gates

The release policy in STELLOC_RELEASE_POLICY_JSON must be approved and list allowed countries and organization types. For **each** organization, the operator separately supplies STELLOC_COMPLIANCE_ELIGIBILITY_JSON as an array of named and dated legal approvals:

    [{"organizationId":"<uuid>","jurisdiction":"NG","organizationType":"ngo","approvedBy":"<legal owner>","approvedAt":"2026-12-08T00:00:00Z","evidenceUrl":"https://approved.example/record","termsVersion":"2026-12","privacyVersion":"2026-12","disclosureVersion":"2026-12"}]

Never claim approval without an actual accountable legal owner and accessible evidence. Onboarding administrators must send their bearer token and X-Stelloc-Organization-Id and POST all three true values to /v1/compliance/accept: termsAccepted, privacyAccepted, nonCustodialAccepted. The service writes a versioned, organization-scoped attestation and immutable event. Every payment authorization, vault transaction preparation, and signed transaction submission rejects accounts without current approved eligibility and acceptance. A new release policy digest, document version, country or organization type invalidates prior consent. Records in environment settings must be managed like other production configuration, with access control and audit.

## Privacy workflow

Members may submit their own export/deletion request with POST /v1/privacy/requests and body {"type":"export"} or {"type":"delete"}. Administrators can GET /v1/privacy/requests and PATCH /v1/privacy/requests/:requestId with status, ownerMemberId and a completion evidenceUrl. Finalized cases are immutable; deletion cannot be marked completed until the member has actually been anonymized.

Authenticated organization administrators may use:

- GET /v1/privacy/export for scoped organization, membership, roles, authorities and administration audit history;
- POST /v1/privacy/legal-holds with memberId and reason (minimum 10 characters);
- POST /v1/privacy/legal-holds/:holdId/release to release a hold;
- POST /v1/privacy/members/:memberId/anonymize to revoke roles and active authorities and replace account-identifying fields, unless a legal hold is active;
- POST /v1/privacy/retention/run to delete expired privacy-operation metadata, excluding records under an active hold.

The response to /v1/privacy/export deliberately excludes the global blockchain and transaction-submission tables: those tables are not organization-linked yet, so exporting them would leak other tenants. Member IDs survive anonymization to preserve audit foreign keys, and chain data cannot be reversed or erased. A separate legal determination is required for handling identifying information in append-only financial records. Audit records, contract events and financial submissions are not automatically deleted.

Set STELLOC_ACCOUNT_RETENTION_DAYS for private operation metadata (default 365) and STELLOC_FINANCIAL_AUDIT_RETENTION_DAYS for the declared protected audit period (default 2555). The latter is an **audit-policy marker**, not a destructive cleanup job. Financial/audit deletion requires an approved policy with separate ownership and explicit transactional constraints. The request queue assigns an organization-admin owner and records the request status and evidence. A legal/privacy owner must still verify identity and comply with notification obligations; the backend does not automate identity verification or legal decision-making.

## Database and CI

Run migrations with npm run migrate. The integration suite is restricted to an isolated database named stelloc_test, starts by dropping its public schema, then verifies migrations, constraints, rollback, cross-tenant isolation, held deletion, redaction and compliance acceptance. CI runs PostgreSQL 16 as an ephemeral service and uploads failure artifacts. Do not run the integration suite on production data.

The default unit suite never contacts a live provider. The separate npm run test:testnet command is a live-evidence verifier: it needs STELLAR_RPC_URL, STELLOC_VAULT_CONTRACT_ID, and the four STELLOC_TESTNET_*_TX_HASH variables. These are public transaction hashes, never seed phrases or secret keys. A skipped test is **not** proof of real Testnet allocation and payment flows. Confirm RPC/indexer resiliency and event decoding against the actual deployed contract before closing Issue #53.

## Coverage acceptance baseline

The enforced initial minimums are 45% executed source lines, 45% functions and 40% branches using the Node 24 native V8 test coverage runner. These are a starting floor, **not proof that a sensitive rule is tested**. Maintainers should review the thresholds and ratchet them upward as acceptance testing expands. The deterministic source suite covers tenant checks, payment rules, repeat requests, state transitions, redaction, and negative authorization and RPC cases. The separate PostgreSQL integration job asserts real constraints and transaction rollback. An explicit live Testnet run fails without all four transaction hashes, so it cannot pass with a silently skipped proof.
