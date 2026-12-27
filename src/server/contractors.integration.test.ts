import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, describe, it } from "node:test";

import type { MembershipRole } from "@prisma/client";

import { GENESIS_HASH } from "@/lib/integrity/hash";
import { defaultPaymentBands } from "./approval-rules";
import {
  addContractor,
  addWorker,
  checkMeasurement,
  createRaBill,
  createWorkOrder,
  markAttendance,
  postRaBill,
  recordMeasurement,
} from "./contractors";
import { disconnectDatabases, ownerDb } from "./db";
import { addAccount } from "./finance";
import type { TenantContext } from "./tenant";

function context(organizationId: string, userId: string, role: MembershipRole): TenantContext {
  return {
    organizationId,
    userId,
    role,
    partyId: null,
    ipAddress: "203.0.113.80",
    userAgent: "SiteLedgerContractors/1",
    deviceId: null,
    requestId: "req-contractors",
  };
}

describe("contractors and wages", () => {
  after(async () => {
    await disconnectDatabases();
  });

  it("bills checked work, holds retention, and pays a half day with overtime", async () => {
    const slug = `work-${randomUUID().slice(0, 8)}`;
    const org = await ownerDb.organization.create({
      data: { slug, legalName: `${slug} Developers`, displayName: slug, stateCode: "36" },
    });
    await ownerDb.chainHead.createMany({
      data: ["JOURNAL", "STOCK", "SHARE", "AUDIT"].map((chain) => ({
        organizationId: org.id,
        chain: chain as "JOURNAL" | "STOCK" | "SHARE" | "AUDIT",
        lastHash: GENESIS_HASH,
        lastSequence: 0,
      })),
    });
    async function member(role: MembershipRole) {
      const user = await ownerDb.user.create({
        data: { email: `${role.toLowerCase()}.${randomUUID().slice(0, 8)}@${slug}.example`, name: role },
      });
      await ownerDb.membership.create({ data: { organizationId: org.id, userId: user.id, role } });
      return { user, ctx: context(org.id, user.id, role) };
    }
    const finance = await member("FINANCE");
    const manager = await member("PROJECT_MANAGER");
    const engineer = await member("SITE_ENGINEER");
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
    await ownerDb.accountingPeriod.create({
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
      { code: "1400", name: "GST input", accountType: "ASSET" as const, normalBalance: "DEBIT" as const },
      { code: "1600", name: "Advances", accountType: "ASSET" as const, normalBalance: "DEBIT" as const },
      { code: "2300", name: "TDS", accountType: "LIABILITY" as const, normalBalance: "CREDIT" as const },
      { code: "2500", name: "Retention", accountType: "LIABILITY" as const, normalBalance: "CREDIT" as const },
      { code: "2600", name: "Contractors", accountType: "LIABILITY" as const, normalBalance: "CREDIT" as const },
      { code: "5000", name: "Site costs", accountType: "EXPENSE" as const, normalBalance: "DEBIT" as const },
    ]) {
      await addAccount(finance.ctx, account);
    }
    const contractor = await addContractor(manager.ctx, "Deccan Blockwork", "5");
    const order = await createWorkOrder(manager.ctx, {
      projectId: project.id,
      contractorPartyId: contractor.id,
      title: "Blockwork",
      quantity: "1000",
      rateRupees: "100",
      uom: "sqft",
    });
    const measurement = await recordMeasurement(engineer.ctx, {
      workOrderId: order.id,
      quantity: "200",
      measuredOn: "2026-04-24",
      locationNote: "Ground floor",
    });
    await checkMeasurement(manager.ctx, measurement.id);
    const bill = await createRaBill(manager.ctx, { workOrderId: order.id, periodEnd: "2026-04-25" });
    assert.equal(bill.grossPaise, 2_000_000n);
    assert.equal(bill.retentionPaise, 100_000n);
    assert.equal(bill.tdsPaise, 0n);
    assert.equal(bill.netPayablePaise, 2_000_000n + 360_000n - 100_000n);
    await postRaBill(finance.ctx, bill.id);
    const posted = await ownerDb.raBill.findUniqueOrThrow({
      where: { id: bill.id },
      include: { journalEntry: { include: { lines: true } } },
    });
    const debit = posted.journalEntry?.lines.reduce((sum, line) => sum + line.debitPaise, 0n);
    const credit = posted.journalEntry?.lines.reduce((sum, line) => sum + line.creditPaise, 0n);
    assert.equal(debit, credit);
    assert.equal(debit, 2_360_000n);

    const worker = await addWorker(engineer.ctx, { name: "Farhan Ali", rupees: "800", contractorPartyId: contractor.id });
    const attendance = await markAttendance(engineer.ctx, {
      projectId: project.id,
      workerId: worker.id,
      workDate: "2026-04-24",
      status: "HALF_DAY",
      overtimeHours: "2",
    });
    assert.equal(attendance.wagePaise, 60_000n);
  });
});
