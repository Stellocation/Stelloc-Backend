import assert from "node:assert/strict";
import test from "node:test";

import {
  ApprovalAuthorizationError,
  ApprovalAuthorizationService,
} from "./approval-authorization.js";
import { OrganizationRepository, memberRoles } from "./organizations.js";

const organizationId = "9a86f1b9-71b8-4e1f-b50d-3fd2d7310c54";
const requesterMemberId = "5e84b3b3-7345-49d2-bd65-4712e0f165aa";
const approverMemberId = "ad3e26cf-e70b-4ec3-8c21-c863f9c26f58";
const vaultContractId =
  "CDCBXLMB3SEFBLAOVKCFTLXV53A2MAUDD2WQ2SHLLN5WMAY4ARRPBPRF";

function createAuthorizationService(): ApprovalAuthorizationService {
  const repository = new OrganizationRepository();
  repository.addOrganization({
    id: organizationId,
    name: "Example Foundation",
  });
  repository.addMember({
    id: requesterMemberId,
    organizationId,
    stellarAddress: "GREQUESTER",
    displayName: "Requester",
  });
  repository.addMember({
    id: approverMemberId,
    organizationId,
    stellarAddress: "GAPPROVER",
    displayName: "Approver",
  });
  repository.grantRole(requesterMemberId, "requester");
  repository.grantRole(approverMemberId, "approver");
  repository.addApprovalAuthority({
    id: "c7a72db7-8c52-4ad8-ac77-11f75843b471",
    organizationId,
    memberId: approverMemberId,
    vaultContractId,
    allocationId: "1",
    active: true,
  });
  return new ApprovalAuthorizationService(repository);
}

const validInput = {
  organizationId,
  vaultContractId,
  allocationId: "1",
  requesterMemberId,
  approverMemberId,
};

test("supports every Stelloc organization role", () => {
  assert.deepEqual(memberRoles, [
    "organization_admin",
    "allocation_owner",
    "approver",
    "requester",
    "auditor",
    "viewer",
  ]);
});

test("allows a distinct authorized approver", async () => {
  await assert.doesNotReject(() =>
    createAuthorizationService().authorizePaymentApproval(validInput),
  );
});

test("rejects requester self-approval even when other permissions exist", async () => {
  const service = createAuthorizationService();

  await assert.rejects(
    () =>
      service.authorizePaymentApproval({
        ...validInput,
        approverMemberId: requesterMemberId,
      }),
    (error: unknown) => {
      assert.ok(error instanceof ApprovalAuthorizationError);
      assert.equal(error.code, "SELF_APPROVAL_FORBIDDEN");
      return true;
    },
  );
});

test("requires allocation-specific approval authority", async () => {
  const service = createAuthorizationService();

  await assert.rejects(
    () =>
      service.authorizePaymentApproval({ ...validInput, allocationId: "2" }),
    (error: unknown) => {
      assert.ok(error instanceof ApprovalAuthorizationError);
      assert.equal(error.code, "APPROVAL_AUTHORITY_REQUIRED");
      return true;
    },
  );
});
