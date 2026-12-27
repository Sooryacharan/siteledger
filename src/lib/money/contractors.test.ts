import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { raBillMath, retentionPaise } from "./contractors";

describe("contractor bills", () => {
  it("holds 5% retention on ₹1,00,000 as ₹5,000", () => {
    assert.equal(retentionPaise(10_000_000n, "5"), 500_000n);
  });

  it("recovers the open advance and leaves the rest payable", () => {
    const bill = raBillMath({
      quantity: "100",
      rateRupees: "1000",
      retentionPercent: "5",
      supply: "INTRA_STATE",
      tdsPaise: 200_000n,
      advanceOpenPaise: 1_000_000n,
    });
    assert.equal(bill.grossPaise, 10_000_000n);
    assert.equal(bill.cgstPaise, 900_000n);
    assert.equal(bill.sgstPaise, 900_000n);
    assert.equal(bill.retentionPaise, 500_000n);
    assert.equal(bill.advanceRecoveryPaise, 1_000_000n);
    assert.equal(bill.netPayablePaise, 10_000_000n + 1_800_000n - 500_000n - 200_000n - 1_000_000n);
  });
});
