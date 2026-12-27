import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import { seed } from "../../prisma/seed";
import { dashboardCsv, ownerDashboard } from "./dashboard";
import { disconnectDatabases, ownerDb } from "./db";
import type { TenantContext } from "./tenant";

describe("owner dashboard", () => {
  after(async () => {
    await disconnectDatabases();
  });

  it("shows cash, dues, payables, and margin from the posted books", async () => {
    await seed();
    const org = await ownerDb.organization.findUniqueOrThrow({ where: { slug: "red-earth" } });
    const owner = await ownerDb.user.findUniqueOrThrow({ where: { email: "ananya.rao@red-earth.example" } });
    const sales = await ownerDb.user.findUniqueOrThrow({ where: { email: "sana.pillai@red-earth.example" } });
    const ctx: TenantContext = {
      organizationId: org.id,
      userId: owner.id,
      role: "OWNER",
      partyId: null,
      ipAddress: null,
      userAgent: "dashboard",
      deviceId: null,
      requestId: "dash",
    };
    const dash = await ownerDashboard(ctx);
    assert.equal(dash.sold, 1);
    assert.match(dash.receivables, /5,90,000/);
    assert.equal(dash.payables, "₹65,000.00");
    const csv = await dashboardCsv(ctx);
    assert.match(csv, /Cash,/);
    assert.match(csv, /Receivables,/);
    let refused = "";
    try {
      await ownerDashboard({ ...ctx, userId: sales.id, role: "SALES" });
    } catch (error) {
      refused = error instanceof Error ? error.message : String(error);
    }
    assert.match(refused, /dashboard is for the owner/);
  });
});
