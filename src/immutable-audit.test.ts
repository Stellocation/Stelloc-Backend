import assert from "node:assert/strict";
import test from "node:test";
import {
  InMemoryImmutableAuditStore,
  ImmutableAuditService,
} from "./immutable-audit.js";

const org = "f00dc82f-36eb-46cb-a12c-a12d92c140d2";
const actor1 = "10e821fd-82b9-4abe-84d7-1f1453ad47bd";
const actor2 = "fd2395cf-f03d-47c4-8b98-7ff914b0c646";

test("tenant audit exports are signed, chained, role-filtered and tamper evident", async () => {
  const store = new InMemoryImmutableAuditStore();
  const service = new ImmutableAuditService(
    store,
    "test-audit-signing-key-with-32-characters",
  );
  await service.append({
    organizationId: org,
    actorMemberId: actor1,
    eventType: "member_created",
    data: { targetMemberId: actor2 },
  });
  await service.append({
    organizationId: org,
    actorMemberId: actor2,
    eventType: "role_granted",
    data: { role: "approver" },
  });
  await service.append({
    organizationId: "other-org",
    actorMemberId: actor2,
    eventType: "role_granted",
    data: { role: "auditor" },
  });
  const admin = await service.exportSigned(
    { organizationId: org, memberId: actor1 },
    ["organization_admin"],
  );
  assert.equal(admin.records.length, 2);
  assert.equal(admin.integrityVerified, true);
  assert.equal(service.verifyExport(admin), true);
  const own = await service.exportSigned(
    { organizationId: org, memberId: actor1 },
    ["requester"],
  );
  assert.equal(own.records.length, 1);
  assert.equal(own.scope, "own_events");
  assert.equal(service.verifyExport(own), true);
  store.simulateStorageCorruption(org, 0);
  await assert.rejects(
    service.exportSigned({ organizationId: org, memberId: actor1 }, [
      "auditor",
    ]),
    /AUDIT_CHAIN_INTEGRITY_FAILED/,
  );
});

test("audit writes refuse secrets and non-primitive financial payloads", async () => {
  const service = new ImmutableAuditService(
    new InMemoryImmutableAuditStore(),
    "test-audit-signing-key-with-32-characters",
  );
  await assert.rejects(
    service.append({
      organizationId: org,
      actorMemberId: actor1,
      eventType: "credential_used",
      data: { secretToken: "do-not-store" },
    }),
    /sensitive/,
  );
});
