import "dotenv/config";

import { Pool } from "pg";

import { ApprovalAuthorizationService } from "./approval-authorization.js";
import { AccessControl } from "./access-control.js";
import { ComplianceService } from "./compliance.js";
import { registerComplianceRoutes } from "./compliance-routes.js";
import { PrivacyService } from "./privacy.js";
import { registerPrivacyRoutes } from "./privacy-routes.js";
import {
  ConnectionCodeService,
  InMemoryConnectionCodeStore,
  PostgresConnectionCodeStore,
} from "./connection-codes.js";
import {
  FinancialIdempotencyService,
  MemoryFinancialIdempotencyStore,
  PostgresFinancialIdempotencyStore,
} from "./financial-idempotency.js";
import { JobQueue, PostgresJobStore } from "./job-queue.js";
import { MemoryRateLimitStore, PostgresRateLimitStore } from "./rate-limit.js";
import {
  InMemoryWalletAuthStore,
  PostgresWalletAuthStore,
  WalletAuthService,
} from "./wallet-auth.js";
import { buildApp } from "./app.js";
import { ConfigurationError, readConfig } from "./config.js";
import {
  OrganizationRepository,
  PostgresOrganizationRepository,
} from "./organizations.js";
import { OrganizationAdministrationService } from "./organization-administration.js";
import { verifyMigrations } from "./migrations.js";
import { createWebhookAlertSink, OperationalMonitor } from "./operations.js";
import { createOtlpExporter } from "./tracing.js";
import { startReconciliationSchedule } from "./reconciliation-scheduler.js";
import { VaultTransactionService } from "./vault-transaction-service.js";
import { ResilientRpc } from "./resilient-rpc.js";
import {
  InMemoryTransactionLifecycleStore,
  PostgresTransactionLifecycleStore,
  TransactionLifecycleService,
} from "./transaction-lifecycle.js";
import {
  InMemoryNotificationStore,
  PostgresNotificationStore,
  NotificationService,
} from "./notifications.js";
import {
  InMemoryImmutableAuditStore,
  PostgresImmutableAuditStore,
  ImmutableAuditService,
} from "./immutable-audit.js";
import {
  InMemoryVaultAuditStore,
  PostgresVaultAuditStore,
  VaultAuditIndexer,
} from "./vault-audit.js";
import {
  InMemoryWalletTransactionSubmissionStore,
  PostgresWalletTransactionSubmissionStore,
  WalletTransactionSubmissionService,
} from "./wallet-transaction-submission.js";

async function start(): Promise<void> {
  try {
    const config = readConfig();
    const databasePool = config.DATABASE_URL
      ? new Pool({ connectionString: config.DATABASE_URL })
      : undefined;
    if (databasePool && config.NODE_ENV === "production")
      await verifyMigrations(databasePool);
    const auditStore = databasePool
      ? new PostgresVaultAuditStore(databasePool)
      : new InMemoryVaultAuditStore();
    const submissionStore = databasePool
      ? new PostgresWalletTransactionSubmissionStore(databasePool)
      : new InMemoryWalletTransactionSubmissionStore();
    const organizations = databasePool
      ? new PostgresOrganizationRepository(databasePool)
      : new OrganizationRepository();
    const walletAuth = new WalletAuthService(
      config,
      organizations,
      databasePool
        ? new PostgresWalletAuthStore(databasePool)
        : new InMemoryWalletAuthStore(),
    );
    const accessControl = new AccessControl(config, walletAuth);
    const compliance = databasePool
      ? new ComplianceService(databasePool, organizations, config)
      : undefined;
    const privacy = databasePool
      ? new PrivacyService(
          databasePool,
          organizations,
          config.STELLOC_ACCOUNT_RETENTION_DAYS ?? 365,
          config.STELLOC_FINANCIAL_AUDIT_RETENTION_DAYS ?? 2555,
        )
      : undefined;
    const jobs = databasePool
      ? new JobQueue(new PostgresJobStore(databasePool))
      : undefined;
    const operationalMonitor = new OperationalMonitor({
      alertSink: config.STELLOC_ALERT_WEBHOOK_URL
        ? jobs
          ? async (alert) => {
              await jobs.enqueue("system", {
                type: "alert-notification",
                payload: alert,
              });
            }
          : createWebhookAlertSink(config.STELLOC_ALERT_WEBHOOK_URL)
        : undefined,
    });
    const rpc = new ResilientRpc(
      config.STELLAR_RPC_URL,
      (config.STELLAR_RPC_FALLBACK_URLS ?? "")
        .split(",")
        .map((url) => url.trim())
        .filter(Boolean),
      {
        timeoutMs: config.STELLAR_RPC_TIMEOUT_MS,
        expectedNetworkPassphrase: config.STELLAR_NETWORK_PASSPHRASE,
        monitor: operationalMonitor,
      },
    );
    const lifecycle = new TransactionLifecycleService(
      databasePool
        ? new PostgresTransactionLifecycleStore(databasePool)
        : new InMemoryTransactionLifecycleStore(),
      config.STELLOC_NETWORK_MODE,
    );
    const notifications = new NotificationService(
      databasePool
        ? new PostgresNotificationStore(databasePool)
        : new InMemoryNotificationStore(),
      {
        email: config.STELLOC_NOTIFICATION_EMAIL_WEBHOOK_URL,
        sms: config.STELLOC_NOTIFICATION_SMS_WEBHOOK_URL,
      },
      operationalMonitor,
    );
    const immutableAudit = new ImmutableAuditService(
      databasePool
        ? new PostgresImmutableAuditStore(databasePool)
        : new InMemoryImmutableAuditStore(),
      config.STELLOC_AUDIT_SIGNING_KEY ??
        "development-audit-signing-key-not-for-production",
    );
    const app = buildApp(config, {
      transactionLifecycle: lifecycle,
      notifications,
      immutableAudit,
      operationalMonitor,
      traceExporter: config.STELLOC_OTLP_TRACES_URL
        ? createOtlpExporter(
            config.STELLOC_OTLP_TRACES_URL,
            config.STELLOC_OTLP_AUTHORIZATION,
          )
        : undefined,
      jobs,
      rateLimitStore: databasePool
        ? new PostgresRateLimitStore(databasePool)
        : new MemoryRateLimitStore(),
      financialIdempotency: new FinancialIdempotencyService(
        databasePool
          ? new PostgresFinancialIdempotencyStore(databasePool)
          : new MemoryFinancialIdempotencyStore(),
      ),
      connectionCodes: new ConnectionCodeService(
        databasePool
          ? new PostgresConnectionCodeStore(databasePool)
          : new InMemoryConnectionCodeStore(),
        organizations,
      ),
      readiness: async () => {
        if (databasePool) await databasePool.query("SELECT 1");
        await rpc.getLatestLedger();
      },
      accessControl,
      compliance,
      walletAuth,
      organizationStore: organizations,
      vaultTenantAccess: async (organizationId, contractId) => {
        if (!databasePool) return false;
        const result = await databasePool.query(
          "SELECT 1 FROM organization_vaults WHERE organization_id = $1 AND vault_contract_id = $2",
          [organizationId, contractId],
        );
        return (result.rowCount ?? 0) > 0;
      },
      approvalAuthorization: new ApprovalAuthorizationService(organizations),
      organizationAdministration: new OrganizationAdministrationService(
        organizations,
        immutableAudit,
      ),
      vaultTransactions: new VaultTransactionService(config, rpc, lifecycle),
      walletTransactionSubmission: new WalletTransactionSubmissionService(
        config,
        submissionStore,
        rpc,
        lifecycle,
      ),
      vaultAuditIndexer: new VaultAuditIndexer(
        config,
        auditStore,
        undefined,
        operationalMonitor,
        notifications,
        config.STELLOC_VAULT_ORGANIZATION_ID,
      ),
      vaultAuditStore: auditStore,
    });
    if (privacy) registerPrivacyRoutes(app, accessControl, privacy);
    if (compliance) registerComplianceRoutes(app, accessControl, compliance);
    const stopReconciliation = databasePool
      ? startReconciliationSchedule(databasePool, config, operationalMonitor)
      : () => {};
    const notificationWorker = setInterval(() => {
      void notifications
        .dispatch()
        .catch((error) =>
          operationalMonitor.recordDependencyFailure(
            "database",
            "notification_dispatch",
            error,
          ),
        );
    }, 30_000);
    notificationWorker.unref();
    app.addHook("onClose", async () => {
      clearInterval(notificationWorker);
      stopReconciliation();
      if (databasePool) await databasePool.end();
    });
    await app.listen({ host: config.HOST, port: config.PORT });
  } catch (error) {
    if (error instanceof ConfigurationError) {
      console.error(
        JSON.stringify({
          error: {
            code: "INVALID_CONFIGURATION",
            message: error.message,
            issues: error.issues,
          },
        }),
      );
    } else {
      console.error(error);
    }
    process.exitCode = 1;
  }
}

void start();
