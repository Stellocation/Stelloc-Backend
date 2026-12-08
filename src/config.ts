import { createHash } from "node:crypto";

import { z } from "zod";
import {
  MainnetReleaseError,
  parseMainnetRelease,
  type MainnetRelease,
} from "./mainnet-release.js";
import { parseReleasePolicy, ReleasePolicyError } from "./release-policy.js";
import { parseLegalEligibility } from "./compliance.js";

export const STELLAR_MAINNET_PASSPHRASE =
  "Public Global Stellar Network ; September 2015";
export const STELLAR_TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";

const environmentSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  HOST: z.string().min(1).default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace"])
    .default("info"),
  STELLOC_NETWORK_MODE: z.enum(["testnet", "mainnet"]).default("testnet"),
  STELLAR_RPC_URL: z.string().url(),
  STELLAR_RPC_FALLBACK_URLS: z.string().optional(),
  STELLAR_RPC_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(60_000)
    .optional(),
  STELLOC_NOTIFICATION_EMAIL_WEBHOOK_URL: z.string().url().optional(),
  STELLOC_NOTIFICATION_SMS_WEBHOOK_URL: z.string().url().optional(),
  STELLOC_AUDIT_SIGNING_KEY: z.string().min(32).optional(),
  STELLOC_VAULT_ORGANIZATION_ID: z.string().uuid().optional(),
  STELLOC_RECONCILIATION_SOURCE_ACCOUNT: z
    .string()
    .regex(/^G[A-Z2-7]{55}$/)
    .optional(),
  STELLAR_NETWORK_PASSPHRASE: z.string().min(1),
  STELLOC_VAULT_CONTRACT_ID: z
    .string()
    .regex(/^C[A-Z2-7]{55}$/, "must be a Stellar contract ID"),
  STELLOC_EVENT_START_LEDGER: z.coerce.number().int().min(1).default(1),
  DATABASE_URL: z.string().url().optional(),
  STELLOC_ACCESS_TOKENS: z.string().min(2).optional(),
  STELLOC_ALLOWED_ORIGINS: z.string().optional(),
  STELLOC_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10_000).optional(),
  STELLOC_TRUST_PROXY_HOPS: z.coerce.number().int().min(1).max(5).optional(),
  STELLOC_OTLP_TRACES_URL: z.string().url().optional(),
  STELLOC_OTLP_AUTHORIZATION: z.string().min(1).optional(),
  STELLOC_METRICS_TOKEN: z.string().min(32).optional(),
  STELLOC_ALERT_WEBHOOK_URL: z.string().url().optional(),
  STELLOC_RELEASE_POLICY_JSON: z.string().min(2).optional(),
  STELLOC_COMPLIANCE_ELIGIBILITY_JSON: z.string().min(2).optional(),
  STELLOC_ACCOUNT_RETENTION_DAYS: z.coerce
    .number()
    .int()
    .min(30)
    .max(3650)
    .optional(),
  STELLOC_FINANCIAL_AUDIT_RETENTION_DAYS: z.coerce
    .number()
    .int()
    .min(365)
    .max(36500)
    .optional(),
  STELLOC_MAINNET_RELEASE_JSON: z.string().min(2).optional(),
  STELLOC_BACKEND_REVISION: z
    .string()
    .regex(/^[a-f0-9]{40}$/i)
    .optional(),
  STELLOC_CONTRACT_WASM_SHA256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
});

export type AppConfig = z.infer<typeof environmentSchema>;

export class ConfigurationError extends Error {
  public constructor(public readonly issues: string[]) {
    super("Invalid application configuration");
    this.name = "ConfigurationError";
  }
}

export function readConfig(
  environment: NodeJS.ProcessEnv = process.env,
): AppConfig {
  const parsed = environmentSchema.safeParse(environment);
  if (parsed.success) {
    const origins = (parsed.data.STELLOC_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean);
    if (new Set(origins).size !== origins.length)
      throw new ConfigurationError([
        "STELLOC_ALLOWED_ORIGINS: duplicate origins are not permitted",
      ]);
    for (const origin of origins) {
      let valid = false;
      try {
        const url = new URL(origin);
        valid =
          url.origin === origin &&
          !url.username &&
          !url.password &&
          (url.protocol === "https:" ||
            (parsed.data.NODE_ENV !== "production" &&
              url.protocol === "http:"));
      } catch {
        valid = false;
      }
      if (!valid)
        throw new ConfigurationError([
          "STELLOC_ALLOWED_ORIGINS: use exact, canonical HTTPS origins in production",
        ]);
    }
    if (
      parsed.data.NODE_ENV === "production" &&
      parsed.data.STELLOC_OTLP_TRACES_URL &&
      !parsed.data.STELLOC_OTLP_TRACES_URL.startsWith("https:")
    )
      throw new ConfigurationError([
        "STELLOC_OTLP_TRACES_URL: production collector must use HTTPS",
      ]);
    let mainnetRelease: MainnetRelease | undefined;
    if (parsed.data.STELLOC_MAINNET_RELEASE_JSON)
      try {
        mainnetRelease = parseMainnetRelease(
          parsed.data.STELLOC_MAINNET_RELEASE_JSON,
        );
      } catch (error) {
        if (error instanceof MainnetReleaseError)
          throw new ConfigurationError(
            error.issues.map(
              (issue) => `STELLOC_MAINNET_RELEASE_JSON.${issue}`,
            ),
          );
        throw error;
      }
    if (parsed.data.STELLOC_RELEASE_POLICY_JSON)
      try {
        parseReleasePolicy(parsed.data.STELLOC_RELEASE_POLICY_JSON);
      } catch (error) {
        if (error instanceof ReleasePolicyError)
          throw new ConfigurationError(
            error.issues.map((issue) => `STELLOC_RELEASE_POLICY_JSON.${issue}`),
          );
        throw error;
      }
    if (parsed.data.STELLOC_COMPLIANCE_ELIGIBILITY_JSON) {
      try {
        parseLegalEligibility(parsed.data.STELLOC_COMPLIANCE_ELIGIBILITY_JSON);
      } catch {
        throw new ConfigurationError([
          "STELLOC_COMPLIANCE_ELIGIBILITY_JSON: invalid eligibility manifest",
        ]);
      }
    }
    if (parsed.data.STELLAR_RPC_FALLBACK_URLS) {
      for (const candidate of parsed.data.STELLAR_RPC_FALLBACK_URLS.split(
        ",",
      )) {
        try {
          const url = new URL(candidate.trim());
          if (url.protocol !== "https:") throw new Error("HTTPS required");
          if (
            parsed.data.STELLOC_NETWORK_MODE === "mainnet" &&
            url.href.toLowerCase().includes("testnet")
          )
            throw new Error("Testnet fallback on Mainnet");
        } catch {
          throw new ConfigurationError([
            "STELLAR_RPC_FALLBACK_URLS: endpoints must be HTTPS and match the network",
          ]);
        }
      }
    }
    if (
      parsed.data.NODE_ENV === "production" &&
      !parsed.data.STELLOC_AUDIT_SIGNING_KEY
    )
      throw new ConfigurationError([
        "STELLOC_AUDIT_SIGNING_KEY: required for production signed audit exports",
      ]);
    if (parsed.data.NODE_ENV === "production" && !parsed.data.DATABASE_URL) {
      throw new ConfigurationError([
        "DATABASE_URL: is required in production for durable audit and authorization records",
      ]);
    }
    if (
      parsed.data.NODE_ENV === "production" &&
      !parsed.data.STELLOC_ALLOWED_ORIGINS
    )
      throw new ConfigurationError([
        "STELLOC_ALLOWED_ORIGINS: is required in production to explicitly allow the deployed frontend",
      ]);
    if (
      parsed.data.NODE_ENV === "production" &&
      !parsed.data.STELLOC_METRICS_TOKEN
    )
      throw new ConfigurationError([
        "STELLOC_METRICS_TOKEN: is required in production to protect operational metrics",
      ]);
    if (
      parsed.data.NODE_ENV === "production" &&
      !parsed.data.STELLOC_ALERT_WEBHOOK_URL
    )
      throw new ConfigurationError([
        "STELLOC_ALERT_WEBHOOK_URL: is required in production for dependency incident delivery",
      ]);
    if (parsed.data.STELLOC_NETWORK_MODE === "mainnet") {
      const rpcUrl = new URL(parsed.data.STELLAR_RPC_URL);
      const usesTestnetRpc = `${rpcUrl.hostname}${rpcUrl.pathname}`
        .toLowerCase()
        .includes("testnet");
      const issues: string[] = [];
      if (parsed.data.NODE_ENV !== "production")
        issues.push("NODE_ENV: Mainnet requires production mode");
      if (parsed.data.STELLAR_NETWORK_PASSPHRASE !== STELLAR_MAINNET_PASSPHRASE)
        issues.push(
          "STELLAR_NETWORK_PASSPHRASE: production requires the Stellar Mainnet passphrase",
        );
      if (usesTestnetRpc)
        issues.push(
          "STELLAR_RPC_URL: production must not use a Testnet RPC endpoint",
        );
      if (!parsed.data.STELLOC_RELEASE_POLICY_JSON)
        issues.push(
          "STELLOC_RELEASE_POLICY_JSON: Mainnet requires an approved legal and treasury policy",
        );
      else if (
        parseReleasePolicy(parsed.data.STELLOC_RELEASE_POLICY_JSON).status !==
        "approved"
      )
        issues.push(
          "STELLOC_RELEASE_POLICY_JSON: Mainnet release policy must be approved",
        );
      if (!mainnetRelease)
        issues.push(
          "STELLOC_MAINNET_RELEASE_JSON: Mainnet requires an approved release record",
        );
      else {
        if (mainnetRelease.status !== "APPROVED_FOR_MAINNET")
          issues.push(
            "STELLOC_MAINNET_RELEASE_JSON: release decision must be APPROVED_FOR_MAINNET",
          );
        if (
          !parsed.data.STELLOC_BACKEND_REVISION ||
          mainnetRelease.backendRevision !==
            parsed.data.STELLOC_BACKEND_REVISION
        )
          issues.push(
            "STELLOC_BACKEND_REVISION: must match the approved release record",
          );
        if (
          !parsed.data.STELLOC_CONTRACT_WASM_SHA256 ||
          mainnetRelease.contractWasmSha256 !==
            parsed.data.STELLOC_CONTRACT_WASM_SHA256
        )
          issues.push(
            "STELLOC_CONTRACT_WASM_SHA256: must match the approved release record",
          );
        if (
          mainnetRelease.vaultContractId !==
          parsed.data.STELLOC_VAULT_CONTRACT_ID
        )
          issues.push(
            "STELLOC_VAULT_CONTRACT_ID: must match the approved release record",
          );
        const configuredOrigins = (parsed.data.STELLOC_ALLOWED_ORIGINS ?? "")
          .split(",")
          .map((origin) => origin.trim())
          .filter(Boolean)
          .sort();
        if (
          JSON.stringify(configuredOrigins) !==
          JSON.stringify([...mainnetRelease.frontendOrigins].sort())
        )
          issues.push(
            "STELLOC_ALLOWED_ORIGINS: must match the approved release record",
          );
        if (parsed.data.STELLOC_RELEASE_POLICY_JSON) {
          const legalPolicySha256 = createHash("sha256")
            .update(parsed.data.STELLOC_RELEASE_POLICY_JSON)
            .digest("hex");
          if (mainnetRelease.legalPolicySha256 !== legalPolicySha256)
            issues.push(
              "STELLOC_RELEASE_POLICY_JSON: content hash must match the approved release record",
            );
        }
      }
      if (issues.length > 0) throw new ConfigurationError(issues);
    }
    if (
      parsed.data.STELLOC_NETWORK_MODE === "testnet" &&
      parsed.data.STELLAR_NETWORK_PASSPHRASE !== STELLAR_TESTNET_PASSPHRASE
    )
      throw new ConfigurationError([
        "STELLAR_NETWORK_PASSPHRASE: Testnet mode requires the Stellar Testnet passphrase",
      ]);
    return parsed.data;
  }

  throw new ConfigurationError(
    parsed.error.issues.map(
      (issue) => `${issue.path.join(".")}: ${issue.message}`,
    ),
  );
}
