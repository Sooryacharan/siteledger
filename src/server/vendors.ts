import type { MembershipRole } from "@prisma/client";
import Decimal from "decimal.js";

import { validateGstin, validatePanShape } from "@/lib/gst/gstin";
import { bankFingerprint, invoiceFingerprint, normalizeIndianPhone, normalizeInvoiceNumber } from "@/lib/identity/normalize";
import { sha256Hex } from "@/lib/integrity/hash";
import { formatInrFromPaise } from "@/lib/money/display";
import { tdsPaise } from "@/lib/money/formulas";
import {
  invoiceLineMath,
  invoiceTotals,
  lineAmountPaise,
  matchHeader,
  matchLine,
  parseQuantity,
  parseRateRupees,
} from "@/lib/money/procurement";
import { receiveStock } from "@/lib/money/formulas";

import { decideApproval, submitApproval } from "./approval";
import { withTenant } from "./db";
import { AccessError } from "./errors";
import { postJournal } from "./journal";
import { appendStock, stockPosition } from "./stock";
import type { TenantContext } from "./tenant";

const READ = new Set<MembershipRole>(["OWNER", "FINANCE", "PROJECT_MANAGER", "SITE_ENGINEER", "AUDITOR"]);
const SITE = new Set<MembershipRole>(["OWNER", "PROJECT_MANAGER", "SITE_ENGINEER"]);
const BUY = new Set<MembershipRole>(["OWNER", "FINANCE", "PROJECT_MANAGER"]);
const PAY = new Set<MembershipRole>(["OWNER", "FINANCE"]);

const GST = { cgstPercent: "9", sgstPercent: "9", igstPercent: "18" };

function assertRead(role: MembershipRole): void {
  if (!READ.has(role)) throw new AccessError("vendors are for the office", "FORBIDDEN");
}

function assertSite(role: MembershipRole): void {
  if (!SITE.has(role)) throw new AccessError("only the site team can raise an indent or receive goods", "FORBIDDEN");
}

function assertBuy(role: MembershipRole): void {
  if (!BUY.has(role)) throw new AccessError("only the owner, finance, or the project manager can buy", "FORBIDDEN");
}

function assertPay(role: MembershipRole): void {
  if (!PAY.has(role)) throw new AccessError("only finance can pay a vendor", "FORBIDDEN");
}

function day(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AccessError("use a date as year-month-day", "FORBIDDEN");
  return new Date(`${value}T00:00:00.000Z`);
}

async function nextNumber(count: number, prefix: string): Promise<string> {
  return `${prefix}-${String(count + 1).padStart(4, "0")}`;
}

export async function listVendors(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const parties = await tx.party.findMany({
      where: { isVendor: true, deletedAt: ctx.role === "AUDITOR" ? undefined : null },
      orderBy: { displayName: "asc" },
      include: { contacts: { where: { deletedAt: null } }, bankAccounts: { where: { deletedAt: null } }, vendorProfile: true },
    });
    return parties.map((party) => {
      const duplicates = parties.filter((other) => {
        if (other.id === party.id) return false;
        if (party.panNormalized && other.panNormalized === party.panNormalized) return true;
        if (party.gstinNormalized && other.gstinNormalized === party.gstinNormalized) return true;
        const phones = new Set(party.contacts.map((contact) => contact.phoneE164).filter(Boolean));
        if (other.contacts.some((contact) => contact.phoneE164 && phones.has(contact.phoneE164))) return true;
        const banks = new Set(party.bankAccounts.map((bank) => bank.fingerprint));
        return other.bankAccounts.some((bank) => banks.has(bank.fingerprint));
      });
      return {
        id: party.id,
        name: party.displayName,
        gstin: party.gstin ?? "No GSTIN",
        related: party.isRelatedParty,
        kyc: party.vendorProfile?.kycStatus ?? "PENDING",
        duplicate: duplicates.map((other) => other.displayName),
      };
    });
  });
}

export async function addVendor(
  ctx: TenantContext,
  input: {
    name: string;
    pan: string;
    gstin: string;
    phone: string;
    bankName: string;
    accountNumber: string;
    ifsc: string;
    related: boolean;
    kycNote: string;
  },
) {
  assertBuy(ctx.role);
  const name = input.name.trim();
  if (name.length < 2) throw new AccessError("the vendor needs a name", "FORBIDDEN");
  const pan = validatePanShape(input.pan);
  if (!pan.ok) throw new AccessError(pan.reason, "FORBIDDEN");
  const gstin = validateGstin(input.gstin);
  if (!gstin.ok) throw new AccessError(gstin.reason, "FORBIDDEN");
  const phone = normalizeIndianPhone(input.phone);
  if (!phone) throw new AccessError("enter a 10-digit Indian phone number", "FORBIDDEN");
  let fingerprint: string;
  try {
    fingerprint = bankFingerprint(input.ifsc, input.accountNumber);
  } catch (error) {
    throw new AccessError(error instanceof Error ? error.message : "the bank account is not valid", "FORBIDDEN");
  }
  const kycNote = input.kycNote.trim();
  if (kycNote.length < 4) throw new AccessError("write the KYC note, such as the document that was checked", "FORBIDDEN");

  return withTenant(ctx, async (tx) => {
    const party = await tx.party.create({
      data: {
        organizationId: ctx.organizationId,
        kind: "COMPANY",
        legalName: name,
        displayName: name,
        pan: pan.pan,
        panNormalized: pan.pan,
        panShapeValid: true,
        gstin: gstin.gstin,
        gstinNormalized: gstin.gstin,
        gstinChecksumValid: true,
        gstinValidatedAt: new Date(),
        isVendor: true,
        isRelatedParty: input.related,
        createdById: ctx.userId,
      },
    });
    await tx.vendorProfile.create({
      data: { organizationId: ctx.organizationId, partyId: party.id, kycStatus: "VERIFIED", notes: kycNote },
    });
    await tx.partyContact.create({
      data: { organizationId: ctx.organizationId, partyId: party.id, name, phoneE164: phone, isPrimary: true },
    });
    await tx.partyBankAccount.create({
      data: {
        organizationId: ctx.organizationId,
        partyId: party.id,
        bankName: input.bankName.trim() || "Bank",
        accountHolder: name,
        accountNumber: input.accountNumber.replace(/\D/g, ""),
        ifsc: input.ifsc.trim().toUpperCase(),
        fingerprint,
        isPrimary: true,
      },
    });
    const body = `KYC for ${name}: ${kycNote}`;
    await tx.document.create({
      data: {
        organizationId: ctx.organizationId,
        uploadedById: ctx.userId,
        entityType: "PARTY",
        entityId: party.id,
        fileName: "kyc-note.txt",
        mimeType: "text/plain",
        byteSize: Buffer.byteLength(body),
        storageKey: `local/kyc/${party.id}`,
        sha256: sha256Hex(body),
        ocrStatus: "SKIPPED",
      },
    });
    return party;
  });
}

export async function listProjectsForBuy(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, (tx) =>
    tx.project.findMany({ where: { deletedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  );
}

export async function listMaterials(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, (tx) =>
    tx.material.findMany({ where: { deletedAt: null }, orderBy: { name: "asc" } }),
  );
}

export async function ensureCement(ctx: TenantContext, projectId: string) {
  assertSite(ctx.role);
  return withTenant(ctx, async (tx) => {
    let material = await tx.material.findFirst({ where: { sku: "CEM-OPC", deletedAt: null } });
    if (!material) {
      material = await tx.material.create({
        data: { organizationId: ctx.organizationId, sku: "CEM-OPC", name: "OPC cement", uom: "bag", hsnCode: "2523" },
      });
    }
    let store = await tx.store.findFirst({ where: { projectId, deletedAt: null } });
    if (!store) {
      store = await tx.store.create({
        data: { organizationId: ctx.organizationId, projectId, name: "Site store" },
      });
    }
    return { material, store };
  });
}

export async function raiseIndent(
  ctx: TenantContext,
  input: { projectId: string; materialId: string; quantity: string; neededOn: string },
) {
  assertSite(ctx.role);
  const quantity = parseQuantity(input.quantity);
  return withTenant(ctx, async (tx) => {
    const material = await tx.material.findFirst({ where: { id: input.materialId, deletedAt: null } });
    if (!material) throw new AccessError("that material is not in this firm", "TENANT");
    const store = await tx.store.findFirst({ where: { projectId: input.projectId, deletedAt: null } });
    const count = await tx.indent.count({ where: { organizationId: ctx.organizationId } });
    const indent = await tx.indent.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: input.projectId,
        storeId: store?.id,
        requestedById: ctx.userId,
        indentNumber: await nextNumber(count, "IND"),
        status: "SUBMITTED",
        neededOn: input.neededOn ? day(input.neededOn) : null,
        createdById: ctx.userId,
      },
    });
    await tx.indentLine.create({
      data: {
        organizationId: ctx.organizationId,
        indentId: indent.id,
        materialId: material.id,
        description: material.name,
        quantity,
        uom: material.uom,
      },
    });
    return indent;
  });
}

export async function listIndents(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const rows = await tx.indent.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: "desc" },
      include: { project: true, lines: true },
    });
    return rows.map((row) => ({
      id: row.id,
      number: row.indentNumber,
      project: row.project.name,
      status: row.status,
      line: row.lines[0] ? `${row.lines[0].quantity.toString()} ${row.lines[0].uom} ${row.lines[0].description}` : "",
    }));
  });
}

export async function getIndent(ctx: TenantContext, indentId: string) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const indent = await tx.indent.findFirst({
      where: { id: indentId, deletedAt: null },
      include: {
        project: true,
        lines: { include: { material: true } },
        quotes: { where: { deletedAt: null }, include: { vendor: true, lines: true } },
        comparisons: { orderBy: { comparedAt: "desc" } },
        purchaseOrders: { where: { deletedAt: null }, include: { vendor: true, lines: true, goodsReceipts: true } },
      },
    });
    if (!indent) throw new AccessError("that indent is not in this firm", "TENANT");
    return indent;
  });
}

export async function addQuote(
  ctx: TenantContext,
  input: { indentId: string; vendorPartyId: string; rateRupees: string; quoteDate: string },
) {
  assertBuy(ctx.role);
  const rate = parseRateRupees(input.rateRupees);
  return withTenant(ctx, async (tx) => {
    const indent = await tx.indent.findFirst({
      where: { id: input.indentId, deletedAt: null },
      include: { lines: true },
    });
    if (!indent || !indent.lines[0]) throw new AccessError("that indent is not in this firm", "TENANT");
    const vendor = await tx.party.findFirst({ where: { id: input.vendorPartyId, isVendor: true, deletedAt: null } });
    if (!vendor) throw new AccessError("that vendor is not in this firm", "TENANT");
    const line = indent.lines[0];
    const amount = lineAmountPaise(line.quantity.toString(), rate);
    const count = await tx.vendorQuote.count({ where: { organizationId: ctx.organizationId } });
    const quote = await tx.vendorQuote.create({
      data: {
        organizationId: ctx.organizationId,
        indentId: indent.id,
        vendorPartyId: vendor.id,
        quoteNumber: await nextNumber(count, "QT"),
        quoteDate: day(input.quoteDate),
        status: "RECEIVED",
      },
    });
    await tx.vendorQuoteLine.create({
      data: {
        organizationId: ctx.organizationId,
        quoteId: quote.id,
        indentLineId: line.id,
        quantity: line.quantity,
        rateRupees: rate,
        amountPaise: amount,
        taxPaise: 0n,
      },
    });
    await tx.indent.update({ where: { id: indent.id }, data: { status: "QUOTED" } });
    return quote;
  });
}

export async function chooseQuote(ctx: TenantContext, input: { indentId: string; quoteId: string; reason: string }) {
  assertBuy(ctx.role);
  const reason = input.reason.trim();
  if (reason.length < 8) throw new AccessError("write why this quote was chosen", "FORBIDDEN");
  return withTenant(ctx, async (tx) => {
    const quote = await tx.vendorQuote.findFirst({
      where: { id: input.quoteId, indentId: input.indentId, deletedAt: null },
      include: { lines: true, indent: true },
    });
    if (!quote || !quote.lines[0]) throw new AccessError("that quote is not on this indent", "TENANT");
    await tx.quoteComparison.create({
      data: {
        organizationId: ctx.organizationId,
        indentId: quote.indentId,
        comparedById: ctx.userId,
        selectedQuoteId: quote.id,
        reason,
      },
    });
    const others = await tx.vendorQuote.findMany({ where: { indentId: quote.indentId, deletedAt: null } });
    for (const other of others) {
      await tx.vendorQuote.update({
        where: { id: other.id },
        data: { status: other.id === quote.id ? "SELECTED" : "REJECTED" },
      });
    }
    const count = await tx.purchaseOrder.count({ where: { organizationId: ctx.organizationId } });
    const line = quote.lines[0];
    const order = await tx.purchaseOrder.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: quote.indent.projectId,
        vendorPartyId: quote.vendorPartyId,
        quoteId: quote.id,
        indentId: quote.indentId,
        poNumber: await nextNumber(count, "PO"),
        poDate: quote.quoteDate,
        status: "ISSUED",
        createdById: ctx.userId,
      },
    });
    const indentLine = await tx.indentLine.findUniqueOrThrow({ where: { id: line.indentLineId } });
    if (!indentLine.materialId) throw new AccessError("the indent line has no material", "FORBIDDEN");
    await tx.purchaseOrderLine.create({
      data: {
        organizationId: ctx.organizationId,
        purchaseOrderId: order.id,
        indentLineId: indentLine.id,
        materialId: indentLine.materialId,
        description: indentLine.description,
        quantity: line.quantity,
        rateRupees: line.rateRupees,
        amountPaise: line.amountPaise,
        taxPaise: line.taxPaise,
      },
    });
    await tx.indent.update({ where: { id: quote.indentId }, data: { status: "ORDERED" } });
    return order;
  });
}

export async function receiveGoods(
  ctx: TenantContext,
  input: { purchaseOrderId: string; receivedOn: string; acceptedQuantity: string },
) {
  assertSite(ctx.role);
  const accepted = parseQuantity(input.acceptedQuantity);
  return withTenant(ctx, async (tx) => {
    const order = await tx.purchaseOrder.findFirst({
      where: { id: input.purchaseOrderId, deletedAt: null },
      include: { lines: true, indent: true },
    });
    if (!order || !order.lines[0]) throw new AccessError("that order is not in this firm", "TENANT");
    const store =
      (order.indent?.storeId
        ? await tx.store.findFirst({ where: { id: order.indent.storeId, deletedAt: null } })
        : null) ?? (await tx.store.findFirst({ where: { projectId: order.projectId, deletedAt: null } }));
    if (!store) throw new AccessError("this project has no store", "FORBIDDEN");
    const line = order.lines[0];
    if (new Decimal(accepted).gt(line.quantity.toString())) {
      throw new AccessError("accepted quantity cannot be more than the order", "FORBIDDEN");
    }
    const count = await tx.goodsReceipt.count({ where: { organizationId: ctx.organizationId } });
    const receipt = await tx.goodsReceipt.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: order.projectId,
        storeId: store.id,
        purchaseOrderId: order.id,
        vendorPartyId: order.vendorPartyId,
        receivedById: ctx.userId,
        grnNumber: await nextNumber(count, "GRN"),
        status: "POSTED",
        receivedOn: day(input.receivedOn),
        createdById: ctx.userId,
      },
    });
    await tx.goodsReceiptLine.create({
      data: {
        organizationId: ctx.organizationId,
        goodsReceiptId: receipt.id,
        purchaseOrderLineId: line.id,
        materialId: line.materialId,
        receivedQuantity: accepted,
        acceptedQuantity: accepted,
      },
    });
    const position = await stockPosition(tx, store.id, line.materialId);
    const received = receiveStock({
      oldQty: position.quantity,
      oldAverageRateRupees: position.averageRateRupees,
      inQty: accepted,
      inRateRupees: line.rateRupees.toString(),
    });
    await appendStock(tx, ctx, {
      projectId: order.projectId,
      storeId: store.id,
      materialId: line.materialId,
      movement: "RECEIPT",
      quantity: accepted,
      rateRupees: line.rateRupees.toString(),
      valuePaise: received.valuePaise,
      averageRateRupees: received.averageRateRupees,
      occurredOn: day(input.receivedOn),
      sourceType: "GOODS_RECEIPT",
      sourceId: receipt.id,
    });
    const fully = new Decimal(accepted).eq(line.quantity.toString());
    await tx.purchaseOrder.update({
      where: { id: order.id },
      data: { status: fully ? "RECEIVED" : "PART_RECEIVED" },
    });
    return receipt;
  });
}

async function openPeriod(tx: Parameters<Parameters<typeof withTenant>[1]>[0], on: Date) {
  const period = await tx.accountingPeriod.findFirst({
    where: { status: { in: ["OPEN", "SOFT_CLOSED"] }, startsOn: { lte: on }, endsOn: { gte: on } },
  });
  if (!period) throw new AccessError("that date is not in an open month", "PERIOD");
  return period;
}

export async function recordInvoice(
  ctx: TenantContext,
  input: {
    purchaseOrderId: string;
    invoiceNumber: string;
    invoiceDate: string;
    quantity: string;
    rateRupees: string;
    intraState: boolean;
    source?: "INTERNAL" | "VENDOR_PORTAL";
  },
) {
  const portal = ctx.role === "VENDOR";
  if (!portal) assertBuy(ctx.role);
  if (portal && !ctx.partyId) throw new AccessError("this vendor login is not linked to a party", "FORBIDDEN");
  const quantity = parseQuantity(input.quantity);
  const rate = parseRateRupees(input.rateRupees);
  const supply = input.intraState ? "INTRA_STATE" : "INTER_STATE";
  const math = invoiceLineMath({ quantity, rateRupees: rate, supply, ...GST });

  return withTenant(ctx, async (tx) => {
    const order = await tx.purchaseOrder.findFirst({
      where: { id: input.purchaseOrderId, deletedAt: null },
      include: { lines: true, project: true },
    });
    if (!order || !order.lines[0]) throw new AccessError("that order is not in this firm", "TENANT");
    if (portal && order.vendorPartyId !== ctx.partyId) {
      throw new AccessError("that order is not for this vendor", "TENANT");
    }
    const section = await tx.tdsSection.findUnique({ where: { code: "194C" } });
    if (!section) throw new AccessError("the firm needs TDS section 194C before a bill can be saved", "FORBIDDEN");
    const invoiceDate = day(input.invoiceDate);
    const yearStart = invoiceDate.getUTCMonth() >= 3
      ? new Date(Date.UTC(invoiceDate.getUTCFullYear(), 3, 1))
      : new Date(Date.UTC(invoiceDate.getUTCFullYear() - 1, 3, 1));
    const earlier = await tx.vendorInvoice.findMany({
      where: {
        vendorPartyId: order.vendorPartyId,
        tdsSectionId: section.id,
        deletedAt: null,
        status: { notIn: ["DRAFT", "REJECTED", "VOID"] },
        invoiceDate: { gte: yearStart, lte: invoiceDate },
      },
    });
    const ytd = earlier.reduce((sum, row) => sum + row.taxablePaise, 0n);
    const ratePercent = section.ratePercent.toString();
    const tds = tdsPaise({
      taxablePaise: math.taxablePaise,
      ratePercent,
      thresholdPaise: section.thresholdPaise,
      ytdTaxableBeforePaise: ytd,
    });
    const totals = invoiceTotals([math], tds);
    const number = input.invoiceNumber.trim();
    const normalized = normalizeInvoiceNumber(number);
    const fingerprint = invoiceFingerprint({
      vendorPartyId: order.vendorPartyId,
      invoiceNumber: number,
      invoiceDate: input.invoiceDate,
      totalPaise: totals.totalPaise,
    });
    const clash = await tx.vendorInvoice.findFirst({
      where: {
        vendorPartyId: order.vendorPartyId,
        OR: [{ normalizedInvoiceNumber: normalized }, { fingerprint }],
        deletedAt: null,
      },
    });
    if (clash) throw new AccessError("that invoice number is already on file for this vendor", "FORBIDDEN");
    const invoice = await tx.vendorInvoice.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: order.projectId,
        vendorPartyId: order.vendorPartyId,
        purchaseOrderId: order.id,
        tdsSectionId: section.id,
        invoiceNumber: number,
        normalizedInvoiceNumber: normalized,
        fingerprint,
        invoiceDate,
        status: "SUBMITTED",
        source: portal ? "VENDOR_PORTAL" : "INTERNAL",
        expectsGoods: true,
        supplyType: supply,
        placeOfSupplyStateCode: order.project.stateCode ?? "36",
        taxablePaise: totals.taxablePaise,
        cgstPaise: totals.cgstPaise,
        sgstPaise: totals.sgstPaise,
        igstPaise: totals.igstPaise,
        cessPaise: totals.cessPaise,
        totalPaise: totals.totalPaise,
        tdsPaise: totals.tdsPaise,
        netPayablePaise: totals.netPayablePaise,
        createdById: ctx.userId,
      },
    });
    await tx.vendorInvoiceLine.create({
      data: {
        organizationId: ctx.organizationId,
        invoiceId: invoice.id,
        purchaseOrderLineId: order.lines[0].id,
        materialId: order.lines[0].materialId,
        description: order.lines[0].description,
        quantity,
        rateRupees: rate,
        taxablePaise: math.taxablePaise,
        cgstPercent: supply === "INTRA_STATE" ? GST.cgstPercent : "0",
        sgstPercent: supply === "INTRA_STATE" ? GST.sgstPercent : "0",
        igstPercent: supply === "INTER_STATE" ? GST.igstPercent : "0",
        cgstPaise: math.gst.cgstPaise,
        sgstPaise: math.gst.sgstPaise,
        igstPaise: math.gst.igstPaise,
        cessPaise: math.gst.cessPaise,
      },
    });
    const body = `Invoice ${number} ${totals.totalPaise.toString()}`;
    await tx.document.create({
      data: {
        organizationId: ctx.organizationId,
        uploadedById: ctx.userId,
        entityType: "VENDOR_INVOICE",
        entityId: invoice.id,
        fileName: `${normalized}.txt`,
        mimeType: "text/plain",
        byteSize: Buffer.byteLength(body),
        storageKey: `local/invoice/${invoice.id}`,
        sha256: sha256Hex(body),
        ocrStatus: "SKIPPED",
      },
    });
    return invoice;
  });
}

export async function matchInvoice(ctx: TenantContext, invoiceId: string) {
  assertBuy(ctx.role);
  return withTenant(ctx, async (tx) => {
    const invoice = await tx.vendorInvoice.findFirst({
      where: { id: invoiceId, deletedAt: null },
      include: { lines: true },
    });
    if (!invoice || !invoice.lines[0]) throw new AccessError("that bill is not in this firm", "TENANT");
    const line = invoice.lines[0];
    const poLine = line.purchaseOrderLineId
      ? await tx.purchaseOrderLine.findUnique({ where: { id: line.purchaseOrderLineId } })
      : null;
    const grnLine = poLine
      ? await tx.goodsReceiptLine.findFirst({
          where: { purchaseOrderLineId: poLine.id, goodsReceipt: { status: "POSTED", deletedAt: null } },
        })
      : null;
    const verdict = matchLine({
      invoiceQty: line.quantity.toString(),
      invoiceRateRupees: line.rateRupees.toString(),
      poQty: poLine?.quantity.toString() ?? null,
      poRateRupees: poLine?.rateRupees.toString() ?? null,
      grnAcceptedQty: grnLine?.acceptedQuantity.toString() ?? null,
    });
    const status = matchHeader([verdict]);
    const existing = await tx.threeWayMatch.findUnique({ where: { vendorInvoiceId: invoice.id } });
    if (existing) throw new AccessError("this bill was already matched", "FORBIDDEN");
    const match = await tx.threeWayMatch.create({
      data: {
        organizationId: ctx.organizationId,
        vendorInvoiceId: invoice.id,
        purchaseOrderId: invoice.purchaseOrderId,
        status,
        matchedById: ctx.userId,
      },
    });
    await tx.threeWayMatchLine.create({
      data: {
        organizationId: ctx.organizationId,
        matchId: match.id,
        invoiceLineId: line.id,
        poLineId: poLine?.id,
        grnLineId: grnLine?.id,
        invoiceQty: line.quantity,
        poQty: poLine?.quantity,
        grnQty: grnLine?.acceptedQuantity,
        invoiceRateRupees: line.rateRupees,
        poRateRupees: poLine?.rateRupees,
        status: verdict,
      },
    });
    if (status === "MATCHED") {
      await tx.vendorInvoice.update({ where: { id: invoice.id }, data: { status: "MATCHED" } });
    }
    return match;
  });
}

async function account(tx: Parameters<Parameters<typeof withTenant>[1]>[0], code: string) {
  const row = await tx.glAccount.findFirst({ where: { code, deletedAt: null } });
  if (!row) throw new AccessError(`the books need account ${code}`, "FORBIDDEN");
  return row;
}

export async function postInvoice(ctx: TenantContext, invoiceId: string) {
  assertPay(ctx.role);
  const prepared = await withTenant(ctx, async (tx) => {
    const invoice = await tx.vendorInvoice.findFirst({
      where: { id: invoiceId, deletedAt: null },
      include: { match: true },
    });
    if (!invoice) throw new AccessError("that bill is not in this firm", "TENANT");
    if (invoice.journalEntryId) throw new AccessError("this bill is already on the books", "FORBIDDEN");
    if (invoice.match?.status !== "MATCHED") {
      throw new AccessError("match the bill to the order and the goods before it goes on the books", "FORBIDDEN");
    }
    const period = await openPeriod(tx, invoice.invoiceDate);
    const costs = await account(tx, "5000");
    const gst = await account(tx, "1400");
    const payable = await account(tx, "2200");
    const tds = await account(tx, "2300");
    return { invoice, periodId: period.id, costs: costs.id, gst: gst.id, payable: payable.id, tds: tds.id };
  });
  const gstPaise = prepared.invoice.cgstPaise + prepared.invoice.sgstPaise + prepared.invoice.igstPaise + prepared.invoice.cessPaise;
  const lines = [
    { glAccountId: prepared.costs, debitPaise: prepared.invoice.taxablePaise, creditPaise: 0n, projectId: prepared.invoice.projectId },
    { glAccountId: prepared.payable, debitPaise: 0n, creditPaise: prepared.invoice.netPayablePaise, projectId: prepared.invoice.projectId },
  ];
  if (gstPaise > 0n) {
    lines.splice(1, 0, { glAccountId: prepared.gst, debitPaise: gstPaise, creditPaise: 0n, projectId: prepared.invoice.projectId });
  }
  if (prepared.invoice.tdsPaise > 0n) {
    lines.push({ glAccountId: prepared.tds, debitPaise: 0n, creditPaise: prepared.invoice.tdsPaise, projectId: prepared.invoice.projectId });
  }
  const entry = await postJournal(ctx, {
    periodId: prepared.periodId,
    entryDate: prepared.invoice.invoiceDate,
    narration: `Vendor bill ${prepared.invoice.invoiceNumber}`,
    source: "VENDOR_INVOICE",
    sourceId: prepared.invoice.id,
    lines,
  });
  return withTenant(ctx, (tx) =>
    tx.vendorInvoice.update({
      where: { id: prepared.invoice.id },
      data: { status: "APPROVED", journalEntryId: entry.id },
    }),
  );
}

export async function payInvoice(
  ctx: TenantContext,
  input: { invoiceId: string; bankAccountId: string; paidOn: string; reference: string },
) {
  assertPay(ctx.role);
  const draft = await withTenant(ctx, async (tx) => {
    const invoice = await tx.vendorInvoice.findFirst({ where: { id: input.invoiceId, deletedAt: null } });
    if (!invoice?.journalEntryId) throw new AccessError("put the bill on the books before paying it", "FORBIDDEN");
    if (invoice.status === "PAID") throw new AccessError("this bill is already paid", "FORBIDDEN");
    const bank = await tx.bankAccount.findFirst({ where: { id: input.bankAccountId, deletedAt: null } });
    if (!bank) throw new AccessError("that bank account is not in this firm", "TENANT");
    const document = await tx.document.findFirst({
      where: { entityType: "VENDOR_INVOICE", entityId: invoice.id, deletedAt: null },
    });
    if (!document) throw new AccessError("the payment needs the bill as its source document", "FORBIDDEN");
    await openPeriod(tx, day(input.paidOn));
    const payment = await tx.payment.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: invoice.projectId,
        partyId: invoice.vendorPartyId,
        bankAccountId: bank.id,
        preparedById: ctx.userId,
        purpose: "VENDOR_INVOICE",
        status: "DRAFT",
        paymentDate: day(input.paidOn),
        channel: bank.isCash ? "CASH" : "NEFT",
        instrumentReference: input.reference.trim() || null,
        amountPaise: invoice.netPayablePaise,
      },
    });
    await tx.paymentAllocation.create({
      data: {
        organizationId: ctx.organizationId,
        paymentId: payment.id,
        amountPaise: invoice.netPayablePaise,
        vendorInvoiceId: invoice.id,
      },
    });
    await tx.paymentSourceLink.create({
      data: { organizationId: ctx.organizationId, paymentId: payment.id, documentId: document.id },
    });
    return { payment, invoice, bankGl: bank.glAccountId };
  });

  const approval = await submitApproval(ctx, {
    entityType: "PAYMENT",
    entityId: draft.payment.id,
    amountPaise: draft.payment.amountPaise,
  });
  await withTenant(ctx, (tx) =>
    tx.payment.update({
      where: { id: draft.payment.id },
      data: { approvalRequestId: approval.id, status: approval.status === "APPROVED" ? "APPROVED" : "SUBMITTED" },
    }),
  );
  if (approval.status !== "APPROVED") return { paymentId: draft.payment.id, waiting: true };
  await settlePayment(ctx, draft.payment.id);
  return { paymentId: draft.payment.id, waiting: false };
}

export async function decideVendorPayment(
  ctx: TenantContext,
  input: { requestId: string; decision: "APPROVED" | "REJECTED"; comment?: string },
) {
  assertPay(ctx.role);
  const request = await decideApproval(ctx, input);
  const payment = await withTenant(ctx, (tx) =>
    tx.payment.findFirst({ where: { approvalRequestId: request.id, deletedAt: null } }),
  );
  if (!payment) return request;
  if (request.status === "REJECTED") {
    await withTenant(ctx, (tx) => tx.payment.update({ where: { id: payment.id }, data: { status: "VOID" } }));
    return request;
  }
  if (request.status === "APPROVED") {
    await withTenant(ctx, (tx) => tx.payment.update({ where: { id: payment.id }, data: { status: "APPROVED" } }));
    await settlePayment(ctx, payment.id);
  }
  return request;
}

async function settlePayment(ctx: TenantContext, paymentId: string) {
  const ready = await withTenant(ctx, async (tx) => {
    const payment = await tx.payment.findFirst({
      where: { id: paymentId, deletedAt: null },
      include: { bankAccount: true, allocations: true },
    });
    if (!payment?.bankAccount || payment.status === "PAID") return null;
    if (payment.status !== "APPROVED") throw new AccessError("this payment is still waiting for approval", "APPROVAL");
    const period = await openPeriod(tx, payment.paymentDate);
    const payable = await account(tx, "2200");
    return { payment, periodId: period.id, payableId: payable.id, bankGl: payment.bankAccount.glAccountId };
  });
  if (!ready) return;
  const entry = await postJournal(ctx, {
    periodId: ready.periodId,
    entryDate: ready.payment.paymentDate,
    narration: `Paid vendor ${ready.payment.instrumentReference ?? ready.payment.id}`,
    source: "PAYMENT",
    sourceId: ready.payment.id,
    lines: [
      { glAccountId: ready.payableId, debitPaise: ready.payment.amountPaise, creditPaise: 0n, projectId: ready.payment.projectId },
      { glAccountId: ready.bankGl, debitPaise: 0n, creditPaise: ready.payment.amountPaise, projectId: ready.payment.projectId },
    ],
  });
  await withTenant(ctx, async (tx) => {
    await tx.payment.update({
      where: { id: ready.payment.id },
      data: { status: "PAID", journalEntryId: entry.id },
    });
    const invoiceId = ready.payment.allocations[0]?.vendorInvoiceId;
    if (invoiceId) await tx.vendorInvoice.update({ where: { id: invoiceId }, data: { status: "PAID" } });
  });
}

export async function listInvoices(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const rows = await tx.vendorInvoice.findMany({
      where: { deletedAt: null },
      orderBy: { invoiceDate: "desc" },
      include: { vendor: true, match: true },
    });
    return rows.map((row) => ({
      id: row.id,
      number: row.invoiceNumber,
      vendor: row.vendor.displayName,
      status: row.status,
      match: row.match?.status ?? "Not matched",
      total: formatInrFromPaise(row.totalPaise),
      net: formatInrFromPaise(row.netPayablePaise),
    }));
  });
}

export async function getInvoice(ctx: TenantContext, invoiceId: string) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const invoice = await tx.vendorInvoice.findFirst({
      where: { id: invoiceId, deletedAt: null },
      include: { vendor: true, match: true, lines: true, purchaseOrder: true },
    });
    if (!invoice) throw new AccessError("that bill is not in this firm", "TENANT");
    const payment = await tx.payment.findFirst({
      where: { allocations: { some: { vendorInvoiceId: invoice.id } }, deletedAt: null },
      include: { approvalRequest: true },
    });
    return {
      id: invoice.id,
      number: invoice.invoiceNumber,
      vendor: invoice.vendor.displayName,
      status: invoice.status,
      match: invoice.match?.status ?? null,
      taxable: formatInrFromPaise(invoice.taxablePaise),
      gst: formatInrFromPaise(invoice.cgstPaise + invoice.sgstPaise + invoice.igstPaise),
      tds: formatInrFromPaise(invoice.tdsPaise),
      total: formatInrFromPaise(invoice.totalPaise),
      net: formatInrFromPaise(invoice.netPayablePaise),
      netPaise: invoice.netPayablePaise,
      order: invoice.purchaseOrder?.poNumber ?? "",
      paymentStatus: payment?.status ?? null,
      approvalId: payment?.approvalRequestId ?? null,
      approvalStatus: payment?.approvalRequest?.status ?? null,
    };
  });
}

export async function listBanks(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, (tx) => tx.bankAccount.findMany({ where: { deletedAt: null }, orderBy: { displayName: "asc" } }));
}

export async function vendorPortal(ctx: TenantContext) {
  if (ctx.role !== "VENDOR" || !ctx.partyId) throw new AccessError("this page is for a vendor login", "FORBIDDEN");
  return withTenant(ctx, async (tx) => {
    const party = await tx.party.findFirst({ where: { id: ctx.partyId ?? "", deletedAt: null } });
    const orders = await tx.purchaseOrder.findMany({
      where: { vendorPartyId: ctx.partyId ?? "", deletedAt: null },
      orderBy: { poDate: "desc" },
      include: { lines: true },
    });
    const invoices = await tx.vendorInvoice.findMany({
      where: { vendorPartyId: ctx.partyId ?? "", deletedAt: null },
      orderBy: { invoiceDate: "desc" },
    });
    const payments = await tx.payment.findMany({
      where: { partyId: ctx.partyId ?? "", deletedAt: null },
      orderBy: { paymentDate: "desc" },
    });
    return {
      name: party?.displayName ?? "Vendor",
      orders: orders.map((order) => ({
        id: order.id,
        number: order.poNumber,
        line: order.lines[0] ? `${order.lines[0].quantity.toString()} at ₹${order.lines[0].rateRupees.toString()}` : "",
      })),
      invoices: invoices.map((invoice) => ({
        id: invoice.id,
        number: invoice.invoiceNumber,
        status: invoice.status,
        net: formatInrFromPaise(invoice.netPayablePaise),
      })),
      payments: payments.map((payment) => ({
        id: payment.id,
        status: payment.status,
        amount: formatInrFromPaise(payment.amountPaise),
        date: payment.paymentDate.toISOString().slice(0, 10),
      })),
    };
  });
}

export function canBuy(role: MembershipRole): boolean {
  return BUY.has(role);
}
export function canSite(role: MembershipRole): boolean {
  return SITE.has(role);
}
export function canPay(role: MembershipRole): boolean {
  return PAY.has(role);
}
