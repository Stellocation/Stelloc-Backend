import { rpc } from "@stellar/stellar-sdk";
import type { OperationalMonitor } from "./operations.js";

/**
 * Read-only RPC calls may fail over; signed submissions must NEVER be replayed
 * to another provider after a timeout or ambiguous transport failure.
 */
export class RpcDegradedError extends Error {
  public constructor(public readonly operation: string) {
    super(
      "Stellar RPC is temporarily unavailable; inspect the transaction hash before retrying.",
    );
    this.name = "RpcDegradedError";
  }
}

export interface RpcResilienceOptions {
  timeoutMs?: number;
  failureThreshold?: number;
  cooldownMs?: number;
  now?: () => number;
  monitor?: OperationalMonitor;
  expectedNetworkPassphrase?: string;
  providers?: Array<
    Pick<
      rpc.Server,
      | "getAccount"
      | "prepareTransaction"
      | "getEvents"
      | "sendTransaction"
      | "getTransaction"
      | "getLatestLedger"
      | "getNetwork"
    >
  >;
}
type Provider = Pick<
  rpc.Server,
  | "getAccount"
  | "prepareTransaction"
  | "getEvents"
  | "sendTransaction"
  | "getTransaction"
  | "getLatestLedger"
  | "getNetwork"
>;
type Health = { failures: number; blockedUntil: number };

export class ResilientRpc {
  private readonly providers: Provider[];
  private readonly health: Health[];
  private readonly timeoutMs: number;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly monitor?: OperationalMonitor;
  private readonly expectedNetworkPassphrase?: string;
  private readonly verifiedProviders = new Set<number>();

  public constructor(
    primaryUrl: string,
    fallbackUrls: string[] = [],
    options: RpcResilienceOptions = {},
  ) {
    this.providers =
      options.providers ??
      [primaryUrl, ...fallbackUrls].map((url) => new rpc.Server(url));
    if (!this.providers.length)
      throw new Error("At least one Stellar RPC provider is required");
    this.health = this.providers.map(() => ({ failures: 0, blockedUntil: 0 }));
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.failureThreshold = options.failureThreshold ?? 3;
    this.cooldownMs = options.cooldownMs ?? 30000;
    this.now = options.now ?? Date.now;
    this.monitor = options.monitor;
    this.expectedNetworkPassphrase = options.expectedNetworkPassphrase;
  }

  public summary(): {
    status: "healthy" | "degraded";
    providers: Array<{ available: boolean; consecutiveFailures: number }>;
  } {
    return {
      status: this.health.some((h) => h.blockedUntil <= this.now())
        ? "healthy"
        : "degraded",
      providers: this.health.map((h) => ({
        available: h.blockedUntil <= this.now(),
        consecutiveFailures: h.failures,
      })),
    };
  }

  private async withDeadline<T>(
    operation: string,
    run: () => Promise<T>,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        run(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new RpcDegradedError(operation)),
            this.timeoutMs,
          );
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async verifyNetwork(index: number): Promise<void> {
    if (!this.expectedNetworkPassphrase || this.verifiedProviders.has(index))
      return;
    const network = await this.withDeadline("getNetwork", () =>
      this.providers[index]!.getNetwork(),
    );
    if (!network || network.passphrase !== this.expectedNetworkPassphrase)
      throw new Error(
        "RPC provider network does not match the configured Stellar network",
      );
    this.verifiedProviders.add(index);
  }

  private async failure(
    provider: number,
    operation: string,
    error: unknown,
  ): Promise<void> {
    const state = this.health[provider]!;
    state.failures += 1;
    if (state.failures >= this.failureThreshold)
      state.blockedUntil = this.now() + this.cooldownMs;
    await this.monitor?.recordDependencyFailure(
      "stellar_rpc",
      operation,
      new Error("Stellar RPC provider unavailable or returned invalid data"),
    );
  }

  private async read<T>(
    operation: string,
    run: (provider: Provider) => Promise<T>,
    validate: (value: T) => boolean,
  ): Promise<T> {
    for (let i = 0; i < this.providers.length; i++) {
      const state = this.health[i]!;
      if (state.blockedUntil > this.now()) continue;
      try {
        await this.verifyNetwork(i);
        const result = await this.withDeadline(operation, () =>
          run(this.providers[i]!),
        );
        if (!validate(result)) throw new Error("Invalid Stellar RPC response");
        state.failures = 0;
        state.blockedUntil = 0;
        return result;
      } catch (error) {
        // Contract execution errors are deterministic; provider failover cannot fix them.
        if (error instanceof Error && /Contract, #\d+/.test(error.message))
          throw error;
        await this.failure(i, operation, error);
      }
    }
    throw new RpcDegradedError(operation);
  }

  public getAccount(
    address: Parameters<rpc.Server["getAccount"]>[0],
  ): ReturnType<rpc.Server["getAccount"]> {
    return this.read(
      "getAccount",
      (provider) => provider.getAccount(address),
      (value) =>
        typeof value === "object" && value !== null && "accountId" in value,
    );
  }

  public prepareTransaction(
    transaction: Parameters<rpc.Server["prepareTransaction"]>[0],
  ): ReturnType<rpc.Server["prepareTransaction"]> {
    return this.read(
      "prepareTransaction",
      (provider) => provider.prepareTransaction(transaction),
      (value) =>
        typeof value === "object" &&
        value !== null &&
        typeof value.toXDR === "function",
    );
  }

  public getEvents(
    request: Parameters<rpc.Server["getEvents"]>[0],
  ): ReturnType<rpc.Server["getEvents"]> {
    return this.read(
      "getEvents",
      (provider) => provider.getEvents(request),
      (value) =>
        Boolean(
          value &&
          typeof value.cursor === "string" &&
          Array.isArray(value.events) &&
          value.events.every(
            (event) =>
              typeof event.id === "string" &&
              Number.isInteger(event.ledger) &&
              typeof event.txHash === "string",
          ),
        ),
    );
  }

  public getTransaction(
    hash: Parameters<rpc.Server["getTransaction"]>[0],
  ): ReturnType<rpc.Server["getTransaction"]> {
    return this.read(
      "getTransaction",
      (provider) => provider.getTransaction(hash),
      (value) =>
        Boolean(
          value &&
          typeof value.status === "string" &&
          ["SUCCESS", "FAILED", "NOT_FOUND"].includes(value.status),
        ),
    );
  }

  public getLatestLedger(): ReturnType<rpc.Server["getLatestLedger"]> {
    return this.read(
      "getLatestLedger",
      (provider) => provider.getLatestLedger(),
      (value) =>
        Boolean(
          value && typeof value.sequence === "number" && value.sequence >= 0,
        ),
    );
  }

  public async sendTransaction(
    transaction: Parameters<rpc.Server["sendTransaction"]>[0],
  ): ReturnType<rpc.Server["sendTransaction"]> {
    const state = this.health[0]!;
    if (state.blockedUntil > this.now())
      throw new RpcDegradedError("sendTransaction");
    try {
      await this.verifyNetwork(0);
      // SINGLE primary-provider attempt. An ambiguous timeout is NOT permission to broadcast again.
      const response = await this.withDeadline("sendTransaction", () =>
        this.providers[0]!.sendTransaction(transaction),
      );
      if (
        !response ||
        typeof response.status !== "string" ||
        typeof response.hash !== "string"
      )
        throw new Error("Invalid Stellar submission response");
      if (
        response.hash.toLowerCase() !==
        Buffer.from(transaction.hash()).toString("hex")
      )
        throw new Error(
          "RPC response hash does not match the signed transaction",
        );
      if (
        !["PENDING", "DUPLICATE", "ERROR", "TRY_AGAIN_LATER"].includes(
          response.status,
        )
      )
        throw new Error("Unexpected Stellar submission status");
      state.failures = 0;
      state.blockedUntil = 0;
      return response;
    } catch (error) {
      await this.failure(0, "sendTransaction", error);
      throw new RpcDegradedError("sendTransaction");
    }
  }
}
