import { randomUUID } from "node:crypto";

import type { RecordRef, StockMovement } from "@prisma/client";
import Decimal from "decimal.js";

import { stockEntryHash } from "@/lib/integrity/hash";

import type { AppTx } from "./db";
import { AccessError } from "./errors";
import type { TenantContext } from "./tenant";

type LockRow = { last_hash: string; last_sequence: number };

export async function stockPosition(
  tx: AppTx,
  storeId: string,
  materialId: string,
): Promise<{ quantity: string; averageRateRupees: string }> {
  const rows = await tx.stockLedgerEntry.findMany({
    where: { storeId, materialId },
    orderBy: { sequence: "asc" },
  });
  let quantity = new Decimal(0);
  let average = "0";
  for (const row of rows) {
    quantity = quantity.plus(row.quantity.toString());
    if (row.averageRateRupees) average = row.averageRateRupees.toString();
  }
  return { quantity: quantity.toFixed(4), averageRateRupees: new Decimal(average).toFixed(6) };
}

/** Append one hashed stock row. Quantity is signed: in positive, out negative. */
export async function appendStock(
  tx: AppTx,
  ctx: TenantContext,
  input: {
    projectId: string;
    storeId: string;
    materialId: string;
    movement: StockMovement;
    quantity: string;
    rateRupees: string;
    valuePaise: bigint;
    averageRateRupees: string;
    occurredOn: Date;
    sourceType: RecordRef;
    sourceId: string;
  },
): Promise<void> {
  const locked = await tx.$queryRaw<LockRow[]>`
    SELECT last_hash, last_sequence
    FROM app.lock_chain_head(${ctx.organizationId}::uuid, ${"STOCK"})
  `;
  const head = locked[0];
  if (!head) throw new AccessError("this firm has no stock chain head", "CHAIN");
  const sequence = Number(head.last_sequence) + 1;
  const entryId = randomUUID();
  const quantity = new Decimal(input.quantity).toFixed(4);
  const { hash } = stockEntryHash({
    prevHash: head.last_hash,
    organizationId: ctx.organizationId,
    entryId,
    storeId: input.storeId,
    materialId: input.materialId,
    movement: input.movement,
    quantity,
    valuePaise: input.valuePaise,
    occurredOn: input.occurredOn.toISOString().slice(0, 10),
    sourceType: input.sourceType,
    sourceId: input.sourceId,
  });
  await tx.stockLedgerEntry.create({
    data: {
      id: entryId,
      organizationId: ctx.organizationId,
      projectId: input.projectId,
      storeId: input.storeId,
      materialId: input.materialId,
      movement: input.movement,
      quantity,
      rateRupees: input.rateRupees,
      valuePaise: input.valuePaise,
      averageRateRupees: input.averageRateRupees,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      occurredOn: input.occurredOn,
      sequence,
      prevHash: head.last_hash,
      entryHash: hash,
      createdById: ctx.userId,
    },
  });
  await tx.$executeRaw`
    SELECT app.advance_chain_head(
      ${ctx.organizationId}::uuid,
      ${"STOCK"},
      ${hash},
      ${sequence}::integer
    )
  `;
}
