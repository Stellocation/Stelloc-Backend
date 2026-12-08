import type { Pool } from "pg";
import {
  PostgresSnapshotStore,
  StellarSnapshotReader,
  VaultReconciler,
} from "./vault-reconciliation.js";
import type { OperationalMonitor } from "./operations.js";

export interface ScheduledReconciliationConfig {
  STELLAR_RPC_URL: string;
  STELLAR_NETWORK_PASSPHRASE: string;
  STELLOC_VAULT_CONTRACT_ID: string;
  STELLOC_RECONCILIATION_SOURCE_ACCOUNT?: string;
}
export function startReconciliationSchedule(
  pool: Pool,
  config: ScheduledReconciliationConfig,
  monitor: OperationalMonitor,
  intervalMs = 300_000,
): () => void {
  if (!config.STELLOC_RECONCILIATION_SOURCE_ACCOUNT) return () => {};
  let active = true;
  let running = false;
  async function cycle() {
    if (!active || running) return;
    running = true;
    try {
      const vaults = await pool.query<{
        organization_id: string;
        vault_contract_id: string;
      }>(
        "SELECT organization_id::text,vault_contract_id FROM organization_vaults ORDER BY organization_id,vault_contract_id",
      );
      monitor.beginReconciliationCycle();
      if (vaults.rows.length === 0) {
        monitor.recordReconciliation("inconclusive");
        await monitor.recordDependencyFailure(
          "security",
          "vault_reconciliation",
          new Error("No assigned vaults can be reconciled"),
        );
      }
      for (const vault of vaults.rows) {
        if (!active) return;
        try {
          const chain = new StellarSnapshotReader(
            {
              STELLAR_RPC_URL: config.STELLAR_RPC_URL,
              STELLAR_NETWORK_PASSPHRASE: config.STELLAR_NETWORK_PASSPHRASE,
              STELLOC_VAULT_CONTRACT_ID: vault.vault_contract_id,
            },
            config.STELLOC_RECONCILIATION_SOURCE_ACCOUNT!,
          );
          const outcome = await new VaultReconciler(
            new PostgresSnapshotStore(pool),
            chain,
          ).run(vault.organization_id, vault.vault_contract_id);
          monitor.recordReconciliation(outcome.status);
          if (outcome.status !== "matched")
            await monitor.recordDependencyFailure(
              "security",
              "vault_reconciliation",
              new Error("Treasury state requires operator investigation"),
            );
        } catch {
          monitor.recordReconciliation("inconclusive");
          await monitor.recordDependencyFailure(
            "security",
            "vault_reconciliation",
            new Error("Unable to verify source-of-truth chain state"),
          );
        }
      }
    } catch {
      await monitor.recordDependencyFailure(
        "database",
        "vault_reconciliation",
        new Error("Reconciliation inventory not available"),
      );
    } finally {
      running = false;
    }
  }
  const timer = setInterval(() => {
    void cycle();
  }, intervalMs);
  timer.unref();
  void cycle();
  return () => {
    active = false;
    clearInterval(timer);
  };
}
