import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, describe, it } from "node:test";

import type { MembershipRole } from "@prisma/client";

import { GENESIS_HASH } from "@/lib/integrity/hash";

import { disconnectDatabases, ownerDb } from "./db";
import { addAccount, addBankAccount } from "./finance";
import { lockPeriod, softClosePeriod } from "./periods";
import { bookFlat, raiseDemand, recordReceipt } from "./sales";
import { customerDuesPaise } from "@/lib/money/schedule";
import type { TenantContext } from "./tenant";

const CHAINS = ["JOURNAL", "STOCK", "SHARE", "AUDIT"] as const;

function context(input: { organizationId: string; userId: string; role: MembershipRole }): TenantContext {
  return {
    organizationId: input.organizationId,
    userId: input.userId,
    role: input.role,
    partyId: null,
    ipAddress: "203.0.113.40",
    userAgent: "SiteLedgerSales/1",
    deviceId: null,
    requestId: "req-sales",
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

describe("sales bookings and receipts", () => {
  after(async () => {
    await disconnectDatabases();
  });

  it("books a flat once, then posts a receipt that balances and reduces what is owed", async () => {
    const slug = `sale-${randomUUID().slice(0, 8)}`;
    const org = await ownerDb.organization.create({
      data: { slug, legalName: `${slug} Developers`, displayName: slug, stateCode: "36" },
    });
    await ownerDb.chainHead.createMany({
      data: CHAINS.map((chain) => ({ organizationId: org.id, chain, lastHash: GENESIS_HASH, lastSequence: 0 })),
    });
    async function member(role: MembershipRole) {
      const user = await ownerDb.user.create({
        data: { email: `${role.toLowerCase()}.${randomUUID().slice(0, 8)}@${slug}.example`, name: role },
      });
      await ownerDb.membership.create({ data: { organizationId: org.id, userId: user.id, role } });
      return { user, ctx: context({ organizationId: org.id, userId: user.id, role }) };
    }
    const sales = await member("SALES");
    const finance = await member("FINANCE");
    const auditor = await member("AUDITOR");
    const project = await ownerDb.project.create({
      data: { organizationId: org.id, code: "PLOT", name: "Plot One", stateCode: "36" },
    });
    await ownerDb.projectAssignment.create({
      data: { organizationId: org.id, projectId: project.id, userId: sales.user.id },
    });
    const unit = await ownerDb.unit.create({
      data: { organizationId: org.id, projectId: project.id, flatNumber: "B-01" },
    });
    const other = await ownerDb.unit.create({
      data: { organizationId: org.id, projectId: project.id, flatNumber: "B-02" },
    });
    const year = await ownerDb.fiscalYear.create({
      data: {
        organizationId: org.id,
        name: "FY",
        startsOn: new Date("2026-04-01T00:00:00.000Z"),
        endsOn: new Date("2027-03-31T00:00:00.000Z"),
      },
    });
    await ownerDb.accountingPeriod.create({
      data: {
        organizationId: org.id,
        fiscalYearId: year.id,
        name: "April",
        startsOn: new Date("2026-04-01T00:00:00.000Z"),
        endsOn: new Date("2026-04-30T00:00:00.000Z"),
      },
    });
    const cash = await addAccount(finance.ctx, {
      code: "1000",
      name: "Cash box",
      accountType: "ASSET",
      normalBalance: "DEBIT",
    });
    await addAccount(finance.ctx, {
      code: "2100",
      name: "Customer advances",
      accountType: "LIABILITY",
      normalBalance: "CREDIT",
    });
    const bank = await addBankAccount(finance.ctx, {
      glAccountId: cash.id,
      displayName: "Cash box",
      bankName: "",
      accountNumber: "",
      ifsc: "",
      isCash: true,
    });
    const lead = await ownerDb.lead.create({
      data: { organizationId: org.id, projectId: project.id, name: "Meera Iyer", assignedToId: sales.user.id },
    });
    const booking = await bookFlat(sales.ctx, {
      leadId: lead.id,
      unitId: unit.id,
      buyerName: "Meera Iyer",
      baseRupees: "100000",
      chargesRupees: "0",
      intraState: true,
    });
    const bookedUnit = await ownerDb.unit.findUniqueOrThrow({ where: { id: unit.id } });
    assert.equal(bookedUnit.status, "BOOKED");
    const again = await messageOf(() =>
      bookFlat(sales.ctx, {
        leadId: lead.id,
        unitId: unit.id,
        buyerName: "Someone Else",
        baseRupees: "100000",
        chargesRupees: "0",
        intraState: true,
      }),
    );
    assert.match(again, /already has a booking/);
    const auditorBook = await messageOf(() =>
      bookFlat(auditor.ctx, {
        leadId: lead.id,
        unitId: other.id,
        buyerName: "Auditor",
        baseRupees: "100000",
        chargesRupees: "0",
        intraState: true,
      }),
    );
    assert.match(auditorBook, /cannot create a lead or a booking/);
    const salesReceipt = await messageOf(() =>
      recordReceipt(sales.ctx, {
        bookingId: booking.id,
        bankAccountId: bank.id,
        rupees: "1000",
        buyerTdsRupees: "",
        receivedOn: "2026-04-10",
        reference: "CASH1",
      }),
    );
    assert.match(salesReceipt, /only finance/);

    const first = await ownerDb.demandScheduleItem.findFirstOrThrow({
      where: { bookingId: booking.id, sortOrder: 1 },
    });
    await raiseDemand(sales.ctx, first.id);
    await recordReceipt(finance.ctx, {
      bookingId: booking.id,
      bankAccountId: bank.id,
      rupees: "5000",
      buyerTdsRupees: "100",
      receivedOn: "2026-04-10",
      reference: "NEFT1",
    });
    const receipt = await ownerDb.receipt.findFirstOrThrow({
      where: { bookingId: booking.id, status: "POSTED" },
      include: { journalEntry: { include: { lines: true } } },
    });
    const debit = receipt.journalEntry?.lines.reduce((sum, line) => sum + line.debitPaise, 0n);
    const credit = receipt.journalEntry?.lines.reduce((sum, line) => sum + line.creditPaise, 0n);
    assert.equal(debit, 500_000n);
    assert.equal(credit, 500_000n);
    const dues = customerDuesPaise({
      demandsPaise: first.totalPaise,
      receiptCashPaise: receipt.amountPaise,
      buyerTdsPaise: receipt.buyerTdsPaise,
    });
    assert.equal(dues, first.totalPaise - 500_000n - 10_000n);
    const period = await ownerDb.accountingPeriod.findFirstOrThrow({ where: { organizationId: org.id } });
    await softClosePeriod(finance.ctx, period.id, "Month is done");
    await lockPeriod(finance.ctx, period.id, "Books are closed");
    const locked = await messageOf(() =>
      recordReceipt(finance.ctx, {
        bookingId: booking.id,
        bankAccountId: bank.id,
        rupees: "100",
        buyerTdsRupees: "",
        receivedOn: "2026-04-12",
        reference: "LATE",
      }),
    );
    assert.match(locked, /locked|not in an open month/);
    const audit = await ownerDb.auditEvent.findFirst({
      where: { entityId: booking.id, action: "CREATE" },
    });
    assert.equal(audit?.actorId, sales.user.id);
  });
});
