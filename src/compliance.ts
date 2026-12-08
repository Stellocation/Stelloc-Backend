import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import type { AppConfig } from "./config.js";
import type { AuthenticatedPrincipal } from "./access-control.js";
import type { OrganizationStore } from "./organizations.js";
import { parseReleasePolicy, organizationTypes } from "./release-policy.js";

const eligibilitySchema = z
  .array(
    z
      .object({
        organizationId: z.string().uuid(),
        jurisdiction: z.string().regex(/^[A-Z]{2}$/),
        organizationType: z.enum(organizationTypes),
        approvedBy: z.string().min(2),
        approvedAt: z.string().datetime({ offset: true }),
        evidenceUrl: z.string().url(),
        termsVersion: z.string().min(1),
        privacyVersion: z.string().min(1),
        disclosureVersion: z.string().min(1),
      })
      .strict(),
  )
  .superRefine((rows, context) => {
    const ids = rows.map((row) => row.organizationId);
    if (new Set(ids).size !== ids.length)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "duplicate organizationId",
      });
  });
export type LegalEligibility = z.infer<typeof eligibilitySchema>[number];

export function parseLegalEligibility(value: string): LegalEligibility[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(
      "STELLOC_COMPLIANCE_ELIGIBILITY_JSON must contain valid JSON",
    );
  }
  return eligibilitySchema.parse(parsed);
}

export class ComplianceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode = 403,
  ) {
    super(message);
    this.name = "ComplianceError";
  }
}

export class ComplianceService {
  private readonly eligibility: LegalEligibility[];
  private readonly policyHash: string | undefined;
  constructor(
    private readonly pool: Pool,
    private readonly organizations: OrganizationStore,
    config: AppConfig,
  ) {
    this.eligibility = config.STELLOC_COMPLIANCE_ELIGIBILITY_JSON
      ? parseLegalEligibility(config.STELLOC_COMPLIANCE_ELIGIBILITY_JSON)
      : [];
    this.policyHash = config.STELLOC_RELEASE_POLICY_JSON
      ? createHash("sha256")
          .update(config.STELLOC_RELEASE_POLICY_JSON)
          .digest("hex")
      : undefined;
    this.policy = config.STELLOC_RELEASE_POLICY_JSON
      ? parseReleasePolicy(config.STELLOC_RELEASE_POLICY_JSON)
      : undefined;
  }
  private readonly policy: ReturnType<typeof parseReleasePolicy> | undefined;

  private eligibilityFor(organizationId: string): LegalEligibility {
    const eligibility = this.eligibility.find(
      (entry) => entry.organizationId === organizationId,
    );
    if (
      !this.policy ||
      this.policy.status !== "approved" ||
      !eligibility ||
      !this.policy.jurisdictions.includes(eligibility.jurisdiction) ||
      !this.policy.organizationTypes.includes(eligibility.organizationType)
    ) {
      throw new ComplianceError(
        "ORGANIZATION_NOT_ELIGIBLE",
        "An approved jurisdiction, organization eligibility record and release policy are required",
      );
    }
    return eligibility;
  }

  public async accept(
    principal: AuthenticatedPrincipal,
    accepted: {
      termsAccepted: boolean;
      privacyAccepted: boolean;
      nonCustodialAccepted: boolean;
    },
  ): Promise<void> {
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
      throw new ComplianceError(
        "ORGANIZATION_ADMIN_REQUIRED",
        "Only an organization administrator can accept disclosures",
      );
    }
    if (
      !accepted.termsAccepted ||
      !accepted.privacyAccepted ||
      !accepted.nonCustodialAccepted
    ) {
      throw new ComplianceError(
        "DISCLOSURE_ACCEPTANCE_REQUIRED",
        "All disclosures must be accepted",
      );
    }
    const eligibility = this.eligibilityFor(principal.organizationId);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "INSERT INTO organization_compliance_attestations (organization_id, actor_member_id, policy_sha256, jurisdiction, organization_type, terms_version, privacy_version, disclosure_version, legal_evidence_url) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (organization_id) DO UPDATE SET actor_member_id = EXCLUDED.actor_member_id, policy_sha256 = EXCLUDED.policy_sha256, jurisdiction = EXCLUDED.jurisdiction, organization_type = EXCLUDED.organization_type, terms_version = EXCLUDED.terms_version, privacy_version = EXCLUDED.privacy_version, disclosure_version = EXCLUDED.disclosure_version, legal_evidence_url = EXCLUDED.legal_evidence_url, accepted_at = NOW()",
        [
          principal.organizationId,
          principal.memberId,
          this.policyHash,
          eligibility.jurisdiction,
          eligibility.organizationType,
          eligibility.termsVersion,
          eligibility.privacyVersion,
          eligibility.disclosureVersion,
          eligibility.evidenceUrl,
        ],
      );
      await client.query(
        "INSERT INTO compliance_evidence_events (id,organization_id,actor_member_id,event_type,policy_sha256,evidence) VALUES ($1,$2,$3,$4,$5,$6::jsonb)",
        [
          randomUUID(),
          principal.organizationId,
          principal.memberId,
          "disclosures_accepted",
          this.policyHash,
          JSON.stringify({
            jurisdiction: eligibility.jurisdiction,
            organizationType: eligibility.organizationType,
            termsVersion: eligibility.termsVersion,
            privacyVersion: eligibility.privacyVersion,
            disclosureVersion: eligibility.disclosureVersion,
            legalEvidenceUrl: eligibility.evidenceUrl,
          }),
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

  public async requireAllowed(
    principal: AuthenticatedPrincipal,
  ): Promise<void> {
    const member = await this.organizations.getMember(
      principal.memberId,
      principal.organizationId,
    );
    if (!member || member.organizationId !== principal.organizationId)
      throw new ComplianceError(
        "MEMBER_ORGANIZATION_MISMATCH",
        "Authenticated principal is not a member of the requested organization",
      );
    const eligibility = this.eligibilityFor(principal.organizationId);
    const record = await this.pool.query<{ policy_sha256: string }>(
      "SELECT policy_sha256 FROM organization_compliance_attestations WHERE organization_id = $1 AND jurisdiction = $2 AND organization_type = $3 AND terms_version = $4 AND privacy_version = $5 AND disclosure_version = $6 AND legal_evidence_url = $7",
      [
        principal.organizationId,
        eligibility.jurisdiction,
        eligibility.organizationType,
        eligibility.termsVersion,
        eligibility.privacyVersion,
        eligibility.disclosureVersion,
        eligibility.evidenceUrl,
      ],
    );
    if (!record.rows[0] || record.rows[0].policy_sha256 !== this.policyHash) {
      throw new ComplianceError(
        "COMPLIANCE_ATTESTATION_REQUIRED",
        "Current terms, privacy and non-custodial disclosures must be accepted before financial operations",
      );
    }
  }
}
