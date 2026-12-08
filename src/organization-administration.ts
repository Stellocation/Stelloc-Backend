import { randomUUID } from "node:crypto";
import type { ImmutableAuditService } from "./immutable-audit.js";
import { type AuthenticatedPrincipal } from "./access-control.js";
import {
  type ApprovalAuthority,
  type Member,
  memberRoles,
  type MemberRole,
  OrganizationError,
  type OrganizationAdministrationStore,
} from "./organizations.js";

export class OrganizationAdministrationService {
  public constructor(
    private readonly store: OrganizationAdministrationStore,
    private readonly audit?: ImmutableAuditService,
  ) {}
  public async addMember(
    principal: AuthenticatedPrincipal,
    input: Omit<Member, "organizationId">,
  ) {
    await this.requireAdmin(principal);
    await this.store.createMember({
      ...input,
      organizationId: principal.organizationId,
    });
    await this.event(
      principal,
      "member_created",
      { memberId: input.id },
      input.id,
    );
  }
  public async grantRole(
    principal: AuthenticatedPrincipal,
    memberId: string,
    role: MemberRole,
  ) {
    await this.requireAdmin(principal);
    const member = await this.store.getMember(
      memberId,
      principal.organizationId,
    );
    if (!member || member.organizationId !== principal.organizationId)
      throw new OrganizationError(
        "MEMBER_NOT_FOUND",
        "Member does not exist in this organization",
      );
    if (this.store.grantMemberRoleWithAudit) {
      await this.store.grantMemberRoleWithAudit(memberId, role, {
        id: randomUUID(),
        organizationId: principal.organizationId,
        actorMemberId: principal.memberId,
        eventType: "role_granted",
        targetMemberId: memberId,
        payload: { role },
      });
      await this.audit?.append({
        organizationId: principal.organizationId,
        actorMemberId: principal.memberId,
        eventType: "role_granted",
        data: { targetMemberId: memberId, role },
      });
    } else {
      await this.store.grantMemberRole(memberId, role);
      await this.event(principal, "role_granted", { role }, memberId);
    }
  }
  public async createAuthority(
    principal: AuthenticatedPrincipal,
    input: Omit<ApprovalAuthority, "id" | "organizationId" | "active">,
  ) {
    await this.requireAdmin(principal);
    const member = await this.store.getMember(
      input.memberId,
      principal.organizationId,
    );
    if (!member || member.organizationId !== principal.organizationId)
      throw new OrganizationError(
        "MEMBER_NOT_FOUND",
        "Member does not exist in this organization",
      );
    const authority = {
      ...input,
      id: randomUUID(),
      organizationId: principal.organizationId,
      active: true,
    };
    await this.store.createApprovalAuthority(authority);
    await this.event(
      principal,
      "approval_authority_created",
      {
        allocationId: input.allocationId,
        vaultContractId: input.vaultContractId,
      },
      input.memberId,
      authority.id,
    );
  }
  public async revokeAuthority(principal: AuthenticatedPrincipal, id: string) {
    await this.requireAdmin(principal);
    await this.store.revokeApprovalAuthority(id, principal.organizationId);
    await this.event(
      principal,
      "approval_authority_revoked",
      {},
      undefined,
      id,
    );
  }
  private async requireAdmin(principal: AuthenticatedPrincipal) {
    const member = await this.store.getMember(
      principal.memberId,
      principal.organizationId,
    );
    if (
      !member ||
      member.organizationId !== principal.organizationId ||
      !(await this.store.hasRole(
        principal.memberId,
        "organization_admin",
        principal.organizationId,
      ))
    )
      throw new OrganizationError(
        "ORGANIZATION_ADMIN_REQUIRED",
        "Only organization administrators can manage this organization",
      );
  }
  private async event(
    principal: AuthenticatedPrincipal,
    eventType: string,
    payload: unknown,
    targetMemberId?: string,
    targetAuthorityId?: string,
  ) {
    await this.store.recordAdministrationEvent({
      id: randomUUID(),
      organizationId: principal.organizationId,
      actorMemberId: principal.memberId,
      eventType,
      targetMemberId,
      targetAuthorityId,
      payload,
    });
    await this.audit?.append({
      organizationId: principal.organizationId,
      actorMemberId: principal.memberId,
      eventType,
      data: {
        targetMemberId: targetMemberId ?? null,
        targetAuthorityId: targetAuthorityId ?? null,
      },
    });
  }
}
export const memberRoleSchema = memberRoles;
