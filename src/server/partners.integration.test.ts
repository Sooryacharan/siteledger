import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, describe, it } from "node:test";

import type { MembershipRole } from "@prisma/client";

import { GENESIS_HASH } from "@/lib/integrity/hash";
import { computeAgreementShare } from "@/lib/money/share";
import { disconnectDatabases, ownerDb } from "./db";
import { addAccount, addBankAccount } from "./finance";
import { addPartner, computeShare, recordContribution, saveAgreement } from "./partners";
import type { TenantContext } from "./tenant";

const CHAINS = ["JOURNAL", "STOCK", "SHARE", "AUDIT"] as const;

function context(organizationId: string, userId: string, role: MembershipRole): TenantContext {
  return {
    organizationId,
    userId,
    role,
    partyId: null,
    ipAddress: "203.0.113.60",
    userAgent: "SiteLedgerPartners/1",
    deviceId: null,
    requestId: "req-partners",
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

describe("partner capital and share", () => {
  after(async () => {
    await disconnectDatabases();
  });

  it("posts capital and splits the project margin by the agreement", async () => {
    const slug = `share-${randomUUID().slice(0, 8)}`;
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
      return { user, ctx: context(org.id, user.id, role) };
    }
    const finance = await member("FINANCE");
    const auditor = await member("AUDITOR");
    const project = await ownerDb.project.create({
      data: { organizationId: org.id, code: "SITE", name: "Site One", stateCode: "36" },
    });
    const unit = await ownerDb.unit.create({
      data: { organizationId: org.id, projectId: project.id, flatNumber: "C-01" },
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
    for (const account of [
      { code: "1100", name: "Bank", accountType: "ASSET" as const, normalBalance: "DEBIT" as const },
      { code: "3100", name: "Partner capital", accountType: "EQUITY" as const, normalBalance: "CREDIT" as const },
      { code: "3900", name: "Profit set aside", accountType: "EQUITY" as const, normalBalance: "DEBIT" as const },
      { code: "2400", name: "Partner loans", accountType: "LIABILITY" as const, normalBalance: "CREDIT" as const },
      { code: "1500", name: "Land", accountType: "ASSET" as const, normalBalance: "DEBIT" as const },
    ]) {
      await addAccount(finance.ctx, account);
    }
    const bankGl = await ownerDb.glAccount.findFirstOrThrow({ where: { organizationId: org.id, code: "1100" } });
    const bank = await addBankAccount(finance.ctx, {
      glAccountId: bankGl.id,
      displayName: "Current account",
      bankName: "Example Bank",
      accountNumber: "1234567890",
      ifsc: "EXMP0000001",
      isCash: false,
    });
    await ownerDb.booking.create({
      data: {
        organizationId: org.id,
        projectId: project.id,
        unitId: unit.id,
        salesOwnerId: finance.user.id,
        bookingNumber: "BK-1",
        status: "BOOKED",
        bookedOn: new Date("2026-04-08T00:00:00.000Z"),
        supplyType: "INTRA_STATE",
        baseValuePaise: 10_000_000n,
        totalPayablePaise: 10_000_000n,
      },
    });

    const blocked = await messageOf(() => addPartner(auditor.ctx, "Auditor Partner"));
    assert.match(blocked, /only the owner or finance/);

    const first = await addPartner(finance.ctx, "Anika Shah");
    const second = await addPartner(finance.ctx, "Rohit Menon");
    const contribution = await recordContribution(finance.ctx, {
      projectId: project.id,
      partnerPartyId: first.id,
      contributedOn: "2026-04-02",
      rupees: "100000",
      instrument: "EQUITY",
      bankAccountId: bank.id,
      note: "",
    });
    const posted = await ownerDb.capitalContribution.findUniqueOrThrow({
      where: { id: contribution.id },
      include: { journalEntry: { include: { lines: true } } },
    });
    const debit = posted.journalEntry?.lines.reduce((sum, line) => sum + line.debitPaise, 0n);
    const credit = posted.journalEntry?.lines.reduce((sum, line) => sum + line.creditPaise, 0n);
    assert.equal(debit, 10_000_000n);
    assert.equal(credit, 10_000_000n);

    await saveAgreement(finance.ctx, {
      projectId: project.id,
      name: "Site share",
      effectiveFrom: "2026-04-01",
      hurdlePartnerId: "",
      hurdleRate: "",
      residual: [
        { partnerPartyId: first.id, percent: "60", absorbsRounding: false },
        { partnerPartyId: second.id, percent: "40", absorbsRounding: true },
      ],
    });
    const computation = await computeShare(finance.ctx, { projectId: project.id, asOf: "2026-04-30" });
    assert.equal(computation.profitPaise, 10_000_000n);
    const expected = computeAgreementShare({
      basis: "PROFIT",
      profitPaise: 10_000_000n,
      rules: [
        {
          partnerPartyId: first.id,
          priority: 2,
          sharePercent: "60",
          hurdleRatePercent: null,
          fixedAmountPaise: null,
          isResidual: true,
          participatesInLoss: true,
          absorbsRounding: false,
        },
        {
          partnerPartyId: second.id,
          priority: 3,
          sharePercent: "40",
          hurdleRatePercent: null,
          fixedAmountPaise: null,
          isResidual: true,
          participatesInLoss: true,
          absorbsRounding: true,
        },
      ],
      contributions: [],
    });
    const entries = await ownerDb.shareLedgerEntry.findMany({
      where: { computationId: computation.id },
      orderBy: { partnerPartyId: "asc" },
    });
    const got = entries.map((entry) => entry.amountPaise).sort();
    const want = expected.map((entry) => entry.amountPaise).sort();
    assert.deepEqual(got, want);
    const shareJournal = await ownerDb.shareComputation.findUniqueOrThrow({
      where: { id: computation.id },
      include: { journalEntry: { include: { lines: true } } },
    });
    const shareDebit = shareJournal.journalEntry?.lines.reduce((sum, line) => sum + line.debitPaise, 0n);
    const shareCredit = shareJournal.journalEntry?.lines.reduce((sum, line) => sum + line.creditPaise, 0n);
    assert.equal(shareDebit, 10_000_000n);
    assert.equal(shareCredit, 10_000_000n);
  });
});
