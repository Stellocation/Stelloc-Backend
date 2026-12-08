import assert from "node:assert/strict";
import test from "node:test";
import {
  InMemoryTransactionLifecycleStore,
  TransactionLifecycleService,
} from "./transaction-lifecycle.js";

const hash = "a".repeat(64);
const org = "33d78214-f75e-4f1f-b2d8-8faf0bd92e8e";

test("persists prepared, signed, pending and confirmed states idempotently", async () => {
  const store = new InMemoryTransactionLifecycleStore();
  const lifecycle = new TransactionLifecycleService(store, "testnet");
  await lifecycle.recordPrepared(hash, "create-allocation", "CVAULT", org);
  assert.equal((await lifecycle.get(hash))?.stage, "prepared");
  await lifecycle.recordSigned(hash, "2026-12-25T00:00:00.000Z", org);
  assert.equal(
    (await lifecycle.get(hash))?.expiresAt,
    "2026-12-25T00:00:00.000Z",
  );
  await lifecycle.advance(hash, "submitted");
  await lifecycle.advance(hash, "pending");
  await lifecycle.advance(hash, "confirmed", 12345);
  await lifecycle.advance(hash, "pending");
  const result = await lifecycle.get(hash);
  assert.equal(result?.stage, "confirmed");
  assert.equal(result?.ledger, 12345);
  assert.match(
    result?.receiptUrl ?? "",
    /stellar.expert\/explorer\/testnet\/tx\//,
  );
  assert.equal(result?.organizationId, org);
});

test("prevents reassignment of an existing transaction to another organization", async () => {
  const lifecycle = new TransactionLifecycleService(
    new InMemoryTransactionLifecycleStore(),
    "testnet",
  );
  await lifecycle.recordPrepared(hash, "deposit", "CVAULT", org);
  await assert.rejects(
    lifecycle.recordSigned(
      hash,
      undefined,
      "54a75625-ef76-43ef-90f7-3c4098fc0dbb",
    ),
    /different organization/,
  );
});
