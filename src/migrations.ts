import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Pool, PoolClient } from "pg";

const directory = join(process.cwd(), "db", "migrations");
const advisoryLock = 61748192;

export async function requiredMigrations(): Promise<string[]> {
  return (await readdir(directory))
    .filter((name) => /^\d+_.+\.sql$/.test(name))
    .sort();
}

async function migrationFile(name: string) {
  const sql = await readFile(join(directory, name), "utf8");
  return {
    sql,
    checksum: createHash("sha256").update(sql).digest("hex"),
  };
}

async function appliedMigrations(client: PoolClient) {
  const result = await client.query<{
    filename: string;
    checksum: string | null;
  }>("SELECT filename, checksum FROM schema_migrations");
  return new Map(result.rows.map((row) => [row.filename, row.checksum]));
}

export async function applyMigrations(pool: Pool): Promise<string[]> {
  const client = await pool.connect();
  const added: string[] = [];
  try {
    await client.query("SELECT pg_advisory_lock($1)", [advisoryLock]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await client.query(
      "ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum TEXT",
    );
    const applied = await appliedMigrations(client);
    for (const filename of await requiredMigrations()) {
      const { sql, checksum } = await migrationFile(filename);
      if (applied.has(filename)) {
        const prior = applied.get(filename);
        if (prior !== null && prior !== checksum)
          throw new Error(`Migration checksum mismatch: ${filename}`);
        if (prior === null)
          await client.query(
            "UPDATE schema_migrations SET checksum = $2 WHERE filename = $1",
            [filename, checksum],
          );
        continue;
      }
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations(filename, checksum) VALUES ($1, $2)",
          [filename, checksum],
        );
        await client.query("COMMIT");
        added.push(filename);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    return added;
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock($1)", [advisoryLock]);
    } finally {
      client.release();
    }
  }
}

export async function verifyMigrations(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    const exists = await client.query<{ present: boolean }>(
      "SELECT to_regclass('schema_migrations') IS NOT NULL AS present",
    );
    if (!exists.rows[0]?.present)
      throw new Error("Database migrations are missing: schema_migrations");
    const columns = await client.query<{ present: boolean }>(
      `SELECT EXISTS(
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'schema_migrations'
          AND column_name = 'checksum'
      ) AS present`,
    );
    if (!columns.rows[0]?.present)
      throw new Error("Database migrations are missing: migration checksums");
    const applied = await appliedMigrations(client);
    const missing: string[] = [];
    for (const filename of await requiredMigrations()) {
      if (!applied.has(filename)) missing.push(filename);
      else {
        const digest = (await migrationFile(filename)).checksum;
        if (applied.get(filename) && applied.get(filename) !== digest)
          throw new Error(`Migration checksum mismatch: ${filename}`);
      }
    }
    if (missing.length)
      throw new Error(`Database migrations are missing: ${missing.join(", ")}`);
  } finally {
    client.release();
  }
}
