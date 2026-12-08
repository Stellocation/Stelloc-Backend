import assert from "node:assert/strict";
import test from "node:test";

import { OperationalMonitor, type OperationalAlert } from "./operations.js";

test("records dependency failures and delivers a redacted operational alert", async () => {
  const alerts: OperationalAlert[] = [];
  const monitor = new OperationalMonitor({
    alertSink: async (alert) => {
      alerts.push(alert);
    },
    now: () => new Date("2026-12-06T12:00:00.000Z"),
  });

  await monitor.recordDependencyFailure(
    "database",
    "readiness",
    new Error("connection refused"),
  );

  assert.equal(alerts.length, 1);
  assert.deepEqual(alerts[0], {
    service: "stelloc-backend",
    severity: "critical",
    dependency: "database",
    operation: "readiness",
    occurredAt: "2026-12-06T12:00:00.000Z",
    message: "Operational dependency or security control reported a failure",
  });
  assert.match(
    monitor.renderPrometheus(),
    /stelloc_dependency_failures_total\{dependency="database",operation="readiness"\} 1/,
  );
  assert.match(
    monitor.renderPrometheus(),
    /stelloc_alert_delivery_total\{dependency="database",outcome="delivered"\} 1/,
  );
});

test("deduplicates repeated alerts during the cooldown while retaining metrics", async () => {
  let deliveries = 0;
  const monitor = new OperationalMonitor({
    alertSink: async () => {
      deliveries += 1;
    },
    alertCooldownMs: 60_000,
    now: () => new Date("2026-12-06T12:00:00.000Z"),
  });

  await monitor.recordDependencyFailure("stellar_rpc", "event_index", "down");
  await monitor.recordDependencyFailure("stellar_rpc", "event_index", "down");

  assert.equal(deliveries, 1);
  assert.match(
    monitor.renderPrometheus(),
    /stelloc_dependency_failures_total\{dependency="stellar_rpc",operation="event_index"\} 2/,
  );
});

test("exports operational latency, transaction state and indexer metrics", () => {
  const monitor = new OperationalMonitor();
  monitor.recordHttpLatency("POST", "/v1/vault/transactions", 83);
  monitor.recordTransactionState("pending");
  monitor.recordIndexerLagSeconds(7);
  monitor.recordAbuse("financial", "rate_limited");
  const metrics = monitor.renderPrometheus();
  assert.match(metrics, /stelloc_http_duration_seconds_count.* 1/);
  assert.match(metrics, /stelloc_transaction_states_total.*pending.* 1/);
  assert.match(metrics, /stelloc_indexer_lag_seconds 7/);
  assert.match(
    metrics,
    /stelloc_abuse_events_total.*financial.*rate_limited.* 1/,
  );
});

test("security alerts do not include raw error details", async () => {
  const alerts: OperationalAlert[] = [];
  const monitor = new OperationalMonitor({
    alertSink: async (alert) => {
      alerts.push(alert);
    },
  });
  await monitor.recordDependencyFailure(
    "security",
    "rate_limit",
    new Error("Bearer secret-token"),
  );
  assert.equal(alerts.length, 1);
  assert.doesNotMatch(JSON.stringify(alerts), /secret-token/);
});

test("reconciliation gauges preserve one mismatched vault across subsequent clean vaults", () => {
  const monitor = new OperationalMonitor();
  monitor.beginReconciliationCycle();
  monitor.recordReconciliation("mismatch");
  monitor.recordReconciliation("matched");
  monitor.recordReconciliation("inconclusive");
  assert.match(
    monitor.renderPrometheus(),
    /stelloc_reconciliation_mismatches 1/,
  );
  assert.match(
    monitor.renderPrometheus(),
    /stelloc_reconciliation_inconclusive 1/,
  );
  monitor.beginReconciliationCycle();
  monitor.recordReconciliation("matched");
  assert.match(
    monitor.renderPrometheus(),
    /stelloc_reconciliation_mismatches 0/,
  );
  assert.match(
    monitor.renderPrometheus(),
    /stelloc_reconciliation_inconclusive 0/,
  );
});
