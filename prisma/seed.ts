import { GENESIS_HASH } from "../src/lib/integrity/hash";
import { gstinCheckDigit, validateGstin } from "../src/lib/gst/gstin";
import { defaultPaymentBands } from "../src/server/approval-rules";
import { appendAudit, ownerDb } from "../src/server/db";
import { addAccount, addBankAccount } from "../src/server/finance";
import { postJournal } from "../src/server/journal";
import { applySession, type TenantContext } from "../src/server/tenant";

const CHAINS = ["JOURNAL", "STOCK", "SHARE", "AUDIT"] as const;

type FirmSeed = {
  slug: string;
  legalName: string;
  displayName: string;
  city: string;
  stateCode: string;
  gstin: string;
  ownerEmail: string;
  ownerName: string;
};

const RED_EARTH: FirmSeed = {
  slug: "red-earth",
  legalName: "Red Earth Developers",
  displayName: "Red Earth",
  city: "Hyderabad",
  stateCode: "36",
  gstin: "36AAAAA0000A1Z3",
  ownerEmail: "ananya.rao@red-earth.example",
  ownerName: "Ananya Rao",
};

const BLUE_BASIN: FirmSeed = {
  slug: "blue-basin",
  legalName: "Blue Basin Estates",
  displayName: "Blue Basin",
  city: "Bengaluru",
  stateCode: "29",
  gstin: `29BBBBB1111B1Z${gstinCheckDigit("29BBBBB1111B1Z")}`,
  ownerEmail: "farida.banerjee@blue-basin.example",
  ownerName: "Farida Banerjee",
};

function assertGstin(gstin: string): string {
  const result = validateGstin(gstin);
  if (!result.ok) throw new Error(result.reason);
  return result.gstin;
}

async function userId(email: string, name: string): Promise<string> {
  const user = await ownerDb.user.upsert({
    where: { email },
    update: { name },
    create: { email, name, emailVerified: new Date() },
  });
  return user.id;
}

async function seedFirm(firm: FirmSeed, people: Array<{ email: string; name: string; role: "OWNER" | "FINANCE" | "PROJECT_MANAGER" | "SITE_ENGINEER" | "SALES" | "AUDITOR" | "VENDOR" | "CUSTOMER"; party?: "vendor" | "customer" }>) {
  const gstin = assertGstin(firm.gstin);
  const existing = await ownerDb.organization.findUnique({ where: { slug: firm.slug } });
  if (existing) return;

  const owner = await userId(firm.ownerEmail, firm.ownerName);
  const ids = new Map<string, string>();
  for (const person of people) {
    ids.set(person.email, await userId(person.email, person.name));
  }
  ids.set(firm.ownerEmail, owner);

  await ownerDb.$transaction(async (tx) => {
    const org = await tx.organization.create({
      data: {
        slug: firm.slug,
        legalName: firm.legalName,
        displayName: firm.displayName,
        city: firm.city,
        stateCode: firm.stateCode,
        gstin,
        gstinChecksumValid: true,
        timezone: "Asia/Kolkata",
      },
    });
    await tx.chainHead.createMany({
      data: CHAINS.map((chain) => ({
        organizationId: org.id,
        chain,
        lastHash: GENESIS_HASH,
        lastSequence: 0,
      })),
    });

    const vendor = await tx.party.create({
      data: {
        organizationId: org.id,
        kind: "COMPANY",
        legalName: firm.slug === "red-earth" ? "Kaveri Cement Traders" : "Lotus Stone Works",
        displayName: firm.slug === "red-earth" ? "Kaveri Cement" : "Lotus Stone",
        isVendor: true,
      },
    });
    const customer =
      firm.slug === "red-earth"
        ? await tx.party.create({
            data: {
              organizationId: org.id,
              kind: "INDIVIDUAL",
              legalName: "Nikhil Shetty",
              displayName: "Nikhil Shetty",
              isCustomer: true,
            },
          })
        : null;

    const ctx: TenantContext = {
      organizationId: org.id,
      userId: owner,
      role: "OWNER",
      partyId: null,
      ipAddress: null,
      userAgent: "seed",
      deviceId: null,
      requestId: "seed",
    };
    await applySession(tx, ctx);

    for (const person of people) {
      const partyId =
        person.party === "vendor" ? vendor.id : person.party === "customer" ? customer?.id : null;
      if ((person.role === "VENDOR" || person.role === "CUSTOMER") && !partyId) {
        throw new Error(`${person.role} needs a party`);
      }
      const membership = await tx.membership.create({
        data: {
          organizationId: org.id,
          userId: ids.get(person.email)!,
          role: person.role,
          partyId: partyId ?? null,
          createdById: owner,
        },
      });
      await appendAudit(tx, ctx, {
        action: "CREATE",
        entityType: "MEMBERSHIP",
        entityId: membership.id,
        before: null,
        after: { role: person.role, email: person.email },
      });
    }

    if (firm.slug === "red-earth") {
      const project = await tx.project.create({
        data: {
          organizationId: org.id,
          code: "SAFFRON",
          name: "Saffron Heights",
          city: "Hyderabad",
          stateCode: "36",
          createdById: owner,
        },
      });
      await appendAudit(tx, ctx, {
        action: "CREATE",
        entityType: "PROJECT",
        entityId: project.id,
        before: null,
        after: { code: "SAFFRON", name: "Saffron Heights" },
      });
      for (const email of [
        "leela.menon@red-earth.example",
        "imran.qureshi@red-earth.example",
        "sana.pillai@red-earth.example",
      ]) {
        const assignment = await tx.projectAssignment.create({
          data: {
            organizationId: org.id,
            projectId: project.id,
            userId: ids.get(email)!,
            createdById: owner,
          },
        });
        await appendAudit(tx, ctx, {
          action: "CREATE",
          entityType: "PROJECT_ASSIGNMENT",
          entityId: assignment.id,
          before: null,
          after: { projectId: project.id, userId: ids.get(email) },
        });
      }
    }

    const year = await tx.fiscalYear.create({
      data: {
        organizationId: org.id,
        name: "FY 2026-27",
        startsOn: new Date("2026-04-01T00:00:00.000Z"),
        endsOn: new Date("2027-03-31T00:00:00.000Z"),
      },
    });
    const period = await tx.accountingPeriod.create({
      data: {
        organizationId: org.id,
        fiscalYearId: year.id,
        name: "April 2026",
        startsOn: new Date("2026-04-01T00:00:00.000Z"),
        endsOn: new Date("2026-04-30T00:00:00.000Z"),
      },
    });
    await appendAudit(tx, ctx, {
      action: "CREATE",
      entityType: "ACCOUNTING_PERIOD",
      entityId: period.id,
      before: null,
      after: { name: "April 2026" },
    });

    for (const band of defaultPaymentBands()) {
      const policy = await tx.approvalPolicy.create({
        data: {
          organizationId: org.id,
          entityType: "PAYMENT",
          minAmountPaise: band.minAmountPaise,
          maxAmountPaise: band.maxAmountPaise,
          stepOrder: band.stepOrder,
          approverRole: band.approverRole,
          autoApprove: band.autoApprove,
          plainLanguage: band.plainLanguage,
          createdById: owner,
        },
      });
      await appendAudit(tx, ctx, {
        action: "CREATE",
        entityType: "APPROVAL_POLICY",
        entityId: policy.id,
        before: null,
        after: { plainLanguage: band.plainLanguage, stepOrder: band.stepOrder },
      });
    }

    await appendAudit(tx, ctx, {
      action: "CREATE",
      entityType: "PARTY",
      entityId: vendor.id,
      before: null,
      after: { displayName: vendor.displayName },
    });
    if (customer) {
      await appendAudit(tx, ctx, {
        action: "CREATE",
        entityType: "PARTY",
        entityId: customer.id,
        before: null,
        after: { displayName: customer.displayName },
      });
    }
  });
}

async function ensureBuildings(): Promise<void> {
  const red = await ownerDb.organization.findUnique({ where: { slug: "red-earth" } });
  const owner = await ownerDb.user.findUnique({ where: { email: RED_EARTH.ownerEmail } });
  if (!red || !owner) return;
  const project = await ownerDb.project.findFirst({
    where: { organizationId: red.id, code: "SAFFRON", deletedAt: null },
  });
  if (!project) return;
  const existing = await ownerDb.unit.count({ where: { projectId: project.id, deletedAt: null } });
  if (existing > 0) return;

  await ownerDb.$transaction(async (tx) => {
    const phase = await tx.projectPhase.create({
      data: { organizationId: red.id, projectId: project.id, name: "Phase 1", sortOrder: 1 },
    });
    const tower = await tx.tower.create({
      data: { organizationId: red.id, projectId: project.id, phaseId: phase.id, name: "Tower A" },
    });
    const ground = await tx.floor.create({
      data: {
        organizationId: red.id,
        projectId: project.id,
        towerId: tower.id,
        levelNumber: 0,
        label: "Ground",
      },
    });
    const first = await tx.floor.create({
      data: {
        organizationId: red.id,
        projectId: project.id,
        towerId: tower.id,
        levelNumber: 1,
        label: "First floor",
      },
    });
    const groundFlat = await tx.unit.create({
      data: {
        organizationId: red.id,
        projectId: project.id,
        towerId: tower.id,
        floorId: ground.id,
        flatNumber: "A-G01",
        facing: "EAST",
        createdById: owner.id,
        carpetPlannedSqft: "980.000",
        carpetApprovedSqft: "980.000",
        carpetBuiltSqft: "980.000",
        superBuiltUpPlannedSqft: "1450.000",
        superBuiltUpApprovedSqft: "1450.000",
        superBuiltUpBuiltSqft: "1450.000",
      },
    });
    const flagged = await tx.unit.create({
      data: {
        organizationId: red.id,
        projectId: project.id,
        towerId: tower.id,
        floorId: first.id,
        flatNumber: "A-101",
        facing: "NORTH",
        createdById: owner.id,
        carpetPlannedSqft: "1120.000",
        carpetApprovedSqft: "1120.000",
        carpetBuiltSqft: "1120.000",
        superBuiltUpPlannedSqft: "1680.000",
        superBuiltUpApprovedSqft: "1680.000",
        superBuiltUpBuiltSqft: "1740.000",
      },
    });
    await tx.unitAreaRevision.create({
      data: {
        organizationId: red.id,
        projectId: project.id,
        unitId: flagged.id,
        field: "SUPER_BUILT_UP_BUILT",
        previousSqft: "1680.000",
        newSqft: "1740.000",
        reason: "Site measure came in 60 sqft over the approved super built-up area",
        recordedById: owner.id,
      },
    });
    await tx.unitAreaRevision.create({
      data: {
        organizationId: red.id,
        projectId: project.id,
        unitId: groundFlat.id,
        field: "SUPER_BUILT_UP_BUILT",
        previousSqft: "0.000",
        newSqft: "1450.000",
        reason: "Opening measurement",
        recordedById: owner.id,
      },
    });
  });

  const blue = await ownerDb.organization.findUnique({ where: { slug: "blue-basin" } });
  const blueOwner = await ownerDb.user.findUnique({ where: { email: BLUE_BASIN.ownerEmail } });
  if (!blue || !blueOwner) return;
  const lotus = await ownerDb.project.findFirst({ where: { organizationId: blue.id, code: "LOTUS" } });
  if (lotus) return;
  await ownerDb.$transaction(async (tx) => {
    const project = await tx.project.create({
      data: {
        organizationId: blue.id,
        code: "LOTUS",
        name: "Lotus Court",
        city: "Bengaluru",
        stateCode: "29",
        createdById: blueOwner.id,
      },
    });
    const phase = await tx.projectPhase.create({
      data: { organizationId: blue.id, projectId: project.id, name: "Phase 1", sortOrder: 1 },
    });
    const tower = await tx.tower.create({
      data: { organizationId: blue.id, projectId: project.id, phaseId: phase.id, name: "Tower 1" },
    });
    const floor = await tx.floor.create({
      data: {
        organizationId: blue.id,
        projectId: project.id,
        towerId: tower.id,
        levelNumber: 0,
        label: "Ground",
      },
    });
    await tx.unit.create({
      data: {
        organizationId: blue.id,
        projectId: project.id,
        towerId: tower.id,
        floorId: floor.id,
        flatNumber: "1-G01",
        facing: "WEST",
        createdById: blueOwner.id,
        superBuiltUpPlannedSqft: "1200.000",
        superBuiltUpApprovedSqft: "1200.000",
        superBuiltUpBuiltSqft: "1200.000",
      },
    });
  });
}

export async function seed(): Promise<void> {
  await seedFirm(RED_EARTH, [
    { email: RED_EARTH.ownerEmail, name: RED_EARTH.ownerName, role: "OWNER" },
    { email: "dev.krishnan@red-earth.example", name: "Dev Krishnan", role: "FINANCE" },
    { email: "leela.menon@red-earth.example", name: "Leela Menon", role: "PROJECT_MANAGER" },
    { email: "imran.qureshi@red-earth.example", name: "Imran Qureshi", role: "SITE_ENGINEER" },
    { email: "sana.pillai@red-earth.example", name: "Sana Pillai", role: "SALES" },
    { email: "harish.gowda@red-earth.example", name: "Harish Gowda", role: "AUDITOR" },
    { email: "meena.kulkarni@kaveri-cement.example", name: "Meena Kulkarni", role: "VENDOR", party: "vendor" },
    { email: "nikhil.shetty@buyer.example", name: "Nikhil Shetty", role: "CUSTOMER", party: "customer" },
  ]);
  await seedFirm(BLUE_BASIN, [
    { email: BLUE_BASIN.ownerEmail, name: BLUE_BASIN.ownerName, role: "OWNER" },
  ]);
  await ensureBuildings();
  await ensureFinance();
  await ensureSalesStory();
  await ensureVendors();
  await ensurePartners();
  await ensureMaterials();
  await ensureContractors();
}

async function ensureContractors(): Promise<void> {
  const org = await ownerDb.organization.findUnique({ where: { slug: "red-earth" } });
  const manager = await ownerDb.user.findUnique({ where: { email: "leela.menon@red-earth.example" } });
  const engineer = await ownerDb.user.findUnique({ where: { email: "imran.qureshi@red-earth.example" } });
  const finance = await ownerDb.user.findUnique({ where: { email: "dev.krishnan@red-earth.example" } });
  const project = org ? await ownerDb.project.findFirst({ where: { organizationId: org.id, code: "SAFFRON" } }) : null;
  if (!org || !manager || !engineer || !finance || !project) return;
  const financeCtx = {
    organizationId: org.id,
    userId: finance.id,
    role: "FINANCE" as const,
    partyId: null,
    ipAddress: null,
    userAgent: "seed",
    deviceId: null,
    requestId: "seed-contractors",
  };
  for (const account of [
    { code: "1600", name: "Contractor advances", accountType: "ASSET" as const, normalBalance: "DEBIT" as const },
    { code: "2500", name: "Retention held", accountType: "LIABILITY" as const, normalBalance: "CREDIT" as const },
    { code: "2600", name: "Owed to contractors", accountType: "LIABILITY" as const, normalBalance: "CREDIT" as const },
  ]) {
    const existing = await ownerDb.glAccount.findFirst({ where: { organizationId: org.id, code: account.code } });
    if (!existing) await addAccount(financeCtx, account);
  }
  const existingBill = await ownerDb.raBill.count({ where: { organizationId: org.id } });
  if (existingBill > 0) return;
  const managerCtx = { ...financeCtx, userId: manager.id, role: "PROJECT_MANAGER" as const };
  const engineerCtx = { ...financeCtx, userId: engineer.id, role: "SITE_ENGINEER" as const };
  const bank = await ownerDb.bankAccount.findFirst({ where: { organizationId: org.id, isCash: true } });
  if (!bank) return;
  const {
    addContractor,
    addWorker,
    checkMeasurement,
    createRaBill,
    createWorkOrder,
    markAttendance,
    payContractor,
    postRaBill,
    recordAdvance,
    recordMeasurement,
  } = await import("../src/server/contractors");
  const contractor =
    (await ownerDb.party.findFirst({ where: { organizationId: org.id, displayName: "Deccan Blockwork" } })) ??
    (await addContractor(managerCtx, "Deccan Blockwork", "5"));
  const order =
    (await ownerDb.workOrder.findFirst({ where: { organizationId: org.id, contractorPartyId: contractor.id, deletedAt: null } })) ??
    (await createWorkOrder(managerCtx, {
      projectId: project.id,
      contractorPartyId: contractor.id,
      title: "Blockwork",
      quantity: "1000",
      rateRupees: "100",
      uom: "sqft",
    }));
  const existingAdvance = await ownerDb.contractorAdvance.findFirst({ where: { workOrderId: order.id } });
  const advance =
    existingAdvance ??
    (await recordAdvance(financeCtx, { workOrderId: order.id, rupees: "5000", advancedOn: "2026-04-21" }));
  const advancePaid = await ownerDb.paymentAllocation.findFirst({ where: { contractorAdvanceId: advance.id } });
  if (!advancePaid) {
    await payContractor(financeCtx, { advanceId: advance.id, bankAccountId: bank.id, paidOn: "2026-04-21" });
  }
  const measurement = await recordMeasurement(engineerCtx, {
    workOrderId: order.id,
    quantity: "200",
    measuredOn: "2026-04-24",
    locationNote: "Tower A ground floor",
  });
  await checkMeasurement(managerCtx, measurement.id);
  const bill = await createRaBill(managerCtx, { workOrderId: order.id, periodEnd: "2026-04-25" });
  await postRaBill(financeCtx, bill.id);
  const worker = await addWorker(engineerCtx, { name: "Farhan Ali", rupees: "800", contractorPartyId: contractor.id });
  await markAttendance(engineerCtx, {
    projectId: project.id,
    workerId: worker.id,
    workDate: "2026-04-24",
    status: "HALF_DAY",
    overtimeHours: "2",
  });
}

async function ensureMaterials(): Promise<void> {
  const org = await ownerDb.organization.findUnique({ where: { slug: "red-earth" } });
  const engineer = await ownerDb.user.findUnique({ where: { email: "imran.qureshi@red-earth.example" } });
  const project = org
    ? await ownerDb.project.findFirst({ where: { organizationId: org.id, code: "SAFFRON" } })
    : null;
  const material = org ? await ownerDb.material.findFirst({ where: { organizationId: org.id, sku: "CEM-OPC" } }) : null;
  if (!org || !engineer || !project || !material) return;
  const boq = await ownerDb.boqItem.findFirst({ where: { projectId: project.id, code: "CEM" } });
  if (!boq) {
    await ownerDb.boqItem.create({
      data: {
        organizationId: org.id,
        projectId: project.id,
        materialId: material.id,
        code: "CEM",
        description: "OPC cement",
        uom: "bag",
        normQtyPerSqft: "0.400000",
        wastageAllowancePercent: "2",
      },
    });
  }
  const issued = await ownerDb.materialIssue.count({ where: { organizationId: org.id } });
  if (issued > 0) return;
  const store = await ownerDb.store.findFirst({ where: { projectId: project.id, deletedAt: null } });
  if (!store) return;
  const { issueMaterial } = await import("../src/server/materials");
  await issueMaterial(
    {
      organizationId: org.id,
      userId: engineer.id,
      role: "SITE_ENGINEER",
      partyId: null,
      ipAddress: null,
      userAgent: "seed",
      deviceId: null,
      requestId: "seed-materials",
    },
    {
      storeId: store.id,
      materialId: material.id,
      quantity: "10",
      wastageQuantity: "1",
      wastageReason: "Bags split while stacking",
      issuedOn: "2026-04-22",
    },
  );
}

async function ensurePartners(): Promise<void> {
  const org = await ownerDb.organization.findUnique({ where: { slug: "red-earth" } });
  const finance = await ownerDb.user.findUnique({ where: { email: "dev.krishnan@red-earth.example" } });
  if (!org || !finance) return;
  const ctx = {
    organizationId: org.id,
    userId: finance.id,
    role: "FINANCE" as const,
    partyId: null,
    ipAddress: null,
    userAgent: "seed",
    deviceId: null,
    requestId: "seed-partners",
  };
  const accounts = [
    { code: "1500", name: "Land", accountType: "ASSET" as const, normalBalance: "DEBIT" as const },
    { code: "2400", name: "Partner loans", accountType: "LIABILITY" as const, normalBalance: "CREDIT" as const },
    { code: "3100", name: "Partner capital", accountType: "EQUITY" as const, normalBalance: "CREDIT" as const },
    { code: "3900", name: "Profit set aside for partners", accountType: "EQUITY" as const, normalBalance: "DEBIT" as const },
  ];
  for (const account of accounts) {
    const existing = await ownerDb.glAccount.findFirst({ where: { organizationId: org.id, code: account.code } });
    if (!existing) await addAccount(ctx, account);
  }
  const computed = await ownerDb.shareComputation.count({ where: { organizationId: org.id } });
  if (computed > 0) return;
  const project = await ownerDb.project.findFirst({ where: { organizationId: org.id, code: "SAFFRON" } });
  const bank = await ownerDb.bankAccount.findFirst({ where: { organizationId: org.id, isCash: false } });
  const unit = project
    ? await ownerDb.unit.findFirst({ where: { projectId: project.id, flatNumber: "A-101", deletedAt: null } })
    : null;
  if (!project || !bank || !unit) return;
  const { addPartner, allocateUnit, computeShare, recordContribution, saveAgreement } = await import("../src/server/partners");
  const anika =
    (await ownerDb.party.findFirst({ where: { organizationId: org.id, displayName: "Anika Shah" } })) ??
    (await addPartner(ctx, "Anika Shah"));
  const rohit =
    (await ownerDb.party.findFirst({ where: { organizationId: org.id, displayName: "Rohit Menon" } })) ??
    (await addPartner(ctx, "Rohit Menon"));
  const alreadyIn = await ownerDb.capitalContribution.count({ where: { organizationId: org.id } });
  if (alreadyIn === 0) {
    await recordContribution(ctx, {
      projectId: project.id,
      partnerPartyId: anika.id,
      contributedOn: "2026-04-01",
      rupees: "500000",
      instrument: "EQUITY",
      bankAccountId: bank.id,
      note: "",
    });
    await recordContribution(ctx, {
      projectId: project.id,
      partnerPartyId: rohit.id,
      contributedOn: "2026-04-01",
      rupees: "200000",
      instrument: "LOAN",
      bankAccountId: bank.id,
      note: "Partner loan",
    });
  }
  const agreement = await ownerDb.profitSharingAgreement.findFirst({
    where: { organizationId: org.id, projectId: project.id, status: "POSTED", deletedAt: null },
  });
  if (!agreement) await saveAgreement(ctx, {
    projectId: project.id,
    name: "Saffron share",
    effectiveFrom: "2026-04-01",
    hurdlePartnerId: anika.id,
    hurdleRate: "12",
    residual: [
      { partnerPartyId: anika.id, percent: "60", absorbsRounding: false },
      { partnerPartyId: rohit.id, percent: "40", absorbsRounding: true },
    ],
  });
  await computeShare(ctx, { projectId: project.id, asOf: "2026-04-30" });
  const allocated = await ownerDb.unitAllocation.findFirst({ where: { unitId: unit.id, deletedAt: null } });
  if (!allocated) {
    await allocateUnit(ctx, {
      projectId: project.id,
      unitId: unit.id,
      partnerPartyId: anika.id,
      effectiveFrom: "2026-04-01",
    });
  }
}

async function ensureVendors(): Promise<void> {
  const org = await ownerDb.organization.findUnique({ where: { slug: "red-earth" } });
  const manager = await ownerDb.user.findUnique({ where: { email: "leela.menon@red-earth.example" } });
  const engineer = await ownerDb.user.findUnique({ where: { email: "imran.qureshi@red-earth.example" } });
  const finance = await ownerDb.user.findUnique({ where: { email: "dev.krishnan@red-earth.example" } });
  const vendorUser = await ownerDb.user.findUnique({ where: { email: "meena.kulkarni@kaveri-cement.example" } });
  if (!org || !manager || !engineer || !finance || !vendorUser) return;
  await ownerDb.tdsSection.upsert({
    where: { code: "194C" },
    update: {},
    create: {
      code: "194C",
      description: "Payment to a contractor",
      ratePercent: "2",
      thresholdPaise: 3_000_000n,
    },
  });
  const financeCtx = {
    organizationId: org.id,
    userId: finance.id,
    role: "FINANCE" as const,
    partyId: null,
    ipAddress: null,
    userAgent: "seed",
    deviceId: null,
    requestId: "seed-vendors",
  };
  const accounts = [
    { code: "1400", name: "GST paid on purchases", accountType: "ASSET" as const, normalBalance: "DEBIT" as const },
    { code: "2200", name: "Owed to vendors", accountType: "LIABILITY" as const, normalBalance: "CREDIT" as const },
    { code: "2300", name: "Tax withheld for the government", accountType: "LIABILITY" as const, normalBalance: "CREDIT" as const },
  ];
  for (const account of accounts) {
    const existing = await ownerDb.glAccount.findFirst({ where: { organizationId: org.id, code: account.code } });
    if (!existing) await addAccount(financeCtx, account);
  }
  const existingInvoice = await ownerDb.vendorInvoice.count({ where: { organizationId: org.id } });
  if (existingInvoice > 0) return;
  const started = await ownerDb.indent.findFirst({ where: { organizationId: org.id, deletedAt: null } });
  if (started) {
    await ownerDb.indent.update({ where: { id: started.id }, data: { deletedAt: new Date() } });
  }
  const project = await ownerDb.project.findFirst({ where: { organizationId: org.id, code: "SAFFRON" } });
  const kaveri = await ownerDb.party.findFirst({ where: { organizationId: org.id, displayName: "Kaveri Cement" } });
  if (!project || !kaveri) return;
  const managerCtx = { ...financeCtx, userId: manager.id, role: "PROJECT_MANAGER" as const, requestId: "seed-indent" };
  const engineerCtx = { ...financeCtx, userId: engineer.id, role: "SITE_ENGINEER" as const, requestId: "seed-grn" };
  const vendorCtx = {
    ...financeCtx,
    userId: vendorUser.id,
    role: "VENDOR" as const,
    partyId: kaveri.id,
    requestId: "seed-vendor-bill",
  };
  const { addQuote, chooseQuote, ensureCement, matchInvoice, postInvoice, raiseIndent, receiveGoods, recordInvoice } =
    await import("../src/server/vendors");
  const ready = await ensureCement(managerCtx, project.id);
  const indent = await raiseIndent(managerCtx, {
    projectId: project.id,
    materialId: ready.material.id,
    quantity: "100",
    neededOn: "2026-04-18",
  });
  let nandi = await ownerDb.party.findFirst({ where: { organizationId: org.id, displayName: "Nandi Sand" } });
  if (!nandi) {
    nandi = await ownerDb.party.create({
      data: {
        organizationId: org.id,
        kind: "COMPANY",
        legalName: "Nandi Sand Traders",
        displayName: "Nandi Sand",
        isVendor: true,
      },
    });
  }
  await addQuote(managerCtx, { indentId: indent.id, vendorPartyId: kaveri.id, rateRupees: "400", quoteDate: "2026-04-12" });
  await addQuote(managerCtx, { indentId: indent.id, vendorPartyId: nandi.id, rateRupees: "420", quoteDate: "2026-04-12" });
  const quotes = await ownerDb.vendorQuote.findMany({ where: { indentId: indent.id } });
  const chosen = quotes.find((quote) => quote.vendorPartyId === kaveri.id);
  if (!chosen) return;
  const order = await chooseQuote(managerCtx, {
    indentId: indent.id,
    quoteId: chosen.id,
    reason: "Kaveri can deliver this week at the lower rate",
  });
  await receiveGoods(engineerCtx, { purchaseOrderId: order.id, receivedOn: "2026-04-16", acceptedQuantity: "100" });
  const invoice = await recordInvoice(vendorCtx, {
    purchaseOrderId: order.id,
    invoiceNumber: "KC-1001",
    invoiceDate: "2026-04-17",
    quantity: "100",
    rateRupees: "400",
    intraState: true,
  });
  await matchInvoice(managerCtx, invoice.id);
  await postInvoice(financeCtx, invoice.id);
}

async function ensureSalesStory(): Promise<void> {
  const org = await ownerDb.organization.findUnique({ where: { slug: "red-earth" } });
  const sales = await ownerDb.user.findUnique({ where: { email: "sana.pillai@red-earth.example" } });
  if (!org || !sales) return;
  const existing = await ownerDb.booking.count({ where: { organizationId: org.id } });
  if (existing > 0) return;
  const project = await ownerDb.project.findFirst({ where: { organizationId: org.id, code: "SAFFRON" } });
  const unit = project
    ? await ownerDb.unit.findFirst({ where: { projectId: project.id, flatNumber: "A-G01", deletedAt: null } })
    : null;
  if (!project || !unit) return;
  const { addLead, bookFlat, raiseDemand } = await import("../src/server/sales");
  const ctx = {
    organizationId: org.id,
    userId: sales.id,
    role: "SALES" as const,
    partyId: null,
    ipAddress: null,
    userAgent: "seed",
    deviceId: null,
    requestId: "seed-sales",
  };
  const lead = await addLead(ctx, {
    name: "Meera Iyer",
    phone: "+919800011122",
    projectId: project.id,
    source: "Walk-in",
  });
  const booking = await bookFlat(ctx, {
    leadId: lead.id,
    unitId: unit.id,
    buyerName: "Meera Iyer",
    baseRupees: "5000000",
    chargesRupees: "0",
    intraState: true,
  });
  const first = await ownerDb.demandScheduleItem.findFirst({
    where: { bookingId: booking.id, milestone: "ON_BOOKING" },
  });
  if (first) await raiseDemand(ctx, first.id);
}

async function ensureFinance(): Promise<void> {
  await seedBooks({
    slug: "red-earth",
    ownerEmail: RED_EARTH.ownerEmail,
    cashRupees: "200000",
    bankRupees: "300000",
    bank: {
      displayName: "Red Earth current account",
      bankName: "Example Cooperative Bank",
      accountNumber: "00011000000011",
      ifsc: "REDB0000001",
    },
  });
  await seedBooks({
    slug: "blue-basin",
    ownerEmail: BLUE_BASIN.ownerEmail,
    cashRupees: "50000",
    bankRupees: null,
    bank: null,
  });
}

async function seedBooks(input: {
  slug: string;
  ownerEmail: string;
  cashRupees: string;
  bankRupees: string | null;
  bank: { displayName: string; bankName: string; accountNumber: string; ifsc: string } | null;
}): Promise<void> {
  const org = await ownerDb.organization.findUnique({ where: { slug: input.slug } });
  const owner = await ownerDb.user.findUnique({ where: { email: input.ownerEmail } });
  if (!org || !owner) return;
  const ctx: TenantContext = {
    organizationId: org.id,
    userId: owner.id,
    role: "OWNER",
    partyId: null,
    ipAddress: null,
    userAgent: "seed",
    deviceId: null,
    requestId: "seed-finance",
  };
  const cash =
    (await ownerDb.glAccount.findFirst({ where: { organizationId: org.id, code: "1000" } })) ??
    (await addAccount(ctx, { code: "1000", name: "Cash box", accountType: "ASSET", normalBalance: "DEBIT" }));
  const capital =
    (await ownerDb.glAccount.findFirst({ where: { organizationId: org.id, code: "3000" } })) ??
    (await addAccount(ctx, {
      code: "3000",
      name: "Owner's money in the firm",
      accountType: "EQUITY",
      normalBalance: "CREDIT",
    }));
  const costs = await ownerDb.glAccount.findFirst({ where: { organizationId: org.id, code: "5000" } });
  if (!costs) {
    await addAccount(ctx, { code: "5000", name: "Site costs", accountType: "EXPENSE", normalBalance: "DEBIT" });
  }
  const advances = await ownerDb.glAccount.findFirst({ where: { organizationId: org.id, code: "2100" } });
  if (!advances) {
    await addAccount(ctx, {
      code: "2100",
      name: "Customer advances",
      accountType: "LIABILITY",
      normalBalance: "CREDIT",
    });
  }
  const cashBox = await ownerDb.bankAccount.findFirst({ where: { glAccountId: cash.id } });
  if (!cashBox) {
    await addBankAccount(ctx, {
      glAccountId: cash.id,
      displayName: "Cash box",
      bankName: "",
      accountNumber: "",
      ifsc: "",
      isCash: true,
    });
  }
  let bankGl = await ownerDb.glAccount.findFirst({ where: { organizationId: org.id, code: "1100" } });
  if (input.bank && input.bankRupees && !bankGl) {
    bankGl = await addAccount(ctx, {
      code: "1100",
      name: "Bank account",
      accountType: "ASSET",
      normalBalance: "DEBIT",
    });
  }
  if (input.bank && bankGl) {
    const linked = await ownerDb.bankAccount.findFirst({ where: { glAccountId: bankGl.id } });
    if (!linked) {
      await addBankAccount(ctx, { ...input.bank, glAccountId: bankGl.id, isCash: false });
    }
  }
  const posted = await ownerDb.journalEntry.count({ where: { organizationId: org.id, source: "CAPITAL" } });
  if (posted > 0) return;
  const lines = [{ glAccountId: cash.id, debitPaise: BigInt(input.cashRupees) * 100n, creditPaise: 0n }];
  let credit = BigInt(input.cashRupees) * 100n;
  if (bankGl && input.bankRupees) {
    const bankPaise = BigInt(input.bankRupees) * 100n;
    lines.push({ glAccountId: bankGl.id, debitPaise: bankPaise, creditPaise: 0n });
    credit += bankPaise;
  }
  lines.push({ glAccountId: capital.id, debitPaise: 0n, creditPaise: credit });
  const period = await ownerDb.accountingPeriod.findFirst({
    where: { organizationId: org.id, name: "April 2026" },
  });
  if (!period) return;
  await postJournal(ctx, {
    periodId: period.id,
    entryDate: new Date("2026-04-02T00:00:00.000Z"),
    narration: "Opening money brought in by the owner",
    source: "CAPITAL",
    lines,
  });
}

const entry = process.argv[1]?.includes("prisma/seed");
if (entry) {
  seed()
    .then(async () => {
      await ownerDb.$disconnect();
    })
    .catch(async (error: unknown) => {
      console.error(error);
      await ownerDb.$disconnect();
      process.exit(1);
    });
}
