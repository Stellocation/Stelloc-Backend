import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AuthenticatedPrincipal } from "./access-control.js";
import type { AppConfig } from "./config.js";
import type { ImmutableAuditService } from "./immutable-audit.js";
import type { NotificationService } from "./notifications.js";
import { notificationChannels } from "./notifications.js";
import {
  memberRoles,
  type MemberRole,
  type OrganizationStore,
} from "./organizations.js";
import type { TransactionLifecycleService } from "./transaction-lifecycle.js";

export interface ReliabilityServices {
  transactionLifecycle?: TransactionLifecycleService;
  notifications?: NotificationService;
  immutableAudit?: ImmutableAuditService;
  organizationStore?: OrganizationStore;
}
export interface ReliabilityAccess {
  principal(request: FastifyRequest): AuthenticatedPrincipal | undefined;
  requireRoles(
    request: FastifyRequest,
    reply: FastifyReply,
    roles: readonly MemberRole[],
  ): Promise<boolean>;
  requireVault(request: FastifyRequest, reply: FastifyReply): Promise<boolean>;
}

const hashSchema = z.string().regex(/^[a-f0-9]{64}$/i);
const preferenceSchema = z
  .object({
    channel: z.enum(notificationChannels),
    enabled: z.boolean(),
    destination: z.string().max(250).optional(),
  })
  .strict();
const adminEventSchema = z
  .object({
    eventId: z.string().min(1).max(160),
    type: z.enum(["approval_rejected", "allocation_expired"]),
  })
  .strict();

export function registerReliabilityRoutes(
  app: FastifyInstance,
  _config: AppConfig,
  services: ReliabilityServices,
  access: ReliabilityAccess,
): void {
  const reject = (
    request: FastifyRequest,
    reply: FastifyReply,
    code: string,
    message: string,
    status = 503,
  ) =>
    reply
      .status(status)
      .send({ error: { code, message, requestId: request.id } });

  app.get("/v1/vault/lifecycle/:transactionHash", async (request, reply) => {
    if (!(await access.requireRoles(request, reply, memberRoles))) return;
    if (!(await access.requireVault(request, reply))) return;
    const params = z
      .object({ transactionHash: hashSchema })
      .safeParse(request.params);
    if (!params.success)
      return reject(
        request,
        reply,
        "INVALID_REQUEST",
        "Invalid transaction hash",
        400,
      );
    if (!services.transactionLifecycle)
      return reject(
        request,
        reply,
        "LIFECYCLE_UNAVAILABLE",
        "Lifecycle service not configured",
      );
    const record = await services.transactionLifecycle.get(
      params.data.transactionHash,
    );
    const actor = access.principal(request)!;
    if (!record || record.organizationId !== actor.organizationId)
      return reject(
        request,
        reply,
        "TRANSACTION_NOT_FOUND",
        "Transaction not found",
        404,
      );
    return reply
      .header("Cache-Control", "no-store")
      .send({ transaction: record });
  });

  app.post("/v1/notifications/preferences", async (request, reply) => {
    if (!(await access.requireRoles(request, reply, memberRoles))) return;
    if (!services.notifications)
      return reject(
        request,
        reply,
        "NOTIFICATIONS_UNAVAILABLE",
        "Notifications not configured",
      );
    const body = preferenceSchema.safeParse(request.body);
    if (!body.success)
      return reject(
        request,
        reply,
        "INVALID_REQUEST",
        "Invalid preference",
        400,
      );
    const { channel, destination, enabled } = body.data;
    if (
      enabled &&
      channel === "email" &&
      (!destination || !z.string().email().safeParse(destination).success)
    )
      return reject(
        request,
        reply,
        "INVALID_DESTINATION",
        "Valid email address required",
        400,
      );
    if (
      enabled &&
      channel === "sms" &&
      (!destination || !/^\+[1-9]\d{7,14}$/.test(destination))
    )
      return reject(
        request,
        reply,
        "INVALID_DESTINATION",
        "E.164 telephone number required",
        400,
      );
    const actor = access.principal(request)!;
    await services.notifications.subscribe({
      organizationId: actor.organizationId,
      memberId: actor.memberId,
      channel,
      enabled,
      destination: enabled && channel !== "in_app" ? destination : undefined,
    });
    return { saved: true };
  });

  app.get("/v1/notifications/inbox", async (request, reply) => {
    if (!(await access.requireRoles(request, reply, memberRoles))) return;
    if (!services.notifications)
      return reject(
        request,
        reply,
        "NOTIFICATIONS_UNAVAILABLE",
        "Notifications not configured",
      );
    const actor = access.principal(request)!;
    return {
      notifications: await services.notifications.inbox(
        actor.organizationId,
        actor.memberId,
      ),
    };
  });

  // A privileged manager may enqueue policy outcomes; chain settlement can only be
  // created by the trusted ledger indexer, not by an HTTP caller.
  app.post("/v1/notifications/events", async (request, reply) => {
    if (!(await access.requireRoles(request, reply, ["organization_admin"])))
      return;
    if (!(await access.requireVault(request, reply))) return;
    if (!services.notifications)
      return reject(
        request,
        reply,
        "NOTIFICATIONS_UNAVAILABLE",
        "Notifications not configured",
      );
    const body = adminEventSchema.safeParse(request.body);
    if (!body.success)
      return reject(
        request,
        reply,
        "INVALID_REQUEST",
        "Invalid notification event",
        400,
      );
    const actor = access.principal(request)!;
    const result = await services.notifications.enqueueForEvent(
      actor.organizationId,
      body.data.eventId,
      body.data.type,
    );
    await services.immutableAudit?.append({
      organizationId: actor.organizationId,
      actorMemberId: actor.memberId,
      eventType: "notification_event_recorded",
      data: { notificationType: body.data.type, eventId: body.data.eventId },
    });
    return result;
  });

  app.get("/v1/audit/immutable/export", async (request, reply) => {
    if (!(await access.requireRoles(request, reply, memberRoles))) return;
    if (!services.immutableAudit || !services.organizationStore)
      return reject(
        request,
        reply,
        "AUDIT_EXPORT_UNAVAILABLE",
        "Audit export not configured",
      );
    const actor = access.principal(request)!;
    const authorized: MemberRole[] = [];
    for (const role of memberRoles)
      if (
        await services.organizationStore.hasRole(
          actor.memberId,
          role,
          actor.organizationId,
        )
      )
        authorized.push(role);
    if (!authorized.length)
      return reject(
        request,
        reply,
        "AUDIT_ROLE_REQUIRED",
        "Role required",
        403,
      );
    try {
      const evidence = await services.immutableAudit.exportSigned(
        actor,
        authorized,
      );
      return reply
        .header("Cache-Control", "no-store")
        .header(
          "Content-Disposition",
          'attachment; filename="stelloc-immutable-audit.json"',
        )
        .send(evidence);
    } catch {
      return reject(
        request,
        reply,
        "AUDIT_INTEGRITY_UNAVAILABLE",
        "Audit verification failed",
      );
    }
  });
}
