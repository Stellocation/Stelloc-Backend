import { readFile } from "node:fs/promises";
import {
  ReleaseBlocked,
  verifyReleaseReadiness,
} from "../src/release-readiness.js";

async function main() {
  const file = process.argv[2];
  if (!file || !process.env.GITHUB_SHA)
    throw new Error("Provide evidence JSON path and trusted GITHUB_SHA");
  const payload: unknown = JSON.parse(await readFile(file, "utf8"));
  const record = verifyReleaseReadiness(
    payload,
    process.env.GITHUB_SHA,
    new Date(),
    process.env.STELLOC_MAINNET_RELEASE_JSON,
  );
  console.log(
    JSON.stringify({
      outcome: "GO",
      environment: record.environment,
      revision: record.revision,
      measuredAvailability: record.availability,
      measuredP95LatencyMs: record.p95LatencyMs,
      measuredIndexerLagSeconds: record.indexerLagSeconds,
    }),
  );
}
main().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      outcome: "NO_GO",
      reasons:
        error instanceof ReleaseBlocked
          ? error.reasons
          : ["Evidence or trusted revision missing"],
    }),
  );
  process.exitCode = 1;
});
