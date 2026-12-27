import type { MembershipRole } from "@prisma/client";
import Decimal from "decimal.js";

import { formatInrFromPaise } from "@/lib/money/display";
import { expectedMaterialQty, isExcessConsumption, issueValuePaise } from "@/lib/money/formulas";
import { parseQuantity } from "@/lib/money/procurement";

import { withTenant } from "./db";
import { AccessError } from "./errors";
import { appendStock, stockPosition } from "./stock";
import type { TenantContext } from "./tenant";

const READ = new Set<MembershipRole>(["OWNER", "FINANCE", "PROJECT_MANAGER", "SITE_ENGINEER", "AUDITOR"]);
const WRITE = new Set<MembershipRole>(["OWNER", "PROJECT_MANAGER", "SITE_ENGINEER"]);

function assertRead(role: MembershipRole): void {
  if (!READ.has(role)) throw new AccessError("materials are for the site and the office", "FORBIDDEN");
}

function assertWrite(role: MembershipRole): void {
  if (!WRITE.has(role)) throw new AccessError("only the site team can issue material", "FORBIDDEN");
}

function day(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AccessError("use a date as year-month-day", "FORBIDDEN");
  return new Date(`${value}T00:00:00.000Z`);
}

export async function materialsDesk(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const stores = await tx.store.findMany({ where: { deletedAt: null }, include: { project: true } });
    const materials = await tx.material.findMany({ where: { deletedAt: null }, orderBy: { name: "asc" } });
    const stock = [];
    for (const store of stores) {
      for (const material of materials) {
        const position = await stockPosition(tx, store.id, material.id);
        if (new Decimal(position.quantity).eq(0)) continue;
        stock.push({
          storeId: store.id,
          store: store.name,
          project: store.project.name,
          projectId: store.projectId,
          materialId: material.id,
          material: material.name,
          uom: material.uom,
          quantity: position.quantity,
          average: position.averageRateRupees,
        });
      }
    }
    const issues = await tx.materialIssue.findMany({
      where: { deletedAt: null },
      orderBy: { issuedOn: "desc" },
      include: { project: true, lines: { include: { material: true } } },
    });
    const flags = [];
    for (const store of stores) {
      const areaRows = await tx.$queryRaw<Array<{ cost_area_sqft: unknown }>>`
        SELECT cost_area_sqft FROM project_area WHERE project_id = ${store.projectId}::uuid
      `;
      const area = new Decimal(String(areaRows[0]?.cost_area_sqft ?? 0)).toFixed(3);
      const boq = await tx.boqItem.findMany({
        where: { projectId: store.projectId, deletedAt: null, materialId: { not: null } },
      });
      for (const item of boq) {
        if (!item.materialId || !item.normQtyPerSqft) continue;
        const lines = await tx.materialIssueLine.findMany({
          where: { materialId: item.materialId, issue: { projectId: store.projectId, deletedAt: null } },
        });
        const actual = lines.reduce(
          (sum, line) => sum.plus(line.quantity.toString()).plus(line.wastageQuantity.toString()),
          new Decimal(0),
        );
        const expected = expectedMaterialQty({
          areaSqft: area,
          normQtyPerSqft: item.normQtyPerSqft.toString(),
          wastageAllowancePercent: item.wastageAllowancePercent.toString(),
        });
        flags.push({
          project: store.project.name,
          material: item.description,
          actual: actual.toFixed(4),
          expected,
          excess: isExcessConsumption(actual.toFixed(4), expected),
          area,
        });
      }
    }
    return {
      stock,
      stores: stores.map((store) => ({ id: store.id, name: `${store.project.name} · ${store.name}`, projectId: store.projectId })),
      materials: materials.map((material) => ({ id: material.id, name: material.name, uom: material.uom })),
      issues: issues.map((issue) => ({
        id: issue.id,
        date: issue.issuedOn.toISOString().slice(0, 10),
        project: issue.project.name,
        line: issue.lines[0]
          ? `${issue.lines[0].quantity.toString()} ${issue.lines[0].material.uom} ${issue.lines[0].material.name}, wastage ${issue.lines[0].wastageQuantity.toString()}`
          : "",
      })),
      flags,
    };
  });
}

export async function issueMaterial(
  ctx: TenantContext,
  input: {
    storeId: string;
    materialId: string;
    quantity: string;
    wastageQuantity: string;
    wastageReason: string;
    issuedOn: string;
  },
) {
  assertWrite(ctx.role);
  const quantity = parseQuantity(input.quantity);
  const wastage = input.wastageQuantity.trim() === "" || input.wastageQuantity.trim() === "0" ? "0.0000" : parseQuantity(input.wastageQuantity);
  if (wastage !== "0.0000" && input.wastageReason.trim().length < 4) {
    throw new AccessError("write why material was wasted", "FORBIDDEN");
  }
  const total = new Decimal(quantity).plus(wastage).toFixed(4);
  return withTenant(ctx, async (tx) => {
    const store = await tx.store.findFirst({ where: { id: input.storeId, deletedAt: null } });
    const material = await tx.material.findFirst({ where: { id: input.materialId, deletedAt: null } });
    if (!store || !material) throw new AccessError("that store or material is not in this firm", "TENANT");
    const position = await stockPosition(tx, store.id, material.id);
    if (new Decimal(position.quantity).lt(total)) {
      throw new AccessError("there is not enough stock to issue that quantity", "FORBIDDEN");
    }
    const value = issueValuePaise(total, position.averageRateRupees);
    const boq = await tx.boqItem.findFirst({
      where: { projectId: store.projectId, materialId: material.id, deletedAt: null },
    });
    const issue = await tx.materialIssue.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: store.projectId,
        storeId: store.id,
        issuedById: ctx.userId,
        issuedOn: day(input.issuedOn),
      },
    });
    await tx.materialIssueLine.create({
      data: {
        organizationId: ctx.organizationId,
        issueId: issue.id,
        materialId: material.id,
        boqItemId: boq?.id,
        quantity,
        wastageQuantity: wastage,
        wastageReason: wastage === "0.0000" ? null : input.wastageReason.trim(),
      },
    });
    const left = new Decimal(position.quantity).minus(total);
    await appendStock(tx, ctx, {
      projectId: store.projectId,
      storeId: store.id,
      materialId: material.id,
      movement: "ISSUE",
      quantity: new Decimal(total).negated().toFixed(4),
      rateRupees: position.averageRateRupees,
      valuePaise: value,
      averageRateRupees: left.eq(0) ? "0" : position.averageRateRupees,
      occurredOn: day(input.issuedOn),
      sourceType: "MATERIAL_ISSUE",
      sourceId: issue.id,
    });
    return { issue, valueLabel: formatInrFromPaise(value) };
  });
}

export function canIssueMaterial(role: MembershipRole): boolean {
  return WRITE.has(role);
}
