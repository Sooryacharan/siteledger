import { randomUUID } from "node:crypto";

import type { DemandMilestone, LeadStatus, MembershipRole } from "@prisma/client";

import { formatInrFromPaise, rupeesToPaise } from "@/lib/money/display";
import { buildAgreementSchedule, customerDuesPaise } from "@/lib/money/schedule";

import { withTenant } from "./db";
import { AccessError } from "./errors";
import { postJournal } from "./journal";
import type { TenantContext } from "./tenant";

const SALES_WRITE = new Set<MembershipRole>(["OWNER", "SALES"]);
const RECEIPT_WRITE = new Set<MembershipRole>(["OWNER", "FINANCE"]);
const READ = new Set<MembershipRole>(["OWNER", "SALES", "FINANCE", "AUDITOR"]);

const ACTIVE_BOOKING = ["TOKEN", "BOOKED", "AGREEMENT", "REGISTERED"] as const;

const DEFAULT_MILESTONES: Array<{ milestone: DemandMilestone; percent: string }> = [
  { milestone: "ON_BOOKING", percent: "10" },
  { milestone: "ON_AGREEMENT", percent: "20" },
  { milestone: "ON_PLINTH", percent: "20" },
  { milestone: "ON_SLAB", percent: "20" },
  { milestone: "ON_POSSESSION", percent: "30" },
];

const GST = { cgstPercent: "9", sgstPercent: "9", igstPercent: "18", cessPercent: "0" };

export function canReadSales(role: MembershipRole): boolean {
  return READ.has(role);
}

export function canWriteLeads(role: MembershipRole): boolean {
  return SALES_WRITE.has(role);
}

export function canRecordReceipt(role: MembershipRole): boolean {
  return RECEIPT_WRITE.has(role);
}

function assertRead(role: MembershipRole): void {
  if (!canReadSales(role)) throw new AccessError("sales is for the office, not this role", "FORBIDDEN");
}

function assertLeadWrite(role: MembershipRole): void {
  if (!canWriteLeads(role)) throw new AccessError(`${role} cannot create a lead or a booking`, "FORBIDDEN");
}

function assertReceipt(role: MembershipRole): void {
  if (!canRecordReceipt(role)) throw new AccessError("only finance can record a receipt", "FORBIDDEN");
}

const MILESTONE_LABEL: Record<string, string> = {
  ON_BOOKING: "On booking",
  ON_AGREEMENT: "On agreement",
  ON_EXCAVATION: "On excavation",
  ON_PLINTH: "On plinth",
  ON_SLAB: "On slab",
  ON_BRICKWORK: "On brickwork",
  ON_FINISHING: "On finishing",
  ON_POSSESSION: "On possession",
  CUSTOM: "Other",
};

export function milestoneLabel(milestone: string): string {
  return MILESTONE_LABEL[milestone] ?? milestone;
}

export async function listLeads(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const rows = await tx.lead.findMany({
      where: { deletedAt: ctx.role === "AUDITOR" ? undefined : null },
      orderBy: { createdAt: "desc" },
      include: { project: true },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      phone: row.phoneE164,
      status: row.status,
      projectName: row.project?.name ?? "No project yet",
      removed: row.deletedAt != null,
    }));
  });
}

export async function addLead(
  ctx: TenantContext,
  input: { name: string; phone: string; projectId: string; source: string },
) {
  assertLeadWrite(ctx.role);
  const name = input.name.trim();
  if (name.length < 2) throw new AccessError("the enquiry needs a name", "FORBIDDEN");
  return withTenant(ctx, (tx) =>
    tx.lead.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: input.projectId,
        name,
        phoneE164: input.phone.trim() || null,
        source: input.source.trim() || null,
        status: "NEW",
        assignedToId: ctx.userId,
        createdById: ctx.userId,
      },
    }),
  );
}

export async function moveLead(ctx: TenantContext, leadId: string, status: LeadStatus) {
  assertLeadWrite(ctx.role);
  return withTenant(ctx, (tx) =>
    tx.lead.update({
      where: { id: leadId },
      data: { status, updatedById: ctx.userId },
    }),
  );
}

export async function listOpenUnits(ctx: TenantContext, projectId: string) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const units = await tx.unit.findMany({
      where: { projectId, deletedAt: null, status: { in: ["AVAILABLE", "BLOCKED"] } },
      orderBy: { flatNumber: "asc" },
    });
    return units.map((unit) => ({ id: unit.id, flatNumber: unit.flatNumber }));
  });
}

export async function bookFlat(
  ctx: TenantContext,
  input: {
    leadId: string;
    unitId: string;
    buyerName: string;
    baseRupees: string;
    chargesRupees: string;
    intraState: boolean;
  },
) {
  assertLeadWrite(ctx.role);
  const buyerName = input.buyerName.trim();
  if (buyerName.length < 2) throw new AccessError("the buyer needs a name", "FORBIDDEN");
  const basePaise = rupeesToPaise(input.baseRupees);
  const chargesPaise = input.chargesRupees.trim() ? rupeesToPaise(input.chargesRupees) : 0n;
  if (basePaise <= 0n) throw new AccessError("the agreement needs a price", "FORBIDDEN");
  const supply = input.intraState ? "INTRA_STATE" : "INTER_STATE";
  const schedule = buildAgreementSchedule({
    basePaise,
    chargesPaise,
    supply,
    rates: GST,
    milestones: DEFAULT_MILESTONES,
  });

  return withTenant(ctx, async (tx) => {
    const lead = await tx.lead.findFirst({ where: { id: input.leadId, deletedAt: null } });
    if (!lead?.projectId) throw new AccessError("that enquiry is not on a project", "TENANT");
    const unit = await tx.unit.findFirst({
      where: { id: input.unitId, projectId: lead.projectId, deletedAt: null },
    });
    if (!unit) throw new AccessError("choose a flat on this project", "TENANT");
    const taken = await tx.booking.findFirst({
      where: { unitId: unit.id, deletedAt: null, status: { in: [...ACTIVE_BOOKING] } },
    });
    if (taken) throw new AccessError("that flat already has a booking", "FORBIDDEN");
    const count = await tx.booking.count({ where: { organizationId: ctx.organizationId } });
    const buyer = await tx.party.create({
      data: {
        organizationId: ctx.organizationId,
        kind: "INDIVIDUAL",
        legalName: buyerName,
        displayName: buyerName,
        isCustomer: true,
        createdById: ctx.userId,
      },
    });
    const booking = await tx.booking.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: lead.projectId,
        unitId: unit.id,
        leadId: lead.id,
        salesOwnerId: ctx.userId,
        bookingNumber: `BK-${String(count + 1).padStart(4, "0")}`,
        bookedOn: new Date(),
        status: "BOOKED",
        baseValuePaise: schedule.basePaise,
        supplyType: supply,
        cgstPaise: schedule.baseGst.cgstPaise + schedule.chargesGst.cgstPaise,
        sgstPaise: schedule.baseGst.sgstPaise + schedule.chargesGst.sgstPaise,
        igstPaise: schedule.baseGst.igstPaise + schedule.chargesGst.igstPaise,
        cessPaise: schedule.baseGst.cessPaise + schedule.chargesGst.cessPaise,
        chargesPaise: schedule.chargesPaise,
        chargesGstPaise: schedule.chargesGst.gstPaise,
        totalPayablePaise: schedule.totalPayablePaise,
        createdById: ctx.userId,
      },
    });
    await tx.bookingCustomer.create({
      data: {
        organizationId: ctx.organizationId,
        bookingId: booking.id,
        partyId: buyer.id,
        isPrimary: true,
        sharePercent: "100",
      },
    });
    for (const line of schedule.lines) {
      await tx.demandScheduleItem.create({
        data: {
          organizationId: ctx.organizationId,
          projectId: lead.projectId,
          bookingId: booking.id,
          sortOrder: line.sortOrder,
          milestone: line.milestone as DemandMilestone,
          percent: line.percent,
          basePaise: line.basePaise,
          cgstPaise: line.cgstPaise,
          sgstPaise: line.sgstPaise,
          igstPaise: line.igstPaise,
          cessPaise: line.cessPaise,
          totalPaise: line.totalPaise,
        },
      });
    }
    await tx.unit.update({
      where: { id: unit.id },
      data: { status: "BOOKED", updatedById: ctx.userId },
    });
    await tx.lead.update({
      where: { id: lead.id },
      data: { status: "BOOKED", updatedById: ctx.userId },
    });
    return booking;
  });
}

export async function raiseDemand(ctx: TenantContext, scheduleItemId: string) {
  assertLeadWrite(ctx.role);
  return withTenant(ctx, async (tx) => {
    const item = await tx.demandScheduleItem.findFirst({
      where: { id: scheduleItemId, deletedAt: null },
      include: { booking: { include: { project: true } }, demandNotes: true },
    });
    if (!item) throw new AccessError("that milestone is not on this booking", "TENANT");
    if (item.demandNotes.some((note) => note.status !== "CANCELLED" && note.deletedAt == null)) {
      throw new AccessError("that milestone already has a demand letter", "FORBIDDEN");
    }
    const count = await tx.demandNote.count({ where: { organizationId: ctx.organizationId } });
    const today = new Date();
    return tx.demandNote.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: item.projectId,
        bookingId: item.bookingId,
        scheduleItemId: item.id,
        demandNumber: `DN-${String(count + 1).padStart(4, "0")}`,
        status: "RAISED",
        raisedOn: today,
        dueOn: today,
        supplyType: item.booking.supplyType,
        placeOfSupplyStateCode: item.booking.project.stateCode,
        basePaise: item.basePaise,
        cgstPaise: item.cgstPaise,
        sgstPaise: item.sgstPaise,
        igstPaise: item.igstPaise,
        cessPaise: item.cessPaise,
        roundOffPaise: 0n,
        totalPaise: item.totalPaise,
        createdById: ctx.userId,
      },
    });
  });
}

export async function recordReceipt(
  ctx: TenantContext,
  input: { bookingId: string; bankAccountId: string; rupees: string; buyerTdsRupees: string; receivedOn: string; reference: string },
) {
  assertReceipt(ctx.role);
  const amountPaise = rupeesToPaise(input.rupees);
  const buyerTdsPaise = input.buyerTdsRupees.trim() ? rupeesToPaise(input.buyerTdsRupees) : 0n;
  if (amountPaise <= 0n) throw new AccessError("enter the money received", "FORBIDDEN");

  const draft = await withTenant(ctx, async (tx) => {
    const booking = await tx.booking.findFirst({
      where: { id: input.bookingId, deletedAt: null, status: { in: [...ACTIVE_BOOKING] } },
      include: { customers: { where: { isPrimary: true, deletedAt: null } } },
    });
    if (!booking) throw new AccessError("that booking is not open", "TENANT");
    const bank = await tx.bankAccount.findFirst({
      where: { id: input.bankAccountId, deletedAt: null },
      include: { glAccount: true },
    });
    if (!bank) throw new AccessError("choose the bank or cash box the money landed in", "TENANT");
    const advances = await tx.glAccount.findFirst({
      where: { code: "2100", deletedAt: null, accountType: "LIABILITY" },
    });
    if (!advances) {
      throw new AccessError("the books need account 2100, Customer advances, before a receipt can be saved", "FORBIDDEN");
    }
    const period = await tx.accountingPeriod.findFirst({
      where: {
        status: { in: ["OPEN", "SOFT_CLOSED"] },
        startsOn: { lte: new Date(`${input.receivedOn}T00:00:00.000Z`) },
        endsOn: { gte: new Date(`${input.receivedOn}T00:00:00.000Z`) },
      },
    });
    if (!period) throw new AccessError("that date is not in an open month", "PERIOD");
    const count = await tx.receipt.count({ where: { organizationId: ctx.organizationId } });
    const receipt = await tx.receipt.create({
      data: {
        id: randomUUID(),
        organizationId: ctx.organizationId,
        projectId: booking.projectId,
        bookingId: booking.id,
        payerPartyId: booking.customers[0]?.partyId,
        bankAccountId: bank.id,
        recordedById: ctx.userId,
        receiptNumber: `RCP-${String(count + 1).padStart(4, "0")}`,
        status: "DRAFT",
        receivedOn: new Date(`${input.receivedOn}T00:00:00.000Z`),
        channel: bank.isCash ? "CASH" : "NEFT",
        instrumentReference: input.reference.trim() || null,
        amountPaise,
        buyerTdsPaise,
        narration: `Receipt ${booking.bookingNumber}`,
        createdById: ctx.userId,
      },
    });
    return { receipt, bankGl: bank.glAccountId, advancesId: advances.id, periodId: period.id };
  });

  const entry = await postJournal(ctx, {
    periodId: draft.periodId,
    entryDate: new Date(`${input.receivedOn}T00:00:00.000Z`),
    narration: `Money received on ${draft.receipt.receiptNumber}`,
    source: "RECEIPT",
    sourceId: draft.receipt.id,
    lines: [
      { glAccountId: draft.bankGl, debitPaise: amountPaise, creditPaise: 0n },
      { glAccountId: draft.advancesId, debitPaise: 0n, creditPaise: amountPaise },
    ],
  });

  return withTenant(ctx, (tx) =>
    tx.receipt.update({
      where: { id: draft.receipt.id },
      data: { status: "POSTED", journalEntryId: entry.id },
    }),
  );
}

export type BookingView = {
  id: string;
  bookingNumber: string;
  buyer: string;
  flatNumber: string;
  projectName: string;
  totalLabel: string;
  duesLabel: string;
  duesPaise: bigint;
  lines: Array<{ id: string; label: string; totalLabel: string; demanded: boolean }>;
  receipts: Array<{ id: string; number: string; amountLabel: string; tdsLabel: string; date: string; reference: string | null }>;
  ledger: Array<{ id: string; date: string; label: string; chargeLabel: string; creditLabel: string; balanceLabel: string }>;
};

export async function getBooking(ctx: TenantContext, bookingId: string): Promise<BookingView> {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const booking = await tx.booking.findFirst({
      where: { id: bookingId, deletedAt: null },
      include: {
        project: true,
        unit: true,
        customers: { where: { deletedAt: null }, include: { party: true } },
        scheduleItems: { where: { deletedAt: null }, orderBy: { sortOrder: "asc" }, include: { demandNotes: true } },
        demandNotes: { where: { deletedAt: null, status: { not: "CANCELLED" } } },
        receipts: { where: { deletedAt: null, status: "POSTED" } },
      },
    });
    if (!booking) throw new AccessError("that booking is not in this firm", "TENANT");
    const demands = booking.demandNotes.reduce((sum, note) => sum + note.totalPaise, 0n);
    const cash = booking.receipts.reduce((sum, receipt) => sum + receipt.amountPaise, 0n);
    const tds = booking.receipts.reduce((sum, receipt) => sum + receipt.buyerTdsPaise, 0n);
    const dues = customerDuesPaise({ demandsPaise: demands, receiptCashPaise: cash, buyerTdsPaise: tds });
    const milestones = new Map(booking.scheduleItems.map((item) => [item.id, milestoneLabel(item.milestone)]));
    const movements = [
      ...booking.demandNotes.map((note) => ({
        id: note.id,
        date: note.raisedOn.toISOString().slice(0, 10),
        kind: 0,
        label: `Demand ${note.demandNumber}${note.scheduleItemId ? ` · ${milestones.get(note.scheduleItemId) ?? ""}` : ""}`,
        charge: note.totalPaise,
        credit: 0n,
      })),
      ...booking.receipts.map((receipt) => ({
        id: receipt.id,
        date: receipt.receivedOn.toISOString().slice(0, 10),
        kind: 1,
        label: `Receipt ${receipt.receiptNumber}${receipt.instrumentReference ? ` · ${receipt.instrumentReference}` : ""}${receipt.buyerTdsPaise > 0n ? ` · tax withheld ${formatInrFromPaise(receipt.buyerTdsPaise)}` : ""}`,
        charge: 0n,
        credit: receipt.amountPaise + receipt.buyerTdsPaise,
      })),
    ].sort((a, b) => a.date.localeCompare(b.date) || a.kind - b.kind || a.label.localeCompare(b.label));
    let running = 0n;
    const ledger = movements.map((movement) => {
      running = customerDuesPaise({
        openingPaise: running,
        demandsPaise: movement.charge,
        receiptCashPaise: movement.credit,
      });
      return {
        id: movement.id,
        date: movement.date,
        label: movement.label,
        chargeLabel: movement.charge > 0n ? formatInrFromPaise(movement.charge) : "",
        creditLabel: movement.credit > 0n ? formatInrFromPaise(movement.credit) : "",
        balanceLabel: formatInrFromPaise(running),
      };
    });
    return {
      id: booking.id,
      bookingNumber: booking.bookingNumber,
      buyer: booking.customers.find((customer) => customer.isPrimary)?.party.displayName ?? "Buyer",
      flatNumber: booking.unit.flatNumber,
      projectName: booking.project.name,
      totalLabel: formatInrFromPaise(booking.totalPayablePaise),
      duesLabel: formatInrFromPaise(dues),
      duesPaise: dues,
      lines: booking.scheduleItems.map((item) => ({
        id: item.id,
        label: milestoneLabel(item.milestone),
        totalLabel: formatInrFromPaise(item.totalPaise),
        demanded: item.demandNotes.some((note) => note.status !== "CANCELLED" && note.deletedAt == null),
      })),
      receipts: booking.receipts.map((receipt) => ({
        id: receipt.id,
        number: receipt.receiptNumber,
        amountLabel: formatInrFromPaise(receipt.amountPaise),
        tdsLabel: formatInrFromPaise(receipt.buyerTdsPaise),
        date: receipt.receivedOn.toISOString().slice(0, 10),
        reference: receipt.instrumentReference,
      })),
      ledger,
    };
  });
}

export async function listBookings(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const rows = await tx.booking.findMany({
      where: { deletedAt: ctx.role === "AUDITOR" ? undefined : null },
      orderBy: { bookedOn: "desc" },
      include: {
        unit: true,
        customers: { where: { isPrimary: true, deletedAt: null }, include: { party: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      number: row.bookingNumber,
      flat: row.unit.flatNumber,
      buyer: row.customers[0]?.party.displayName ?? "Buyer",
      status: row.status,
    }));
  });
}

export async function listBanksForReceipt(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const rows = await tx.bankAccount.findMany({ where: { deletedAt: null }, orderBy: { displayName: "asc" } });
    return rows.map((row) => ({ id: row.id, name: row.displayName }));
  });
}
