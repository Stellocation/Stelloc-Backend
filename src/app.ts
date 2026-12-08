import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import { z } from "zod";
import {
  AccessControl,
  AccessControlError,
  type AuthenticatedPrincipal,
} from "./access-control.js";
import { WalletAuthError, type WalletAuthService } from "./wallet-auth.js";
import { ComplianceError, type ComplianceService } from "./compliance.js";
import { OrganizationAdministrationService } from "./organization-administration.js";
import {
  OrganizationError,
  memberRoles,
  type MemberRole,
  type OrganizationStore,
} from "./organizations.js";

import {
  ApprovalAuthorizationService,
  isApprovalAuthorizationError,
} from "./approval-authorization.js";
import type { AppConfig } from "./config.js";
import { OperationalMonitor } from "./operations.js";
import { publicMainnetRelease } from "./mainnet-release.js";
import { publicReleasePolicy } from "./release-policy.js";
import {
  VaultTransactionError,
  VaultTransactionService,
  type VaultTransactionRequest,
} from "./vault-transaction-service.js";
import { VaultAuditIndexer, type VaultAuditStore } from "./vault-audit.js";
import {
  WalletTransactionSubmissionError,
  WalletTransactionSubmissionService,
} from "./wallet-transaction-submission.js";

const paymentApprovalAuthorizationSchema = z.object({
  organizationId: z.string().uuid(),
  vaultContractId: z.string().min(1),
  allocationId: z.string().regex(/^\d+$/),
  requesterMemberId: z.string().uuid(),
  approverMemberId: z.string().uuid(),
});

const positiveInteger = z.string().regex(/^\d+$/);
const positiveAmount = z.string().regex(/^[1-9]\d*$/);
const stellarAddress = z.string().min(1);
const signedTransactionSchema = z
  .object({ signedTransactionXdr: z.string().min(1).max(100_000) })
  .strict();
const idempotencyKeySchema = z.string().uuid();
const transactionHashSchema = z.string().regex(/^[a-f0-9]{64}$/i);
const memberSchema = z
  .object({
    id: z.string().uuid(),
    stellarAddress: stellarAddress,
    displayName: z.string().min(1).max(160),
  })
  .strict();
const roleSchema = z
  .object({ memberId: z.string().uuid(), role: z.enum(memberRoles) })
  .strict();
const authoritySchema = z
  .object({
    memberId: z.string().uuid(),
    vaultContractId: z.string().min(1),
    allocationId: positiveInteger,
  })
  .strict();
const vaultTransactionSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("create-allocation"),
      sourceAccount: stellarAddress,
      allocationId: positiveInteger,
      owner: stellarAddress,
      approver: stellarAddress,
      token: stellarAddress,
      perPaymentLimit: positiveAmount,
      expiresAtLedger: z.number().int().min(0).max(4_294_967_295),
      allowedRecipients: z.array(stellarAddress),
    })
    .strict(),
  z
    .object({
      action: z.literal("deposit"),
      sourceAccount: stellarAddress,
      allocationId: positiveInteger,
      from: stellarAddress,
      amount: positiveAmount,
    })
    .strict(),
  z
    .object({
      action: z.literal("request-payment"),
      sourceAccount: stellarAddress,
      allocationId: positiveInteger,
      recipient: stellarAddress,
      amount: positiveAmount,
      referenceHex: z.string().regex(/^[a-fA-F0-9]{64}$/),
    })
    .strict(),
  z
    .object({
      action: z.literal("approve-payment"),
      sourceAccount: stellarAddress,
      paymentId: positiveInteger,
    })
    .strict(),
  z
    .object({
      action: z.literal("execute-payment"),
      sourceAccount: stellarAddress,
      paymentId: positiveInteger,
    })
    .strict(),
]);

export interface AppDependencies {
  approvalAuthorization?: ApprovalAuthorizationService;
  vaultTransactions?: VaultTransactionService;
  walletTransactionSubmission?: WalletTransactionSubmissionService;
  vaultAuditIndexer?: VaultAuditIndexer;
  vaultAuditStore?: VaultAuditStore;
  accessControl?: AccessControl;
  routeCollector?: string[];
  walletAuth?: WalletAuthService;
  organizationStore?: OrganizationStore;
  vaultTenantAccess?: (
    organizationId: string,
    vaultContractId: string,
  ) => Promise<boolean>;
  organizationAdministration?: OrganizationAdministrationService;
  readiness?: () => Promise<void>;
  operationalMonitor?: OperationalMonitor;
  compliance?: ComplianceService;
}

export function buildApp(
  config: AppConfig,
  dependencies: AppDependencies = {},
): FastifyInstance {
  const app = Fastify({
    bodyLimit: 100_000,
    logger: {
      level: config.LOG_LEVEL,
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers.x-stelloc-organization-id",
          "req.headers.idempotency-key",
          "req.body.signedTransactionXdr",
          "req.body.signature",
          "req.body.accessToken",
          "req.body.token",
          "req.body.secret",
          "req.body.secretKey",
          "req.body.privateKey",
        ],
        remove: true,
      },
    },
  });
  if (dependencies.routeCollector)
    app.addHook("onRoute", (route) => {
      const methods = Array.isArray(route.method)
        ? route.method
        : [route.method];
      for (const method of methods) {
        if (method !== "HEAD" && method !== "OPTIONS")
          dependencies.routeCollector!.push(`${method} ${route.url}`);
      }
    });
  const allowedOrigins = new Set(
    (config.STELLOC_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
  const rateWindows = new Map<string, { count: number; startedAt: number }>();
  const operationalMonitor =
    dependencies.operationalMonitor ?? new OperationalMonitor();
  app.addHook("onRequest", async (request, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header(
      "Content-Security-Policy",
      "default-src 'none'; frame-ancestors 'none'",
    );
    const origin = request.headers.origin;
    if (origin && !allowedOrigins.has(origin))
      return reply.status(403).send({
        error: {
          code: "ORIGIN_FORBIDDEN",
          message: "Origin is not allowed",
          requestId: request.id,
        },
      });
    if (origin)
      reply
        .header("Access-Control-Allow-Origin", origin)
        .header("Vary", "Origin");
    if (request.method === "OPTIONS" && request.url.startsWith("/v1/"))
      return reply
        .status(204)
        .header(
          "Access-Control-Allow-Methods",
          "GET, POST, PATCH, DELETE, OPTIONS",
        )
        .header(
          "Access-Control-Allow-Headers",
          "Authorization, Content-Type, Idempotency-Key, X-Stelloc-Organization-Id",
        )
        .header("Access-Control-Max-Age", "600")
        .send();
    if (!request.url.startsWith("/v1/")) return;
    const now = Date.now();
    const current = rateWindows.get(request.ip);
    const window =
      !current || now - current.startedAt >= 60_000
        ? { count: 0, startedAt: now }
        : current;
    window.count += 1;
    rateWindows.set(request.ip, window);
    if (window.count > (config.STELLOC_RATE_LIMIT_MAX ?? 120))
      return reply
        .status(429)
        .header("Retry-After", "60")
        .send({
          error: {
            code: "RATE_LIMITED",
            message: "Too many requests",
            requestId: request.id,
          },
        });
  });
  app.addHook("onResponse", async (request, reply) => {
    operationalMonitor.recordHttpResponse(
      request.method,
      request.routeOptions.url ?? "unmatched",
      reply.statusCode,
    );
  });
  const accessControl =
    dependencies.accessControl ??
    new AccessControl(config, dependencies.walletAuth);
  const principals = new WeakMap<FastifyRequest, AuthenticatedPrincipal>();
  app.addHook("onRequest", async (request, reply) => {
    if (!request.url.startsWith("/v1/") || request.method === "OPTIONS") return;
    const path = request.url.split("?")[0];
    if (
      request.method === "POST" &&
      (path === "/v1/auth/challenge" || path === "/v1/auth/sessions")
    )
      return;
    try {
      const principal = await accessControl.authenticate(
        request.headers.authorization,
        request.headers["x-stelloc-organization-id"] as string | undefined,
      );
      principals.set(request, principal);
    } catch (error) {
      if (error instanceof AccessControlError)
        return reply
          .status(error.code === "TENANT_SCOPE_FORBIDDEN" ? 403 : 401)
          .send({
            error: {
              code: error.code,
              message: error.message,
              requestId: request.id,
            },
          });
      throw error;
    }
  });

  if (dependencies.compliance)
    app.addHook("preHandler", async (request, reply) => {
      const path = request.url.split("?")[0];
      if (
        request.method !== "POST" ||
        ![
          "/v1/payment-approvals/authorize",
          "/v1/vault/transactions",
          "/v1/vault/transactions/submit",
        ].includes(path!)
      )
        return;
      const principal = principals.get(request);
      if (!principal)
        return reply.status(401).send({
          error: {
            code: "AUTHENTICATION_REQUIRED",
            requestId: request.id,
          },
        });
      try {
        await dependencies.compliance!.requireAllowed(principal);
      } catch (error) {
        if (error instanceof ComplianceError)
          return reply.status(error.statusCode).send({
            error: {
              code: error.code,
              message: error.message,
              requestId: request.id,
            },
          });
        throw error;
      }
    });

  app.get("/health", async () => ({
    status: "ok",
    service: "stelloc-backend",
    environment: config.NODE_ENV,
  }));
  app.get("/policy", async () =>
    publicReleasePolicy(
      config.STELLOC_NETWORK_MODE,
      config.STELLOC_RELEASE_POLICY_JSON,
    ),
  );
  app.get("/release", async () =>
    publicMainnetRelease(config.STELLOC_MAINNET_RELEASE_JSON),
  );
  app.get("/ready", async (_request, reply) => {
    try {
      await dependencies.readiness?.();
      return { status: "ready", service: "stelloc-backend" };
    } catch (error) {
      await operationalMonitor.recordDependencyFailure(
        "database",
        "readiness",
        error,
      );
      return reply.status(503).send({
        status: "not_ready",
        service: "stelloc-backend",
      });
    }
  });
  app.get("/metrics", async (request, reply) => {
    const expectedToken = config.STELLOC_METRICS_TOKEN;
    if (
      expectedToken &&
      request.headers.authorization !== `Bearer ${expectedToken}`
    )
      return reply.status(401).send({
        error: {
          code: "METRICS_AUTHENTICATION_REQUIRED",
          message: "A valid metrics bearer token is required",
          requestId: request.id,
        },
      });
    return reply
      .type("text/plain; version=0.0.4; charset=utf-8")
      .send(operationalMonitor.renderPrometheus());
  });
  const unauthorized = (
    reply: FastifyReply,
    request: FastifyRequest,
    code: string,
    message: string,
    status = 403,
  ) =>
    reply.status(status).send({
      error: { code, message, requestId: request.id },
    });

  const requireRoles = async (
    request: FastifyRequest,
    reply: FastifyReply,
    roles: readonly MemberRole[],
  ): Promise<boolean> => {
    const principal = principals.get(request);
    if (!principal) {
      unauthorized(
        reply,
        request,
        "AUTHENTICATION_REQUIRED",
        "Authentication is required",
        401,
      );
      return false;
    }
    const store = dependencies.organizationStore;
    if (!store) {
      unauthorized(
        reply,
        request,
        "AUTHORIZATION_UNAVAILABLE",
        "Role enforcement is not configured",
        503,
      );
      return false;
    }
    const member = await store.getMember(
      principal.memberId,
      principal.organizationId,
    );
    if (!member || member.organizationId !== principal.organizationId) {
      unauthorized(
        reply,
        request,
        "TENANT_SCOPE_FORBIDDEN",
        "Member does not belong to this tenant",
      );
      return false;
    }
    for (const role of roles) {
      if (
        await store.hasRole(principal.memberId, role, principal.organizationId)
      )
        return true;
    }
    unauthorized(
      reply,
      request,
      "ROLE_FORBIDDEN",
      "This role cannot perform the requested action",
    );
    return false;
  };

  const requireVault = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<boolean> => {
    const principal = principals.get(request);
    if (
      !principal ||
      !dependencies.vaultTenantAccess ||
      !(await dependencies.vaultTenantAccess(
        principal.organizationId,
        config.STELLOC_VAULT_CONTRACT_ID,
      ))
    ) {
      unauthorized(
        reply,
        request,
        "VAULT_TENANT_FORBIDDEN",
        "Vault is not assigned to this organization",
      );
      return false;
    }
    return true;
  };

  const admin = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!dependencies.organizationAdministration) {
      unauthorized(
        reply,
        request,
        "ADMINISTRATION_UNAVAILABLE",
        "Organization administration is not configured",
        503,
      );
      return undefined;
    }
    return principals.get(request);
  };

  const authError = (
    error: unknown,
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    if (error instanceof WalletAuthError)
      return unauthorized(
        reply,
        request,
        error.code,
        error.message,
        error.statusCode,
      );
    throw error;
  };

  const challengeSchema = z
    .object({
      organizationId: z.string().uuid(),
      memberId: z.string().uuid(),
    })
    .strict();
  const loginSchema = z
    .object({
      challengeId: z.string().uuid(),
      signature: z.string().min(1).max(256),
    })
    .strict();
  app.post("/v1/auth/challenge", async (request, reply) => {
    const parsed = challengeSchema.safeParse(request.body);
    if (!parsed.success)
      return unauthorized(
        reply,
        request,
        "INVALID_REQUEST",
        "Invalid challenge request",
        400,
      );
    if (!dependencies.walletAuth)
      return unauthorized(
        reply,
        request,
        "AUTHENTICATION_UNAVAILABLE",
        "Wallet login is not configured",
        503,
      );
    try {
      return await dependencies.walletAuth.challenge(
        parsed.data.organizationId,
        parsed.data.memberId,
      );
    } catch (error) {
      return authError(error, request, reply);
    }
  });
  app.post("/v1/auth/sessions", async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success)
      return unauthorized(
        reply,
        request,
        "INVALID_REQUEST",
        "Invalid session request",
        400,
      );
    if (!dependencies.walletAuth)
      return unauthorized(
        reply,
        request,
        "AUTHENTICATION_UNAVAILABLE",
        "Wallet login is not configured",
        503,
      );
    try {
      reply.header("Cache-Control", "no-store");
      return await dependencies.walletAuth.login(
        parsed.data.challengeId,
        parsed.data.signature,
      );
    } catch (error) {
      return authError(error, request, reply);
    }
  });
  app.post("/v1/auth/logout", async (request, reply) => {
    if (!dependencies.walletAuth)
      return unauthorized(
        reply,
        request,
        "AUTHENTICATION_UNAVAILABLE",
        "Wallet logout is not configured",
        503,
      );
    await dependencies.walletAuth.logout(
      request.headers.authorization!.slice("Bearer ".length),
    );
    return reply.status(204).send();
  });

  app.post("/v1/organization/members", async (request, reply) => {
    const input = memberSchema.safeParse(request.body);
    const principal = await admin(request, reply);
    if (!principal) return;
    if (!input.success)
      return reply.status(400).send({
        error: {
          code: "INVALID_REQUEST",
          message: "Member input is invalid",
          requestId: request.id,
        },
      });
    try {
      await dependencies.organizationAdministration!.addMember(
        principal,
        input.data,
      );
      return reply.status(201).send({ member: input.data });
    } catch (error) {
      return organizationError(error, request.id, reply);
    }
  });
  app.post("/v1/organization/roles", async (request, reply) => {
    const input = roleSchema.safeParse(request.body);
    const principal = await admin(request, reply);
    if (!principal) return;
    if (!input.success)
      return reply.status(400).send({
        error: {
          code: "INVALID_REQUEST",
          message: "Role input is invalid",
          requestId: request.id,
        },
      });
    try {
      await dependencies.organizationAdministration!.grantRole(
        principal,
        input.data.memberId,
        input.data.role,
      );
      return reply.status(201).send({ granted: true });
    } catch (error) {
      return organizationError(error, request.id, reply);
    }
  });
  app.post("/v1/organization/approval-authorities", async (request, reply) => {
    const input = authoritySchema.safeParse(request.body);
    const principal = await admin(request, reply);
    if (!principal) return;
    if (!input.success)
      return reply.status(400).send({
        error: {
          code: "INVALID_REQUEST",
          message: "Approval authority input is invalid",
          requestId: request.id,
        },
      });
    try {
      await dependencies.organizationAdministration!.createAuthority(
        principal,
        input.data,
      );
      return reply.status(201).send({ created: true });
    } catch (error) {
      return organizationError(error, request.id, reply);
    }
  });
  app.delete(
    "/v1/organization/approval-authorities/:id",
    async (request, reply) => {
      const id = z.object({ id: z.string().uuid() }).safeParse(request.params);
      const principal = await admin(request, reply);
      if (!principal) return;
      if (!id.success)
        return reply.status(400).send({
          error: {
            code: "INVALID_REQUEST",
            message: "Authority ID is invalid",
            requestId: request.id,
          },
        });
      try {
        await dependencies.organizationAdministration!.revokeAuthority(
          principal,
          id.data.id,
        );
        return reply.status(204).send();
      } catch (error) {
        return organizationError(error, request.id, reply);
      }
    },
  );

  app.post("/v1/payment-approvals/authorize", async (request, reply) => {
    const parsed = paymentApprovalAuthorizationSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: {
          code: "INVALID_REQUEST",
          message: "Payment approval authorization input is invalid",
          requestId: request.id,
        },
      });
    }
    if (!dependencies.approvalAuthorization) {
      return reply.status(503).send({
        error: {
          code: "AUTHORIZATION_UNAVAILABLE",
          message: "Approval authorization is not configured",
          requestId: request.id,
        },
      });
    }

    const principal = principals.get(request);
    if (
      !principal ||
      principal.organizationId !== parsed.data.organizationId ||
      principal.memberId !== parsed.data.approverMemberId
    )
      return unauthorized(
        reply,
        request,
        "APPROVER_IDENTITY_MISMATCH",
        "Caller must be the selected approver",
      );
    try {
      await dependencies.approvalAuthorization.authorizePaymentApproval(
        parsed.data,
      );
      return { authorized: true };
    } catch (error) {
      if (isApprovalAuthorizationError(error)) {
        return reply.status(403).send({
          error: {
            code: error.code,
            message: error.message,
            requestId: request.id,
          },
        });
      }
      throw error;
    }
  });

  app.post("/v1/vault/transactions", async (request, reply) => {
    const parsed = vaultTransactionSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: {
          code: "INVALID_REQUEST",
          message: "Vault transaction input is invalid",
          requestId: request.id,
        },
      });
    }
    if (!dependencies.vaultTransactions) {
      return reply.status(503).send({
        error: {
          code: "VAULT_TRANSACTIONS_UNAVAILABLE",
          message: "Vault transaction preparation is not configured",
          requestId: request.id,
        },
      });
    }

    const roles: MemberRole[] =
      parsed.data.action === "request-payment"
        ? ["requester"]
        : parsed.data.action === "approve-payment"
          ? ["approver"]
          : parsed.data.action === "deposit"
            ? ["allocation_owner", "requester"]
            : ["organization_admin", "allocation_owner"];
    if (!(await requireRoles(request, reply, roles))) return;
    if (!(await requireVault(request, reply))) return;
    const principal = principals.get(request)!;
    const member = await dependencies.organizationStore!.getMember(
      principal.memberId,
      principal.organizationId,
    );
    if (member?.stellarAddress !== parsed.data.sourceAccount)
      return unauthorized(
        reply,
        request,
        "SOURCE_WALLET_MISMATCH",
        "Source wallet must belong to the caller",
      );
    try {
      return await dependencies.vaultTransactions.prepare(
        parsed.data as VaultTransactionRequest,
      );
    } catch (error) {
      if (error instanceof VaultTransactionError) {
        return reply.status(error.statusCode).send({
          error: {
            code: error.code,
            message: error.message,
            requestId: request.id,
          },
        });
      }
      throw error;
    }
  });

  app.post("/v1/vault/transactions/submit", async (request, reply) => {
    const parsed = signedTransactionSchema.safeParse(request.body);
    const idempotencyKey = idempotencyKeySchema.safeParse(
      request.headers["idempotency-key"],
    );
    if (!parsed.success || !idempotencyKey.success) {
      return reply.status(400).send({
        error: {
          code: "INVALID_REQUEST",
          message:
            "A signed transaction XDR and UUID Idempotency-Key header are required",
          requestId: request.id,
        },
      });
    }
    if (!dependencies.walletTransactionSubmission) {
      return reply.status(503).send({
        error: {
          code: "TRANSACTION_SUBMISSION_UNAVAILABLE",
          message: "Wallet transaction submission is not configured",
          requestId: request.id,
        },
      });
    }
    if (
      !(await requireRoles(request, reply, [
        "organization_admin",
        "allocation_owner",
        "approver",
        "requester",
      ]))
    )
      return;
    if (!(await requireVault(request, reply))) return;
    const principal = principals.get(request)!;
    const member = await dependencies.organizationStore!.getMember(
      principal.memberId,
      principal.organizationId,
    );
    if (!member)
      return unauthorized(
        reply,
        request,
        "TENANT_SCOPE_FORBIDDEN",
        "Caller is not an organization member",
      );
    try {
      return await dependencies.walletTransactionSubmission.submit(
        parsed.data.signedTransactionXdr,
        idempotencyKey.data,
        principal.organizationId,
        member.stellarAddress,
      );
    } catch (error) {
      if (error instanceof WalletTransactionSubmissionError) {
        return reply.status(error.statusCode).send({
          error: {
            code: error.code,
            message: error.message,
            requestId: request.id,
          },
        });
      }
      throw error;
    }
  });

  app.get(
    "/v1/vault/transactions/:transactionHash/status",
    async (request, reply) => {
      const parsed = z
        .object({ transactionHash: transactionHashSchema })
        .safeParse(request.params);
      if (!parsed.success) {
        return reply.status(400).send({
          error: {
            code: "INVALID_REQUEST",
            message: "transactionHash must be a 64-character hash",
            requestId: request.id,
          },
        });
      }
      if (!dependencies.walletTransactionSubmission) {
        return reply.status(503).send({
          error: {
            code: "TRANSACTION_SUBMISSION_UNAVAILABLE",
            message: "Wallet transaction submission is not configured",
            requestId: request.id,
          },
        });
      }
      if (
        !(await requireRoles(request, reply, [
          "organization_admin",
          "allocation_owner",
          "approver",
          "requester",
          "auditor",
          "viewer",
        ]))
      )
        return;
      if (!(await requireVault(request, reply))) return;
      try {
        return await dependencies.walletTransactionSubmission.status(
          parsed.data.transactionHash,
          principals.get(request)!.organizationId,
        );
      } catch (error) {
        if (error instanceof WalletTransactionSubmissionError) {
          return reply.status(error.statusCode).send({
            error: {
              code: error.code,
              message: error.message,
              requestId: request.id,
            },
          });
        }
        throw error;
      }
    },
  );

  app.post("/v1/audit/index", async (request, reply) => {
    if (!dependencies.vaultAuditIndexer) {
      return reply.status(503).send({
        error: {
          code: "AUDIT_INDEXER_UNAVAILABLE",
          message: "Audit event indexing is not configured",
          requestId: request.id,
        },
      });
    }
    if (
      !(await requireRoles(request, reply, ["organization_admin", "auditor"]))
    )
      return;
    if (!(await requireVault(request, reply))) return;
    try {
      return await dependencies.vaultAuditIndexer.sync();
    } catch (error) {
      await operationalMonitor.recordDependencyFailure(
        "stellar_rpc",
        "event_index",
        error,
      );
      return reply.status(502).send({
        error: {
          code: "STELLAR_RPC_UNAVAILABLE",
          message: "Stellar RPC could not provide vault events",
          requestId: request.id,
        },
      });
    }
  });

  app.get("/v1/audit/allocations/:allocationId", async (request, reply) => {
    const allocationId = z
      .object({ allocationId: z.string().regex(/^\d+$/) })
      .safeParse(request.params);
    if (!allocationId.success) {
      return reply.status(400).send({
        error: {
          code: "INVALID_REQUEST",
          message: "allocationId must be an integer",
          requestId: request.id,
        },
      });
    }
    if (!dependencies.vaultAuditStore) {
      return reply.status(503).send({
        error: {
          code: "AUDIT_STORE_UNAVAILABLE",
          message: "Audit storage is not configured",
          requestId: request.id,
        },
      });
    }
    if (
      !(await requireRoles(request, reply, [
        "organization_admin",
        "allocation_owner",
        "requester",
        "approver",
        "auditor",
        "viewer",
      ]))
    )
      return;
    if (!(await requireVault(request, reply))) return;
    return {
      events: await dependencies.vaultAuditStore.listAllocation(
        config.STELLOC_VAULT_CONTRACT_ID,
        allocationId.data.allocationId,
        principals.get(request)!.organizationId,
      ),
    };
  });

  app.get("/v1/audit/payments/:paymentId", async (request, reply) => {
    const paymentId = z
      .object({ paymentId: z.string().regex(/^\d+$/) })
      .safeParse(request.params);
    if (!paymentId.success) {
      return reply.status(400).send({
        error: {
          code: "INVALID_REQUEST",
          message: "paymentId must be an integer",
          requestId: request.id,
        },
      });
    }
    if (!dependencies.vaultAuditStore) {
      return reply.status(503).send({
        error: {
          code: "AUDIT_STORE_UNAVAILABLE",
          message: "Audit storage is not configured",
          requestId: request.id,
        },
      });
    }
    if (
      !(await requireRoles(request, reply, [
        "organization_admin",
        "allocation_owner",
        "requester",
        "approver",
        "auditor",
        "viewer",
      ]))
    )
      return;
    if (!(await requireVault(request, reply))) return;
    return {
      events: await dependencies.vaultAuditStore.listPayment(
        config.STELLOC_VAULT_CONTRACT_ID,
        paymentId.data.paymentId,
        principals.get(request)!.organizationId,
      ),
    };
  });

  app.setNotFoundHandler((request, reply) =>
    reply.status(404).send({
      error: {
        code: "NOT_FOUND",
        message: `Route ${request.method} ${request.url} does not exist`,
        requestId: request.id,
      },
    }),
  );

  app.setErrorHandler((error, request, reply) => {
    request.log.error(error, "Unhandled API error");
    const fastifyError = error as FastifyError;
    const statusCode =
      fastifyError.statusCode && fastifyError.statusCode >= 400
        ? fastifyError.statusCode
        : 500;

    return reply.status(statusCode).send({
      error: {
        code: statusCode === 500 ? "INTERNAL_ERROR" : "REQUEST_ERROR",
        message:
          statusCode === 500
            ? "An unexpected error occurred"
            : fastifyError.message,
        requestId: request.id,
      },
    });
  });

  return app;
}

function organizationError(
  error: unknown,
  requestId: string,
  reply: FastifyReply,
) {
  if (error instanceof OrganizationError)
    return reply
      .status(403)
      .send({ error: { code: error.code, message: error.message, requestId } });
  throw error;
}
