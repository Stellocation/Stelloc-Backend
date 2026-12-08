import assert from "node:assert/strict";
import test from "node:test";

import { verifyPublicDeployment } from "./public-deployment.js";

const frontendOrigin = "https://stelloc-frontend.vercel.app";
const backendUrl = "https://api.stelloc.example";

function headers(extra: Record<string, string> = {}) {
  return {
    "access-control-allow-origin": frontendOrigin,
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'",
    "content-type": "application/json",
    "strict-transport-security": "max-age=31536000",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    ...extra,
  };
}

function deploymentFetch(healthEnvironment?: string): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input));
    const requestHeaders = new Headers(init?.headers);
    if (requestHeaders.get("origin") === "https://untrusted.invalid")
      return Response.json(
        { error: { code: "ORIGIN_FORBIDDEN" } },
        {
          status: 403,
          headers: headers({ "access-control-allow-origin": "" }),
        },
      );
    if (url.pathname === "/health")
      return new Response(
        JSON.stringify({
          status: "ok",
          service: "stelloc-backend",
          ...(healthEnvironment ? { environment: healthEnvironment } : {}),
        }),
        { status: 200, headers: headers() },
      );
    if (url.pathname === "/ready")
      return Response.json(
        { status: "ready", service: "stelloc-backend" },
        { headers: headers() },
      );
    if (url.pathname === "/policy")
      return Response.json(
        { networkMode: "testnet", mainnetEnabled: false },
        { headers: headers() },
      );
    if (url.pathname === "/release")
      return Response.json(
        { status: "NO_GO", approved: false },
        { headers: headers() },
      );
    if (url.pathname === "/v1/auth/challenge")
      return new Response(null, { status: 204, headers: headers() });
    if (url.pathname.startsWith("/v1/audit/allocations/"))
      return Response.json(
        { error: { code: "AUTHENTICATION_REQUIRED" } },
        { status: 401, headers: headers() },
      );
    throw new Error(`Unexpected request to ${url}`);
  }) as typeof fetch;
}

test("verifies the public Testnet deployment boundary", async () => {
  const evidence = await verifyPublicDeployment(
    {
      backendUrl,
      frontendOrigin,
      now: () => new Date("2026-12-08T12:00:00.000Z"),
    },
    deploymentFetch(),
  );
  assert.equal(evidence.networkMode, "testnet");
  assert.equal(evidence.mainnetEnabled, false);
  assert.equal(evidence.probes.length, 7);
});

test("fails when a public service exposes development mode", async () => {
  await assert.rejects(
    verifyPublicDeployment(
      { backendUrl, frontendOrigin },
      deploymentFetch("development"),
    ),
    /not in production mode/,
  );
});

test("rejects non-HTTPS deployment targets", async () => {
  await assert.rejects(
    verifyPublicDeployment(
      { backendUrl: "http://api.stelloc.example", frontendOrigin },
      deploymentFetch(),
    ),
    /canonical HTTPS URL/,
  );
});
