import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { rpc, scValToNative } from "@stellar/stellar-sdk";

// Deliberately no private keys are used or accepted by this evidence reader.
// It validates transactions previously signed in a controlled Testnet fixture.
// Without all four real transaction hashes the test is NOT a green substitute.
const names = [
  ["AllocationCreated", "STELLOC_TESTNET_ALLOCATION_TX_HASH"],
  ["PaymentRequested", "STELLOC_TESTNET_PAYMENT_REQUEST_TX_HASH"],
  ["PaymentApproved", "STELLOC_TESTNET_PAYMENT_APPROVAL_TX_HASH"],
  ["PaymentExecuted", "STELLOC_TESTNET_PAYMENT_EXECUTION_TX_HASH"],
] as const;

test("verify live Testnet contract allocation and payment events", async () => {
  const url = process.env.STELLAR_RPC_URL;
  const contractId = process.env.STELLOC_VAULT_CONTRACT_ID;
  const hashes = names.map(([, key]) => process.env[key]);
  if (!url || !contractId || hashes.some((hash) => !hash)) {
    throw new Error(
      "Real Testnet RPC, contract ID and all four confirmed transaction hashes are required; skipped evidence is not a passing test",
    );
  }
  if (!url.includes("testnet"))
    throw new Error("Live evidence must use a Testnet RPC endpoint");
  const server = new rpc.Server(url);
  const verified: Array<{
    action: string;
    hash: string;
    ledger: number;
    eventId: string | undefined;
  }> = [];
  for (let i = 0; i < names.length; i += 1) {
    const [expectedEvent] = names[i]!;
    const result = await server.getTransaction(hashes[i]!);
    assert.equal(
      result.status,
      "SUCCESS",
      expectedEvent + " must be confirmed",
    );
    const ledger = (result as unknown as { ledger?: number }).ledger;
    assert.ok(
      ledger && ledger > 0,
      "Confirmed transaction must report a ledger",
    );
    const events = await server.getEvents({
      startLedger: ledger!,
      filters: [{ type: "contract", contractIds: [contractId!] }],
      pagination: { limit: 100 },
    });
    const matched = events.events.find((event) => {
      const item = event as unknown as {
        txHash?: string;
        contractId?: string;
        topic?: unknown[];
        topics?: unknown[];
      };
      const topics = item.topic ?? item.topics ?? [];
      let topicName = "";
      try {
        topicName = String(
          scValToNative(topics[0] as Parameters<typeof scValToNative>[0]),
        );
      } catch {
        return false;
      }
      return (
        item.txHash === hashes[i] &&
        item.contractId === contractId &&
        topicName === expectedEvent
      );
    });
    assert.ok(
      matched,
      expectedEvent + " event missing for transaction " + hashes[i],
    );
    verified.push({
      action: expectedEvent,
      hash: hashes[i]!,
      ledger: ledger!,
      eventId: (matched as unknown as { id?: string }).id,
    });
  }
  await mkdir("integration/artifacts", { recursive: true });
  await writeFile(
    "integration/artifacts/stellar-testnet-evidence.json",
    JSON.stringify(
      { verifiedAt: new Date().toISOString(), contractId, verified },
      null,
      2,
    ),
  );
});
