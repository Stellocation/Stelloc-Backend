import assert from "node:assert/strict";
import test from "node:test";
import { ApprovalAuthorizationService } from "./approval-authorization.js";
import { OrganizationAdministrationService } from "./organization-administration.js";
import { OrganizationRepository } from "./organizations.js";
import { InMemoryWalletTransactionSubmissionStore } from "./wallet-transaction-submission.js";

const orgA = "00eafcd3-dc54-4d8a-9754-e5a9defbf91c";
const orgB = "5dbdb629-ea7f-4adb-98e5-a98a9025eecc";
const adminId = "1b0605a3-8a91-41d9-bc60-aa56842ca2a1";
const memberId = "8daeb08c-8d80-469d-9024-4e1c04977e65";
const outsideId = "96ac421f-cb7d-4384-8c4b-40155e99eb40";

function repository() {
  const repo = new OrganizationRepository();
  repo.addOrganization({ id: orgA, name: "A" });
  repo.addOrganization({ id: orgB, name: "B" });
  repo.addMember({
    id: adminId,
    organizationId: orgA,
    stellarAddress: "GA",
    displayName: "Admin",
  });
  repo.addMember({
    id: memberId,
    organizationId: orgA,
    stellarAddress: "GB",
    displayName: "Member",
  });
  repo.addMember({
    id: outsideId,
    organizationId: orgB,
    stellarAddress: "GC",
    displayName: "Foreign",
  });
  repo.grantRole(adminId, "organization_admin");
  return repo;
}

test("admin role grants are tenant-safe and produce audit records", async () => {
  const repo = repository();
  const service = new OrganizationAdministrationService(repo);
  const principal = { memberId: adminId, organizationId: orgA };
  await assert.rejects(service.grantRole(principal, outsideId, "viewer"), {
    code: "MEMBER_NOT_FOUND",
  });
  await service.grantRole(principal, memberId, "viewer");
  assert.equal(await repo.hasRole(memberId, "viewer", orgA), true);
  assert.equal(await repo.hasRole(memberId, "viewer", orgB), false);
  assert.equal(await repo.getMember(memberId, orgB), undefined);
  const events = repo.getAdministrationEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0]?.organizationId, orgA);
  assert.equal(events[0]?.actorMemberId, adminId);
  assert.equal(events[0]?.targetMemberId, memberId);
  assert.equal(events[0]?.eventType, "role_granted");
  await assert.rejects(
    service.grantRole(
      { memberId: outsideId, organizationId: orgA },
      memberId,
      "auditor",
    ),
    { code: "ORGANIZATION_ADMIN_REQUIRED" },
  );
});

test("payment authorization never crosses tenant or requester/approver identities", async () => {
  const repo = repository();
  repo.grantRole(memberId, "requester");
  repo.grantRole(outsideId, "approver");
  const service = new ApprovalAuthorizationService(repo);
  await assert.rejects(
    service.authorizePaymentApproval({
      organizationId: orgA,
      vaultContractId: "CTEST",
      allocationId: "1",
      requesterMemberId: memberId,
      approverMemberId: outsideId,
    }),
    { code: "MEMBER_NOT_FOUND" },
  );
  await assert.rejects(
    service.authorizePaymentApproval({
      organizationId: orgA,
      vaultContractId: "CTEST",
      allocationId: "1",
      requesterMemberId: memberId,
      approverMemberId: memberId,
    }),
    { code: "SELF_APPROVAL_FORBIDDEN" },
  );
});

test("transaction status and idempotency records cannot leak across tenants", async () => {
  const store = new InMemoryWalletTransactionSubmissionStore();
  const record = {
    organizationId: orgA,
    idempotencyKey: "e12a72a1-0b11-41d5-904d-6993c16ee651",
    transactionHash: "a".repeat(64),
    submissionStatus: "PENDING",
    confirmationState: "pending" as const,
  };
  await store.save(record);
  assert.equal(
    (await store.get(record.idempotencyKey, orgA))?.transactionHash,
    record.transactionHash,
  );
  assert.equal(await store.get(record.idempotencyKey, orgB), undefined);
  assert.equal(await store.getByHash(record.transactionHash, orgB), undefined);
  await store.updateConfirmation(record.transactionHash, "success", orgB);
  assert.equal(
    (await store.getByHash(record.transactionHash, orgA))?.confirmationState,
    "pending",
  );
});
