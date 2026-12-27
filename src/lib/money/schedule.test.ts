import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildAgreementSchedule, customerDuesPaise } from "./schedule";

const RATES = { cgstPercent: "9", sgstPercent: "9", igstPercent: "18", cessPercent: "0" };

describe("payment schedule", () => {
  it("splits a flat price so the milestones add up to what the buyer owes", () => {
    const schedule = buildAgreementSchedule({
      basePaise: 10_000_000n,
      chargesPaise: 0n,
      supply: "INTRA_STATE",
      rates: RATES,
      milestones: [
        { milestone: "ON_BOOKING", percent: "10" },
        { milestone: "ON_AGREEMENT", percent: "20" },
        { milestone: "ON_PLINTH", percent: "20" },
        { milestone: "ON_SLAB", percent: "20" },
        { milestone: "ON_POSSESSION", percent: "30" },
      ],
    });
    assert.equal(schedule.baseGst.cgstPaise, 900_000n);
    assert.equal(schedule.baseGst.sgstPaise, 900_000n);
    assert.equal(schedule.baseGst.igstPaise, 0n);
    assert.equal(schedule.totalPayablePaise, 11_800_000n);
    const sum = schedule.lines.reduce((total, line) => total + line.totalPaise, 0n);
    assert.equal(sum, schedule.totalPayablePaise);
    const baseSum = schedule.lines.reduce((total, line) => total + line.basePaise, 0n);
    assert.equal(baseSum, 10_000_000n);
  });

  it("puts other charges on the first milestone and keeps the total", () => {
    const schedule = buildAgreementSchedule({
      basePaise: 1_000_000n,
      chargesPaise: 10_000n,
      supply: "INTRA_STATE",
      rates: RATES,
      milestones: [
        { milestone: "ON_BOOKING", percent: "40" },
        { milestone: "ON_POSSESSION", percent: "60" },
      ],
    });
    assert.equal(schedule.lines[0]?.basePaise, 400_000n + 10_000n);
    const sum = schedule.lines.reduce((total, line) => total + line.totalPaise, 0n);
    assert.equal(sum, schedule.totalPayablePaise);
    assert.ok(schedule.lines.every((line) => line.igstPaise === 0n));
  });

  it("uses only IGST when the buyer is in another state", () => {
    const schedule = buildAgreementSchedule({
      basePaise: 100_000n,
      chargesPaise: 0n,
      supply: "INTER_STATE",
      rates: RATES,
      milestones: [{ milestone: "ON_BOOKING", percent: "100" }],
    });
    assert.equal(schedule.lines[0]?.cgstPaise, 0n);
    assert.equal(schedule.lines[0]?.sgstPaise, 0n);
    assert.equal(schedule.lines[0]?.igstPaise, 18_000n);
    assert.equal(schedule.lines[0]?.totalPaise, 118_000n);
  });

  it("refuses percents that do not add up to 100", () => {
    assert.throws(() =>
      buildAgreementSchedule({
        basePaise: 100n,
        chargesPaise: 0n,
        supply: "INTRA_STATE",
        rates: RATES,
        milestones: [
          { milestone: "ON_BOOKING", percent: "40" },
          { milestone: "ON_POSSESSION", percent: "40" },
        ],
      }),
    );
  });

  it("reduces dues by the cash received and by the tax the buyer withheld", () => {
    assert.equal(
      customerDuesPaise({
        demandsPaise: 1_180_000n,
        receiptCashPaise: 500_000n,
        buyerTdsPaise: 10_000n,
      }),
      670_000n,
    );
  });
});
