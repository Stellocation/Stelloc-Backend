import assert from "node:assert/strict";
import test from "node:test";
import { ResilientRpc, RpcDegradedError } from "./resilient-rpc.js";
import { OperationalMonitor } from "./operations.js";

test("read-only calls fail over, trip a circuit breaker and report provider failures", async () => {
  let primaryReads = 0;
  const primary = {
    getLatestLedger: async () => {
      primaryReads++;
      throw new Error("first provider offline");
    },
  };
  const backup = { getLatestLedger: async () => ({ sequence: 77 }) };
  const monitor = new OperationalMonitor();
  const rpc = new ResilientRpc("https://one.example", ["https://two.example"], {
    providers: [primary, backup] as never,
    failureThreshold: 1,
    cooldownMs: 60000,
    monitor,
  });
  assert.equal((await rpc.getLatestLedger()).sequence, 77);
  assert.equal((await rpc.getLatestLedger()).sequence, 77);
  assert.equal(primaryReads, 1);
  assert.equal(rpc.summary().providers[0]?.available, false);
  assert.match(
    monitor.renderPrometheus(),
    /dependency="stellar_rpc",operation="getLatestLedger"/,
  );
});

test("signed submissions are never automatically retried on a backup RPC", async () => {
  let primarySubmissions = 0,
    backupSubmissions = 0;
  const primary = {
    sendTransaction: async () => {
      primarySubmissions++;
      throw new Error("network timeout");
    },
  };
  const backup = {
    sendTransaction: async () => {
      backupSubmissions++;
      return { status: "PENDING", hash: "a".repeat(64) };
    },
  };
  const rpc = new ResilientRpc("https://one.example", ["https://two.example"], {
    providers: [primary, backup] as never,
    failureThreshold: 1,
  });
  await assert.rejects(rpc.sendTransaction({} as never), RpcDegradedError);
  await assert.rejects(rpc.sendTransaction({} as never), RpcDegradedError);
  assert.equal(primarySubmissions, 1);
  assert.equal(backupSubmissions, 0);
});

test("invalid provider responses are treated as degraded reads", async () => {
  const rpc = new ResilientRpc("https://one.example", [], {
    providers: [{ getLatestLedger: async () => ({ bad: "payload" }) }] as never,
  });
  await assert.rejects(rpc.getLatestLedger(), RpcDegradedError);
});

test("rejects a provider on the wrong Stellar network and falls back safely", async () => {
  let badReads = 0;
  const rpc = new ResilientRpc(
    "https://wrong.example",
    ["https://right.example"],
    {
      providers: [
        {
          getNetwork: async () => ({
            passphrase: "Public Global Stellar Network ; September 2015",
          }),
          getLatestLedger: async () => {
            badReads++;
            return { sequence: 1 };
          },
        },
        {
          getNetwork: async () => ({
            passphrase: "Test SDF Network ; September 2015",
          }),
          getLatestLedger: async () => ({ sequence: 2 }),
        },
      ] as never,
      expectedNetworkPassphrase: "Test SDF Network ; September 2015",
    },
  );
  assert.equal((await rpc.getLatestLedger()).sequence, 2);
  assert.equal(badReads, 0);
});
