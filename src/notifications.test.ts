import assert from "node:assert/strict";
import test from "node:test";
import {
  InMemoryNotificationStore,
  NotificationService,
} from "./notifications.js";

const org = "12202a2a-8aa7-458c-8341-91a4648b6954";
const approver = "a8ecdc83-4879-45cc-a27a-8fa739b4d8ca";
const requester = "e5a55c87-0388-4e1b-9f94-d2d7f8ed84cc";

test("only opted-in recipients in the required role receive deduplicated notices", async () => {
  const store = new InMemoryNotificationStore();
  const service = new NotificationService(store);
  await service.subscribe({
    organizationId: org,
    memberId: approver,
    channel: "in_app",
    enabled: true,
  });
  await service.subscribe({
    organizationId: org,
    memberId: requester,
    channel: "in_app",
    enabled: true,
  });
  store.setMemberRoles(org, approver, ["approver"]);
  store.setMemberRoles(org, requester, ["requester"]);
  assert.deepEqual(
    await service.enqueueForEvent(org, "event1", "approval_requested"),
    { queued: 1 },
  );
  await service.enqueueForEvent(org, "event1", "approval_requested");
  await service.dispatch();
  const inbox = await service.inbox(org, approver);
  assert.equal(inbox.length, 1);
  assert.match(inbox[0]?.message ?? "", /approval request/i);
  assert.equal((await service.inbox(org, requester)).length, 0);
  assert.equal((await service.inbox("other", approver)).length, 0);
});

test("email delivery retries safely with an idempotency key and generic template", async () => {
  const store = new InMemoryNotificationStore();
  let now = new Date("2026-12-08T12:00:00.000Z");
  let calls = 0;
  const sent: string[] = [];
  const send = async (_url: string | URL | Request, options?: RequestInit) => {
    calls++;
    const payload = String(options?.body);
    sent.push(payload);
    assert.ok(options?.headers);
    return new Response(null, { status: calls === 1 ? 503 : 200 });
  };
  const service = new NotificationService(
    store,
    { email: "https://notify.example/email" },
    undefined,
    () => now,
    send as typeof fetch,
  );
  await service.subscribe({
    organizationId: org,
    memberId: approver,
    channel: "email",
    enabled: true,
    destination: "approver@example.org",
  });
  store.setMemberRoles(org, approver, ["approver"]);
  await service.enqueueForEvent(org, "event-2", "approval_requested");
  await service.dispatch();
  assert.equal(calls, 1);
  now = new Date(now.getTime() + 10000);
  await service.dispatch();
  assert.equal(calls, 2);
  assert.ok(
    sent.every(
      (body) => !body.includes("balance") && !body.includes("transactionHash"),
    ),
  );
});

test("external channels require explicit opt-in and a destination", async () => {
  const service = new NotificationService(new InMemoryNotificationStore());
  await assert.rejects(
    service.subscribe({
      organizationId: org,
      memberId: approver,
      channel: "sms",
      enabled: true,
    }),
    /destination/,
  );
});

test("opting out cancels an undelivered notification", async () => {
  const store = new InMemoryNotificationStore();
  const service = new NotificationService(store);
  await service.subscribe({
    organizationId: org,
    memberId: approver,
    channel: "in_app",
    enabled: true,
  });
  store.setMemberRoles(org, approver, ["approver"]);
  await service.enqueueForEvent(org, "event-cancel", "approval_requested");
  await service.subscribe({
    organizationId: org,
    memberId: approver,
    channel: "in_app",
    enabled: false,
  });
  await service.dispatch();
  const inbox = await service.inbox(org, approver);
  assert.equal(inbox[0]?.status, "cancelled");
});
