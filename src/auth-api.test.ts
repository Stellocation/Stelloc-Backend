import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { buildApp } from "./app.js";
import type { AppConfig } from "./config.js";
import { OrganizationRepository } from "./organizations.js";
import { InMemoryVaultAuditStore } from "./vault-audit.js";
import { InMemoryWalletAuthStore, WalletAuthService } from "./wallet-auth.js";

const organizationId = "9a86f1b9-71b8-4e1f-b50d-3fd2d7310c54";
const memberId = "5e84b3b3-7345-49d2-bd65-4712e0f165aa";
const config = {
  NODE_ENV: "test",
  LOG_LEVEL: "fatal",
  STELLOC_NETWORK_MODE: "testnet",
  STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
  STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  STELLOC_VAULT_CONTRACT_ID:
    "CDCBXLMB3SEFBLAOVKCFTLXV53A2MAUDD2WQ2SHLLN5WMAY4ARRPBPRF",
  STELLOC_EVENT_START_LEDGER: 1,
} as AppConfig;

test("wallet login, viewer permissions and logout follow the complete session lifecycle", async (t) => {
  const key = Keypair.random();
  const organizations = new OrganizationRepository();
  organizations.addOrganization({ id: organizationId, name: "Example" });
  organizations.addMember({
    id: memberId,
    organizationId,
    stellarAddress: key.publicKey(),
    displayName: "Viewer",
  });
  organizations.grantRole(memberId, "viewer");
  const walletAuth = new WalletAuthService(
    config,
    organizations,
    new InMemoryWalletAuthStore(),
  );
  const app = buildApp(config, {
    walletAuth,
    organizationStore: organizations,
    vaultTenantAccess: async (id) => id === organizationId,
    vaultAuditStore: new InMemoryVaultAuditStore(),
  });
  t.after(() => app.close());

  const anonymous = await app.inject({
    method: "GET",
    url: "/v1/audit/allocations/1",
  });
  assert.equal(anonymous.statusCode, 401);

  const challenge = await app.inject({
    method: "POST",
    url: "/v1/auth/challenge",
    payload: { organizationId, memberId },
  });
  assert.equal(challenge.statusCode, 200);
  const challengeBody = challenge.json();
  const signature = Buffer.from(
    key.sign(Buffer.from(challengeBody.message)),
  ).toString("base64");
  const login = await app.inject({
    method: "POST",
    url: "/v1/auth/sessions",
    payload: { challengeId: challengeBody.challengeId, signature },
  });
  assert.equal(login.statusCode, 200);
  assert.equal(login.headers["cache-control"], "no-store");
  const headers = {
    authorization: `Bearer ${login.json().accessToken}`,
    "x-stelloc-organization-id": organizationId,
  };
  const allowed = await app.inject({
    method: "GET",
    url: "/v1/audit/allocations/1",
    headers,
  });
  assert.equal(allowed.statusCode, 200);
  const forbidden = await app.inject({
    method: "GET",
    url: "/v1/audit/allocations/1",
    headers: {
      ...headers,
      "x-stelloc-organization-id": "bd6de650-1a1f-4bfe-9d38-91d3a4767de3",
    },
  });
  assert.equal(forbidden.statusCode, 403);
  assert.equal(
    (await app.inject({ method: "POST", url: "/v1/auth/logout", headers }))
      .statusCode,
    204,
  );
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: "/v1/audit/allocations/1",
        headers,
      })
    ).statusCode,
    401,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/v1/auth/sessions",
        payload: { challengeId: challengeBody.challengeId, signature },
      })
    ).statusCode,
    401,
  );
});

test("protected mutation routes deny anonymous callers before parsing request bodies", async (t) => {
  const app = buildApp(config);
  t.after(() => app.close());
  const paths = [
    "/v1/organization/members",
    "/v1/organization/roles",
    "/v1/organization/approval-authorities",
    "/v1/payment-approvals/authorize",
    "/v1/vault/transactions",
    "/v1/vault/transactions/submit",
    "/v1/audit/index",
    "/v1/auth/logout",
  ];
  for (const url of paths) {
    const response = await app.inject({ method: "POST", url, payload: {} });
    assert.equal(response.statusCode, 401, url);
  }
});
