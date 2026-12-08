export type DeploymentProbe = {
  name: string;
  status: number;
  durationMs: number;
};

export type PublicDeploymentEvidence = {
  backendUrl: string;
  frontendOrigin: string;
  verifiedAt: string;
  networkMode: "testnet";
  mainnetEnabled: false;
  probes: DeploymentProbe[];
};

export type PublicDeploymentOptions = {
  backendUrl: string;
  frontendOrigin: string;
  now?: () => Date;
};

type FetchLike = typeof fetch;

const requiredSecurityHeaders = [
  "content-security-policy",
  "strict-transport-security",
  "x-content-type-options",
  "x-frame-options",
] as const;

function canonicalHttpsUrl(value: string, label: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(`${label} must be a canonical HTTPS URL`);
  return url;
}

async function json(response: Response): Promise<Record<string, unknown>> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json"))
    throw new Error(`Expected JSON but received ${contentType || "no type"}`);
  return (await response.json()) as Record<string, unknown>;
}

export async function verifyPublicDeployment(
  options: PublicDeploymentOptions,
  fetcher: FetchLike = fetch,
): Promise<PublicDeploymentEvidence> {
  const backend = canonicalHttpsUrl(options.backendUrl, "Backend URL");
  const frontend = canonicalHttpsUrl(options.frontendOrigin, "Frontend origin");
  if (frontend.pathname !== "/")
    throw new Error("Frontend origin must not include a path");

  const probes: DeploymentProbe[] = [];
  const fetchWithTimeout = async (url: URL, init: RequestInit) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      return await fetcher(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timeout);
    }
  };
  const request = async (
    name: string,
    path: string,
    init: RequestInit = {},
  ) => {
    const started = performance.now();
    const response = await fetchWithTimeout(new URL(path, backend), {
      ...init,
      headers: {
        origin: frontend.origin,
        ...(init.headers ?? {}),
      },
    });
    probes.push({
      name,
      status: response.status,
      durationMs: Math.round(performance.now() - started),
    });
    return response;
  };

  const health = await request("health", "/health");
  if (!health.ok) throw new Error(`/health returned ${health.status}`);
  const healthBody = await json(health);
  if (healthBody.status !== "ok" || healthBody.service !== "stelloc-backend")
    throw new Error("/health returned an unexpected service response");
  if ("environment" in healthBody)
    throw new Error(
      "Public deployment is not in production mode: /health exposes environment",
    );
  if (health.headers.get("cache-control") !== "no-store")
    throw new Error("/health must disable caching");
  if (health.headers.get("access-control-allow-origin") !== frontend.origin)
    throw new Error("Production frontend origin is not allowed by CORS");
  for (const header of requiredSecurityHeaders)
    if (!health.headers.get(header))
      throw new Error(`Public deployment is missing ${header}`);

  const ready = await request("readiness", "/ready");
  if (!ready.ok) throw new Error(`/ready returned ${ready.status}`);
  const readyBody = await json(ready);
  if (readyBody.status !== "ready" || readyBody.service !== "stelloc-backend")
    throw new Error("PostgreSQL-backed readiness did not pass");

  const policy = await request("release policy", "/policy");
  if (!policy.ok) throw new Error(`/policy returned ${policy.status}`);
  const policyBody = await json(policy);
  if (
    policyBody.networkMode !== "testnet" ||
    policyBody.mainnetEnabled !== false
  )
    throw new Error("Public deployment is not safely pinned to Testnet");

  const release = await request("mainnet gate", "/release");
  if (!release.ok) throw new Error(`/release returned ${release.status}`);
  const releaseBody = await json(release);
  if (releaseBody.status !== "NO_GO" || releaseBody.approved !== false)
    throw new Error("Mainnet must remain fail-closed for the Testnet release");

  const preflight = await request("browser preflight", "/v1/auth/challenge", {
    method: "OPTIONS",
    headers: {
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type",
    },
  });
  if (preflight.status !== 204)
    throw new Error(`Auth preflight returned ${preflight.status}`);
  if (preflight.headers.get("access-control-allow-origin") !== frontend.origin)
    throw new Error("Auth preflight did not allow the production frontend");

  const protectedRoute = await request(
    "protected route",
    "/v1/audit/allocations/deployment-check",
  );
  if (protectedRoute.status !== 401)
    throw new Error("Protected API route did not reject an anonymous request");
  const protectedBody = await json(protectedRoute);
  if (
    !protectedBody.error ||
    (protectedBody.error as Record<string, unknown>).code !==
      "AUTHENTICATION_REQUIRED"
  )
    throw new Error("Protected API route returned an unexpected auth error");

  const hostileStarted = performance.now();
  const hostile = await fetchWithTimeout(new URL("/health", backend), {
    headers: { origin: "https://untrusted.invalid" },
  });
  probes.push({
    name: "hostile origin",
    status: hostile.status,
    durationMs: Math.round(performance.now() - hostileStarted),
  });
  if (
    hostile.status !== 403 ||
    hostile.headers.get("access-control-allow-origin")
  )
    throw new Error("Untrusted browser origin was not rejected safely");

  return {
    backendUrl: backend.origin,
    frontendOrigin: frontend.origin,
    verifiedAt: (options.now?.() ?? new Date()).toISOString(),
    networkMode: "testnet",
    mainnetEnabled: false,
    probes,
  };
}
