import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import type { Pool } from "pg";
import type { AppConfig } from "./config.js";
import type { AuthenticatedPrincipal } from "./access-control.js";
import type { OrganizationStore } from "./organizations.js";

export class WalletAuthError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode = 401,
  ) {
    super(message);
    this.name = "WalletAuthError";
  }
}

export interface WalletChallenge {
  id: string;
  organizationId: string;
  memberId: string;
  walletAddress: string;
  message: string;
  expiresAt: Date;
}

export interface WalletSession extends AuthenticatedPrincipal {
  tokenHash: string;
  expiresAt: Date;
}

export interface WalletAuthStore {
  createChallenge(challenge: WalletChallenge): Promise<void>;
  consumeChallenge(id: string): Promise<WalletChallenge | undefined>;
  createSession(session: WalletSession): Promise<void>;
  getSession(tokenHash: string): Promise<WalletSession | undefined>;
  revokeSession(tokenHash: string): Promise<void>;
}

export class InMemoryWalletAuthStore implements WalletAuthStore {
  private readonly challenges = new Map<string, WalletChallenge>();
  private readonly sessions = new Map<string, WalletSession>();

  async createChallenge(challenge: WalletChallenge) {
    this.challenges.set(challenge.id, challenge);
  }

  async consumeChallenge(id: string) {
    const challenge = this.challenges.get(id);
    this.challenges.delete(id);
    if (!challenge || challenge.expiresAt.getTime() <= Date.now())
      return undefined;
    return challenge;
  }

  async createSession(session: WalletSession) {
    this.sessions.set(session.tokenHash, session);
  }

  async getSession(tokenHash: string) {
    const session = this.sessions.get(tokenHash);
    return session && session.expiresAt.getTime() > Date.now()
      ? session
      : undefined;
  }

  async revokeSession(tokenHash: string) {
    this.sessions.delete(tokenHash);
  }
}

export class PostgresWalletAuthStore implements WalletAuthStore {
  constructor(private readonly pool: Pool) {}

  async createChallenge(challenge: WalletChallenge) {
    await this.pool.query(
      `INSERT INTO wallet_auth_challenges
        (id,organization_id,member_id,wallet_address,message,expires_at)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        challenge.id,
        challenge.organizationId,
        challenge.memberId,
        challenge.walletAddress,
        challenge.message,
        challenge.expiresAt,
      ],
    );
  }

  async consumeChallenge(id: string) {
    const result = await this.pool.query<WalletChallenge>(
      `UPDATE wallet_auth_challenges SET consumed_at = NOW()
       WHERE id = $1 AND consumed_at IS NULL AND expires_at > NOW()
       RETURNING id, organization_id AS "organizationId",
         member_id AS "memberId", wallet_address AS "walletAddress",
         message, expires_at AS "expiresAt"`,
      [id],
    );
    return result.rows[0];
  }

  async createSession(session: WalletSession) {
    await this.pool.query(
      `INSERT INTO wallet_auth_sessions
        (token_hash,organization_id,member_id,expires_at) VALUES ($1,$2,$3,$4)`,
      [
        session.tokenHash,
        session.organizationId,
        session.memberId,
        session.expiresAt,
      ],
    );
  }

  async getSession(tokenHash: string) {
    const result = await this.pool.query<WalletSession>(
      `SELECT token_hash AS "tokenHash", organization_id AS "organizationId",
         member_id AS "memberId", expires_at AS "expiresAt"
       FROM wallet_auth_sessions
       WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()`,
      [tokenHash],
    );
    return result.rows[0];
  }

  async revokeSession(tokenHash: string) {
    await this.pool.query(
      "UPDATE wallet_auth_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL",
      [tokenHash],
    );
  }
}

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export class WalletAuthService {
  constructor(
    private readonly config: AppConfig,
    private readonly organizations: OrganizationStore,
    private readonly store: WalletAuthStore,
  ) {}

  async challenge(organizationId: string, memberId: string) {
    const member = await this.organizations.getMember(memberId, organizationId);
    if (!member || member.organizationId !== organizationId)
      throw new WalletAuthError(
        "INVALID_WALLET_IDENTITY",
        "Wallet identity is not registered",
        403,
      );
    try {
      Keypair.fromPublicKey(member.stellarAddress);
    } catch {
      throw new WalletAuthError(
        "INVALID_WALLET_IDENTITY",
        "Registered wallet address is invalid",
        400,
      );
    }

    const nonce = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    const message = [
      "Stelloc wallet authentication",
      `Network: ${this.config.STELLAR_NETWORK_PASSPHRASE}`,
      `Organization: ${organizationId}`,
      `Member: ${memberId}`,
      `Wallet: ${member.stellarAddress}`,
      `Nonce: ${nonce}`,
      `Expires: ${expiresAt.toISOString()}`,
      "Sign to authenticate. This does not authorize any payment.",
    ].join("\n");
    const id = randomUUID();
    await this.store.createChallenge({
      id,
      organizationId,
      memberId,
      walletAddress: member.stellarAddress,
      message,
      expiresAt,
    });
    return { challengeId: id, message, expiresAt: expiresAt.toISOString() };
  }

  async login(challengeId: string, signature: string) {
    const challenge = await this.store.consumeChallenge(challengeId);
    if (!challenge)
      throw new WalletAuthError(
        "CHALLENGE_EXPIRED_OR_USED",
        "Challenge expired or already used",
      );
    const bytes = Buffer.from(signature, "base64");
    if (
      bytes.length !== 64 ||
      bytes.toString("base64") !==
        signature.replace(/=+$/, "") +
          "=".repeat((4 - (signature.replace(/=+$/, "").length % 4)) % 4)
    )
      throw new WalletAuthError(
        "INVALID_WALLET_SIGNATURE",
        "Signature must be canonical base64",
      );

    let verified = false;
    try {
      verified = Keypair.fromPublicKey(challenge.walletAddress).verify(
        Buffer.from(challenge.message, "utf8"),
        bytes,
      );
    } catch {
      verified = false;
    }
    if (!verified)
      throw new WalletAuthError(
        "INVALID_WALLET_SIGNATURE",
        "Signature verification failed",
      );

    const member = await this.organizations.getMember(
      challenge.memberId,
      challenge.organizationId,
    );
    if (
      !member ||
      member.organizationId !== challenge.organizationId ||
      member.stellarAddress !== challenge.walletAddress
    )
      throw new WalletAuthError(
        "WALLET_IDENTITY_REVOKED",
        "Wallet identity is no longer registered",
      );
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + 15 * 60_000);
    await this.store.createSession({
      tokenHash: digest(token),
      organizationId: challenge.organizationId,
      memberId: challenge.memberId,
      expiresAt,
    });
    return {
      accessToken: token,
      tokenType: "Bearer" as const,
      expiresAt: expiresAt.toISOString(),
      organizationId: challenge.organizationId,
      memberId: challenge.memberId,
    };
  }

  async principal(token: string): Promise<AuthenticatedPrincipal | undefined> {
    if (!token || token.length > 512) return undefined;
    const session = await this.store.getSession(digest(token));
    if (!session) return undefined;
    const member = await this.organizations.getMember(
      session.memberId,
      session.organizationId,
    );
    if (!member || member.organizationId !== session.organizationId)
      return undefined;
    return {
      organizationId: session.organizationId,
      memberId: session.memberId,
    };
  }

  async logout(token: string): Promise<void> {
    await this.store.revokeSession(digest(token));
  }
}
