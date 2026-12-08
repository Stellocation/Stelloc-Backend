import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { Pool } from "pg";
import {
  applyMigrations,
  requiredMigrations,
  verifyMigrations,
} from "./migrations.js";

const url = process.env.TEST_DATABASE_URL;
const randomSchema = () => "stelloc_ci_" + randomUUID().replaceAll("-", "");

async function createIsolatedPool(schema: string) {
  const admin = new Pool({ connectionString: url });
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
  } finally {
    await admin.end();
  }
  return new Pool({
    connectionString: url,
    options: `-c search_path=${schema}`,
  });
}

async function dropSchema(schema: string) {
  const admin = new Pool({ connectionString: url });
  try {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  } finally {
    await admin.end();
  }
}

test(
  "fresh migrations enforce organization boundaries and approval separation",
  { skip: !url },
  async () => {
    const schema = randomSchema();
    const pool = await createIsolatedPool(schema);
    try {
      assert.deepEqual(await applyMigrations(pool), await requiredMigrations());
      assert.deepEqual(await applyMigrations(pool), []);
      await verifyMigrations(pool);
      const a = randomUUID();
      const b = randomUUID();
      const requester = randomUUID();
      await pool.query(
        "INSERT INTO organizations(id,name) VALUES($1,'A'),($2,'B')",
        [a, b],
      );
      await pool.query(
        "INSERT INTO members(id,organization_id,stellar_address,display_name) VALUES($1,$2,'GTEST','Requester')",
        [requester, a],
      );
      await assert.rejects(
        pool.query(
          "INSERT INTO member_roles(organization_id,member_id,role) VALUES($1,$2,'viewer')",
          [b, requester],
        ),
        { code: "23503" },
      );
      const vault = "CTEST",
        allocationId = randomUUID(),
        paymentId = randomUUID();
      await pool.query(
        "INSERT INTO organization_vaults(organization_id,vault_contract_id) VALUES($1,$2)",
        [a, vault],
      );
      await pool.query(
        "INSERT INTO allocations(id,organization_id,vault_contract_id,chain_allocation_id,owner_member_id) VALUES($1,$2,$3,1,$4)",
        [allocationId, a, vault, requester],
      );
      await pool.query(
        "INSERT INTO payments(id,organization_id,allocation_id,requester_member_id,recipient_address,amount) VALUES($1,$2,$3,$4,'GRECIPIENT',5)",
        [paymentId, a, allocationId, requester],
      );
      await assert.rejects(
        pool.query(
          "INSERT INTO payment_approvals(id,organization_id,payment_id,approver_member_id,decision) VALUES($1,$2,$3,$4,'approved')",
          [randomUUID(), a, paymentId, requester],
        ),
        { code: "23514" },
      );
      await assert.rejects(
        pool.query(
          "INSERT INTO payment_approvals(id,organization_id,payment_id,approver_member_id,decision) VALUES($1,$2,$3,$4,'approved')",
          [randomUUID(), b, paymentId, requester],
        ),
        { code: "23503" },
      );
    } finally {
      await pool.end();
      await dropSchema(schema);
    }
  },
);

test(
  "upgrade from migration 004 preserves old records and detects changes",
  { skip: !url },
  async () => {
    const schema = randomSchema();
    const pool = await createIsolatedPool(schema);
    try {
      await pool.query(
        "CREATE TABLE schema_migrations(filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())",
      );
      for (const filename of (await requiredMigrations()).slice(0, 4)) {
        await pool.query(
          await readFile(
            join(process.cwd(), "db", "migrations", filename),
            "utf8",
          ),
        );
        await pool.query("INSERT INTO schema_migrations(filename) VALUES($1)", [
          filename,
        ]);
      }
      const organizationId = randomUUID();
      await pool.query(
        "INSERT INTO organizations(id,name) VALUES($1,'Preserved')",
        [organizationId],
      );
      assert.deepEqual(
        await applyMigrations(pool),
        (await requiredMigrations()).slice(4),
      );
      await verifyMigrations(pool);
      assert.equal(
        (
          await pool.query("SELECT name FROM organizations WHERE id=$1", [
            organizationId,
          ])
        ).rows[0]?.name,
        "Preserved",
      );
      await pool.query(
        "UPDATE schema_migrations SET checksum = 'modified' WHERE filename = '007_wallet_auth.sql'",
      );
      await assert.rejects(verifyMigrations(pool), /checksum mismatch/);
    } finally {
      await pool.end();
      await dropSchema(schema);
    }
  },
);
