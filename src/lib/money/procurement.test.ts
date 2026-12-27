import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { tdsPaise } from "./formulas";
import { invoiceLineMath, invoiceTotals, lineAmountPaise, matchHeader, matchLine } from "./procurement";

describe("procurement math", () => {
  it("prices 100 bags at ₹400 as ₹40,000", () => {
    assert.equal(lineAmountPaise("100", "400"), 4_000_000n);
  });

  it("adds intra-state GST and subtracts TDS from what is payable", () => {
    const line = invoiceLineMath({
      quantity: "100",
      rateRupees: "400",
      supply: "INTRA_STATE",
      cgstPercent: "9",
      sgstPercent: "9",
      igstPercent: "18",
    });
    assert.equal(line.gst.cgstPaise, 360_000n);
    assert.equal(line.gst.sgstPaise, 360_000n);
    const tds = tdsPaise({
      taxablePaise: line.taxablePaise,
      ratePercent: "2",
      thresholdPaise: 3_000_000n,
      ytdTaxableBeforePaise: 0n,
    });
    assert.equal(tds, 80_000n);
    const totals = invoiceTotals([line], tds);
    assert.equal(totals.totalPaise, 4_720_000n);
    assert.equal(totals.netPayablePaise, 4_640_000n);
  });

  it("charges no TDS while the year is still at the threshold", () => {
    assert.equal(
      tdsPaise({
        taxablePaise: 1_000_000n,
        ratePercent: "2",
        thresholdPaise: 3_000_000n,
        ytdTaxableBeforePaise: 2_000_000n,
      }),
      0n,
    );
  });

  it("matches only when the order, the goods, and the bill agree", () => {
    assert.equal(
      matchLine({
        invoiceQty: "100.0000",
        invoiceRateRupees: "400.0000",
        poQty: "100.0000",
        poRateRupees: "400.0000",
        grnAcceptedQty: "100.0000",
      }),
      "MATCHED",
    );
    assert.equal(
      matchLine({
        invoiceQty: "100",
        invoiceRateRupees: "400",
        poQty: "100",
        poRateRupees: "400",
        grnAcceptedQty: null,
      }),
      "MISSING_GRN",
    );
    assert.equal(
      matchHeader(["MATCHED", "QTY_VARIANCE"]),
      "QTY_VARIANCE",
    );
  });
});
