import { randomUUID } from "node:crypto";

import type { CapitalInstrument, MembershipRole } from "@prisma/client";

import { shareEntryHash } from "@/lib/integrity/hash";
import { formatInrFromPaise, rupeesToPaise } from "@/lib/money/display";
import { computeAgreementShare, type ContributionSpan, type ShareRule } from "@/lib/money/share";

import { withTenant, type AppTx } from "./db";
import { AccessError } from "./errors";
import { postJournal } from "./journal";
import type { TenantContext } from "./tenant";

const READ = new Set<MembershipRole>(["OWNER", "FINANCE", "AUDITOR"]);
const WRITE = new Set<MembershipRole>(["OWNER", "FINANCE"]);

function assertRead(role: MembershipRole): void {
  if (!READ.has(role)) throw new AccessError("partners are for the owner, finance, and the auditor", "FORBIDDEN");
}

function assertWrite(role: MembershipRole): void {
  if (!WRITE.has(role)) throw new AccessError("only the owner or finance can change a partner", "FORBIDDEN");
}

function day(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AccessError("use a date as year-month-day", "FORBIDDEN");
  return new Date(`${value}T00:00:00.000Z`);
}

function daysBetween(from: Date, to: Date): number {
  const ms = to.getTime() - from.getTime();
  if (ms <= 0) return 0;
  return Math.round(ms / 86_400_000);
}

type LockRow = { last_hash: string; last_sequence: number };

async function appendShare(
  tx: AppTx,
  ctx: TenantContext,
  input: {
    projectId: string;
    partnerPartyId: string;
    computationId: string | null;
    entryType: "CONTRIBUTION" | "HURDLE" | "PROFIT" | "LOSS" | "FIXED";
    entryDate: Date;
    amountPaise: bigint;
    narration: string;
  },
): Promise<void> {
  const locked = await tx.$queryRaw<LockRow[]>`
    SELECT last_hash, last_sequence
    FROM app.lock_chain_head(${ctx.organizationId}::uuid, ${"SHARE"})
  `;
  const head = locked[0];
  if (!head) throw new AccessError("this firm has no share chain head", "CHAIN");
  const sequence = Number(head.last_sequence) + 1;
  const entryId = randomUUID();
  const { hash } = shareEntryHash({
    prevHash: head.last_hash,
    organizationId: ctx.organizationId,
    entryId,
    projectId: input.projectId,
    partnerPartyId: input.partnerPartyId,
    entryType: input.entryType,
    entryDate: input.entryDate.toISOString().slice(0, 10),
    amountPaise: input.amountPaise,
    narration: input.narration,
  });
  await tx.shareLedgerEntry.create({
    data: {
      id: entryId,
      organizationId: ctx.organizationId,
      projectId: input.projectId,
      partnerPartyId: input.partnerPartyId,
      computationId: input.computationId,
      entryType: input.entryType,
      entryDate: input.entryDate,
      amountPaise: input.amountPaise,
      narration: input.narration,
      sequence,
      prevHash: head.last_hash,
      entryHash: hash,
      createdById: ctx.userId,
    },
  });
  await tx.$executeRaw`
    SELECT app.advance_chain_head(
      ${ctx.organizationId}::uuid,
      ${"SHARE"},
      ${hash},
      ${sequence}::integer
    )
  `;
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

export async function listPartners(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const partners = await tx.party.findMany({
      where: { isPartner: true, deletedAt: ctx.role === "AUDITOR" ? undefined : null },
      orderBy: { displayName: "asc" },
    });
    const contributions = await tx.capitalContribution.findMany();
    return partners.map((partner) => {
      const total = contributions
        .filter((row) => row.partnerPartyId === partner.id)
        .reduce((sum, row) => sum + row.amountPaise, 0n);
      return { id: partner.id, name: partner.displayName, capital: formatInrFromPaise(total) };
    });
  });
}

export async function addPartner(ctx: TenantContext, name: string) {
  assertWrite(ctx.role);
  const displayName = name.trim();
  if (displayName.length < 2) throw new AccessError("the partner needs a name", "FORBIDDEN");
  return withTenant(ctx, (tx) =>
    tx.party.create({
      data: {
        organizationId: ctx.organizationId,
        kind: "INDIVIDUAL",
        legalName: displayName,
        displayName,
        isPartner: true,
        createdById: ctx.userId,
      },
    }),
  );
}

export async function listPartnerProjects(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, (tx) =>
    tx.project.findMany({ where: { deletedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  );
}

export async function recordContribution(
  ctx: TenantContext,
  input: {
    projectId: string;
    partnerPartyId: string;
    contributedOn: string;
    rupees: string;
    instrument: CapitalInstrument;
    bankAccountId: string;
    note: string;
  },
) {
  assertWrite(ctx.role);
  let amount: bigint;
  try {
    amount = rupeesToPaise(input.rupees);
  } catch (error) {
    throw new AccessError(error instanceof Error ? error.message : "enter the rupees", "FORBIDDEN");
  }
  if (amount <= 0n) throw new AccessError("the contribution must be above zero", "FORBIDDEN");
  const on = day(input.contributedOn);
  const prepared = await withTenant(ctx, async (tx) => {
    const partner = await tx.party.findFirst({ where: { id: input.partnerPartyId, isPartner: true, deletedAt: null } });
    if (!partner) throw new AccessError("that partner is not in this firm", "TENANT");
    const period = await openPeriod(tx, on);
    const capital = await accountId(tx, "3100");
    const loan = await accountId(tx, "2400");
    const land = await accountId(tx, "1500");
    let debit = land;
    if (input.instrument !== "LAND") {
      const bank = await tx.bankAccount.findFirst({ where: { id: input.bankAccountId, deletedAt: null } });
      if (!bank) throw new AccessError("that bank account is not in this firm", "TENANT");
      debit = bank.glAccountId;
    }
    return {
      partnerId: partner.id,
      partnerName: partner.displayName,
      periodId: period.id,
      debit,
      credit: input.instrument === "LOAN" ? loan : capital,
    };
  });
  const contributionId = randomUUID();
  const entry = await postJournal(ctx, {
    periodId: prepared.periodId,
    entryDate: on,
    narration: `Capital from ${prepared.partnerName}`,
    source: "CAPITAL",
    sourceId: contributionId,
    lines: [
      { glAccountId: prepared.debit, debitPaise: amount, creditPaise: 0n, projectId: input.projectId },
      { glAccountId: prepared.credit, debitPaise: 0n, creditPaise: amount, projectId: input.projectId },
    ],
  });
  return withTenant(ctx, async (tx) => {
    const contribution = await tx.capitalContribution.create({
      data: {
        id: contributionId,
        organizationId: ctx.organizationId,
        projectId: input.projectId,
        partnerPartyId: prepared.partnerId,
        contributedOn: on,
        instrument: input.instrument,
        amountPaise: amount,
        landNote: input.note.trim() || null,
        journalEntryId: entry.id,
        createdById: ctx.userId,
      },
    });
    await appendShare(tx, ctx, {
      projectId: input.projectId,
      partnerPartyId: prepared.partnerId,
      computationId: null,
      entryType: "CONTRIBUTION",
      entryDate: on,
      amountPaise: amount,
      narration: `${input.instrument} from ${prepared.partnerName}`,
    });
    return contribution;
  });
}

export async function saveAgreement(
  ctx: TenantContext,
  input: {
    projectId: string;
    name: string;
    effectiveFrom: string;
    hurdlePartnerId: string;
    hurdleRate: string;
    residual: Array<{ partnerPartyId: string; percent: string; absorbsRounding: boolean }>;
  },
) {
  assertWrite(ctx.role);
  const residualSum = input.residual.reduce((sum, row) => sum + Number(row.percent), 0);
  if (residualSum !== 100) throw new AccessError("the residual shares must add up to 100", "FORBIDDEN");
  if (input.residual.filter((row) => row.absorbsRounding).length !== 1) {
    throw new AccessError("exactly one partner takes the rounding paise", "FORBIDDEN");
  }
  return withTenant(ctx, async (tx) => {
    const current = await tx.profitSharingAgreement.findFirst({
      where: { projectId: input.projectId, deletedAt: null, status: "POSTED" },
    });
    if (current) {
      await tx.profitSharingAgreement.update({ where: { id: current.id }, data: { status: "SUPERSEDED" } });
    }
    const agreement = await tx.profitSharingAgreement.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: input.projectId,
        name: input.name.trim() || "Profit share",
        basis: "PROFIT",
        effectiveFrom: day(input.effectiveFrom),
        supersedesId: current?.id,
        createdById: ctx.userId,
      },
    });
    if (input.hurdlePartnerId && input.hurdleRate.trim()) {
      await tx.profitSharingRule.create({
        data: {
          organizationId: ctx.organizationId,
          projectId: input.projectId,
          agreementId: agreement.id,
          partnerPartyId: input.hurdlePartnerId,
          priority: 1,
          hurdleRatePercent: input.hurdleRate.trim(),
          isResidual: false,
          participatesInLoss: false,
        },
      });
    }
    let priority = 2;
    for (const row of input.residual) {
      await tx.profitSharingRule.create({
        data: {
          organizationId: ctx.organizationId,
          projectId: input.projectId,
          agreementId: agreement.id,
          partnerPartyId: row.partnerPartyId,
          priority,
          sharePercent: row.percent,
          isResidual: true,
          participatesInLoss: true,
          absorbsRounding: row.absorbsRounding,
        },
      });
      priority += 1;
    }
    return agreement;
  });
}

export async function computeShare(ctx: TenantContext, input: { projectId: string; asOf: string }) {
  assertWrite(ctx.role);
  const asOf = day(input.asOf);
  const prepared = await withTenant(ctx, async (tx) => {
    const agreement = await tx.profitSharingAgreement.findFirst({
      where: { projectId: input.projectId, deletedAt: null, status: "POSTED" },
      include: { rules: { where: { deletedAt: null } } },
    });
    if (!agreement) throw new AccessError("save a profit-sharing agreement first", "FORBIDDEN");
    const margin = await tx.$queryRaw<Array<{ commercial_margin_paise: bigint }>>`
      SELECT commercial_margin_paise
      FROM project_commercial_margin
      WHERE project_id = ${input.projectId}::uuid
    `;
    const rawMargin = margin[0]?.commercial_margin_paise ?? 0n;
    const profitPaise = typeof rawMargin === "bigint" ? rawMargin : BigInt(rawMargin);
    const contributions = await tx.capitalContribution.findMany({
      where: { projectId: input.projectId, instrument: { not: "LOAN" } },
    });
    const rules: ShareRule[] = agreement.rules.map((rule) => ({
      partnerPartyId: rule.partnerPartyId,
      priority: rule.priority,
      sharePercent: rule.sharePercent?.toString() ?? null,
      hurdleRatePercent: rule.hurdleRatePercent?.toString() ?? null,
      fixedAmountPaise: rule.fixedAmountPaise,
      isResidual: rule.isResidual,
      participatesInLoss: rule.participatesInLoss,
      absorbsRounding: rule.absorbsRounding,
    }));
    const spans: ContributionSpan[] = contributions.map((row) => ({
      partnerPartyId: row.partnerPartyId,
      amountPaise: row.amountPaise,
      dayCount: daysBetween(row.contributedOn, asOf),
    }));
    const entries = computeAgreementShare({
      basis: "PROFIT",
      profitPaise,
      rules,
      contributions: spans,
    });
    const previous = await tx.shareComputation.findMany({
      where: { projectId: input.projectId, status: "POSTED" },
    });
    for (const row of previous) {
      await tx.shareComputation.update({
        where: { id: row.id },
        data: { status: "SUPERSEDED", supersededAt: new Date() },
      });
    }
    const period = profitPaise === 0n ? null : await openPeriod(tx, asOf);
    return { agreementId: agreement.id, entries, profitPaise, periodId: period?.id ?? null };
  });

  const computationId = randomUUID();
  let journalId: string | null = null;
  if (prepared.periodId && prepared.entries.length > 0) {
    const accounts = await withTenant(ctx, async (tx) => ({
      allocated: await accountId(tx, "3900"),
      capital: await accountId(tx, "3100"),
    }));
    const lines = [
      {
        glAccountId: accounts.allocated,
        debitPaise: prepared.profitPaise > 0n ? prepared.profitPaise : 0n,
        creditPaise: prepared.profitPaise < 0n ? -prepared.profitPaise : 0n,
        projectId: input.projectId,
      },
      ...prepared.entries
        .filter((entry) => entry.amountPaise !== 0n)
        .map((entry) => ({
          glAccountId: accounts.capital,
          debitPaise: entry.amountPaise < 0n ? -entry.amountPaise : 0n,
          creditPaise: entry.amountPaise > 0n ? entry.amountPaise : 0n,
          projectId: input.projectId,
        })),
    ];
    const journal = await postJournal(ctx, {
      periodId: prepared.periodId,
      entryDate: asOf,
      narration: "Partner share of project profit",
      source: "CAPITAL",
      sourceId: computationId,
      lines,
    });
    journalId = journal.id;
  }
  return withTenant(ctx, async (tx) => {
    const computation = await tx.shareComputation.create({
      data: {
        id: computationId,
        organizationId: ctx.organizationId,
        projectId: input.projectId,
        agreementId: prepared.agreementId,
        computedById: ctx.userId,
        asOf,
        profitPaise: prepared.profitPaise,
        formulaVersion: "share.waterfall.v1",
        journalEntryId: journalId,
      },
    });
    for (const entry of prepared.entries) {
      await appendShare(tx, ctx, {
        projectId: input.projectId,
        partnerPartyId: entry.partnerPartyId,
        computationId: computation.id,
        entryType: entry.entryType,
        entryDate: asOf,
        amountPaise: entry.amountPaise,
        narration: `${entry.entryType} share`,
      });
    }
    return computation;
  });
}

export async function allocateUnit(
  ctx: TenantContext,
  input: { projectId: string; unitId: string; partnerPartyId: string; effectiveFrom: string },
) {
  assertWrite(ctx.role);
  return withTenant(ctx, async (tx) => {
    const unit = await tx.unit.findFirst({ where: { id: input.unitId, projectId: input.projectId, deletedAt: null } });
    if (!unit) throw new AccessError("that flat is not on this project", "TENANT");
    const existing = await tx.unitAllocation.findFirst({ where: { unitId: unit.id, deletedAt: null } });
    if (existing) throw new AccessError("that flat is already allocated to a partner", "FORBIDDEN");
    return tx.unitAllocation.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: input.projectId,
        unitId: unit.id,
        partnerPartyId: input.partnerPartyId,
        reason: "INVESTOR",
        effectiveFrom: day(input.effectiveFrom),
      },
    });
  });
}

export async function partnerDesk(ctx: TenantContext, projectId: string) {
  assertRead(ctx.role);
  return withTenant(ctx, async (tx) => {
    const project = await tx.project.findFirst({ where: { id: projectId, deletedAt: null } });
    if (!project) throw new AccessError("that project is not in this firm", "TENANT");
    const agreement = await tx.profitSharingAgreement.findFirst({
      where: { projectId, deletedAt: null, status: "POSTED" },
      include: { rules: { include: { partner: true } } },
    });
    const computation = await tx.shareComputation.findFirst({
      where: { projectId, status: "POSTED" },
      orderBy: { computedAt: "desc" },
      include: { entries: { include: { partner: true } } },
    });
    const ledger = await tx.shareLedgerEntry.findMany({
      where: { projectId },
      orderBy: { sequence: "asc" },
      include: { partner: true },
    });
    const allocations = await tx.unitAllocation.findMany({
      where: { projectId, deletedAt: null },
      include: { unit: true, partner: true },
    });
    const units = await tx.unit.findMany({
      where: { projectId, deletedAt: null },
      orderBy: { flatNumber: "asc" },
      select: { id: true, flatNumber: true },
    });
    const margin = await tx.$queryRaw<Array<{ commercial_margin_paise: bigint }>>`
      SELECT commercial_margin_paise FROM project_commercial_margin WHERE project_id = ${projectId}::uuid
    `;
    return {
      projectName: project.name,
      margin: formatInrFromPaise(BigInt(margin[0]?.commercial_margin_paise ?? 0)),
      agreement: agreement
        ? {
            name: agreement.name,
            rules: agreement.rules.map((rule) => ({
              partner: rule.partner.displayName,
              hurdle: rule.hurdleRatePercent?.toString() ?? null,
              percent: rule.sharePercent?.toString() ?? null,
            })),
          }
        : null,
      computation: computation
        ? {
            profit: formatInrFromPaise(computation.profitPaise),
            asOf: computation.asOf.toISOString().slice(0, 10),
            entries: computation.entries.map((entry) => ({
              partner: entry.partner.displayName,
              type: entry.entryType,
              amount: formatInrFromPaise(entry.amountPaise),
            })),
          }
        : null,
      ledger: ledger.map((row) => ({
        id: row.id,
        partner: row.partner.displayName,
        type: row.entryType,
        date: row.entryDate.toISOString().slice(0, 10),
        amount: formatInrFromPaise(row.amountPaise),
        narration: row.narration,
      })),
      allocations: allocations.map((row) => ({
        flat: row.unit.flatNumber,
        partner: row.partner.displayName,
      })),
      units,
    };
  });
}

export async function listBanksForPartners(ctx: TenantContext) {
  assertRead(ctx.role);
  return withTenant(ctx, (tx) => tx.bankAccount.findMany({ where: { deletedAt: null } }));
}

export function canWritePartners(role: MembershipRole): boolean {
  return WRITE.has(role);
}
