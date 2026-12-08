import "dotenv/config";

import { Pool } from "pg";

import { ApprovalAuthorizationService } from "./approval-authorization.js";
import { AccessControl } from "./access-control.js";
import { ComplianceService } from "./compliance.js";
import { registerComplianceRoutes } from "./compliance-routes.js";
import { PrivacyService } from "./privacy.js";
import { registerPrivacyRoutes } from "./privacy-routes.js";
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
import { VaultTransactionService } from "./vault-transaction-service.js";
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
    const operationalMonitor = new OperationalMonitor({
      alertSink: config.STELLOC_ALERT_WEBHOOK_URL
        ? createWebhookAlertSink(config.STELLOC_ALERT_WEBHOOK_URL)
        : undefined,
    });
    const app = buildApp(config, {
      operationalMonitor,
      readiness: databasePool
        ? async () => {
            await databasePool.query("SELECT 1");
          }
        : undefined,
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
      ),
      vaultTransactions: new VaultTransactionService(config),
      walletTransactionSubmission: new WalletTransactionSubmissionService(
        config,
        submissionStore,
      ),
      vaultAuditIndexer: new VaultAuditIndexer(config, auditStore),
      vaultAuditStore: auditStore,
    });
    if (privacy) registerPrivacyRoutes(app, accessControl, privacy);
    if (compliance) registerComplianceRoutes(app, accessControl, compliance);
    if (databasePool) app.addHook("onClose", () => databasePool.end());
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
