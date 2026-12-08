import "dotenv/config";
import { Pool } from "pg";
import { StrKey } from "@stellar/stellar-sdk";
import { readConfig } from "../src/config.js";
import { verifyMigrations } from "../src/migrations.js";
import {
  PostgresSnapshotStore,
  StellarSnapshotReader,
  VaultReconciler,
} from "../src/vault-reconciliation.js";

async function main() {
  const config = readConfig();
  if (
    !config.DATABASE_URL ||
    !config.STELLOC_RECONCILIATION_SOURCE_ACCOUNT ||
    !StrKey.isValidEd25519PublicKey(
      config.STELLOC_RECONCILIATION_SOURCE_ACCOUNT,
    )
  )
    throw new Error(
      "Dedicated database and public Stellar read account are required",
    );
  const pool = new Pool({ connectionString: config.DATABASE_URL });
  try {
    await verifyMigrations(pool);
    const vaults = await pool.query<{
      organization_id: string;
      vault_contract_id: string;
    }>(
      "SELECT organization_id::text,vault_contract_id FROM organization_vaults ORDER BY organization_id,vault_contract_id",
    );
    if (vaults.rowCount === 0)
      throw new Error("No organization vaults assigned");
    const results: Array<{ status: string; findings: number }> = [];
    for (const vault of vaults.rows) {
      const chain = new StellarSnapshotReader(
        {
          STELLAR_RPC_URL: config.STELLAR_RPC_URL,
          STELLAR_NETWORK_PASSPHRASE: config.STELLAR_NETWORK_PASSPHRASE,
          STELLOC_VAULT_CONTRACT_ID: vault.vault_contract_id,
        },
        config.STELLOC_RECONCILIATION_SOURCE_ACCOUNT,
      );
      const reconciler = new VaultReconciler(
        new PostgresSnapshotStore(pool),
        chain,
      );
      const outcome = await reconciler.run(
        vault.organization_id,
        vault.vault_contract_id,
      );
      results.push({
        status: outcome.status,
        findings: outcome.findings.length,
      });
    }
    console.log(
      JSON.stringify({
        checked: results.length,
        matched: results.filter((row) => row.status === "matched").length,
        mismatched: results.filter((row) => row.status === "mismatch").length,
        inconclusive: results.filter((row) => row.status === "inconclusive")
          .length,
      }),
    );
    if (results.some((row) => row.status !== "matched")) process.exitCode = 2;
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  console.error(
    "Vault reconciliation failed closed; inspect sanitized operational logs",
  );
  process.exitCode = 1;
});
