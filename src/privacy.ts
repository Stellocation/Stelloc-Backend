import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { AuthenticatedPrincipal } from "./access-control.js";
import type { OrganizationStore } from "./organizations.js";

export class PrivacyError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode = 403,
  ) {
    super(message);
    this.name = "PrivacyError";
  }
}

export class PrivacyService {
  constructor(
    private readonly pool: Pool,
    private readonly organizations: OrganizationStore,
    private readonly accountRetentionDays = 365,
    private readonly auditRetentionDays = 2555,
  ) {}

  private async requireAdmin(principal: AuthenticatedPrincipal): Promise<void> {
    const member = await this.organizations.getMember(
      principal.memberId,
      principal.organizationId,
    );
    if (
      !member ||
      member.organizationId !== principal.organizationId ||
      !(await this.organizations.hasRole(
        principal.memberId,
        "organization_admin",
        principal.organizationId,
      ))
    ) {
      throw new PrivacyError(
        "ORGANIZATION_ADMIN_REQUIRED",
        "Organization administrator role required",
      );
    }
  }
  private async requireTenantMember(
    client: PoolClient,
    principal: AuthenticatedPrincipal,
    memberId: string,
  ): Promise<void> {
    const result = await client.query(
      "SELECT 1 FROM members WHERE id = $1 AND organization_id = $2 FOR UPDATE",
      [memberId, principal.organizationId],
    );
    if (!result.rowCount)
      throw new PrivacyError(
        "MEMBER_NOT_FOUND",
        "Member does not exist in this organization",
        404,
      );
  }
  private async log(
    client: PoolClient,
    principal: AuthenticatedPrincipal,
    operation: string,
    subjectMemberId: string | null,
    evidence: object,
  ): Promise<void> {
    await client.query(
      "INSERT INTO privacy_operations (id,organization_id,actor_member_id,subject_member_id,operation,evidence) VALUES ($1,$2,$3,$4,$5,$6::jsonb)",
      [
        randomUUID(),
        principal.organizationId,
        principal.memberId,
        subjectMemberId,
        operation,
        JSON.stringify(evidence),
      ],
    );
  }

  public async exportOrganization(principal: AuthenticatedPrincipal) {
    await this.requireAdmin(principal);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      const organization = await client.query(
        "SELECT id,name,created_at FROM organizations WHERE id = $1",
        [principal.organizationId],
      );
      const members = await client.query(
        "SELECT id,organization_id,stellar_address,display_name,created_at,deleted_at FROM members WHERE organization_id = $1 ORDER BY id",
        [principal.organizationId],
      );
      const roles = await client.query(
        "SELECT member_id,role,granted_at FROM member_roles WHERE organization_id = $1 ORDER BY member_id,role",
        [principal.organizationId],
      );
      const authorities = await client.query(
        "SELECT id,member_id,vault_contract_id,allocation_id,active,created_at,revoked_at FROM approval_authorities WHERE organization_id = $1 ORDER BY id",
        [principal.organizationId],
      );
      const financeTables = [
        "organization_vaults",
        "allocations",
        "allocation_rules",
        "payments",
        "payment_approvals",
        "receipts",
      ] as const;
      const finance: Record<string, unknown[]> = {};
      for (const table of financeTables) {
        const result = await client.query(
          `SELECT * FROM ${table} WHERE organization_id = $1`,
          [principal.organizationId],
        );
        finance[table] = result.rows;
      }
      const administrationEvents = await client.query(
        "SELECT id,actor_member_id,event_type,target_member_id,target_authority_id,payload,created_at FROM organization_administration_events WHERE organization_id = $1 ORDER BY created_at,id",
        [principal.organizationId],
      );
      await this.log(client, principal, "export", null, {
        sections: [
          "organization",
          "members",
          "roles",
          "authorities",
          "administrationEvents",
          "finance",
        ],
      });
      await client.query("COMMIT");
      // Vault events and transaction submissions have no organization foreign key.
      // Never export these globally until tenant ownership can be proved.
      return {
        generatedAt: new Date().toISOString(),
        organization: organization.rows[0],
        members: members.rows,
        roles: roles.rows,
        authorities: authorities.rows,
        administrationEvents: administrationEvents.rows,
        finance,
        excluded: ["vault_audit_events", "wallet_transaction_submissions"],
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  public async addHold(
    principal: AuthenticatedPrincipal,
    memberId: string,
    reason: string,
  ): Promise<string> {
    await this.requireAdmin(principal);
    const client = await this.pool.connect();
    const id = randomUUID();
    try {
      await client.query("BEGIN");
      await this.requireTenantMember(client, principal, memberId);
      await client.query(
        "INSERT INTO member_privacy_holds (id,organization_id,member_id,reason,placed_by) VALUES ($1,$2,$3,$4,$5)",
        [id, principal.organizationId, memberId, reason, principal.memberId],
      );
      await this.log(client, principal, "hold_placed", memberId, {
        holdId: id,
      });
      await client.query("COMMIT");
      return id;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  public async releaseHold(
    principal: AuthenticatedPrincipal,
    holdId: string,
  ): Promise<void> {
    await this.requireAdmin(principal);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query<{ member_id: string }>(
        "UPDATE member_privacy_holds SET released_at = NOW(), released_by = $3 WHERE id = $1 AND organization_id = $2 AND released_at IS NULL RETURNING member_id",
        [holdId, principal.organizationId, principal.memberId],
      );
      if (!result.rows[0])
        throw new PrivacyError(
          "HOLD_NOT_FOUND",
          "Active hold does not exist",
          404,
        );
      await this.log(
        client,
        principal,
        "hold_released",
        result.rows[0].member_id,
        { holdId },
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  public async anonymizeMember(
    principal: AuthenticatedPrincipal,
    memberId: string,
  ): Promise<void> {
    await this.requireAdmin(principal);
    if (memberId === principal.memberId)
      throw new PrivacyError(
        "SELF_DELETION_FORBIDDEN",
        "A separate administrator must perform this operation",
      );
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.requireTenantMember(client, principal, memberId);
      const held = await client.query(
        "SELECT 1 FROM member_privacy_holds WHERE organization_id = $1 AND member_id = $2 AND released_at IS NULL",
        [principal.organizationId, memberId],
      );
      if (held.rowCount)
        throw new PrivacyError(
          "LEGAL_HOLD_ACTIVE",
          "Legal hold blocks member anonymization",
          409,
        );
      await client.query(
        "DELETE FROM member_roles WHERE organization_id = $1 AND member_id = $2",
        [principal.organizationId, memberId],
      );
      await client.query(
        "UPDATE wallet_auth_sessions SET revoked_at = NOW() WHERE organization_id = $1 AND member_id = $2 AND revoked_at IS NULL",
        [principal.organizationId, memberId],
      );
      await client.query(
        "UPDATE wallet_auth_challenges SET consumed_at = NOW() WHERE organization_id = $1 AND member_id = $2 AND consumed_at IS NULL",
        [principal.organizationId, memberId],
      );
      await client.query(
        "UPDATE approval_authorities SET active = false, revoked_at = NOW() WHERE organization_id = $1 AND member_id = $2 AND active",
        [principal.organizationId, memberId],
      );
      await client.query(
        "UPDATE members SET display_name = 'Deleted member', stellar_address = CONCAT('deleted:', id::text), deleted_at = COALESCE(deleted_at,NOW()) WHERE id = $1 AND organization_id = $2",
        [memberId, principal.organizationId],
      );
      await this.log(client, principal, "member_anonymized", memberId, {
        rolesRevoked: true,
      });
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  public async submitRequest(
    principal: AuthenticatedPrincipal,
    type: "export" | "delete",
  ): Promise<string> {
    const client = await this.pool.connect();
    const id = randomUUID();
    try {
      await client.query("BEGIN");
      await this.requireTenantMember(client, principal, principal.memberId);
      await client.query(
        "INSERT INTO privacy_requests (id,organization_id,subject_member_id,submitted_by,request_type) VALUES ($1,$2,$3,$3,$4)",
        [id, principal.organizationId, principal.memberId, type],
      );
      await this.log(
        client,
        principal,
        "request_submitted",
        principal.memberId,
        { requestId: id, type },
      );
      await client.query("COMMIT");
      return id;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  public async listRequests(principal: AuthenticatedPrincipal) {
    await this.requireAdmin(principal);
    const result = await this.pool.query(
      "SELECT id, subject_member_id, request_type, status, owner_member_id, outcome_evidence_url, created_at, updated_at, closed_at FROM privacy_requests WHERE organization_id = $1 ORDER BY created_at, id",
      [principal.organizationId],
    );
    return result.rows;
  }

  public async processRequest(
    principal: AuthenticatedPrincipal,
    input: {
      requestId: string;
      ownerMemberId: string;
      status: "in_review" | "completed" | "rejected";
      evidenceUrl?: string;
    },
  ): Promise<void> {
    await this.requireAdmin(principal);
    if (
      !(await this.organizations.hasRole(
        input.ownerMemberId,
        "organization_admin",
        principal.organizationId,
      ))
    )
      throw new PrivacyError(
        "PRIVACY_OWNER_REQUIRED",
        "The assigned owner must be an organization administrator",
      );
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.requireTenantMember(client, principal, input.ownerMemberId);
      const existing = await client.query<{
        subject_member_id: string;
        request_type: string;
        status: string;
      }>(
        "SELECT subject_member_id,request_type,status FROM privacy_requests WHERE id = $1 AND organization_id = $2 FOR UPDATE",
        [input.requestId, principal.organizationId],
      );
      const request = existing.rows[0];
      if (!request)
        throw new PrivacyError(
          "PRIVACY_REQUEST_NOT_FOUND",
          "Request does not exist",
          404,
        );
      if (request.status === "completed" || request.status === "rejected")
        throw new PrivacyError(
          "PRIVACY_REQUEST_FINALIZED",
          "Closed privacy requests cannot be modified",
          409,
        );
      if (input.status === "completed" && !input.evidenceUrl)
        throw new PrivacyError(
          "PRIVACY_EVIDENCE_REQUIRED",
          "Completion requires an evidence URL",
          400,
        );
      if (input.status === "completed" && request.request_type === "delete") {
        const erased = await client.query(
          "SELECT 1 FROM members WHERE id = $1 AND organization_id = $2 AND deleted_at IS NOT NULL",
          [request.subject_member_id, principal.organizationId],
        );
        if (!erased.rowCount)
          throw new PrivacyError(
            "DELETION_NOT_EXECUTED",
            "The member must be anonymized before completing a deletion request",
            409,
          );
      }
      await client.query(
        "UPDATE privacy_requests SET status = $3, owner_member_id = $4, outcome_evidence_url = $5, updated_at = NOW(), closed_at = CASE WHEN $3 IN ('completed','rejected') THEN NOW() ELSE NULL END WHERE id = $1 AND organization_id = $2",
        [
          input.requestId,
          principal.organizationId,
          input.status,
          input.ownerMemberId,
          input.evidenceUrl ?? null,
        ],
      );
      await this.log(
        client,
        principal,
        "request_updated",
        request.subject_member_id,
        {
          requestId: input.requestId,
          status: input.status,
          ownerMemberId: input.ownerMemberId,
          evidenceUrl: input.evidenceUrl ?? null,
        },
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  public async runRetention(
    principal: AuthenticatedPrincipal,
  ): Promise<number> {
    await this.requireAdmin(principal);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Only privacy-operation metadata is purged automatically. Financial audit,
      // chain events, access evidence and live accounts require separate legal review.
      const expired = await client.query(
        "DELETE FROM privacy_operations p WHERE organization_id = $1 AND created_at < NOW() - ($2::integer * INTERVAL '1 day') AND NOT EXISTS (SELECT 1 FROM member_privacy_holds h WHERE h.organization_id = p.organization_id AND h.member_id = p.subject_member_id AND h.released_at IS NULL)",
        [principal.organizationId, this.accountRetentionDays],
      );
      await this.log(client, principal, "retention_executed", null, {
        purgedPrivacyOperations: expired.rowCount ?? 0,
        accountRetentionDays: this.accountRetentionDays,
        financialAuditRetentionDays: this.auditRetentionDays,
        preservedFinancialAudit: true,
      });
      await client.query("COMMIT");
      return expired.rowCount ?? 0;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
