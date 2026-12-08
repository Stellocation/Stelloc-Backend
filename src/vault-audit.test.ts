import assert from "node:assert/strict";
import test from "node:test";

import type { AppConfig } from "./config.js";
import {
  InMemoryVaultAuditStore,
  VaultAuditIndexer,
  type VaultEventSource,
} from "./vault-audit.js";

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
};

test("indexes a page idempotently and resumes from its cursor", async () => {
  const calls: { cursor?: string; startLedger?: number }[] = [];
  const source: VaultEventSource = {
    async getEvents(request) {
      calls.push(request);
      return {
        cursor: "next-page",
        events: [
          {
            id: "event-1",
            contractId: config.STELLOC_VAULT_CONTRACT_ID,
            ledger: 42,
            ledgerClosedAt: "2026-11-30T00:00:00Z",
            txHash: "a".repeat(64),
            topics: ["PaymentRequested", 9n, 3n],
            value: { recipient: "GRECIPIENT", amount: 100n },
          },
        ],
      };
    },
  };
  const store = new InMemoryVaultAuditStore();
  const indexer = new VaultAuditIndexer(config, store, source);

  assert.deepEqual(await indexer.sync(), { indexed: 1, cursor: "next-page" });
  assert.deepEqual(await indexer.sync(), { indexed: 1, cursor: "next-page" });
  assert.deepEqual(calls, [{ startLedger: 1 }, { cursor: "next-page" }]);

  const events = await store.listPayment(config.STELLOC_VAULT_CONTRACT_ID, "9");
  assert.equal(events.length, 1);
  assert.equal(events[0]?.allocationId, "3");
  assert.equal(events[0]?.transactionHash, "a".repeat(64));
  assert.deepEqual(events[0]?.payload, {
    recipient: "GRECIPIENT",
    amount: "100",
  });
});

test("RPC event retrieval failure cannot advance the persisted audit cursor", async () => {
  const store = new InMemoryVaultAuditStore();
  const source: VaultEventSource = {
    getEvents: async () => {
      throw new Error("Indexing RPC is temporarily unavailable");
    },
  };
  const indexer = new VaultAuditIndexer(config, store, source);
  await assert.rejects(indexer.sync(), /temporarily unavailable/);
  assert.equal(
    await store.getCursor(config.STELLOC_VAULT_CONTRACT_ID),
    undefined,
  );
});
