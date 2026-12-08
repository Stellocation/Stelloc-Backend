import { randomBytes } from "node:crypto";

export interface TraceContext {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  startUnixNano: bigint;
  started: bigint;
}

export interface CompletedTrace {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  startUnixNano: string;
  endUnixNano: string;
  method: string;
  route: string;
  statusCode: number;
  requestId: string;
}

export type TraceExporter = (span: CompletedTrace) => Promise<void>;

export function startTrace(inbound?: string): TraceContext {
  const match = /^00-([a-f0-9]{32})-([a-f0-9]{16})-([a-f0-9]{2})$/i.exec(
    inbound ?? "",
  );
  const valid = match && !/^0+$/.test(match[1]!) && !/^0+$/.test(match[2]!);
  return {
    traceId: valid ? match[1]!.toLowerCase() : randomBytes(16).toString("hex"),
    spanId: randomBytes(8).toString("hex"),
    ...(valid ? { parentSpanId: match[2]!.toLowerCase() } : {}),
    startUnixNano: BigInt(Date.now()) * 1_000_000n,
    started: process.hrtime.bigint(),
  };
}

export function traceparent(trace: TraceContext): string {
  return "00-" + trace.traceId + "-" + trace.spanId + "-01";
}

export function finishTrace(
  trace: TraceContext,
  method: string,
  route: string,
  statusCode: number,
  requestId: string,
): CompletedTrace {
  return {
    traceId: trace.traceId,
    spanId: trace.spanId,
    ...(trace.parentSpanId ? { parentSpanId: trace.parentSpanId } : {}),
    startUnixNano: trace.startUnixNano.toString(),
    endUnixNano: (
      trace.startUnixNano +
      (process.hrtime.bigint() - trace.started)
    ).toString(),
    method,
    route,
    statusCode,
    requestId,
  };
}

export function createOtlpExporter(
  endpoint: string,
  authorization?: string,
): TraceExporter {
  return async (span) => {
    const attributes = [
      { key: "http.request.method", value: { stringValue: span.method } },
      { key: "http.route", value: { stringValue: span.route } },
      {
        key: "http.response.status_code",
        value: { intValue: String(span.statusCode) },
      },
      { key: "stelloc.request_id", value: { stringValue: span.requestId } },
    ];
    const payload = {
      resourceSpans: [
        {
          resource: {
            attributes: [
              {
                key: "service.name",
                value: { stringValue: "stelloc-backend" },
              },
            ],
          },
          scopeSpans: [
            {
              scope: { name: "stelloc-backend.http", version: "1" },
              spans: [
                {
                  traceId: span.traceId,
                  spanId: span.spanId,
                  ...(span.parentSpanId
                    ? { parentSpanId: span.parentSpanId }
                    : {}),
                  name: span.method + " " + span.route,
                  kind: 2,
                  startTimeUnixNano: span.startUnixNano,
                  endTimeUnixNano: span.endUnixNano,
                  attributes,
                  status: { code: span.statusCode >= 500 ? 2 : 1 },
                },
              ],
            },
          ],
        },
      ],
    };
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authorization ? { authorization } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok)
      throw new Error("OTLP collector did not accept the trace");
  };
}
