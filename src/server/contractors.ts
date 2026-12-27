import type { AttendanceStatus, MembershipRole } from "@prisma/client";
import Decimal from "decimal.js";

import { sha256Hex } from "@/lib/integrity/hash";
import { formatInrFromPaise, rupeesToPaise } from "@/lib/money/display";
import { attendanceWagePaise, tdsPaise } from "@/lib/money/formulas";
import { raBillMath } from "@/lib/money/contractors";
import { lineAmountPaise, parseQuantity, parseRateRupees } from "@/lib/money/procurement";

import { decideApproval, submitApproval } from "./approval";
import { withTenant, type AppTx } from "./db";
import { AccessError } from "./errors";
import { postJournal } from "./journal";
import type { TenantContext } from "./tenant";

const READ = new Set<MembershipRole>(["OWNER", "FINANCE", "PROJECT_MANAGER", "SITE_ENGINEER", "AUDITOR"]);
const SITE = new Set<MembershipRole>(["OWNER", "PROJECT_MANAGER", "SITE_ENGINEER"]);
const OFFICE = new Set<MembershipRole>(["OWNER", "PROJECT_MANAGER", "FINANCE"]);
const PAY = new Set<MembershipRole>(["OWNER", "FINANCE"]);

function assertRead(role: MembershipRole): void {
  if (!READ.has(role)) throw new AccessError("contractors are for the site and the office", "FORBIDDEN");
}
function assertSite(role: MembershipRole): void {
  if (!SITE.has(role)) throw new AccessError("only the site team can measure work or mark attendance", "FORBIDDEN");
}
function assertOffice(role: MembershipRole): void {
  if (!OFFICE.has(role)) throw new AccessError("only the office can raise a work order or a bill", "FORBIDDEN");
}
function assertPay(role: MembershipRole): void {
  if (!PAY.has(role)) throw new AccessError("only finance can pay a contractor", "FORBIDDEN");
}
function day(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AccessError("use a date as year-month-day", "FORBIDDEN");
  return new Date(`${value}T00:00:00.000Z`);
}

async function accountId(tx: AppTx, code: string): Promise<string> {
  const row = await tx.glAccount.findFirst({ where: { code, deletedAt: null } });
  if (!row) throw new AccessError(`the books need account ${code}`, "FORBIDDEN");
  return row.id;
}

async function openPeriod(tx: AppTx, on: Date) {
  const period = await tx.accountingPeriod.findFirst({
    where: { status: { in: ["OPEN", "SOFT_CLOSED"] }, startsOn: { lte: on }, endsOn: { gte: on } },
  });
  if (!period) throw new AccessError("that date is not in an open month", "PERIOD");
  return period;
}

export async function contractorsDesk(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const contractors = await tx.party.findMany({
      where: { isContractor: true, deletedAt: null },
      include: { contractorProfile: true },
      orderBy: { displayName: "asc" },
    });
    const orders = await tx.workOrder.findMany({
      where: { deletedAt: null },
      include: { contractor: true, project: true, lines: true, advances: { include: { recoveries: true } } },
      orderBy: { woNumber: "asc" },
    });
    const bills = await tx.raBill.findMany({
      where: { deletedAt: null },
      include: { workOrder: true },
      orderBy: { billNumber: "asc" },
    });
    const attendance = await tx.labourAttendance.findMany({
      where: { deletedAt: null },
      include: { worker: true },
      orderBy: { workDate: "desc" },
      take: 20,
    });
    const workers = await tx.worker.findMany({ where: { deletedAt: null }, orderBy: { name: "asc" } });
    const projects = await tx.project.findMany({ where: { deletedAt: null }, select: { id: true, name: true } });
    return {
      contractors: contractors.map((row) => ({
        id: row.id,
        name: row.displayName,
        retention: row.contractorProfile?.defaultRetentionPercent.toString() ?? "5",
      })),
      orders: orders.map((order) => ({
        id: order.id,
        number: order.woNumber,
        title: order.title,
        contractor: order.contractor.displayName,
        project: order.project.name,
        line: order.lines[0] ? `${order.lines[0].quantity.toString()} ${order.lines[0].uom} at ₹${order.lines[0].rateRupees.toString()}` : "",
        advanceOpen: formatInrFromPaise(
          order.advances.reduce((sum, advance) => {
            const recovered = advance.recoveries.reduce((inner, row) => inner + row.amountPaise, 0n);
            return sum + advance.amountPaise - recovered;
          }, 0n),
        ),
      })),
      bills: bills.map((bill) => ({
        id: bill.id,
        number: bill.billNumber,
        order: bill.workOrder.woNumber,
        status: bill.status,
        net: formatInrFromPaise(bill.netPayablePaise),
        retention: formatInrFromPaise(bill.retentionPaise),
        recovery: formatInrFromPaise(bill.advanceRecoveryPaise),
      })),
      workers: workers.map((worker) => ({ id: worker.id, name: worker.name, wage: worker.dailyWagePaise ? formatInrFromPaise(worker.dailyWagePaise) : "" })),
      attendance: attendance.map((row) => ({
        id: row.id,
        date: row.workDate.toISOString().slice(0, 10),
        worker: row.worker.name,
        status: row.status,
        wage: formatInrFromPaise(row.wagePaise),
      })),
      projects,
    };
  });
}

export async function addContractor(ctx: TenantContext, name: string, retentionPercent: string) {
  assertOffice(ctx.role);
  const displayName = name.trim();
  if (displayName.length < 2) throw new AccessError("the contractor needs a name", "FORBIDDEN");
  return withTenant(ctx, async (tx) => {
    const party = await tx.party.create({
      data: {
        organizationId: ctx.organizationId,
        kind: "COMPANY",
        legalName: displayName,
        displayName,
        isContractor: true,
        createdById: ctx.userId,
      },
    });
    await tx.contractorProfile.create({
      data: {
        organizationId: ctx.organizationId,
        partyId: party.id,
        defaultRetentionPercent: retentionPercent.trim() || "5",
      },
    });
    return party;
  });
}

export async function createWorkOrder(
  ctx: TenantContext,
  input: { projectId: string; contractorPartyId: string; title: string; quantity: string; rateRupees: string; uom: string },
) {
  assertOffice(ctx.role);
  const quantity = parseQuantity(input.quantity);
  const rate = parseRateRupees(input.rateRupees);
  const amount = lineAmountPaise(quantity, rate);
  return withTenant(ctx, async (tx) => {
    const contractor = await tx.party.findFirst({
      where: { id: input.contractorPartyId, isContractor: true, deletedAt: null },
      include: { contractorProfile: true },
    });
    if (!contractor) throw new AccessError("that contractor is not in this firm", "TENANT");
    const count = await tx.workOrder.count({ where: { organizationId: ctx.organizationId } });
    const order = await tx.workOrder.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: input.projectId,
        contractorPartyId: contractor.id,
        woNumber: `WO-${String(count + 1).padStart(4, "0")}`,
        title: input.title.trim() || "Site work",
        status: "ISSUED",
        retentionPercent: contractor.contractorProfile?.defaultRetentionPercent ?? "5",
        createdById: ctx.userId,
      },
    });
    await tx.workOrderLine.create({
      data: {
        organizationId: ctx.organizationId,
        workOrderId: order.id,
        description: order.title,
        uom: input.uom.trim() || "sqft",
        quantity,
        rateRupees: rate,
        amountPaise: amount,
      },
    });
    return order;
  });
}

export async function recordMeasurement(
  ctx: TenantContext,
  input: { workOrderId: string; quantity: string; measuredOn: string; locationNote: string },
) {
  assertSite(ctx.role);
  const quantity = parseQuantity(input.quantity);
  return withTenant(ctx, async (tx) => {
    const order = await tx.workOrder.findFirst({
      where: { id: input.workOrderId, deletedAt: null },
      include: { lines: true },
    });
    if (!order?.lines[0]) throw new AccessError("that work order is not in this firm", "TENANT");
    return tx.measurementEntry.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: order.projectId,
        workOrderLineId: order.lines[0].id,
        measuredById: ctx.userId,
        status: "DRAFT",
        measuredOn: day(input.measuredOn),
        mbBook: "MB-1",
        mbPage: "1",
        locationNote: input.locationNote.trim() || "Site",
        quantity,
        uom: order.lines[0].uom,
      },
    });
  });
}

export async function checkMeasurement(ctx: TenantContext, measurementId: string) {
  if (ctx.role !== "OWNER" && ctx.role !== "PROJECT_MANAGER") {
    throw new AccessError("only the project manager or the owner can check a measurement", "FORBIDDEN");
  }
  return withTenant(ctx, async (tx) => {
    const row = await tx.measurementEntry.findFirst({ where: { id: measurementId, deletedAt: null } });
    if (!row) throw new AccessError("that measurement is not in this firm", "TENANT");
    if (row.measuredById === ctx.userId && ctx.role !== "OWNER") {
      throw new AccessError("the person who measured cannot also check it", "FORBIDDEN");
    }
    return tx.measurementEntry.update({
      where: { id: row.id },
      data: { status: "CHECKED", checkedById: ctx.userId },
    });
  });
}

export async function createRaBill(ctx: TenantContext, input: { workOrderId: string; periodEnd: string }) {
  assertOffice(ctx.role);
  return withTenant(ctx, async (tx) => {
    const order = await tx.workOrder.findFirst({
      where: { id: input.workOrderId, deletedAt: null },
      include: { lines: true, project: true, advances: { include: { recoveries: true } } },
    });
    if (!order?.lines[0]) throw new AccessError("that work order is not in this firm", "TENANT");
    const measurements = await tx.measurementEntry.findMany({
      where: { workOrderLineId: order.lines[0].id, status: "CHECKED", deletedAt: null },
    });
    if (measurements.length === 0) throw new AccessError("check a measurement before billing it", "FORBIDDEN");
    const quantity = measurements.reduce((sum, row) => sum.plus(row.quantity.toString()), new Decimal(0)).toFixed(4);
    const section = await tx.tdsSection.findUnique({ where: { code: "194C" } });
    if (!section) throw new AccessError("the firm needs TDS section 194C", "FORBIDDEN");
    const gross = lineAmountPaise(quantity, order.lines[0].rateRupees.toString());
    const tds = tdsPaise({
      taxablePaise: gross,
      ratePercent: section.ratePercent.toString(),
      thresholdPaise: section.thresholdPaise,
      ytdTaxableBeforePaise: 0n,
    });
    const openAdvance = order.advances.reduce((sum, advance) => {
      const recovered = advance.recoveries.reduce((inner, row) => inner + row.amountPaise, 0n);
      return sum + advance.amountPaise - recovered;
    }, 0n);
    const math = raBillMath({
      quantity,
      rateRupees: order.lines[0].rateRupees.toString(),
      retentionPercent: order.retentionPercent.toString(),
      supply: "INTRA_STATE",
      tdsPaise: tds,
      advanceOpenPaise: openAdvance,
    });
    const count = await tx.raBill.count({ where: { organizationId: ctx.organizationId } });
    const bill = await tx.raBill.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: order.projectId,
        workOrderId: order.id,
        tdsSectionId: section.id,
        billNumber: `RA-${String(count + 1).padStart(4, "0")}`,
        status: "SUBMITTED",
        periodStart: day(input.periodEnd),
        periodEnd: day(input.periodEnd),
        supplyType: "INTRA_STATE",
        placeOfSupplyStateCode: order.project.stateCode,
        grossPaise: math.grossPaise,
        cgstPaise: math.cgstPaise,
        sgstPaise: math.sgstPaise,
        igstPaise: math.igstPaise,
        retentionPaise: math.retentionPaise,
        advanceRecoveryPaise: math.advanceRecoveryPaise,
        tdsPaise: math.tdsPaise,
        netPayablePaise: math.netPayablePaise,
        createdById: ctx.userId,
      },
    });
    for (const measurement of measurements) {
      await tx.raBillLine.create({
        data: {
          organizationId: ctx.organizationId,
          raBillId: bill.id,
          workOrderLineId: order.lines[0].id,
          measurementEntryId: measurement.id,
          quantity: measurement.quantity,
          rateRupees: order.lines[0].rateRupees,
          amountPaise: lineAmountPaise(measurement.quantity.toString(), order.lines[0].rateRupees.toString()),
        },
      });
      await tx.measurementEntry.update({ where: { id: measurement.id }, data: { status: "BILLED" } });
    }
    if (math.retentionPaise > 0n) {
      await tx.retentionEntry.create({
        data: {
          organizationId: ctx.organizationId,
          projectId: order.projectId,
          contractorPartyId: order.contractorPartyId,
          raBillId: bill.id,
          action: "HOLD",
          amountPaise: math.retentionPaise,
          entryDate: day(input.periodEnd),
          createdById: ctx.userId,
        },
      });
    }
    let left = math.advanceRecoveryPaise;
    for (const advance of order.advances) {
      if (left <= 0n) break;
      const recovered = advance.recoveries.reduce((sum, row) => sum + row.amountPaise, 0n);
      const open = advance.amountPaise - recovered;
      const take = open < left ? open : left;
      if (take <= 0n) continue;
      await tx.advanceRecovery.create({
        data: {
          organizationId: ctx.organizationId,
          projectId: order.projectId,
          advanceId: advance.id,
          raBillId: bill.id,
          recoveredOn: day(input.periodEnd),
          amountPaise: take,
          createdById: ctx.userId,
        },
      });
      left -= take;
    }
    return bill;
  });
}

export async function postRaBill(ctx: TenantContext, billId: string) {
  assertPay(ctx.role);
  const prepared = await withTenant(ctx, async (tx) => {
    const bill = await tx.raBill.findFirst({ where: { id: billId, deletedAt: null } });
    if (!bill) throw new AccessError("that bill is not in this firm", "TENANT");
    if (bill.journalEntryId) throw new AccessError("this bill is already on the books", "FORBIDDEN");
    const period = await openPeriod(tx, bill.periodEnd);
    return {
      bill,
      periodId: period.id,
      costs: await accountId(tx, "5000"),
      gst: await accountId(tx, "1400"),
      retention: await accountId(tx, "2500"),
      advance: await accountId(tx, "1600"),
      tds: await accountId(tx, "2300"),
      payable: await accountId(tx, "2600"),
    };
  });
  const gst = prepared.bill.cgstPaise + prepared.bill.sgstPaise + prepared.bill.igstPaise;
  const lines = [
    { glAccountId: prepared.costs, debitPaise: prepared.bill.grossPaise, creditPaise: 0n, projectId: prepared.bill.projectId },
  ];
  if (gst > 0n) lines.push({ glAccountId: prepared.gst, debitPaise: gst, creditPaise: 0n, projectId: prepared.bill.projectId });
  if (prepared.bill.retentionPaise > 0n) {
    lines.push({ glAccountId: prepared.retention, debitPaise: 0n, creditPaise: prepared.bill.retentionPaise, projectId: prepared.bill.projectId });
  }
  if (prepared.bill.advanceRecoveryPaise > 0n) {
    lines.push({ glAccountId: prepared.advance, debitPaise: 0n, creditPaise: prepared.bill.advanceRecoveryPaise, projectId: prepared.bill.projectId });
  }
  if (prepared.bill.tdsPaise > 0n) {
    lines.push({ glAccountId: prepared.tds, debitPaise: 0n, creditPaise: prepared.bill.tdsPaise, projectId: prepared.bill.projectId });
  }
  if (prepared.bill.netPayablePaise > 0n) {
    lines.push({ glAccountId: prepared.payable, debitPaise: 0n, creditPaise: prepared.bill.netPayablePaise, projectId: prepared.bill.projectId });
  }
  const entry = await postJournal(ctx, {
    periodId: prepared.periodId,
    entryDate: prepared.bill.periodEnd,
    narration: `Contractor bill ${prepared.bill.billNumber}`,
    source: "RA_BILL",
    sourceId: prepared.bill.id,
    lines,
  });
  return withTenant(ctx, (tx) =>
    tx.raBill.update({ where: { id: billId }, data: { status: "APPROVED", journalEntryId: entry.id } }),
  );
}

async function sourceDocument(tx: AppTx, ctx: TenantContext, entityType: "RA_BILL" | "CONTRACTOR_ADVANCE", entityId: string) {
  const body = `${entityType} ${entityId}`;
  return tx.document.create({
    data: {
      organizationId: ctx.organizationId,
      uploadedById: ctx.userId,
      entityType,
      entityId,
      fileName: `${entityType.toLowerCase()}.txt`,
      mimeType: "text/plain",
      byteSize: body.length,
      storageKey: `local/${entityType}/${entityId}`,
      sha256: sha256Hex(body),
      ocrStatus: "SKIPPED",
    },
  });
}

export async function payContractor(
  ctx: TenantContext,
  input: { billId?: string; advanceId?: string; bankAccountId: string; paidOn: string },
) {
  assertPay(ctx.role);
  const draft = await withTenant(ctx, async (tx) => {
    const bank = await tx.bankAccount.findFirst({ where: { id: input.bankAccountId, deletedAt: null } });
    if (!bank) throw new AccessError("that bank account is not in this firm", "TENANT");
    await openPeriod(tx, day(input.paidOn));
    if (input.billId) {
      const bill = await tx.raBill.findFirst({ where: { id: input.billId, deletedAt: null }, include: { workOrder: true } });
      if (!bill?.journalEntryId) throw new AccessError("put the bill on the books before paying it", "FORBIDDEN");
      const document = await sourceDocument(tx, ctx, "RA_BILL", bill.id);
      const payment = await tx.payment.create({
        data: {
          organizationId: ctx.organizationId,
          projectId: bill.projectId,
          partyId: bill.workOrder.contractorPartyId,
          bankAccountId: bank.id,
          preparedById: ctx.userId,
          purpose: "RA_BILL",
          status: "DRAFT",
          paymentDate: day(input.paidOn),
          channel: bank.isCash ? "CASH" : "NEFT",
          amountPaise: bill.netPayablePaise,
        },
      });
      await tx.paymentAllocation.create({
        data: { organizationId: ctx.organizationId, paymentId: payment.id, amountPaise: bill.netPayablePaise, raBillId: bill.id },
      });
      await tx.paymentSourceLink.create({
        data: { organizationId: ctx.organizationId, paymentId: payment.id, documentId: document.id },
      });
      return payment;
    }
    const advance = await tx.contractorAdvance.findFirst({ where: { id: input.advanceId } });
    if (!advance) throw new AccessError("that advance is not in this firm", "TENANT");
    const document = await sourceDocument(tx, ctx, "CONTRACTOR_ADVANCE", advance.id);
    const payment = await tx.payment.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: advance.projectId,
        partyId: advance.contractorPartyId,
        bankAccountId: bank.id,
        preparedById: ctx.userId,
        purpose: "CONTRACTOR_ADVANCE",
        status: "DRAFT",
        paymentDate: day(input.paidOn),
        channel: bank.isCash ? "CASH" : "NEFT",
        amountPaise: advance.amountPaise,
      },
    });
    await tx.paymentAllocation.create({
      data: {
        organizationId: ctx.organizationId,
        paymentId: payment.id,
        amountPaise: advance.amountPaise,
        contractorAdvanceId: advance.id,
      },
    });
    await tx.paymentSourceLink.create({
      data: { organizationId: ctx.organizationId, paymentId: payment.id, documentId: document.id },
    });
    return payment;
  });
  const approval = await submitApproval(ctx, {
    entityType: "PAYMENT",
    entityId: draft.id,
    amountPaise: draft.amountPaise,
  });
  await withTenant(ctx, (tx) =>
    tx.payment.update({
      where: { id: draft.id },
      data: { approvalRequestId: approval.id, status: approval.status === "APPROVED" ? "APPROVED" : "SUBMITTED" },
    }),
  );
  if (approval.status === "APPROVED") await settleContractorPayment(ctx, draft.id);
  return { paymentId: draft.id, waiting: approval.status !== "APPROVED" };
}

export async function decideContractorPayment(
  ctx: TenantContext,
  input: { requestId: string; decision: "APPROVED" | "REJECTED"; comment?: string },
) {
  assertPay(ctx.role);
  const request = await decideApproval(ctx, input);
  const payment = await withTenant(ctx, (tx) => tx.payment.findFirst({ where: { approvalRequestId: request.id } }));
  if (!payment) return request;
  if (request.status === "APPROVED") {
    await withTenant(ctx, (tx) => tx.payment.update({ where: { id: payment.id }, data: { status: "APPROVED" } }));
    await settleContractorPayment(ctx, payment.id);
  }
  return request;
}

async function settleContractorPayment(ctx: TenantContext, paymentId: string) {
  const ready = await withTenant(ctx, async (tx) => {
    const payment = await tx.payment.findFirst({
      where: { id: paymentId },
      include: { bankAccount: true, allocations: true },
    });
    if (!payment?.bankAccount || payment.status === "PAID") return null;
    const period = await openPeriod(tx, payment.paymentDate);
    const advance = payment.allocations[0]?.contractorAdvanceId ? await accountId(tx, "1600") : null;
    const payable = payment.allocations[0]?.raBillId ? await accountId(tx, "2600") : null;
    return { payment, periodId: period.id, debit: advance ?? payable, bankGl: payment.bankAccount.glAccountId };
  });
  if (!ready?.debit) return;
  const entry = await postJournal(ctx, {
    periodId: ready.periodId,
    entryDate: ready.payment.paymentDate,
    narration: "Paid contractor",
    source: ready.payment.purpose === "CONTRACTOR_ADVANCE" ? "CONTRACTOR_ADVANCE" : "PAYMENT",
    sourceId: ready.payment.id,
    lines: [
      { glAccountId: ready.debit, debitPaise: ready.payment.amountPaise, creditPaise: 0n, projectId: ready.payment.projectId },
      { glAccountId: ready.bankGl, debitPaise: 0n, creditPaise: ready.payment.amountPaise, projectId: ready.payment.projectId },
    ],
  });
  await withTenant(ctx, async (tx) => {
    await tx.payment.update({ where: { id: paymentId }, data: { status: "PAID", journalEntryId: entry.id } });
    const allocation = ready.payment.allocations[0];
    if (allocation?.raBillId) await tx.raBill.update({ where: { id: allocation.raBillId }, data: { status: "PAID" } });
  });
}

export async function recordAdvance(
  ctx: TenantContext,
  input: { workOrderId: string; rupees: string; advancedOn: string },
) {
  assertPay(ctx.role);
  const amount = rupeesToPaise(input.rupees);
  return withTenant(ctx, async (tx) => {
    const order = await tx.workOrder.findFirst({ where: { id: input.workOrderId, deletedAt: null } });
    if (!order) throw new AccessError("that work order is not in this firm", "TENANT");
    return tx.contractorAdvance.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: order.projectId,
        workOrderId: order.id,
        contractorPartyId: order.contractorPartyId,
        advancedOn: day(input.advancedOn),
        amountPaise: amount,
        createdById: ctx.userId,
      },
    });
  });
}

export async function addWorker(ctx: TenantContext, input: { name: string; rupees: string; contractorPartyId: string }) {
  assertSite(ctx.role);
  const wage = rupeesToPaise(input.rupees);
  return withTenant(ctx, (tx) =>
    tx.worker.create({
      data: {
        organizationId: ctx.organizationId,
        contractorPartyId: input.contractorPartyId || null,
        name: input.name.trim(),
        dailyWagePaise: wage,
      },
    }),
  );
}

export async function markAttendance(
  ctx: TenantContext,
  input: { projectId: string; workerId: string; workDate: string; status: AttendanceStatus; overtimeHours: string },
) {
  assertSite(ctx.role);
  return withTenant(ctx, async (tx) => {
    const worker = await tx.worker.findFirst({ where: { id: input.workerId, deletedAt: null } });
    if (!worker?.dailyWagePaise) throw new AccessError("that worker has no daily wage", "FORBIDDEN");
    const wage = attendanceWagePaise({
      dailyWagePaise: worker.dailyWagePaise,
      status: input.status,
      overtimeHours: input.overtimeHours.trim() || "0",
    });
    return tx.labourAttendance.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: input.projectId,
        workerId: worker.id,
        recordedById: ctx.userId,
        workDate: day(input.workDate),
        status: input.status,
        overtimeHours: input.overtimeHours.trim() || "0",
        dailyWagePaise: worker.dailyWagePaise,
        wagePaise: wage,
      },
    });
  });
}

export async function listMeasurements(ctx: TenantContext, workOrderId: string) {
  assertRead(ctx.role);
  return withTenant(ctx, (tx) =>
    tx.measurementEntry.findMany({
      where: { deletedAt: null, workOrderLine: { workOrderId } },
      orderBy: { measuredOn: "asc" },
    }),
  );
}

export function canSiteContract(role: MembershipRole): boolean {
  return SITE.has(role);
}
export function canOfficeContract(role: MembershipRole): boolean {
  return OFFICE.has(role);
}
export function canPayContract(role: MembershipRole): boolean {
  return PAY.has(role);
}
