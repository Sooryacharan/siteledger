import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, describe, it } from "node:test";

import type { MembershipRole } from "@prisma/client";

import { GENESIS_HASH } from "@/lib/integrity/hash";
import { withTenant, disconnectDatabases, ownerDb } from "./db";
import { issueMaterial } from "./materials";
import { appendStock } from "./stock";
import type { TenantContext } from "./tenant";

function context(organizationId: string, userId: string, role: MembershipRole): TenantContext {
  return {
    organizationId,
    userId,
    role,
    partyId: null,
    ipAddress: "203.0.113.70",
    userAgent: "SiteLedgerMaterials/1",
    deviceId: null,
    requestId: "req-materials",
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

describe("materials and stock", () => {
  after(async () => {
    await disconnectDatabases();
  });

  it("issues stock at the weighted average and refuses more than is on hand", async () => {
    const slug = `stock-${randomUUID().slice(0, 8)}`;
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
    const user = await ownerDb.user.create({
      data: { email: `engineer.${slug}@example.test`, name: "Engineer" },
    });
    await ownerDb.membership.create({ data: { organizationId: org.id, userId: user.id, role: "SITE_ENGINEER" } });
    const auditorUser = await ownerDb.user.create({
      data: { email: `auditor.${slug}@example.test`, name: "Auditor" },
    });
    await ownerDb.membership.create({ data: { organizationId: org.id, userId: auditorUser.id, role: "AUDITOR" } });
    const project = await ownerDb.project.create({
      data: { organizationId: org.id, code: "SITE", name: "Site One", stateCode: "36" },
    });
    await ownerDb.projectAssignment.create({
      data: { organizationId: org.id, projectId: project.id, userId: user.id },
    });
    const store = await ownerDb.store.create({
      data: { organizationId: org.id, projectId: project.id, name: "Site store" },
    });
    const material = await ownerDb.material.create({
      data: { organizationId: org.id, sku: "CEM", name: "Cement", uom: "bag" },
    });
    const engineer = context(org.id, user.id, "SITE_ENGINEER");
    await withTenant(engineer, (tx) =>
      appendStock(tx, engineer, {
        projectId: project.id,
        storeId: store.id,
        materialId: material.id,
        movement: "RECEIPT",
        quantity: "150.0000",
        rateRupees: "406.6667",
        valuePaise: 6_100_000n,
        averageRateRupees: "406.666667",
        occurredOn: new Date("2026-04-16T00:00:00.000Z"),
        sourceType: "GOODS_RECEIPT",
        sourceId: randomUUID(),
      }),
    );
    const issued = await issueMaterial(engineer, {
      storeId: store.id,
      materialId: material.id,
      quantity: "10",
      wastageQuantity: "0",
      wastageReason: "",
      issuedOn: "2026-04-22",
    });
    assert.equal(issued.valueLabel, "₹4,066.67");
    const tooMuch = await messageOf(() =>
      issueMaterial(engineer, {
        storeId: store.id,
        materialId: material.id,
        quantity: "200",
        wastageQuantity: "0",
        wastageReason: "",
        issuedOn: "2026-04-23",
      }),
    );
    assert.match(tooMuch, /not enough stock/);
    const auditor = await messageOf(() =>
      issueMaterial(context(org.id, auditorUser.id, "AUDITOR"), {
        storeId: store.id,
        materialId: material.id,
        quantity: "1",
        wastageQuantity: "0",
        wastageReason: "",
        issuedOn: "2026-04-23",
      }),
    );
    assert.match(auditor, /only the site team/);
    const row = await ownerDb.stockLedgerEntry.findFirstOrThrow({
      where: { organizationId: org.id, movement: "ISSUE" },
    });
    assert.equal(row.valuePaise, 406_667n);
    assert.equal(row.quantity.toString(), "-10");
  });
});
