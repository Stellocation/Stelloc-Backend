export type OperationalDependency = "database" | "stellar_rpc" | "security";

export interface OperationalAlert {
  service: "stelloc-backend";
  severity: "critical";
  dependency: OperationalDependency;
  operation: string;
  occurredAt: string;
  message: string;
}

export type AlertSink = (alert: OperationalAlert) => Promise<void>;

interface OperationalMonitorOptions {
  alertSink?: AlertSink;
  alertCooldownMs?: number;
  now?: () => Date;
}

function metricLabels(labels: Record<string, string>): string {
  const entries = Object.entries(labels);
  if (entries.length === 0) return "";
  return `{${entries
    .map(
      ([key, value]) =>
        `${key}="${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`,
    )
    .join(",")}}`;
}

export class OperationalMonitor {
  private readonly counters = new Map<string, number>();
  private readonly lastAlertAt = new Map<string, number>();
  private readonly alertCooldownMs: number;
  private readonly now: () => Date;
  private readonly indexerGauges = new Map<string, number>();
  private readonly alertSink?: AlertSink;

  public constructor(options: OperationalMonitorOptions = {}) {
    this.alertSink = options.alertSink;
    this.alertCooldownMs = options.alertCooldownMs ?? 300_000;
    this.now = options.now ?? (() => new Date());
  }

  public recordAbuse(category: string, outcome: string) {
    // Only bounded, server-defined labels; never put tokens, IP addresses or codes in metrics.
    this.increment("abuse|" + category + "|" + outcome);
  }

  public recordIndexerProgress(
    indexed: number,
    pages: number,
    lagLedgers?: number,
  ) {
    this.incrementBy("indexer|events", indexed);
    this.incrementBy("indexer|pages", pages);
    if (lagLedgers !== undefined)
      this.indexerGauges.set("lag_ledgers", lagLedgers);
  }

  public recordNotificationDelivery(
    channel: string,
    outcome: "delivered" | "failed" | "retried",
  ) {
    this.increment("notification|" + channel + "|" + outcome);
  }

  public recordHttpResponse(method: string, route: string, statusCode: number) {
    const statusClass = `${Math.floor(statusCode / 100)}xx`;
    this.increment(`http|${method.toUpperCase()}|${route}|${statusClass}`);
  }

  public recordHttpLatency(method: string, route: string, elapsedMs: number) {
    const seconds = Math.max(0, elapsedMs / 1000);
    const key = method.toUpperCase() + "|" + route;
    this.increment("latency_count|" + key);
    this.counters.set(
      "latency_sum|" + key,
      (this.counters.get("latency_sum|" + key) ?? 0) + seconds,
    );
    for (const bucket of [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]) {
      if (seconds <= bucket)
        this.increment("latency_bucket|" + key + "|" + bucket);
    }
  }

  public beginReconciliationCycle() {
    this.indexerGauges.set("reconciliation_mismatches", 0);
    this.indexerGauges.set("reconciliation_inconclusive", 0);
  }

  public recordReconciliation(status: "matched" | "mismatch" | "inconclusive") {
    this.increment("reconciliation|" + status);
    this.indexerGauges.set(
      "reconciliation_last_run",
      Math.floor(this.now().getTime() / 1000),
    );
    if (status === "mismatch")
      this.indexerGauges.set(
        "reconciliation_mismatches",
        (this.indexerGauges.get("reconciliation_mismatches") ?? 0) + 1,
      );
    if (status === "inconclusive")
      this.indexerGauges.set(
        "reconciliation_inconclusive",
        (this.indexerGauges.get("reconciliation_inconclusive") ?? 0) + 1,
      );
  }

  public recordTransactionState(state: "pending" | "success" | "failed") {
    this.increment("transaction|" + state);
  }

  public recordIndexerLagSeconds(seconds: number) {
    if (Number.isFinite(seconds) && seconds >= 0)
      this.indexerGauges.set("lag_seconds", seconds);
  }

  public async recordDependencyFailure(
    dependency: OperationalDependency,
    operation: string,
    error: unknown,
  ): Promise<void> {
    this.increment(`dependency|${dependency}|${operation}`);
    if (!this.alertSink) return;

    const key = `${dependency}|${operation}`;
    const now = this.now();
    const previous = this.lastAlertAt.get(key);
    if (
      previous !== undefined &&
      now.getTime() - previous < this.alertCooldownMs
    )
      return;

    this.lastAlertAt.set(key, now.getTime());
    // Dependency error details may leak secrets or account identifiers.
    void error;
    const message =
      "Operational dependency or security control reported a failure";
    try {
      await this.alertSink({
        service: "stelloc-backend",
        severity: "critical",
        dependency,
        operation,
        occurredAt: now.toISOString(),
        message,
      });
      this.increment(`alert|${dependency}|delivered`);
    } catch {
      this.increment(`alert|${dependency}|failed`);
    }
  }

  public renderPrometheus(): string {
    const lines = [
      "# HELP stelloc_http_responses_total HTTP responses grouped by method, route and status class.",
      "# TYPE stelloc_http_responses_total counter",
    ];
    for (const [key, value] of [...this.counters.entries()].sort()) {
      const [kind, first, second, third] = key.split("|");
      if (kind !== "http") continue;
      lines.push(
        `stelloc_http_responses_total${metricLabels({ method: first!, route: second!, status_class: third! })} ${value}`,
      );
    }
    lines.push(
      "# HELP stelloc_dependency_failures_total Database and Stellar RPC operation failures.",
      "# TYPE stelloc_dependency_failures_total counter",
    );
    for (const [key, value] of [...this.counters.entries()].sort()) {
      const [kind, dependency, operation] = key.split("|");
      if (kind !== "dependency") continue;
      lines.push(
        `stelloc_dependency_failures_total${metricLabels({ dependency: dependency!, operation: operation! })} ${value}`,
      );
    }
    lines.push(
      "# HELP stelloc_alert_delivery_total Operational alert delivery outcomes.",
      "# TYPE stelloc_alert_delivery_total counter",
    );
    for (const [key, value] of [...this.counters.entries()].sort()) {
      const [kind, dependency, outcome] = key.split("|");
      if (kind !== "alert") continue;
      lines.push(
        `stelloc_alert_delivery_total${metricLabels({ dependency: dependency!, outcome: outcome! })} ${value}`,
      );
    }
    lines.push("# HELP stelloc_abuse_events_total Blocked API abuse events.");
    lines.push("# TYPE stelloc_abuse_events_total counter");
    for (const [key, value] of [...this.counters.entries()].sort()) {
      const [kind, category, outcome] = key.split("|");
      if (kind !== "abuse") continue;
      lines.push(
        `stelloc_abuse_events_total${metricLabels({ category: category!, outcome: outcome! })} ${value}`,
      );
    }
    lines.push("# HELP stelloc_indexer_events_total Indexed Stellar events.");
    lines.push("# TYPE stelloc_indexer_events_total counter");
    lines.push(
      "stelloc_indexer_events_total " +
        (this.counters.get("indexer|events") ?? 0),
    );
    lines.push("# HELP stelloc_indexer_pages_total Indexed event pages.");
    lines.push("# TYPE stelloc_indexer_pages_total counter");
    lines.push(
      "stelloc_indexer_pages_total " +
        (this.counters.get("indexer|pages") ?? 0),
    );
    lines.push(
      "# HELP stelloc_indexer_lag_ledgers Current index lag in Stellar ledgers.",
    );
    lines.push("# TYPE stelloc_indexer_lag_ledgers gauge");
    lines.push(
      "stelloc_indexer_lag_ledgers " +
        (this.indexerGauges.get("lag_ledgers") ?? 0),
    );
    lines.push(
      "# HELP stelloc_notification_delivery_total Notification delivery outcomes.",
    );
    lines.push("# TYPE stelloc_notification_delivery_total counter");
    for (const [key, value] of [...this.counters.entries()].sort()) {
      const [kind, channel, outcome] = key.split("|");
      if (kind === "notification")
        lines.push(
          "stelloc_notification_delivery_total" +
            metricLabels({ channel: channel!, outcome: outcome! }) +
            " " +
            value,
        );
    }
    lines.push("# HELP stelloc_http_duration_seconds HTTP response duration.");
    lines.push("# TYPE stelloc_http_duration_seconds histogram");
    lines.push(
      "# HELP stelloc_transaction_states_total Observed transaction states.",
    );
    lines.push("# TYPE stelloc_transaction_states_total counter");
    for (const [key, value] of [...this.counters.entries()].sort()) {
      const [kind, method, route] = key.split("|");
      if (kind === "latency_count") {
        for (const limit of [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]) {
          const count =
            this.counters.get(
              "latency_bucket|" + method + "|" + route + "|" + limit,
            ) ?? 0;
          lines.push(
            "stelloc_http_duration_seconds_bucket" +
              metricLabels({
                method: method!,
                route: route!,
                le: String(limit),
              }) +
              " " +
              count,
          );
        }
        lines.push(
          "stelloc_http_duration_seconds_bucket" +
            metricLabels({ method: method!, route: route!, le: "+Inf" }) +
            " " +
            value,
        );
        lines.push(
          "stelloc_http_duration_seconds_count" +
            metricLabels({ method: method!, route: route! }) +
            " " +
            value,
        );
      }
      if (kind === "latency_sum")
        lines.push(
          "stelloc_http_duration_seconds_sum" +
            metricLabels({ method: method!, route: route! }) +
            " " +
            value,
        );
      if (kind === "transaction")
        lines.push(
          "stelloc_transaction_states_total" +
            metricLabels({ state: method! }) +
            " " +
            value,
        );
    }
    if (this.indexerGauges.has("lag_seconds")) {
      lines.push(
        "# HELP stelloc_indexer_lag_seconds Age of the latest indexed ledger event.",
      );
      lines.push("# TYPE stelloc_indexer_lag_seconds gauge");
      lines.push(
        "stelloc_indexer_lag_seconds " + this.indexerGauges.get("lag_seconds"),
      );
    }
    lines.push("# TYPE stelloc_reconciliation_mismatches gauge");
    lines.push(
      "stelloc_reconciliation_mismatches " +
        (this.indexerGauges.get("reconciliation_mismatches") ?? 0),
    );
    lines.push("# TYPE stelloc_reconciliation_inconclusive gauge");
    lines.push(
      "stelloc_reconciliation_inconclusive " +
        (this.indexerGauges.get("reconciliation_inconclusive") ?? 0),
    );
    if (this.indexerGauges.has("reconciliation_last_run")) {
      lines.push(
        "# TYPE stelloc_reconciliation_last_run_timestamp_seconds gauge",
      );
      lines.push(
        "stelloc_reconciliation_last_run_timestamp_seconds " +
          this.indexerGauges.get("reconciliation_last_run"),
      );
    }
    return `${lines.join("\n")}\n`;
  }

  private incrementBy(key: string, amount: number) {
    this.counters.set(key, (this.counters.get(key) ?? 0) + amount);
  }

  private increment(key: string) {
    this.counters.set(key, (this.counters.get(key) ?? 0) + 1);
  }
}

export function createWebhookAlertSink(webhookUrl: string): AlertSink {
  return async (alert) => {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(alert),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok)
      throw new Error(`Alert webhook returned HTTP ${response.status}`);
  };
}
