import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { OperationalMonitor } from "./operations.js";

export const notificationEvents = [
  "approval_requested",
  "approval_rejected",
  "allocation_expired",
  "settlement_confirmed",
] as const;
export const notificationChannels = ["in_app", "email", "sms"] as const;
export type NotificationEvent = (typeof notificationEvents)[number];
export type NotificationChannel = (typeof notificationChannels)[number];
export type NotificationRole =
  | "organization_admin"
  | "allocation_owner"
  | "approver"
  | "requester"
  | "auditor";
export type DeliveryStatus =
  "queued" | "delivering" | "delivered" | "failed" | "cancelled";
export interface NotificationPreference {
  organizationId: string;
  memberId: string;
  channel: NotificationChannel;
  destination?: string;
  enabled: boolean;
}
export interface NotificationJob {
  id: string;
  organizationId: string;
  memberId: string;
  eventId: string;
  eventType: NotificationEvent;
  channel: NotificationChannel;
  destination?: string;
  status: DeliveryStatus;
  attempts: number;
  nextAttemptAt: string;
  createdAt: string;
}
const eventRoles: Record<NotificationEvent, NotificationRole[]> = {
  approval_requested: ["approver"],
  approval_rejected: ["requester"],
  allocation_expired: ["allocation_owner", "organization_admin"],
  settlement_confirmed: ["requester", "approver", "allocation_owner"],
};
const messages: Record<NotificationEvent, string> = {
  approval_requested:
    "An approval request needs your attention. Sign in to review it.",
  approval_rejected:
    "An approval request was rejected. Sign in to review the outcome.",
  allocation_expired:
    "An allocation has expired. Sign in to review the next steps.",
  settlement_confirmed:
    "A transaction has reached final settlement. Sign in to review the receipt.",
};

export interface NotificationStore {
  upsertPreference(preference: NotificationPreference): Promise<void>;
  listRecipients(
    org: string,
    roles: NotificationRole[],
  ): Promise<NotificationPreference[]>;
  enqueue(jobs: NotificationJob[]): Promise<void>;
  claimDue(max: number, now: Date): Promise<NotificationJob[]>;
  finish(
    id: string,
    status: "delivered" | "failed" | "queued" | "cancelled",
    attempts: number,
    retryAt: Date,
  ): Promise<void>;
  inbox(org: string, member: string, limit: number): Promise<NotificationJob[]>;
}

export class InMemoryNotificationStore implements NotificationStore {
  private readonly preferences = new Map<
    string,
    NotificationPreference & { roles: NotificationRole[] }
  >();
  private readonly jobs = new Map<string, NotificationJob>();
  public setMemberRoles(
    org: string,
    member: string,
    roles: NotificationRole[],
  ) {
    for (const [key, value] of this.preferences)
      if (value.organizationId === org && value.memberId === member)
        this.preferences.set(key, { ...value, roles });
  }
  public async upsertPreference(p: NotificationPreference) {
    const key = [p.organizationId, p.memberId, p.channel].join("|");
    const roles = this.preferences.get(key)?.roles ?? [];
    this.preferences.set(key, { ...p, roles });
    if (!p.enabled)
      for (const job of this.jobs.values())
        if (
          job.organizationId === p.organizationId &&
          job.memberId === p.memberId &&
          job.channel === p.channel &&
          job.status === "queued"
        )
          job.status = "cancelled";
  }
  public async listRecipients(org: string, roles: NotificationRole[]) {
    return [...this.preferences.values()].filter(
      (p) =>
        p.enabled &&
        p.organizationId === org &&
        p.roles.some((role) => roles.includes(role)),
    );
  }
  public async enqueue(jobs: NotificationJob[]) {
    for (const job of jobs)
      if (
        ![...this.jobs.values()].some(
          (existing) =>
            existing.organizationId === job.organizationId &&
            existing.memberId === job.memberId &&
            existing.channel === job.channel &&
            existing.eventId === job.eventId,
        )
      )
        this.jobs.set(job.id, { ...job });
  }
  public async claimDue(max: number, now: Date) {
    const due = [...this.jobs.values()]
      .filter(
        (job) =>
          job.status === "queued" &&
          Date.parse(job.nextAttemptAt) <= now.getTime(),
      )
      .slice(0, max);
    due.forEach((job) => {
      job.status = "delivering";
    });
    return due.map((job) => ({ ...job }));
  }
  public async finish(
    id: string,
    status: "delivered" | "failed" | "queued" | "cancelled",
    attempts: number,
    retryAt: Date,
  ) {
    const job = this.jobs.get(id);
    if (job)
      Object.assign(job, {
        status,
        attempts,
        nextAttemptAt: retryAt.toISOString(),
      });
  }
  public async inbox(org: string, member: string, limit: number) {
    return [...this.jobs.values()]
      .filter(
        (job) =>
          job.organizationId === org &&
          job.memberId === member &&
          job.channel === "in_app",
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((job) => ({ ...job }));
  }
}

export class PostgresNotificationStore implements NotificationStore {
  public constructor(private readonly pool: Pool) {}
  public async upsertPreference(p: NotificationPreference) {
    await this.pool.query(
      `INSERT INTO notification_preferences
         (organization_id, member_id, channel, destination, enabled)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (organization_id, member_id, channel)
       DO UPDATE SET destination=EXCLUDED.destination, enabled=EXCLUDED.enabled, updated_at=NOW()`,
      [
        p.organizationId,
        p.memberId,
        p.channel,
        p.destination ?? null,
        p.enabled,
      ],
    );
    if (!p.enabled)
      await this.pool.query(
        `UPDATE notification_jobs SET status='cancelled', updated_at=NOW()
         WHERE organization_id=$1 AND member_id=$2 AND channel=$3 AND status='queued'`,
        [p.organizationId, p.memberId, p.channel],
      );
  }
  public async listRecipients(org: string, roles: NotificationRole[]) {
    const result = await this.pool.query<{
      organizationId: string;
      memberId: string;
      channel: NotificationChannel;
      destination: string | null;
      enabled: boolean;
    }>(
      `SELECT DISTINCT p.organization_id AS "organizationId", p.member_id AS "memberId",
         p.channel, p.destination, p.enabled
       FROM notification_preferences p JOIN member_roles r
         ON r.member_id=p.member_id AND r.organization_id=p.organization_id
       WHERE p.organization_id=$1 AND p.enabled=TRUE AND r.role::text = ANY($2::text[])`,
      [org, roles],
    );
    return result.rows.map((row) => ({
      ...row,
      destination: row.destination ?? undefined,
    }));
  }
  public async enqueue(jobs: NotificationJob[]) {
    for (const job of jobs) {
      await this.pool.query(
        `INSERT INTO notification_jobs
           (id, organization_id, member_id, event_id, event_type, channel, destination,
            status, attempts, next_attempt_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (organization_id, member_id, event_id, channel) DO NOTHING`,
        [
          job.id,
          job.organizationId,
          job.memberId,
          job.eventId,
          job.eventType,
          job.channel,
          job.destination ?? null,
          job.status,
          job.attempts,
          job.nextAttemptAt,
          job.createdAt,
        ],
      );
    }
  }
  public async claimDue(max: number, now: Date) {
    const result = await this.pool.query<{
      id: string;
      organizationId: string;
      memberId: string;
      eventId: string;
      eventType: NotificationEvent;
      channel: NotificationChannel;
      destination: string | null;
      status: DeliveryStatus;
      attempts: number;
      nextAttemptAt: Date;
      createdAt: Date;
    }>(
      `UPDATE notification_jobs j SET status='delivering'
       WHERE j.id IN (SELECT q.id FROM notification_jobs q
         WHERE q.status='queued' AND q.next_attempt_at <= $1
           AND EXISTS (SELECT 1 FROM notification_preferences p
               WHERE p.organization_id=q.organization_id
                 AND p.member_id=q.member_id
                 AND p.channel=q.channel AND p.enabled=TRUE)
         ORDER BY q.next_attempt_at, q.created_at FOR UPDATE OF q SKIP LOCKED LIMIT $2)
       RETURNING id, organization_id AS "organizationId", member_id AS "memberId",
         event_id AS "eventId", event_type AS "eventType", channel, destination, status,
         attempts, next_attempt_at AS "nextAttemptAt", created_at AS "createdAt"`,
      [now.toISOString(), max],
    );
    return result.rows.map((job) => ({
      ...job,
      destination: job.destination ?? undefined,
      nextAttemptAt: job.nextAttemptAt.toISOString(),
      createdAt: job.createdAt.toISOString(),
    }));
  }
  public async finish(
    id: string,
    status: "delivered" | "failed" | "queued" | "cancelled",
    attempts: number,
    retryAt: Date,
  ) {
    await this.pool.query(
      "UPDATE notification_jobs SET status=$2, attempts=$3, next_attempt_at=$4, updated_at=NOW() WHERE id=$1",
      [id, status, attempts, retryAt.toISOString()],
    );
  }
  public async inbox(org: string, member: string, limit: number) {
    const result = await this.pool.query<{
      id: string;
      organizationId: string;
      memberId: string;
      eventId: string;
      eventType: NotificationEvent;
      channel: NotificationChannel;
      destination: string | null;
      status: DeliveryStatus;
      attempts: number;
      nextAttemptAt: Date;
      createdAt: Date;
    }>(
      `SELECT id, organization_id AS "organizationId", member_id AS "memberId",
        event_id AS "eventId", event_type AS "eventType", channel, destination,
        status, attempts, next_attempt_at AS "nextAttemptAt", created_at AS "createdAt"
       FROM notification_jobs WHERE organization_id=$1 AND member_id=$2 AND channel='in_app'
       ORDER BY created_at DESC LIMIT $3`,
      [org, member, limit],
    );
    return result.rows.map((job) => ({
      ...job,
      destination: job.destination ?? undefined,
      nextAttemptAt: job.nextAttemptAt.toISOString(),
      createdAt: job.createdAt.toISOString(),
    }));
  }
}

export class NotificationService {
  public constructor(
    private readonly store: NotificationStore,
    private readonly webhooks: { email?: string; sms?: string } = {},
    private readonly monitor?: OperationalMonitor,
    private readonly clock: () => Date = () => new Date(),
    private readonly send: typeof fetch = fetch,
  ) {}
  public async subscribe(preference: NotificationPreference) {
    if (
      preference.channel !== "in_app" &&
      preference.enabled &&
      !preference.destination
    )
      throw new Error("Opted-in external channels require a destination");
    await this.store.upsertPreference(preference);
  }
  public async enqueueForEvent(
    org: string,
    eventId: string,
    eventType: NotificationEvent,
  ) {
    const recipients = await this.store.listRecipients(
      org,
      eventRoles[eventType],
    );
    const now = this.clock().toISOString();
    await this.store.enqueue(
      recipients.map((p) => ({
        id: randomUUID(),
        organizationId: org,
        memberId: p.memberId,
        eventId,
        eventType,
        channel: p.channel,
        destination: p.destination,
        status: "queued" as const,
        attempts: 0,
        nextAttemptAt: now,
        createdAt: now,
      })),
    );
    return { queued: recipients.length };
  }
  public async dispatch(limit = 25) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new Error("limit must be 1..100");
    const now = this.clock();
    const jobs = await this.store.claimDue(limit, now);
    for (const job of jobs) {
      const attempts = job.attempts + 1;
      let delivered = job.channel === "in_app";
      if (!delivered) {
        const url =
          job.channel === "email" ? this.webhooks.email : this.webhooks.sms;
        if (url && job.destination) {
          try {
            const result = await this.send(url, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "idempotency-key": job.id,
              },
              body: JSON.stringify({
                destination: job.destination,
                channel: job.channel,
                template: job.eventType,
                message: messages[job.eventType],
                deliveryId: job.id,
              }),
              signal: AbortSignal.timeout(5000),
            });
            delivered = result.ok;
          } catch {
            delivered = false;
          }
        }
      }
      const status = delivered
        ? "delivered"
        : attempts >= 5
          ? "failed"
          : "queued";
      const retryAt = new Date(
        now.getTime() + Math.min(3600000, 2000 * 2 ** attempts),
      );
      await this.store.finish(job.id, status, attempts, retryAt);
      this.monitor?.recordNotificationDelivery(
        job.channel,
        delivered ? "delivered" : status === "queued" ? "retried" : "failed",
      );
    }
    return {
      claimed: jobs.length,
      pendingExternal: jobs.filter((job) => job.channel !== "in_app").length,
    };
  }
  public async inbox(org: string, member: string, limit = 50) {
    const jobs = await this.store.inbox(org, member, limit);
    return jobs.map(({ id, eventType, status, createdAt }) => ({
      id,
      type: eventType,
      message: messages[eventType],
      status,
      createdAt,
    }));
  }
}
