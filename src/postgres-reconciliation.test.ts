import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { applyMigrations } from "./migrations.js";
import {
  PostgresSnapshotStore,
  VaultReconciler,
} from "./vault-reconciliation.js";

const url = process.env.TEST_DATABASE_URL;
test(
  "PostgreSQL audit fixtures detect drift and preserve immutable repair evidence",
  { skip: !url },
  async () => {
    const schema = "stelloc_reconcile_" + randomUUID().replaceAll("-", "");
    const admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    await admin.end();
    const pool = new Pool({
      connectionString: url,
      options: `-c search_path=${schema}`,
    });
    try {
      await applyMigrations(pool);
      const organization = randomUUID(),
        member = randomUUID(),
        allocation = randomUUID();
      const vault = "CTESTRECONCILIATION";
      await pool.query(
        "INSERT INTO organizations(id,name) VALUES($1,'Reconciled')",
        [organization],
      );
      await pool.query(
        "INSERT INTO members(id,organization_id,stellar_address,display_name) VALUES($1,$2,'GTEST','Tester')",
        [member, organization],
      );
      await pool.query(
        "INSERT INTO organization_vaults(organization_id,vault_contract_id) VALUES($1,$2)",
        [organization, vault],
      );
      await pool.query(
        `INSERT INTO allocations(id,organization_id,vault_contract_id,chain_allocation_id,owner_member_id)
        VALUES($1,$2,$3,12,$4)`,
        [allocation, organization, vault, member],
      );
      await pool.query(
        `INSERT INTO allocation_rules(id,organization_id,allocation_id,recipient_address,maximum_amount)
        VALUES($1,$2,$3,'GRECIPIENT',25)`,
        [randomUUID(), organization, allocation],
      );
      await pool.query(
        `INSERT INTO vault_event_cursors(vault_contract_id,rpc_cursor,last_indexed_ledger,last_scanned_ledger)
        VALUES($1,'valid-cursor',50,51)`,
        [vault],
      );
      for (const [eventId, eventType, value, ledger] of [
        ["create", "AllocationCreated", {}, 49],
        ["deposit", "FundsDeposited", { amount: "100" }, 50],
      ] as const)
        await pool.query(
          `INSERT INTO vault_audit_events
        (event_id,vault_contract_id,transaction_hash,ledger_sequence,event_type,allocation_id,payload,ledger_closed_at)
        VALUES($1,$2,$3,$4,$5,12,$6::jsonb,NOW())`,
          [
            eventId,
            vault,
            "a".repeat(64),
            ledger,
            eventType,
            JSON.stringify(value),
          ],
        );
      const store = new PostgresSnapshotStore(pool);
      const snapshot = await store.read(organization, vault);
      assert.equal(snapshot.indexedLedger, 51);
      assert.equal(snapshot.allocations[0]?.expectedBalance, "100");
      assert.equal(snapshot.allocations[0]?.limit, "25");
      assert.deepEqual(snapshot.allocations[0]?.recipients, ["GRECIPIENT"]);
      const source = {
        latestLedger: async () => 52,
        allocation: async () => ({
          balance: "100",
          perPaymentLimit: "25",
          allowedRecipients: ["GRECIPIENT"],
        }),
        payment: async () => {
          throw new Error("Unexpected payment read");
        },
      };
      const matched = await new VaultReconciler(store, source).run(
        organization,
        vault,
      );
      assert.equal(matched.status, "matched");
      await pool.query(
        `INSERT INTO vault_audit_events
        (event_id,vault_contract_id,transaction_hash,ledger_sequence,event_type,allocation_id,payload,ledger_closed_at)
        VALUES('orphan',$1,$2,51,'AllocationCreated',99,'{}'::jsonb,NOW())`,
        [vault, "b".repeat(64)],
      );
      const mismatched = await new VaultReconciler(store, source).run(
        organization,
        vault,
      );
      assert.equal(mismatched.status, "mismatch");
      assert.equal(
        mismatched.findings[0]?.field,
        "allocationMissingFromDatabase",
      );
      assert.equal(
        (
          await pool.query(
            "SELECT COUNT(*)::int AS n FROM vault_reconciliation_runs",
          )
        ).rows[0]?.n,
        2,
      );
      assert.equal(
        (await pool.query("SELECT COUNT(*)::int AS n FROM allocations")).rows[0]
          ?.n,
        1,
      );
      await assert.rejects(store.read(randomUUID(), vault), /not assigned/);
    } finally {
      await pool.end();
      const cleanup = new Pool({ connectionString: url });
      await cleanup.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await cleanup.end();
    }
  },
);
