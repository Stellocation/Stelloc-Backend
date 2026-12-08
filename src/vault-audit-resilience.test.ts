import assert from "node:assert/strict";
import test from "node:test";
import type { AppConfig } from "./config.js";
import { OperationalMonitor } from "./operations.js";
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

test("backfills multiple pages, deduplicates replays and reports indexer lag", async () => {
  const requests: Array<{ cursor?: string; startLedger?: number }> = [];
  const source: VaultEventSource = {
    async getLatestLedger() {
      return 200;
    },
    async getEvents(request) {
      requests.push(request);
      const first = request.startLedger !== undefined;
      const events = Array.from({ length: first ? 100 : 1 }, (_, index) => ({
        id: "event-" + (first ? index : 100),
        contractId: config.STELLOC_VAULT_CONTRACT_ID,
        ledger: first ? 40 : 42,
        ledgerClosedAt: "2026-12-08T12:00:00Z",
        txHash: "a".repeat(64),
        topics: ["PaymentRequested", BigInt(index + 1), 9n],
        value: { amount: 1n },
      }));
      return { cursor: first ? "after-100" : "after-101", events };
    },
  };
  const store = new InMemoryVaultAuditStore();
  const monitor = new OperationalMonitor();
  const indexer = new VaultAuditIndexer(config, store, source, monitor);
  const result = await indexer.syncAll(10);
  assert.equal(result.indexed, 101);
  assert.equal(result.pages, 2);
  assert.equal(result.cursor, "after-101");
  assert.equal(result.lagLedgers, 158);
  assert.deepEqual(requests, [{ startLedger: 1 }, { cursor: "after-100" }]);
  assert.equal(
    (await store.listAllocation(config.STELLOC_VAULT_CONTRACT_ID, "9")).length,
    101,
  );
  assert.match(monitor.renderPrometheus(), /stelloc_indexer_events_total 101/);
  assert.match(monitor.renderPrometheus(), /stelloc_indexer_lag_ledgers 158/);
  assert.equal((await indexer.sync()).indexed, 1);
  assert.equal(
    (await store.listAllocation(config.STELLOC_VAULT_CONTRACT_ID, "9")).length,
    101,
  );
});

test("failed page persistence does not advance the cursor", async () => {
  const store = new InMemoryVaultAuditStore();
  const before = await store.getCursor(config.STELLOC_VAULT_CONTRACT_ID);
  const indexer = new VaultAuditIndexer(
    config,
    {
      getCursor: async () => before,
      savePage: async () => {
        throw new Error("storage down");
      },
      listAllocation: store.listAllocation.bind(store),
      listPayment: store.listPayment.bind(store),
    },
    {
      getEvents: async () => ({ cursor: "next", events: [] }),
    },
  );
  await assert.rejects(indexer.sync(), /storage down/);
  assert.equal(
    await store.getCursor(config.STELLOC_VAULT_CONTRACT_ID),
    undefined,
  );
});

test("final complete page records the proven RPC scan watermark only after durable save", async () => {
  const store = new InMemoryVaultAuditStore();
  const marked: number[] = [];
  const indexer = new VaultAuditIndexer(
    config,
    {
      getCursor: store.getCursor.bind(store),
      savePage: store.savePage.bind(store),
      markScannedThrough: async (_contract, ledger) => {
        marked.push(ledger);
      },
      listAllocation: store.listAllocation.bind(store),
      listPayment: store.listPayment.bind(store),
    },
    {
      getEvents: async () => ({
        cursor: "new-cursor",
        events: [],
        latestLedger: 101,
      }),
    },
  );
  assert.equal((await indexer.sync()).indexed, 0);
  assert.deepEqual(marked, [101]);
});
