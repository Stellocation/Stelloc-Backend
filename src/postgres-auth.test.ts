import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { Pool } from "pg";
import type { AppConfig } from "./config.js";
import { applyMigrations } from "./migrations.js";
import { PostgresOrganizationRepository } from "./organizations.js";
import { PostgresWalletAuthStore, WalletAuthService } from "./wallet-auth.js";

const url = process.env.TEST_DATABASE_URL;
const config = {
  STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
} as AppConfig;

test(
  "PostgreSQL wallet sessions reject replay, expire and revoke across instances",
  { skip: !url },
  async () => {
    const schema = "stelloc_auth_" + randomUUID().replaceAll("-", "");
    const admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    await admin.end();
    const pool = new Pool({
      connectionString: url,
      options: `-c search_path=${schema}`,
    });
    try {
      await applyMigrations(pool);
      const organizationId = randomUUID();
      const memberId = randomUUID();
      const wallet = Keypair.random();
      await pool.query(
        "INSERT INTO organizations(id,name) VALUES($1,'Sessions')",
        [organizationId],
      );
      await pool.query(
        "INSERT INTO members(id,organization_id,stellar_address,display_name) VALUES($1,$2,$3,'Signer')",
        [memberId, organizationId, wallet.publicKey()],
      );
      const organizations = new PostgresOrganizationRepository(pool);
      const store = new PostgresWalletAuthStore(pool);
      const service = new WalletAuthService(config, organizations, store);
      const secondWorker = new WalletAuthService(
        config,
        organizations,
        new PostgresWalletAuthStore(pool),
      );
      const challenge = await service.challenge(organizationId, memberId);
      const signature = Buffer.from(
        wallet.sign(Buffer.from(challenge.message)),
      ).toString("base64");
      const settled = await Promise.allSettled([
        service.login(challenge.challengeId, signature),
        secondWorker.login(challenge.challengeId, signature),
      ]);
      assert.equal(
        settled.filter((result) => result.status === "fulfilled").length,
        1,
      );
      assert.equal(
        settled.filter((result) => result.status === "rejected").length,
        1,
      );
      const session = settled.find((item) => item.status === "fulfilled");
      assert.ok(session && session.status === "fulfilled");
      const token = session.value.accessToken;
      assert.deepEqual(await secondWorker.principal(token), {
        organizationId,
        memberId,
      });
      const stored = (
        await pool.query("SELECT token_hash FROM wallet_auth_sessions")
      ).rows[0]?.token_hash;
      assert.match(stored, /^[a-f0-9]{64}$/);
      assert.notEqual(stored, token);
      await secondWorker.logout(token);
      assert.equal(await service.principal(token), undefined);

      const nextChallenge = await service.challenge(organizationId, memberId);
      const signed = Buffer.from(
        wallet.sign(Buffer.from(nextChallenge.message)),
      ).toString("base64");
      const nextSession = await service.login(
        nextChallenge.challengeId,
        signed,
      );
      await pool.query(
        "UPDATE wallet_auth_sessions SET expires_at = NOW() - INTERVAL '1 second' WHERE token_hash = $1",
        [
          (
            await pool.query(
              "SELECT token_hash FROM wallet_auth_sessions ORDER BY created_at DESC LIMIT 1",
            )
          ).rows[0]?.token_hash,
        ],
      );
      assert.equal(
        await secondWorker.principal(nextSession.accessToken),
        undefined,
      );
    } finally {
      await pool.end();
      const cleanup = new Pool({ connectionString: url });
      try {
        await cleanup.query(`DROP SCHEMA "${schema}" CASCADE`);
      } finally {
        await cleanup.end();
      }
    }
  },
);
