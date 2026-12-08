import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "./app.js";
import { AccessControl } from "./access-control.js";
import type { AppConfig } from "./config.js";
import { OrganizationRepository } from "./organizations.js";
import {
  NotificationService,
  InMemoryNotificationStore,
} from "./notifications.js";
import {
  ImmutableAuditService,
  InMemoryImmutableAuditStore,
} from "./immutable-audit.js";
import {
  TransactionLifecycleService,
  InMemoryTransactionLifecycleStore,
} from "./transaction-lifecycle.js";

const org = "931a7ac9-b305-4c31-995c-e4493c41fa3e";
const member = "f9df3a1f-822e-443b-bd2b-dcb3bbc317ba";
const otherOrg = "918e32d5-c4a6-4d6b-8422-10a7ac0687ae";
const key = "local-test-bearer-token";
const config: AppConfig = {
  NODE_ENV: "test",
  HOST: "127.0.0.1",
  PORT: 3000,
  LOG_LEVEL: "fatal",
  STELLOC_NETWORK_MODE: "testnet",
  STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
  STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  STELLOC_VAULT_CONTRACT_ID:
    "CDCBXLMB3SEFBLAOVKCFTLXV53A2MAUDD2WQ2SHLLN5WMAY4ARRPBPRF",
  STELLOC_EVENT_START_LEDGER: 1,
  STELLOC_ACCESS_TOKENS: JSON.stringify([
    { token: key, organizationId: org, memberId: member },
  ]),
};
const headers = {
  authorization: "Bearer " + key,
  "x-stelloc-organization-id": org,
};

test("tenant-scoped preference, notification inbox, audit export and lifecycle endpoints", async (t) => {
  const organizations = new OrganizationRepository();
  organizations.addOrganization({ id: org, name: "Test organization" });
  organizations.addOrganization({ id: otherOrg, name: "Other organization" });
  organizations.addMember({
    id: member,
    organizationId: org,
    stellarAddress: "G" + "A".repeat(55),
    displayName: "Reviewer",
  });
  organizations.grantRole(member, "approver");
  organizations.grantRole(member, "organization_admin");
  const notificationStore = new InMemoryNotificationStore();
  const notifications = new NotificationService(notificationStore);
  const immutableAudit = new ImmutableAuditService(
    new InMemoryImmutableAuditStore(),
    "development-only-signed-export-key-12345",
  );
  const lifecycle = new TransactionLifecycleService(
    new InMemoryTransactionLifecycleStore(),
    "testnet",
  );
  const hash = "f".repeat(64);
  await lifecycle.recordPrepared(hash, "deposit", "CVAULT", org);
  const app = buildApp(config, {
    accessControl: new AccessControl(config),
    notifications,
    immutableAudit,
    organizationStore: organizations,
    transactionLifecycle: lifecycle,
    vaultTenantAccess: async (tenant) => tenant === org,
  });
  t.after(() => app.close());
  const subscribed = await app.inject({
    method: "POST",
    url: "/v1/notifications/preferences",
    headers,
    payload: { channel: "in_app", enabled: true },
  });
  assert.equal(subscribed.statusCode, 200);
  notificationStore.setMemberRoles(org, member, [
    "approver",
    "organization_admin",
  ]);
  const queued = await app.inject({
    method: "POST",
    url: "/v1/notifications/events",
    headers,
    payload: { eventId: "event-1", type: "allocation_expired" },
  });
  assert.equal(queued.statusCode, 200);
  assert.equal(queued.json().queued, 1);
  const inbox = await app.inject({
    method: "GET",
    url: "/v1/notifications/inbox",
    headers,
  });
  assert.equal(inbox.statusCode, 200);
  assert.equal(inbox.json().notifications.length, 1);
  const audit = await app.inject({
    method: "GET",
    url: "/v1/audit/immutable/export",
    headers,
  });
  assert.equal(audit.statusCode, 200);
  assert.equal(audit.json().integrityVerified, true);
  assert.equal(audit.json().records.length, 1);
  const tx = await app.inject({
    method: "GET",
    url: "/v1/vault/lifecycle/" + hash,
    headers,
  });
  assert.equal(tx.statusCode, 200);
  assert.equal(tx.json().transaction.stage, "prepared");
  const denied = await app.inject({
    method: "GET",
    url: "/v1/notifications/inbox",
    headers: {
      authorization: "Bearer " + key,
      "x-stelloc-organization-id": otherOrg,
    },
  });
  assert.equal(denied.statusCode, 403);
});

test("an administrator cannot forge a chain-settlement notification", async (t) => {
  const organizations = new OrganizationRepository();
  organizations.addOrganization({ id: org, name: "Test organization" });
  organizations.addMember({
    id: member,
    organizationId: org,
    stellarAddress: "G" + "A".repeat(55),
    displayName: "Reviewer",
  });
  organizations.grantRole(member, "organization_admin");
  const app = buildApp(config, {
    accessControl: new AccessControl(config),
    notifications: new NotificationService(new InMemoryNotificationStore()),
    organizationStore: organizations,
    vaultTenantAccess: async (tenant) => tenant === org,
  });
  t.after(() => app.close());
  const response = await app.inject({
    method: "POST",
    url: "/v1/notifications/events",
    headers,
    payload: { eventId: "forged", type: "settlement_confirmed" },
  });
  assert.equal(response.statusCode, 400);
});
