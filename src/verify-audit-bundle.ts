import { readFile } from "node:fs/promises";

import {
  auditBundleSigningKeyMinimumLength,
  verifyAuditBundle,
  type AuditBundleVerificationReport,
} from "./audit-bundle-verifier.js";

export const verificationExitCodes = {
  ok: 0,
  failed: 1,
  usage: 2,
} as const;

export const verificationCliUsage = `Usage: npm run verify:audit -- <bundle.json> [--json] [--key-file <path>]

Verifies a Stelloc immutable-audit export entirely offline.

The HMAC-SHA256 signing key is read from --key-file or the
STELLOC_AUDIT_SIGNING_KEY environment variable. Never pass the key on the
command line.

Exit codes: 0 verified, 1 verification failed, 2 usage or input error.`;

export interface VerificationCliOptions {
  bundlePath: string;
  json: boolean;
  keyFile?: string;
  help: boolean;
}

export interface VerificationCliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export class VerificationCliError extends Error {}

export function parseVerificationArguments(
  argv: string[],
): VerificationCliOptions {
  let bundlePath: string | undefined;
  let json = false;
  let keyFile: string | undefined;
  let help = false;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (argument === "--json") json = true;
    else if (argument === "--help" || argument === "-h") help = true;
    else if (argument === "--key-file") {
      const value = argv[++index];
      if (!value) throw new VerificationCliError("--key-file requires a path");
      keyFile = value;
    } else if (argument.startsWith("-"))
      throw new VerificationCliError(`unknown option ${argument}`);
    else if (bundlePath)
      throw new VerificationCliError(
        "exactly one audit bundle path is required",
      );
    else bundlePath = argument;
  }
  if (!help && !bundlePath)
    throw new VerificationCliError("an audit bundle path is required");
  return { bundlePath: bundlePath ?? "", json, keyFile, help };
}

export async function resolveVerificationKey(
  options: VerificationCliOptions,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  let key: string | undefined;
  if (options.keyFile) key = (await readFile(options.keyFile, "utf8")).trim();
  else key = env.STELLOC_AUDIT_SIGNING_KEY?.trim();
  if (!key)
    throw new VerificationCliError(
      "provide a signing key with --key-file or STELLOC_AUDIT_SIGNING_KEY",
    );
  if (key.length < auditBundleSigningKeyMinimumLength)
    throw new VerificationCliError(
      `the signing key must be at least ${auditBundleSigningKeyMinimumLength} characters`,
    );
  return key;
}

export function formatVerificationReport(
  report: AuditBundleVerificationReport,
): string {
  const chainHead = report.chainHeadVerified
    ? "verified"
    : report.scope === "own_events"
      ? "not verifiable for a filtered own_events export"
      : "not verified";
  const lines = [
    `Stelloc audit bundle verification: ${report.ok ? "PASS" : "FAIL"}`,
    `scope: ${report.scope}`,
    `records: ${report.recordCount}`,
    `signature: ${report.signatureVerified ? "verified" : "not verified"}`,
    `record hashes: ${report.recordHashesVerified ? "verified" : "not verified"}`,
    `chain ordering: ${report.chainVerified ? "verified" : "not verified"}`,
    `chain head: ${chainHead}`,
    `scope boundaries: ${report.scopeVerified ? "verified" : "not verified"}`,
  ];
  if (report.issues.length) {
    lines.push("issues:");
    for (const issue of report.issues)
      lines.push(`- ${issue.code}: ${issue.message}`);
  }
  return lines.join("\n");
}

export async function runVerificationCli(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<VerificationCliResult> {
  let options: VerificationCliOptions;
  try {
    options = parseVerificationArguments(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      exitCode: verificationExitCodes.usage,
      stdout: "",
      stderr: `${message}\n\n${verificationCliUsage}`,
    };
  }
  if (options.help)
    return {
      exitCode: verificationExitCodes.ok,
      stdout: verificationCliUsage,
      stderr: "",
    };
  try {
    const source = await readFile(options.bundlePath, "utf8");
    let bundle: unknown;
    try {
      bundle = JSON.parse(source);
    } catch {
      return {
        exitCode: verificationExitCodes.usage,
        stdout: "",
        stderr: `the audit bundle is not valid JSON: ${options.bundlePath}`,
      };
    }
    const report = verifyAuditBundle(
      bundle,
      await resolveVerificationKey(options, env),
    );
    return {
      exitCode: report.ok
        ? verificationExitCodes.ok
        : verificationExitCodes.failed,
      stdout: options.json
        ? JSON.stringify(report, null, 2)
        : formatVerificationReport(report),
      stderr: "",
    };
  } catch (error) {
    return {
      exitCode: verificationExitCodes.usage,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    };
  }
}

if (process.argv[1]?.endsWith("verify-audit-bundle.ts")) {
  void runVerificationCli(process.argv.slice(2)).then(
    ({ exitCode, stdout, stderr }) => {
      if (stdout) process.stdout.write(`${stdout}\n`);
      if (stderr) process.stderr.write(`${stderr}\n`);
      process.exitCode = exitCode;
    },
  );
}
