export const memberRoles = [
  "organization_admin",
  "allocation_owner",
  "approver",
  "requester",
  "auditor",
  "viewer",
] as const;

export type MemberRole = (typeof memberRoles)[number];

export interface Organization {
  id: string;
  name: string;
}

export interface Member {
  id: string;
  organizationId: string;
  stellarAddress: string;
  displayName: string;
}

export interface ApprovalAuthority {
  id: string;
  organizationId: string;
  memberId: string;
  vaultContractId: string;
  allocationId: string;
  active: boolean;
}

export interface OrganizationStore {
  getMember(
    memberId: string,
    organizationId?: string,
  ): Promise<Member | undefined>;
  hasRole(
    memberId: string,
    role: MemberRole,
    organizationId?: string,
  ): Promise<boolean>;
  hasActiveApprovalAuthority(input: {
    organizationId: string;
    memberId: string;
    vaultContractId: string;
    allocationId: string;
  }): Promise<boolean>;
}

export interface AdministrationEvent {
  id: string;
  organizationId: string;
  actorMemberId: string;
  eventType: string;
  targetMemberId?: string;
  targetAuthorityId?: string;
  payload: unknown;
}

export interface OrganizationAdministrationStore extends OrganizationStore {
  createMember(member: Member): Promise<void>;
  grantMemberRole(memberId: string, role: MemberRole): Promise<void>;
  grantMemberRoleWithAudit?(
    memberId: string,
    role: MemberRole,
    event: AdministrationEvent,
  ): Promise<void>;
  createApprovalAuthority(authority: ApprovalAuthority): Promise<void>;
  revokeApprovalAuthority(id: string, organizationId: string): Promise<void>;
  recordAdministrationEvent(input: {
    id: string;
    organizationId: string;
    actorMemberId: string;
    eventType: string;
    targetMemberId?: string;
    targetAuthorityId?: string;
    payload: unknown;
  }): Promise<void>;
}

export class OrganizationRepository implements OrganizationAdministrationStore {
  private readonly organizations = new Map<string, Organization>();
  private readonly members = new Map<string, Member>();
  private readonly roles = new Map<string, Set<MemberRole>>();
  private readonly approvalAuthorities = new Map<string, ApprovalAuthority>();
  private readonly administrationEvents: AdministrationEvent[] = [];

  public addOrganization(organization: Organization): void {
    this.organizations.set(organization.id, organization);
  }

  public addMember(member: Member): void {
    if (!this.organizations.has(member.organizationId)) {
      throw new OrganizationError(
        "ORGANIZATION_NOT_FOUND",
        "Organization does not exist",
      );
    }
    this.members.set(member.id, member);
  }

  public grantRole(memberId: string, role: MemberRole): void {
    this.requireMember(memberId);
    const roles = this.roles.get(memberId) ?? new Set<MemberRole>();
    roles.add(role);
    this.roles.set(memberId, roles);
  }

  public addApprovalAuthority(authority: ApprovalAuthority): void {
    const member = this.requireMember(authority.memberId);
    if (member.organizationId !== authority.organizationId) {
      throw new OrganizationError(
        "MEMBER_ORGANIZATION_MISMATCH",
        "Approval authority must belong to the member's organization",
      );
    }
    this.approvalAuthorities.set(authority.id, authority);
  }
  public async createMember(member: Member) {
    this.addMember(member);
  }
  public async grantMemberRole(memberId: string, role: MemberRole) {
    this.grantRole(memberId, role);
  }
  public async createApprovalAuthority(authority: ApprovalAuthority) {
    this.addApprovalAuthority(authority);
  }
  public async revokeApprovalAuthority(id: string, organizationId: string) {
    const authority = this.approvalAuthorities.get(id);
    if (!authority || authority.organizationId !== organizationId)
      throw new OrganizationError(
        "APPROVAL_AUTHORITY_NOT_FOUND",
        "Approval authority does not exist",
      );
    authority.active = false;
  }
  public async recordAdministrationEvent(
    event: AdministrationEvent,
  ): Promise<void> {
    this.administrationEvents.push(event);
  }

  public getAdministrationEvents(): readonly AdministrationEvent[] {
    return this.administrationEvents;
  }

  public async getMember(
    memberId: string,
    organizationId?: string,
  ): Promise<Member | undefined> {
    const member = this.members.get(memberId);
    return member &&
      (!organizationId || member.organizationId === organizationId)
      ? member
      : undefined;
  }

  public async hasRole(
    memberId: string,
    role: MemberRole,
    organizationId?: string,
  ): Promise<boolean> {
    const member = this.members.get(memberId);
    if (!member || (organizationId && member.organizationId !== organizationId))
      return false;
    return this.roles.get(memberId)?.has(role) ?? false;
  }

  public async hasActiveApprovalAuthority(input: {
    organizationId: string;
    memberId: string;
    vaultContractId: string;
    allocationId: string;
  }): Promise<boolean> {
    return [...this.approvalAuthorities.values()].some(
      (authority) =>
        authority.active &&
        authority.organizationId === input.organizationId &&
        authority.memberId === input.memberId &&
        authority.vaultContractId === input.vaultContractId &&
        authority.allocationId === input.allocationId,
    );
  }

  private requireMember(memberId: string): Member {
    const member = this.members.get(memberId);
    if (!member) {
      throw new OrganizationError("MEMBER_NOT_FOUND", "Member does not exist");
    }
    return member;
  }
}

export class PostgresOrganizationRepository implements OrganizationAdministrationStore {
  public constructor(private readonly pool: import("pg").Pool) {}
  public async getMember(
    memberId: string,
    organizationId?: string,
  ): Promise<Member | undefined> {
    const result = await this.pool.query<Member>(
      `SELECT id, organization_id AS "organizationId", stellar_address AS "stellarAddress",
         display_name AS "displayName" FROM members
       WHERE id = $1 AND deleted_at IS NULL${organizationId ? " AND organization_id = $2" : ""}`,
      organizationId ? [memberId, organizationId] : [memberId],
    );
    return result.rows[0];
  }
  public async hasRole(
    memberId: string,
    role: MemberRole,
    organizationId?: string,
  ): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM member_roles r JOIN members m
        ON r.member_id = m.id AND r.organization_id = m.organization_id
        WHERE r.member_id = $1 AND r.role = $2 AND m.deleted_at IS NULL${organizationId ? " AND r.organization_id = $3" : ""}`,
      organizationId ? [memberId, role, organizationId] : [memberId, role],
    );
    return (result.rowCount ?? 0) > 0;
  }
  public async hasActiveApprovalAuthority(input: {
    organizationId: string;
    memberId: string;
    vaultContractId: string;
    allocationId: string;
  }): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM approval_authorities WHERE organization_id = $1 AND member_id = $2 AND vault_contract_id = $3 AND allocation_id = $4 AND active = true`,
      [
        input.organizationId,
        input.memberId,
        input.vaultContractId,
        input.allocationId,
      ],
    );
    return (result.rowCount ?? 0) > 0;
  }
  public async createMember(member: Member) {
    await this.pool.query(
      `INSERT INTO members (id, organization_id, stellar_address, display_name) VALUES ($1, $2, $3, $4)`,
      [
        member.id,
        member.organizationId,
        member.stellarAddress,
        member.displayName,
      ],
    );
  }
  public async grantMemberRole(memberId: string, role: MemberRole) {
    await this.pool.query(
      `INSERT INTO member_roles (organization_id, member_id, role) SELECT organization_id, id, $2 FROM members WHERE id = $1 ON CONFLICT DO NOTHING`,
      [memberId, role],
    );
  }
  public async grantMemberRoleWithAudit(
    memberId: string,
    role: MemberRole,
    event: AdministrationEvent,
  ) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `INSERT INTO member_roles(organization_id, member_id, role)
         SELECT organization_id, id, $2 FROM members
         WHERE id = $1 AND organization_id = $3
         ON CONFLICT DO NOTHING`,
        [memberId, role, event.organizationId],
      );
      if ((result.rowCount ?? 0) === 0) {
        const existing = await client.query(
          "SELECT 1 FROM member_roles WHERE organization_id=$1 AND member_id=$2 AND role=$3",
          [event.organizationId, memberId, role],
        );
        if ((existing.rowCount ?? 0) === 0)
          throw new OrganizationError(
            "MEMBER_NOT_FOUND",
            "Member not found in organization",
          );
      }
      await client.query(
        `INSERT INTO organization_administration_events
          (id, organization_id, actor_member_id, event_type, target_member_id,
           target_authority_id, payload)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
        [
          event.id,
          event.organizationId,
          event.actorMemberId,
          event.eventType,
          event.targetMemberId ?? null,
          event.targetAuthorityId ?? null,
          JSON.stringify(event.payload),
        ],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  public async createApprovalAuthority(authority: ApprovalAuthority) {
    await this.pool.query(
      `INSERT INTO approval_authorities (id, organization_id, member_id, vault_contract_id, allocation_id, active) VALUES ($1, $2, $3, $4, $5, true)`,
      [
        authority.id,
        authority.organizationId,
        authority.memberId,
        authority.vaultContractId,
        authority.allocationId,
      ],
    );
  }
  public async revokeApprovalAuthority(id: string, organizationId: string) {
    const result = await this.pool.query(
      `UPDATE approval_authorities SET active = false, revoked_at = NOW() WHERE id = $1 AND organization_id = $2 AND active = true`,
      [id, organizationId],
    );
    if ((result.rowCount ?? 0) === 0)
      throw new OrganizationError(
        "APPROVAL_AUTHORITY_NOT_FOUND",
        "Approval authority does not exist",
      );
  }
  public async recordAdministrationEvent(input: {
    id: string;
    organizationId: string;
    actorMemberId: string;
    eventType: string;
    targetMemberId?: string;
    targetAuthorityId?: string;
    payload: unknown;
  }) {
    await this.pool.query(
      `INSERT INTO organization_administration_events (id, organization_id, actor_member_id, event_type, target_member_id, target_authority_id, payload) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        input.id,
        input.organizationId,
        input.actorMemberId,
        input.eventType,
        input.targetMemberId ?? null,
        input.targetAuthorityId ?? null,
        JSON.stringify(input.payload),
      ],
    );
  }
}

export class OrganizationError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "OrganizationError";
  }
}
