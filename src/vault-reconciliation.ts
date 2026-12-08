import { randomUUID } from "node:crypto";
import {
  BASE_FEE,
  Contract,
  rpc,
  scValToNative,
  nativeToScVal,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import type { Pool } from "pg";

export interface ReconciliationFinding {
  allocationId: string;
  field: string;
  expected: string;
  actual: string;
}
export interface ChainAllocation {
  balance: string;
  perPaymentLimit: string;
  allowedRecipients: string[];
}
export interface ChainPayment {
  recipient: string;
  amount: string;
  approved: boolean;
  executed: boolean;
}
export interface ChainReader {
  latestLedger(): Promise<number>;
  allocation(id: string): Promise<ChainAllocation>;
  payment(id: string): Promise<ChainPayment>;
}
export interface LocalAllocation {
  id: string;
  chainId: string;
  expectedBalance: string | null;
  limit: string | null;
  recipients: string[];
  payments: Array<{
    chainId: string;
    recipient: string;
    amount: string;
    status: string;
  }>;
}
export interface ReconciliationSnapshot {
  organizationId: string;
  contractId: string;
  indexedLedger: number | null;
  allocations: LocalAllocation[];
  orphanChainIds?: string[];
  hasUnlinkedSettledPayments?: boolean;
}
export interface ReconciliationResult {
  id: string;
  organizationId: string;
  contractId: string;
  status: "matched" | "mismatch" | "inconclusive";
  checkedAt: string;
  latestLedger: number;
  indexedLedger: number | null;
  findings: ReconciliationFinding[];
  reason?: string;
}
export interface SnapshotStore {
  read(
    organizationId: string,
    contractId: string,
  ): Promise<ReconciliationSnapshot>;
  save(value: ReconciliationResult): Promise<void>;
}
function integer(value: string) {
  if (!/^(0|[1-9][0-9]*)$/.test(value))
    throw new Error("Invalid unsigned integer");
  return BigInt(value).toString();
}
export class VaultReconciler {
  constructor(
    private readonly store: SnapshotStore,
    private readonly chain: ChainReader,
  ) {}
  async run(
    organizationId: string,
    contractId: string,
  ): Promise<ReconciliationResult> {
    const snapshot = await this.store.read(organizationId, contractId);
    if (
      snapshot.organizationId !== organizationId ||
      snapshot.contractId !== contractId
    )
      throw new Error("Tenant mismatch in reconciliation snapshot");
    let latestLedger: number;
    try {
      latestLedger = await this.chain.latestLedger();
      if (!Number.isSafeInteger(latestLedger) || latestLedger < 1)
        throw new Error("Invalid latest ledger");
    } catch {
      const inconclusive: ReconciliationResult = {
        id: randomUUID(),
        organizationId,
        contractId,
        latestLedger: 0,
        indexedLedger: snapshot.indexedLedger,
        status: "inconclusive",
        findings: [],
        checkedAt: new Date().toISOString(),
        reason: "Could not verify authoritative Stellar ledger or network",
      };
      await this.store.save(inconclusive);
      return inconclusive;
    }
    const findings: ReconciliationFinding[] = [];
    let reason: string | undefined;
    const compare = (
      id: string,
      field: string,
      expected: string,
      actual: string,
    ) => {
      if (expected !== actual)
        findings.push({ allocationId: id, field, expected, actual });
    };
    // A stale cursor can produce false balances, so never declare a clean match.
    if (
      snapshot.indexedLedger === null ||
      snapshot.indexedLedger < latestLedger - 2
    )
      reason = "Indexer watermark missing or behind current ledger";
    if (!reason) {
      for (const chainId of snapshot.orphanChainIds ?? [])
        findings.push({
          allocationId: chainId,
          field: "allocationMissingFromDatabase",
          expected: "indexed-onchain-allocation",
          actual: "not-in-database",
        });
      if (snapshot.hasUnlinkedSettledPayments)
        reason =
          "Approved or executed payment is missing an on-chain payment ID";
    }
    if (!reason)
      for (const item of snapshot.allocations) {
        try {
          const actual = await this.chain.allocation(item.chainId);
          if (item.expectedBalance === null || item.limit === null) {
            reason =
              "Missing indexed allocation history or unique limit evidence";
            continue;
          }
          compare(
            item.id,
            "balance",
            integer(item.expectedBalance),
            integer(actual.balance),
          );
          compare(
            item.id,
            "perPaymentLimit",
            integer(item.limit),
            integer(actual.perPaymentLimit),
          );
          compare(
            item.id,
            "allowedRecipients",
            [...new Set(item.recipients)].sort().join(","),
            [...new Set(actual.allowedRecipients)].sort().join(","),
          );
          for (const payment of item.payments) {
            const chain = await this.chain.payment(payment.chainId);
            compare(
              item.id,
              "payment:" + payment.chainId + ":recipient",
              payment.recipient,
              chain.recipient,
            );
            compare(
              item.id,
              "payment:" + payment.chainId + ":amount",
              integer(payment.amount),
              integer(chain.amount),
            );
            if (payment.status === "approved" || payment.status === "executed")
              compare(
                item.id,
                "payment:" + payment.chainId + ":approved",
                "true",
                String(chain.approved),
              );
            if (payment.status === "executed")
              compare(
                item.id,
                "payment:" + payment.chainId + ":executed",
                "true",
                String(chain.executed),
              );
          }
        } catch {
          // Never log raw RPC errors or report an inaccessible ledger as a correct state.
          reason =
            "Contract state unavailable; inspect RPC connectivity and identifiers";
        }
      }
    const output: ReconciliationResult = {
      id: randomUUID(),
      organizationId,
      contractId,
      latestLedger,
      indexedLedger: snapshot.indexedLedger,
      checkedAt: new Date().toISOString(),
      status: reason
        ? "inconclusive"
        : findings.length
          ? "mismatch"
          : "matched",
      findings,
      ...(reason ? { reason } : {}),
    };
    await this.store.save(output);
    return output;
  }
}

type AllocationRow = { id: string; chain_id: string };
type RuleRow = {
  allocation_id: string;
  recipient_address: string;
  maximum_amount: string;
};
type PaymentRow = {
  allocation_id: string;
  chain_payment_id: string | null;
  recipient_address: string;
  amount: string;
  status: string;
};
type EventRow = {
  allocation_id: string | null;
  payment_id: string | null;
  event_type: string;
  payload: unknown;
};
function eventAmount(payload: unknown): bigint | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return null;
  const value = (payload as Record<string, unknown>).amount;
  if (typeof value !== "string" && typeof value !== "number") return null;
  try {
    const n = BigInt(value);
    return n >= 0n ? n : null;
  } catch {
    return null;
  }
}
export class PostgresSnapshotStore implements SnapshotStore {
  constructor(private readonly pool: Pool) {}
  async read(
    organizationId: string,
    contractId: string,
  ): Promise<ReconciliationSnapshot> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const ownership = await client.query(
        "SELECT 1 FROM organization_vaults WHERE organization_id=$1 AND vault_contract_id=$2",
        [organizationId, contractId],
      );
      if (!ownership.rowCount)
        throw new Error("Organization is not assigned to vault");
      const alloc = await client.query<AllocationRow>(
        "SELECT id::text, chain_allocation_id::text AS chain_id FROM allocations WHERE organization_id=$1 AND vault_contract_id=$2",
        [organizationId, contractId],
      );
      const rules = await client.query<RuleRow>(
        `SELECT allocation_id::text, recipient_address, maximum_amount::text FROM allocation_rules
         WHERE organization_id=$1 AND allocation_id IN (SELECT id FROM allocations WHERE organization_id=$1 AND vault_contract_id=$2)`,
        [organizationId, contractId],
      );
      const payments = await client.query<PaymentRow>(
        `SELECT allocation_id::text,chain_payment_id::text,recipient_address,amount::text,status FROM payments
         WHERE organization_id=$1 AND allocation_id IN (SELECT id FROM allocations WHERE organization_id=$1 AND vault_contract_id=$2)`,
        [organizationId, contractId],
      );
      const events = await client.query<EventRow>(
        "SELECT allocation_id::text,payment_id::text,event_type,payload FROM vault_audit_events WHERE vault_contract_id=$1 ORDER BY ledger_sequence,event_id",
        [contractId],
      );
      const cursor = await client.query<{ last_indexed_ledger: string | null }>(
        "SELECT last_scanned_ledger::text AS last_indexed_ledger FROM vault_event_cursors WHERE vault_contract_id=$1",
        [contractId],
      );
      const allocationIds = new Map(alloc.rows.map((a) => [a.chain_id, a.id]));
      const paymentAllocations = new Map(
        payments.rows
          .filter((p) => p.chain_payment_id !== null)
          .map((p) => [p.chain_payment_id!, p.allocation_id]),
      );
      const amounts = new Map<string, bigint>();
      const created = new Set<string>();
      const unknown = new Set<string>();
      for (const event of events.rows) {
        const id = event.allocation_id
          ? allocationIds.get(event.allocation_id)
          : event.payment_id
            ? paymentAllocations.get(event.payment_id)
            : undefined;
        if (!id) continue;
        if (event.event_type === "AllocationCreated") created.add(id);
        const factor =
          event.event_type === "FundsDeposited"
            ? 1n
            : ["PaymentExecuted", "FundsReclaimed"].includes(event.event_type)
              ? -1n
              : 0n;
        if (!factor) continue;
        const value = eventAmount(event.payload);
        if (value === null) unknown.add(id);
        else amounts.set(id, (amounts.get(id) ?? 0n) + factor * value);
      }
      const output: ReconciliationSnapshot = {
        organizationId,
        contractId,
        indexedLedger:
          cursor.rows[0]?.last_indexed_ledger == null
            ? null
            : Number(cursor.rows[0].last_indexed_ledger),
        orphanChainIds: [
          ...new Set(
            events.rows
              .filter(
                (event) =>
                  event.event_type === "AllocationCreated" &&
                  event.allocation_id !== null &&
                  !allocationIds.has(event.allocation_id),
              )
              .map((event) => event.allocation_id!),
          ),
        ],
        hasUnlinkedSettledPayments: payments.rows.some(
          (item) =>
            ["approved", "executed"].includes(item.status) &&
            item.chain_payment_id === null,
        ),
        allocations: alloc.rows.map((item) => {
          const matchedRules = rules.rows.filter(
            (rule) => rule.allocation_id === item.id,
          );
          const limits = [
            ...new Set(matchedRules.map((rule) => rule.maximum_amount)),
          ];
          const sum = amounts.get(item.id) ?? 0n;
          return {
            id: item.id,
            chainId: item.chain_id,
            expectedBalance:
              created.has(item.id) && !unknown.has(item.id) && sum >= 0n
                ? String(sum)
                : null,
            limit: limits.length === 1 ? limits[0]! : null,
            recipients: matchedRules.map((rule) => rule.recipient_address),
            payments: payments.rows
              .filter(
                (p) =>
                  p.allocation_id === item.id && p.chain_payment_id !== null,
              )
              .map((p) => ({
                chainId: p.chain_payment_id!,
                recipient: p.recipient_address,
                amount: p.amount,
                status: p.status,
              })),
          };
        }),
      };
      await client.query("COMMIT");
      return output;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  async save(r: ReconciliationResult): Promise<void> {
    await this.pool.query(
      `INSERT INTO vault_reconciliation_runs(id,organization_id,vault_contract_id,status,latest_ledger,
         indexed_ledger,findings,reason,checked_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)`,
      [
        r.id,
        r.organizationId,
        r.contractId,
        r.status,
        r.latestLedger,
        r.indexedLedger,
        JSON.stringify(r.findings),
        r.reason ?? null,
        r.checkedAt,
      ],
    );
  }
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Malformed Soroban response");
  return value as Record<string, unknown>;
}
export class StellarSnapshotReader implements ChainReader {
  private readonly client: rpc.Server;
  private readonly contract: Contract;
  constructor(
    private readonly config: {
      STELLAR_RPC_URL: string;
      STELLAR_NETWORK_PASSPHRASE: string;
      STELLOC_VAULT_CONTRACT_ID: string;
    },
    private readonly publicAccount: string,
  ) {
    this.client = new rpc.Server(config.STELLAR_RPC_URL);
    this.contract = new Contract(config.STELLOC_VAULT_CONTRACT_ID);
  }
  async latestLedger(): Promise<number> {
    if (
      (await this.client.getNetwork()).passphrase !==
      this.config.STELLAR_NETWORK_PASSPHRASE
    )
      throw new Error("Reconciliation RPC network mismatch");
    return (await this.client.getLatestLedger()).sequence;
  }
  private async read(
    method: string,
    id: string,
  ): Promise<Record<string, unknown>> {
    integer(id);
    const source = await this.client.getAccount(this.publicAccount);
    const tx = new TransactionBuilder(source, {
      fee: BASE_FEE,
      networkPassphrase: this.config.STELLAR_NETWORK_PASSPHRASE,
    })
      .addOperation(
        this.contract.call(method, nativeToScVal(BigInt(id), { type: "u64" })),
      )
      .setTimeout(60)
      .build();
    const result = await this.client.simulateTransaction(tx);
    if (!("result" in result) || !result.result)
      throw new Error("Soroban simulation did not return a contract value");
    return object(scValToNative(result.result.retval));
  }
  async allocation(id: string): Promise<ChainAllocation> {
    const data = await this.read("get_allocation", id);
    if (!Array.isArray(data.allowed_recipients))
      throw new Error("Invalid chain recipients");
    return {
      balance: String(data.balance),
      perPaymentLimit: String(data.per_payment_limit),
      allowedRecipients: data.allowed_recipients.map(String),
    };
  }
  async payment(id: string): Promise<ChainPayment> {
    const data = await this.read("get_payment", id);
    return {
      recipient: String(data.recipient),
      amount: String(data.amount),
      approved: data.approved === true,
      executed: data.executed === true,
    };
  }
}
