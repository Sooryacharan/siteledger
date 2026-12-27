import type { MembershipRole } from "@prisma/client";

import { builtVersusApproved } from "@/lib/area/variance";
import { formatInrFromPaise } from "@/lib/money/display";
import { expectedMaterialQty, isExcessConsumption } from "@/lib/money/formulas";
import { customerDuesPaise } from "@/lib/money/schedule";

import { withTenant } from "./db";
import { AccessError } from "./errors";
import type { TenantContext } from "./tenant";

const READ = new Set<MembershipRole>(["OWNER", "FINANCE", "AUDITOR"]);

function assertRead(role: MembershipRole): void {
  if (!READ.has(role)) throw new AccessError("the dashboard is for the owner, finance, and the auditor", "FORBIDDEN");
}

function rupees(paise: bigint): string {
  return formatInrFromPaise(paise);
}

export async function ownerDashboard(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const banks = await tx.bankAccount.findMany({ where: { deletedAt: null } });
    const lines = await tx.journalLine.findMany({
      where: { entry: { status: { in: ["POSTED", "REVERSED"] }, deletedAt: null } },
      select: { glAccountId: true, debitPaise: true, creditPaise: true },
    });
    const balance = new Map<string, bigint>();
    for (const line of lines) {
      balance.set(line.glAccountId, (balance.get(line.glAccountId) ?? 0n) + line.debitPaise - line.creditPaise);
    }
    let cash = 0n;
    for (const bank of banks) cash += balance.get(bank.glAccountId) ?? 0n;

    const bookings = await tx.booking.findMany({
      where: { deletedAt: null, status: { notIn: ["CANCELLED", "TRANSFERRED"] } },
      include: {
        demandNotes: { where: { deletedAt: null, status: { not: "CANCELLED" } } },
        receipts: { where: { deletedAt: null, status: "POSTED" } },
        unit: true,
        customers: { where: { isPrimary: true }, include: { party: true } },
      },
    });
    let receivables = 0n;
    for (const booking of bookings) {
      const demands = booking.demandNotes.reduce((sum, note) => sum + note.totalPaise, 0n);
      const cashIn = booking.receipts.reduce((sum, receipt) => sum + receipt.amountPaise, 0n);
      const tds = booking.receipts.reduce((sum, receipt) => sum + receipt.buyerTdsPaise, 0n);
      const due = customerDuesPaise({ demandsPaise: demands, receiptCashPaise: cashIn, buyerTdsPaise: tds });
      if (due > 0n) receivables += due;
    }

    const vendorBills = await tx.vendorInvoice.findMany({
      where: { deletedAt: null, status: { in: ["APPROVED", "PART_PAID"] } },
    });
    const raBills = await tx.raBill.findMany({
      where: { deletedAt: null, status: { in: ["APPROVED", "PART_PAID"] } },
    });
    const retention = await tx.retentionEntry.findMany({ where: { action: "HOLD" } });
    const released = await tx.retentionEntry.findMany({ where: { action: "RELEASE" } });
    const payables =
      vendorBills.reduce((sum, row) => sum + row.netPayablePaise, 0n) +
      raBills.reduce((sum, row) => sum + row.netPayablePaise, 0n) +
      retention.reduce((sum, row) => sum + row.amountPaise, 0n) -
      released.reduce((sum, row) => sum + row.amountPaise, 0n);

    const margins = await tx.$queryRaw<Array<{ project_name: string; commercial_margin_paise: unknown; project_id: string }>>`
      SELECT project_id, project_name, commercial_margin_paise
      FROM project_commercial_margin
    `;
    const sold = bookings.length;
    const soldValue = bookings.reduce((sum, booking) => sum + booking.baseValuePaise, 0n);

    return {
      cash: rupees(cash),
      receivables: rupees(receivables),
      payables: rupees(payables < 0n ? 0n : payables),
      sold,
      soldValue: rupees(soldValue),
      margins: margins.map((row) => ({
        id: row.project_id,
        name: row.project_name,
        margin: rupees(BigInt(String(row.commercial_margin_paise ?? 0))),
      })),
      next:
        receivables > 0n
          ? "Collect what buyers still owe."
          : payables > 0n
            ? "Pay the bills that are on the books."
            : "Nothing is waiting. Check the exceptions.",
    };
  });
}

export async function exceptionCentre(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const items: Array<{ title: string; detail: string }> = [];
    const unmatched = await tx.vendorInvoice.findMany({
      where: { deletedAt: null, expectsGoods: true, match: null },
      include: { vendor: true },
    });
    for (const invoice of unmatched) {
      items.push({ title: "Bill not matched", detail: `${invoice.invoiceNumber} from ${invoice.vendor.displayName} has no match to the order and the goods.` });
    }
    const payments = await tx.payment.findMany({
      where: { deletedAt: null, status: "PAID" },
      include: { allocations: true },
    });
    for (const payment of payments) {
      if (payment.allocations.length === 0) {
        items.push({ title: "Payment without a bill", detail: `${rupees(payment.amountPaise)} was paid with no bill linked.` });
      }
      if (payment.amountPaise >= 10_000_000n && payment.amountPaise % 10_000_000n === 0n) {
        items.push({ title: "Round-figure payment", detail: `${rupees(payment.amountPaise)} is an exact lakh.` });
      }
      const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "Asia/Kolkata" }).format(payment.paymentDate);
      if (weekday === "Sat" || weekday === "Sun") {
        items.push({ title: "Weekend payment", detail: `${rupees(payment.amountPaise)} is dated on a weekend.` });
      }
    }
    const units = await tx.unit.findMany({
      where: { deletedAt: null },
      include: { project: true },
    });
    for (const unit of units) {
      const approved = unit.project.costAreaBasis === "CARPET"
        ? unit.carpetApprovedSqft
        : unit.project.costAreaBasis === "BUILT_UP"
          ? unit.builtUpApprovedSqft
          : unit.superBuiltUpApprovedSqft;
      const built = unit.project.costAreaBasis === "CARPET"
        ? unit.carpetBuiltSqft
        : unit.project.costAreaBasis === "BUILT_UP"
          ? unit.builtUpBuiltSqft
          : unit.superBuiltUpBuiltSqft;
      const variance = builtVersusApproved({
        approvedSqft: approved.toString(),
        builtSqft: built.toString(),
        alertPercent: unit.project.areaVarianceAlertPercent.toString(),
      });
      if (variance.exceeds) {
        items.push({ title: "Area mismatch", detail: `Flat ${unit.flatNumber} is built beyond the approved area.` });
      }
    }
    const stores = await tx.store.findMany({ where: { deletedAt: null }, include: { project: true } });
    for (const store of stores) {
      const areaRows = await tx.$queryRaw<Array<{ cost_area_sqft: unknown }>>`
        SELECT cost_area_sqft FROM project_area WHERE project_id = ${store.projectId}::uuid
      `;
      const area = String(areaRows[0]?.cost_area_sqft ?? "0");
      const boq = await tx.boqItem.findMany({ where: { projectId: store.projectId, deletedAt: null } });
      for (const item of boq) {
        if (!item.materialId || !item.normQtyPerSqft) continue;
        const lines = await tx.materialIssueLine.findMany({
          where: { materialId: item.materialId, issue: { projectId: store.projectId, deletedAt: null } },
        });
        const actual = lines.reduce((sum, line) => sum + Number(line.quantity) + Number(line.wastageQuantity), 0);
        const expected = expectedMaterialQty({
          areaSqft: area,
          normQtyPerSqft: item.normQtyPerSqft.toString(),
          wastageAllowancePercent: item.wastageAllowancePercent.toString(),
        });
        if (isExcessConsumption(actual.toFixed(4), expected)) {
          items.push({ title: "Material mismatch", detail: `${item.description} on ${store.project.name} is above the BOQ allowance.` });
        }
      }
    }
    return items;
  });
}

export async function moneyTrail(ctx: TenantContext, partyId?: string) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const parties = await tx.party.findMany({
      where: { deletedAt: null, OR: [{ isVendor: true }, { isPartner: true }, { isContractor: true }, { isCustomer: true }] },
      orderBy: { displayName: "asc" },
      select: { id: true, displayName: true },
    });
    const units = await tx.unit.findMany({
      where: { deletedAt: null },
      orderBy: { flatNumber: "asc" },
      select: { id: true, flatNumber: true },
    });
    const rows = await tx.$queryRaw<Array<{ entry_date: Date; entry_number: string; narration: string; debit_paise: bigint; credit_paise: bigint; gl_name: string }>>`
      SELECT entry_date, entry_number, narration, debit_paise, credit_paise, gl_name
      FROM money_trail
      ORDER BY entry_date, entry_number
    `;
    const party = partyId ? parties.find((item) => item.id === partyId) : null;
    const payments = partyId
      ? await tx.payment.findMany({ where: { partyId, deletedAt: null }, orderBy: { paymentDate: "asc" } })
      : [];
    const contributions = partyId
      ? await tx.capitalContribution.findMany({ where: { partnerPartyId: partyId }, orderBy: { contributedOn: "asc" } })
      : [];
    return {
      parties,
      units,
      partyName: party?.displayName ?? null,
      lines: rows.map((row) => ({
        date: row.entry_date.toISOString().slice(0, 10),
        number: row.entry_number,
        narration: row.narration,
        account: row.gl_name,
        debit: rupees(BigInt(row.debit_paise)),
        credit: rupees(BigInt(row.credit_paise)),
      })),
      partyLines: [
        ...payments.map((payment) => `${payment.paymentDate.toISOString().slice(0, 10)} · paid ${rupees(payment.amountPaise)} · ${payment.status.toLowerCase()}`),
        ...contributions.map((row) => `${row.contributedOn.toISOString().slice(0, 10)} · money in ${rupees(row.amountPaise)}`),
      ],
    };
  });
}

export async function dashboardCsv(ctx: TenantContext): Promise<string> {
  const dash = await ownerDashboard(ctx);
  const exceptions = await exceptionCentre(ctx);
  const lines = [
    "Item,Amount",
    `Cash,${dash.cash}`,
    `Receivables,${dash.receivables}`,
    `Payables,${dash.payables}`,
    `Flats booked,${dash.sold}`,
    `Agreement value,${dash.soldValue}`,
    ...dash.margins.map((row) => `Margin ${row.name},${row.margin}`),
    ...exceptions.map((row) => `Exception,${row.title}: ${row.detail}`),
  ];
  return lines.join("\n");
}
