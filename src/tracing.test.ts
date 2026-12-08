import assert from "node:assert/strict";
import test from "node:test";

import { finishTrace, startTrace, traceparent } from "./tracing.js";

test("creates W3C-compatible trace context without copying arbitrary headers", () => {
  const accepted = startTrace(
    "00-" + "a".repeat(32) + "-" + "b".repeat(16) + "-01",
  );
  assert.equal(accepted.traceId, "a".repeat(32));
  assert.equal(accepted.parentSpanId, "b".repeat(16));
  assert.match(traceparent(accepted), /^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/);
  const invalid = startTrace(
    "00-" + "0".repeat(32) + "-" + "0".repeat(16) + "-01",
  );
  assert.notEqual(invalid.traceId, "0".repeat(32));
  const finished = finishTrace(
    accepted,
    "POST",
    "/v1/vault/transactions",
    200,
    "request-123",
  );
  assert.equal(finished.route, "/v1/vault/transactions");
  assert.equal(finished.requestId, "request-123");
  assert.ok(BigInt(finished.endUnixNano) >= BigInt(finished.startUnixNano));
});
