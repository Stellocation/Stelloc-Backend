import assert from "node:assert/strict";
import test from "node:test";
import {
  VaultReconciler,
  type ChainReader,
  type SnapshotStore,
  type ReconciliationResult,
  type ReconciliationSnapshot,
} from "./vault-reconciliation.js";

const snapshot: ReconciliationSnapshot = {
  organizationId: "org-a",
  contractId: "vault-a",
  indexedLedger: 98,
  allocations: [
    {
      id: "allocation-a",
      chainId: "12",
      expectedBalance: "125",
      limit: "25",
      recipients: ["G2", "G1"],
      payments: [
        { chainId: "22", recipient: "G2", amount: "25", status: "executed" },
      ],
    },
  ],
};
function fixture(input = snapshot, latest = 99) {
  const saved: ReconciliationResult[] = [];
  const store: SnapshotStore = {
    read: async () => input,
    save: async (result) => {
      saved.push(result);
    },
  };
  const chain: ChainReader = {
    latestLedger: async () => latest,
    allocation: async () => ({
      balance: "125",
      perPaymentLimit: "25",
      allowedRecipients: ["G1", "G2"],
    }),
    payment: async () => ({
      recipient: "G2",
      amount: "25",
      approved: true,
      executed: true,
    }),
  };
  return { store, chain, saved };
}
test("matches balances, limits, recipients and payment state from fixture chain", async () => {
  const { store, chain, saved } = fixture();
  const result = await new VaultReconciler(store, chain).run(
    "org-a",
    "vault-a",
  );
  assert.equal(result.status, "matched");
  assert.equal(result.findings.length, 0);
  assert.deepEqual(saved, [result]);
});
test("flags independent mismatches without silently repairing either state", async () => {
  const { store, chain } = fixture();
  chain.allocation = async () => ({
    balance: "120",
    perPaymentLimit: "30",
    allowedRecipients: ["G1"],
  });
  chain.payment = async () => ({
    recipient: "G1",
    amount: "24",
    approved: true,
    executed: false,
  });
  const result = await new VaultReconciler(store, chain).run(
    "org-a",
    "vault-a",
  );
  assert.equal(result.status, "mismatch");
  assert.deepEqual(
    result.findings.map((f) => f.field).sort(),
    [
      "balance",
      "perPaymentLimit",
      "allowedRecipients",
      "payment:22:recipient",
      "payment:22:amount",
      "payment:22:executed",
    ].sort(),
  );
});
test("stale index never produces a false clean result", async () => {
  const { store, chain } = fixture(snapshot, 104);
  chain.allocation = async () => {
    throw new Error("should not read stale chain");
  };
  const result = await new VaultReconciler(store, chain).run(
    "org-a",
    "vault-a",
  );
  assert.equal(result.status, "inconclusive");
  assert.match(result.reason!, /behind/);
});
test("blocks cross-tenant snapshots and sanitizes RPC failures", async () => {
  const { store, chain, saved } = fixture();
  await assert.rejects(
    new VaultReconciler(store, chain).run("other", "vault-a"),
    /Tenant mismatch/,
  );
  assert.equal(saved.length, 0);
  chain.payment = async () => {
    throw new Error("Bearer SECRET");
  };
  const result = await new VaultReconciler(store, chain).run(
    "org-a",
    "vault-a",
  );
  assert.equal(result.status, "inconclusive");
  assert.doesNotMatch(JSON.stringify(result), /SECRET/);
});
