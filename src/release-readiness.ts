import { z } from "zod";
import { parseMainnetRelease } from "./mainnet-release.js";

const sha = z.string().regex(/^[a-f0-9]{40}$/i);
const evidence = z
  .object({
    reference: z.string().url(),
    capturedAt: z.string().datetime({ offset: true }),
    sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  })
  .strict();
const owner = z
  .object({
    role: z.enum([
      "platform_on_call",
      "security_lead",
      "incident_commander",
      "treasury_owner",
      "communications_owner",
    ]),
    name: z.string().min(2),
    contactReference: z.string().url(),
  })
  .strict();
export const readinessSchema = z
  .object({
    schemaVersion: z.literal(1),
    environment: z.enum(["testnet", "mainnet"]),
    revision: sha,
    capturedAt: z.string().datetime({ offset: true }),
    availability: z.number().min(0).max(1),
    p95LatencyMs: z.number().nonnegative(),
    indexerLagSeconds: z.number().nonnegative(),
    observedRequests: z.number().int().min(100),
    alertDeliveryVerified: z.literal(true),
    smoke: evidence,
    reconciliation: evidence,
    reconciliationStatus: z.literal("matched"),
    backupRestore: evidence,
    incidentExercise: evidence,
    dashboard: evidence,
    testnetTransactionHashes: z
      .array(z.string().regex(/^[0-9a-f]{64}$/i))
      .min(1),
    owners: z.array(owner).length(5),
    criticalAlertsFiring: z.number().int().nonnegative(),
  })
  .strict();
export type ReleaseReadinessRecord = z.infer<typeof readinessSchema>;
export class ReleaseBlocked extends Error {
  constructor(public readonly reasons: string[]) {
    super("Release is blocked");
    this.name = "ReleaseBlocked";
  }
}
export function verifyReleaseReadiness(
  value: unknown,
  expectedRevision: string,
  now = new Date(),
  mainnetRecord?: string,
): ReleaseReadinessRecord {
  const parsed = readinessSchema.safeParse(value);
  if (!parsed.success)
    throw new ReleaseBlocked(
      parsed.error.issues.map(
        (issue) => issue.path.join(".") + ": " + issue.message,
      ),
    );
  const release = parsed.data;
  const reasons: string[] = [];
  const days = (when: string) =>
    (now.getTime() - Date.parse(when)) / 86_400_000;
  if (release.revision !== expectedRevision)
    reasons.push("evidence revision differs from checked commit");
  if (days(release.capturedAt) < 0 || days(release.capturedAt) > 1)
    reasons.push("release snapshot must be collected within the last 24 hours");
  if (release.availability < 0.999)
    reasons.push("availability SLO below 99.9%");
  if (release.p95LatencyMs > 750) reasons.push("p95 API latency above 750 ms");
  if (release.indexerLagSeconds > 60)
    reasons.push("indexer lag above 60 seconds");
  if (release.criticalAlertsFiring > 0)
    reasons.push("critical operational alerts are firing");
  const uniqueRoles = new Set(release.owners.map((item) => item.role));
  if (uniqueRoles.size !== release.owners.length)
    reasons.push(
      "required incident owners must be unique named role assignments",
    );
  for (const key of [
    "smoke",
    "reconciliation",
    "backupRestore",
    "incidentExercise",
    "dashboard",
  ] as const) {
    const age = days(release[key].capturedAt);
    if (age < 0 || age > 30)
      reasons.push(key + " evidence is stale or dated in the future");
  }
  if (release.environment === "mainnet") {
    if (!mainnetRecord)
      reasons.push("signed external Mainnet approval record not supplied");
    else {
      try {
        const approved = parseMainnetRelease(mainnetRecord, now);
        if (approved.status !== "APPROVED_FOR_MAINNET")
          reasons.push("Mainnet remains NO_GO");
        if (approved.backendRevision !== expectedRevision)
          reasons.push("Mainnet approval revision mismatch");
      } catch {
        reasons.push("external Mainnet approval is invalid or expired");
      }
    }
  }
  if (reasons.length) throw new ReleaseBlocked(reasons);
  return release;
}
