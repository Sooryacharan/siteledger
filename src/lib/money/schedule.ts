import Decimal from "decimal.js";

import { splitGst, type GstPercents, type GstSplit } from "./formulas";
import { halfUpPaise, paiseDecimal, parsePercent } from "./rounding";

export type ScheduleMilestone = {
  milestone: string;
  percent: string;
};

export type ScheduleLine = {
  sortOrder: number;
  milestone: string;
  percent: string;
  basePaise: bigint;
  cgstPaise: bigint;
  sgstPaise: bigint;
  igstPaise: bigint;
  cessPaise: bigint;
  totalPaise: bigint;
};

export type AgreementSchedule = {
  basePaise: bigint;
  chargesPaise: bigint;
  baseGst: GstSplit;
  chargesGst: GstSplit;
  totalPayablePaise: bigint;
  lines: ScheduleLine[];
};

/**
 * Split an agreement into milestone demands.
 * Percents must sum to 100. The last milestone takes the remaining base
 * so the bases add back. GST is the same split used on invoices.
 * Other charges, and the GST on them, sit on the first milestone.
 * The milestone totals then equal what the buyer owes.
 */
export function buildAgreementSchedule(input: {
  basePaise: bigint;
  chargesPaise: bigint;
  supply: "INTRA_STATE" | "INTER_STATE";
  rates: GstPercents;
  milestones: ScheduleMilestone[];
}): AgreementSchedule {
  if (input.basePaise < 0n || input.chargesPaise < 0n) {
    throw new Error("amounts cannot be negative");
  }
  if (input.milestones.length === 0) {
    throw new Error("a payment schedule needs at least one milestone");
  }
  const percents = input.milestones.map((item) => parsePercent(item.percent));
  const sum = percents.reduce((total, percent) => total.plus(percent), new Decimal(0));
  if (!sum.eq(100)) {
    throw new Error("milestone percents must add up to 100");
  }

  const baseGst = splitGst(input.basePaise, input.rates, input.supply);
  const chargesGst = splitGst(input.chargesPaise, input.rates, input.supply);
  const totalPayablePaise =
    input.basePaise + baseGst.gstPaise + input.chargesPaise + chargesGst.gstPaise;

  const bases: bigint[] = [];
  let used = 0n;
  for (let index = 0; index < percents.length; index += 1) {
    if (index === percents.length - 1) {
      bases.push(input.basePaise - used);
      break;
    }
    const share = halfUpPaise(paiseDecimal(input.basePaise).mul(percents[index]!).div(100));
    bases.push(share);
    used += share;
  }

  const lines: ScheduleLine[] = input.milestones.map((item, index) => {
    const gst = splitGst(bases[index] ?? 0n, input.rates, input.supply);
    const basePaise = bases[index] ?? 0n;
    return {
      sortOrder: index + 1,
      milestone: item.milestone,
      percent: item.percent,
      basePaise,
      cgstPaise: gst.cgstPaise,
      sgstPaise: gst.sgstPaise,
      igstPaise: gst.igstPaise,
      cessPaise: gst.cessPaise,
      totalPaise: basePaise + gst.gstPaise,
    };
  });

  const first = lines[0];
  if (first && input.chargesPaise > 0n) {
    first.basePaise += input.chargesPaise;
    first.cgstPaise += chargesGst.cgstPaise;
    first.sgstPaise += chargesGst.sgstPaise;
    first.igstPaise += chargesGst.igstPaise;
    first.cessPaise += chargesGst.cessPaise;
    first.totalPaise =
      first.basePaise + first.cgstPaise + first.sgstPaise + first.igstPaise + first.cessPaise;
  }

  const scheduled = lines.reduce((total, line) => total + line.totalPaise, 0n);
  const drift = totalPayablePaise - scheduled;
  const last = lines[lines.length - 1];
  if (last && drift !== 0n) {
    if (input.supply === "INTRA_STATE") last.sgstPaise += drift;
    else last.igstPaise += drift;
    last.totalPaise += drift;
  }

  return {
    basePaise: input.basePaise,
    chargesPaise: input.chargesPaise,
    baseGst,
    chargesGst,
    totalPayablePaise,
    lines,
  };
}

/** Live dues for one booking. Unallocated receipts still reduce what is owed. */
export function customerDuesPaise(input: {
  openingPaise?: bigint;
  demandsPaise: bigint;
  interestPaise?: bigint;
  receiptCashPaise: bigint;
  buyerTdsPaise?: bigint;
  refundsPaise?: bigint;
}): bigint {
  return (
    (input.openingPaise ?? 0n) +
    input.demandsPaise +
    (input.interestPaise ?? 0n) -
    input.receiptCashPaise -
    (input.buyerTdsPaise ?? 0n) -
    (input.refundsPaise ?? 0n)
  );
}
