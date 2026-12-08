const url = process.argv[2];
const ephemeral = process.argv.includes("--ephemeral");
async function main() {
  if (!url) throw new Error("Staging base URL required");
  const base = new URL(url);
  if (!ephemeral && base.protocol !== "https:")
    throw new Error("External staging must use HTTPS");
  if (ephemeral && (base.hostname !== "127.0.0.1" || base.protocol !== "http:"))
    throw new Error("Ephemeral staging must be localhost");
  const get = async (path: string) => {
    const response = await fetch(new URL(path, base), {
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(path + " is not healthy");
    return (await response.json()) as Record<string, unknown>;
  };
  const health = await get("/health");
  if (health.status !== "ok") throw new Error("Staging health not healthy");
  const policy = await get("/policy");
  if (policy.networkMode !== "testnet" || policy.mainnetEnabled !== false)
    throw new Error("Staging must not enable Mainnet");
  if (!ephemeral) {
    const ready = await get("/ready");
    if (ready.status !== "ready") throw new Error("Staging readiness failed");
  }
  console.log(
    JSON.stringify({
      environment: ephemeral ? "ephemeral-testnet" : "staging",
      health: "ok",
      networkMode: "testnet",
      mainnetEnabled: false,
    }),
  );
}
main().catch(() => {
  console.error("Staging smoke failed closed");
  process.exitCode = 1;
});
