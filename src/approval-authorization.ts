import { OrganizationError, type OrganizationStore } from "./organizations.js";

export interface PaymentApprovalAuthorizationInput {
  organizationId: string;
  vaultContractId: string;
  allocationId: string;
  requesterMemberId: string;
  approverMemberId: string;
}

export class ApprovalAuthorizationService {
  public constructor(private readonly organizations: OrganizationStore) {}

  public async authorizePaymentApproval(
    input: PaymentApprovalAuthorizationInput,
  ): Promise<void> {
    if (input.requesterMemberId === input.approverMemberId) {
      throw new ApprovalAuthorizationError(
        "SELF_APPROVAL_FORBIDDEN",
        "A requester cannot approve their own payment",
      );
    }

    const requester = await this.requireMemberInOrganization(
      input.requesterMemberId,
      input.organizationId,
    );
    const approver = await this.requireMemberInOrganization(
      input.approverMemberId,
      input.organizationId,
    );

    if (
      !(await this.organizations.hasRole(
        requester.id,
        "requester",
        input.organizationId,
      ))
    ) {
      throw new ApprovalAuthorizationError(
        "REQUESTER_ROLE_REQUIRED",
        "The payment requester does not have the requester role",
      );
    }
    if (
      !(await this.organizations.hasRole(
        approver.id,
        "approver",
        input.organizationId,
      ))
    ) {
      throw new ApprovalAuthorizationError(
        "APPROVER_ROLE_REQUIRED",
        "The approving member does not have the approver role",
      );
    }
    if (
      !(await this.organizations.hasActiveApprovalAuthority({
        organizationId: input.organizationId,
        memberId: approver.id,
        vaultContractId: input.vaultContractId,
        allocationId: input.allocationId,
      }))
    ) {
      throw new ApprovalAuthorizationError(
        "APPROVAL_AUTHORITY_REQUIRED",
        "The approver has no active authority for this allocation",
      );
    }
  }

  private async requireMemberInOrganization(
    memberId: string,
    organizationId: string,
  ) {
    const member = await this.organizations.getMember(memberId, organizationId);
    if (!member) {
      throw new ApprovalAuthorizationError(
        "MEMBER_NOT_FOUND",
        "Member does not exist",
      );
    }
    if (member.organizationId !== organizationId) {
      throw new ApprovalAuthorizationError(
        "MEMBER_ORGANIZATION_MISMATCH",
        "Member does not belong to this organization",
      );
    }
    return member;
  }
}

export class ApprovalAuthorizationError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApprovalAuthorizationError";
  }
}

export function isApprovalAuthorizationError(
  error: unknown,
): error is ApprovalAuthorizationError {
  return (
    error instanceof ApprovalAuthorizationError ||
    error instanceof OrganizationError
  );
}
