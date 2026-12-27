import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, describe, it } from "node:test";

import type { MembershipRole } from "@prisma/client";

import { GENESIS_HASH } from "@/lib/integrity/hash";
import { defaultPaymentBands } from "./approval-rules";
import { disconnectDatabases, ownerDb } from "./db";
import { addAccount, addBankAccount } from "./finance";
import { lockPeriod, softClosePeriod } from "./periods";
import type { TenantContext } from "./tenant";
import {
  addQuote,
  addVendor,
  chooseQuote,
  decideVendorPayment,
  ensureCement,
  matchInvoice,
  payInvoice,
  postInvoice,
  raiseIndent,
  receiveGoods,
  recordInvoice,
} from "./vendors";

const CHAINS = ["JOURNAL", "STOCK", "SHARE", "AUDIT"] as const;

function context(input: { organizationId: string; userId: string; role: MembershipRole; partyId?: string | null }): TenantContext {
  return {
    organizationId: input.organizationId,
    userId: input.userId,
    role: input.role,
    partyId: input.partyId ?? null,
    ipAddress: "203.0.113.50",
    userAgent: "SiteLedgerVendors/1",
    deviceId: null,
    requestId: "req-vendors",
  };
}

async function messageOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected the call to fail");
}

describe("vendors, bills, and payments", () => {
  after(async () => {
    await disconnectDatabases();
  });

  it("matches a bill, posts a balanced journal, and pays only after approval", async () => {
    const slug = `buy-${randomUUID().slice(0, 8)}`;
    const org = await ownerDb.organization.create({
      data: { slug, legalName: `${slug} Developers`, displayName: slug, stateCode: "36" },
    });
    await ownerDb.chainHead.createMany({
      data: CHAINS.map((chain) => ({ organizationId: org.id, chain, lastHash: GENESIS_HASH, lastSequence: 0 })),
    });
    async function member(role: MembershipRole, partyId?: string) {
      const user = await ownerDb.user.create({
        data: { email: `${role.toLowerCase()}.${randomUUID().slice(0, 8)}@${slug}.example`, name: role },
      });
      await ownerDb.membership.create({
        data: { organizationId: org.id, userId: user.id, role, partyId: partyId ?? null },
      });
      return { user, ctx: context({ organizationId: org.id, userId: user.id, role, partyId }) };
    }
    const owner = await member("OWNER");
    const finance = await member("FINANCE");
    const checker = await member("FINANCE");
    const manager = await member("PROJECT_MANAGER");
    const engineer = await member("SITE_ENGINEER");
    const auditor = await member("AUDITOR");
    const project = await ownerDb.project.create({
      data: { organizationId: org.id, code: "SITE", name: "Site One", stateCode: "36" },
    });
    await ownerDb.projectAssignment.createMany({
      data: [
        { organizationId: org.id, projectId: project.id, userId: manager.user.id },
        { organizationId: org.id, projectId: project.id, userId: engineer.user.id },
      ],
    });
    const year = await ownerDb.fiscalYear.create({
      data: {
        organizationId: org.id,
        name: "FY",
        startsOn: new Date("2026-04-01T00:00:00.000Z"),
        endsOn: new Date("2027-03-31T00:00:00.000Z"),
      },
    });
    const period = await ownerDb.accountingPeriod.create({
      data: {
        organizationId: org.id,
        fiscalYearId: year.id,
        name: "April",
        startsOn: new Date("2026-04-01T00:00:00.000Z"),
        endsOn: new Date("2026-04-30T00:00:00.000Z"),
      },
    });
    for (const band of defaultPaymentBands()) {
      await ownerDb.approvalPolicy.create({
        data: {
          organizationId: org.id,
          entityType: "PAYMENT",
          minAmountPaise: band.minAmountPaise,
          maxAmountPaise: band.maxAmountPaise,
          stepOrder: band.stepOrder,
          approverRole: band.approverRole,
          autoApprove: band.autoApprove,
          plainLanguage: band.plainLanguage,
        },
      });
    }
    await ownerDb.tdsSection.upsert({
      where: { code: "194C" },
      update: {},
      create: { code: "194C", description: "Contractor", ratePercent: "2", thresholdPaise: 3_000_000n },
    });
    for (const account of [
      { code: "1000", name: "Cash box", accountType: "ASSET" as const, normalBalance: "DEBIT" as const },
      { code: "1400", name: "GST input", accountType: "ASSET" as const, normalBalance: "DEBIT" as const },
      { code: "2200", name: "Vendors", accountType: "LIABILITY" as const, normalBalance: "CREDIT" as const },
      { code: "2300", name: "TDS", accountType: "LIABILITY" as const, normalBalance: "CREDIT" as const },
      { code: "5000", name: "Site costs", accountType: "EXPENSE" as const, normalBalance: "DEBIT" as const },
    ]) {
      await addAccount(finance.ctx, account);
    }
    const cash = await ownerDb.glAccount.findFirstOrThrow({ where: { organizationId: org.id, code: "1000" } });
    const bank = await addBankAccount(finance.ctx, {
      glAccountId: cash.id,
      displayName: "Cash box",
      bankName: "",
      accountNumber: "",
      ifsc: "",
      isCash: true,
    });

    const auditorAdd = await messageOf(() =>
      addVendor(auditor.ctx, {
        name: "Nope",
        pan: "ABCDE1234F",
        gstin: "36AAAAA0000A1Z3",
        phone: "9800011122",
        bankName: "Example Bank",
        accountNumber: "1234567890",
        ifsc: "EXMP0000001",
        related: false,
        kycNote: "Checked papers",
      }),
    );
    assert.match(auditorAdd, /can buy/);

    const vendor = await addVendor(manager.ctx, {
      name: "Kaveri Cement",
      pan: "KAVRC1234A",
      gstin: "36AAAAA0000A1Z3",
      phone: "9800011122",
      bankName: "Example Bank",
      accountNumber: "1234567890",
      ifsc: "EXMP0000001",
      related: false,
      kycNote: "PAN and GSTIN checked",
    });
    const ready = await ensureCement(manager.ctx, project.id);
    const indent = await raiseIndent(manager.ctx, {
      projectId: project.id,
      materialId: ready.material.id,
      quantity: "100",
      neededOn: "2026-04-18",
    });
    await addQuote(manager.ctx, {
      indentId: indent.id,
      vendorPartyId: vendor.id,
      rateRupees: "400",
      quoteDate: "2026-04-12",
    });
    const quote = await ownerDb.vendorQuote.findFirstOrThrow({ where: { indentId: indent.id } });
    const order = await chooseQuote(manager.ctx, {
      indentId: indent.id,
      quoteId: quote.id,
      reason: "Only quote that can deliver",
    });
    await receiveGoods(engineer.ctx, {
      purchaseOrderId: order.id,
      receivedOn: "2026-04-16",
      acceptedQuantity: "100",
    });
    const stock = await ownerDb.stockLedgerEntry.findFirstOrThrow({ where: { organizationId: org.id } });
    assert.equal(stock.valuePaise, 4_000_000n);
    assert.equal(stock.quantity.toString(), "100");

    const invoice = await recordInvoice(finance.ctx, {
      purchaseOrderId: order.id,
      invoiceNumber: "KC 1001",
      invoiceDate: "2026-04-17",
      quantity: "100",
      rateRupees: "400",
      intraState: true,
    });
    assert.equal(invoice.totalPaise, 4_720_000n);
    assert.equal(invoice.tdsPaise, 80_000n);
    assert.equal(invoice.netPayablePaise, 4_640_000n);
    const duplicate = await messageOf(() =>
      recordInvoice(finance.ctx, {
        purchaseOrderId: order.id,
        invoiceNumber: "KC1001",
        invoiceDate: "2026-04-17",
        quantity: "100",
        rateRupees: "400",
        intraState: true,
      }),
    );
    assert.match(duplicate, /already on file/);

    await matchInvoice(manager.ctx, invoice.id);
    await postInvoice(finance.ctx, invoice.id);
    const posted = await ownerDb.vendorInvoice.findUniqueOrThrow({
      where: { id: invoice.id },
      include: { journalEntry: { include: { lines: true } } },
    });
    const debit = posted.journalEntry?.lines.reduce((sum, line) => sum + line.debitPaise, 0n);
    const credit = posted.journalEntry?.lines.reduce((sum, line) => sum + line.creditPaise, 0n);
    assert.equal(debit, 4_720_000n);
    assert.equal(credit, 4_720_000n);

    const salesPay = await messageOf(() =>
      payInvoice(manager.ctx, {
        invoiceId: invoice.id,
        bankAccountId: bank.id,
        paidOn: "2026-04-20",
        reference: "UTR1",
      }),
    );
    assert.match(salesPay, /only finance/);

    const asked = await payInvoice(finance.ctx, {
      invoiceId: invoice.id,
      bankAccountId: bank.id,
      paidOn: "2026-04-20",
      reference: "UTR1",
    });
    assert.equal(asked.waiting, true);
    const payment = await ownerDb.payment.findUniqueOrThrow({ where: { id: asked.paymentId } });
    const self = await messageOf(() =>
      decideVendorPayment(finance.ctx, { requestId: payment.approvalRequestId!, decision: "APPROVED" }),
    );
    assert.match(self, /own|maker|cannot approve/i);
    await decideVendorPayment(checker.ctx, { requestId: payment.approvalRequestId!, decision: "APPROVED" });
    const paid = await ownerDb.payment.findUniqueOrThrow({
      where: { id: payment.id },
      include: { journalEntry: { include: { lines: true } } },
    });
    assert.equal(paid.status, "PAID");
    const payDebit = paid.journalEntry?.lines.reduce((sum, line) => sum + line.debitPaise, 0n);
    const payCredit = paid.journalEntry?.lines.reduce((sum, line) => sum + line.creditPaise, 0n);
    assert.equal(payDebit, 4_640_000n);
    assert.equal(payCredit, 4_640_000n);

    await softClosePeriod(finance.ctx, period.id, "Month is done");
    await lockPeriod(finance.ctx, period.id, "Books are closed");
    const locked = await messageOf(() =>
      payInvoice(finance.ctx, {
        invoiceId: invoice.id,
        bankAccountId: bank.id,
        paidOn: "2026-04-21",
        reference: "LATE",
      }),
    );
    assert.match(locked, /already paid|locked|not in an open month/);
    const audit = await ownerDb.auditEvent.findFirst({ where: { entityId: invoice.id, action: "CREATE" } });
    assert.equal(audit?.actorId, finance.user.id);
    void owner;
  });
});
