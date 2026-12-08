import { timingSafeEqual } from "node:crypto";
import type { AppConfig } from "./config.js";
import type { WalletAuthService } from "./wallet-auth.js";

export interface AuthenticatedPrincipal {
  organizationId: string;
  memberId: string;
}

export class AccessControlError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AccessControlError";
  }
}

export class AccessControl {
  private readonly principals: Array<
    AuthenticatedPrincipal & { token: string }
  >;

  public constructor(
    config: AppConfig,
    private readonly walletAuth?: WalletAuthService,
  ) {
    this.principals = config.STELLOC_ACCESS_TOKENS
      ? parseTokens(config.STELLOC_ACCESS_TOKENS)
      : [];
  }

  public async authenticate(
    authorization: string | undefined,
    organizationId: string | undefined,
  ): Promise<AuthenticatedPrincipal> {
    if (!authorization?.startsWith("Bearer ") || !organizationId)
      throw new AccessControlError(
        "AUTHENTICATION_REQUIRED",
        "A bearer token and X-Stelloc-Organization-Id header are required",
      );
    const token = authorization.slice("Bearer ".length);
    let principal: AuthenticatedPrincipal | undefined = this.principals.find(
      (candidate) => safeEqual(candidate.token, token),
    );
    if (!principal) principal = await this.walletAuth?.principal(token);
    if (!principal)
      throw new AccessControlError(
        "INVALID_ACCESS_TOKEN",
        "The access token is invalid or expired",
      );
    if (principal.organizationId !== organizationId)
      throw new AccessControlError(
        "TENANT_SCOPE_FORBIDDEN",
        "This access token cannot access the requested organization",
      );
    return {
      organizationId: principal.organizationId,
      memberId: principal.memberId,
    };
  }
}

function parseTokens(
  value: string,
): Array<AuthenticatedPrincipal & { token: string }> {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || !parsed.every(validToken)) throw new Error();
    if (new Set(parsed.map((entry) => entry.token)).size !== parsed.length)
      throw new Error();
    return parsed;
  } catch {
    throw new Error(
      "STELLOC_ACCESS_TOKENS must be a JSON array of token, organizationId and memberId values",
    );
  }
}

function validToken(
  value: unknown,
): value is AuthenticatedPrincipal & { token: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    ["token", "organizationId", "memberId"].every((key) => {
      const field = (value as Record<string, unknown>)[key];
      return typeof field === "string" && field.length > 0;
    })
  );
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
