import assert from "node:assert/strict";
import test from "node:test";
import { startReconciliationSchedule } from "./reconciliation-scheduler.js";
import { OperationalMonitor } from "./operations.js";
import type { Pool } from "pg";

test("does not start scheduled chain reads unless a public read account is configured", () => {
  const pool = {
    query: async () => {
      throw new Error("unexpected database read");
    },
  } as unknown as Pool;
  const monitor = new OperationalMonitor();
  const stop = startReconciliationSchedule(
    pool,
    {
      STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
      STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
      STELLOC_VAULT_CONTRACT_ID: "C" + "A".repeat(55),
    },
    monitor,
  );
  stop();
  assert.doesNotMatch(
    monitor.renderPrometheus(),
    /stelloc_reconciliation_last_run_timestamp_seconds/,
  );
});
