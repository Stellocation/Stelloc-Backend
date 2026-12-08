import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import type { Pool } from "pg";
import type { AuthenticatedPrincipal } from "./access-control.js";
import type { MemberRole } from "./organizations.js";

export interface ImmutableAuditRecord {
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
export type AuditInput = Pick<
  ImmutableAuditRecord,
  "organizationId" | "actorMemberId" | "eventType" | "data"
>;
export interface ImmutableAuditStore {
  append(
    input: AuditInput,
    seal: (sequence: number, previousHash: string) => ImmutableAuditRecord,
  ): Promise<ImmutableAuditRecord>;
  list(organizationId: string): Promise<ImmutableAuditRecord[]>;
}
const genesis = "0".repeat(64);
const sensitive =
  /(?:secret|password|token|private|xdr|destination|address|email|phone|amount|balance|key|credential)/i;
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object")
    return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return (
    "{" +
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, data]) => JSON.stringify(key) + ":" + canonical(data))
      .join(",") +
    "}"
  );
}
export function hashRecord(
  record: Omit<ImmutableAuditRecord, "recordHash">,
): string {
  return createHash("sha256").update(canonical(record)).digest("hex");
}
function safeData(data: Record<string, string | number | boolean | null>) {
  for (const [key, value] of Object.entries(data)) {
    if (sensitive.test(key))
      throw new Error("Audit payload contains a sensitive field name");
    if (!(
      value === null || ["string", "number", "boolean"].includes(typeof value)
    ))
      throw new Error(
        "Audit payload may contain only primitive, non-sensitive fields",
      );
    if (typeof value === "string" && value.length > 200)
      throw new Error("Audit payload field exceeds maximum length");
  }
  return { ...data };
}

export class InMemoryImmutableAuditStore implements ImmutableAuditStore {
  private readonly records = new Map<string, ImmutableAuditRecord[]>();
  public async append(
    input: AuditInput,
    seal: (sequence: number, previousHash: string) => ImmutableAuditRecord,
  ) {
    const list = this.records.get(input.organizationId) ?? [];
    const last = list.at(-1);
    const record = seal((last?.sequence ?? 0) + 1, last?.recordHash ?? genesis);
    list.push(record);
    this.records.set(input.organizationId, list);
    return record;
  }
  public async list(org: string) {
    return (this.records.get(org) ?? []).map((record) => ({
      ...record,
      data: { ...record.data },
    }));
  }
  // Test helper that simulates a database operator modifying history.
  public simulateStorageCorruption(org: string, index: number) {
    const record = this.records.get(org)?.[index];
    if (record) record.eventType = "forged";
  }
}
export class PostgresImmutableAuditStore implements ImmutableAuditStore {
  public constructor(private readonly pool: Pool) {}
  public async append(
    input: AuditInput,
    seal: (sequence: number, previousHash: string) => ImmutableAuditRecord,
  ) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        input.organizationId,
      ]);
      const last = await client.query<{
        sequence: string;
        record_hash: string;
      }>(
        "SELECT sequence::text, record_hash FROM immutable_audit_records WHERE organization_id=$1 ORDER BY sequence DESC LIMIT 1",
        [input.organizationId],
      );
      const record = seal(
        Number(last.rows[0]?.sequence ?? 0) + 1,
        last.rows[0]?.record_hash ?? genesis,
      );
      await client.query(
        `INSERT INTO immutable_audit_records
         (id, organization_id, sequence, actor_member_id, event_type, data, created_at, previous_hash, record_hash)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)`,
        [
          record.id,
          record.organizationId,
          record.sequence,
          record.actorMemberId,
          record.eventType,
          canonical(record.data),
          record.createdAt,
          record.previousHash,
          record.recordHash,
        ],
      );
      await client.query("COMMIT");
      return record;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  public async list(org: string) {
    const result = await this.pool.query<{
      id: string;
      organizationId: string;
      sequence: string;
      actorMemberId: string;
      eventType: string;
      data: ImmutableAuditRecord["data"];
      createdAt: Date;
      previousHash: string;
      recordHash: string;
    }>(
      `SELECT id::text, organization_id AS "organizationId", sequence::text,
         actor_member_id::text AS "actorMemberId", event_type AS "eventType", data,
         created_at AS "createdAt", previous_hash AS "previousHash", record_hash AS "recordHash"
       FROM immutable_audit_records WHERE organization_id=$1 ORDER BY sequence`,
      [org],
    );
    return result.rows.map((row) => ({
      ...row,
      sequence: Number(row.sequence),
      createdAt: row.createdAt.toISOString(),
    }));
  }
}

export class ImmutableAuditService {
  public constructor(
    private readonly store: ImmutableAuditStore,
    private readonly signingKey: string,
  ) {
    if (signingKey.length < 32)
      throw new Error("Audit signing key must be at least 32 characters");
  }
  public async append(input: AuditInput) {
    const data = safeData(input.data);
    return this.store.append(input, (sequence, previousHash) => {
      const unsealed = {
        id: randomUUID(),
        organizationId: input.organizationId,
        sequence,
        actorMemberId: input.actorMemberId,
        eventType: input.eventType,
        data,
        createdAt: new Date().toISOString(),
        previousHash,
      };
      return { ...unsealed, recordHash: hashRecord(unsealed) };
    });
  }
  public async exportSigned(
    principal: AuthenticatedPrincipal,
    roles: MemberRole[],
  ) {
    const visibleAll =
      roles.includes("organization_admin") || roles.includes("auditor");
    if (!roles.length) throw new Error("AUDIT_ROLE_REQUIRED");
    const full = await this.store.list(principal.organizationId);
    let last = genesis;
    let expectedSequence = 1;
    for (const record of full) {
      const { recordHash, ...unsealed } = record;
      const computed = hashRecord(unsealed);
      if (
        record.previousHash !== last ||
        record.sequence !== expectedSequence ||
        recordHash !== computed
      )
        throw new Error("AUDIT_CHAIN_INTEGRITY_FAILED");
      last = recordHash;
      expectedSequence++;
    }
    const records = full.filter(
      (item) => visibleAll || item.actorMemberId === principal.memberId,
    );
    const manifest = {
      schemaVersion: 1,
      organizationId: principal.organizationId,
      requestedBy: principal.memberId,
      scope: visibleAll ? "organization" : "own_events",
      exportedAt: new Date().toISOString(),
      verifiedChainHead: last,
      records,
    };
    const signature = createHmac("sha256", this.signingKey)
      .update(canonical(manifest))
      .digest("hex");
    return {
      ...manifest,
      signatureAlgorithm: "HMAC-SHA256",
      signature,
      integrityVerified: true,
    };
  }
  public verifyExport(manifest: {
    signature: string;
    [key: string]: unknown;
  }): boolean {
    const {
      signature,
      signatureAlgorithm: _algorithm,
      integrityVerified: _verified,
      ...payload
    } = manifest;
    const expected = createHmac("sha256", this.signingKey)
      .update(canonical(payload))
      .digest();
    const claimed = Buffer.from(signature, "hex");
    return (
      expected.length === claimed.length && timingSafeEqual(expected, claimed)
    );
  }
}
