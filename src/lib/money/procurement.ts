import Decimal from "decimal.js";

import { halfUpPaise } from "./rounding";
import { splitGst, type GstSplit } from "./formulas";

const QTY = /^\d+(\.\d{1,4})?$/;
const RATE = /^\d+(\.\d{1,4})?$/;

export function parseQuantity(value: string): string {
  const trimmed = value.trim();
  if (!QTY.test(trimmed) || new Decimal(trimmed).lte(0)) {
    throw new Error("Enter a quantity above zero, with at most four decimal places.");
  }
  return new Decimal(trimmed).toFixed(4);
}

export function parseRateRupees(value: string): string {
  const trimmed = value.trim();
  if (!RATE.test(trimmed)) {
    throw new Error("Enter a rate in rupees, with at most four decimal places.");
  }
  return new Decimal(trimmed).toFixed(4);
}

/** Quantity times the rupee rate, half-up to paise. */
export function lineAmountPaise(quantity: string, rateRupees: string): bigint {
  const qty = new Decimal(parseQuantity(quantity));
  const rate = new Decimal(parseRateRupees(rateRupees));
  return halfUpPaise(qty.mul(rate).mul(100));
}

export type InvoiceLineMath = {
  taxablePaise: bigint;
  gst: GstSplit;
};

export function invoiceLineMath(input: {
  quantity: string;
  rateRupees: string;
  supply: "INTRA_STATE" | "INTER_STATE";
  cgstPercent: string;
  sgstPercent: string;
  igstPercent: string;
}): InvoiceLineMath {
  const taxablePaise = lineAmountPaise(input.quantity, input.rateRupees);
  const gst = splitGst(
    taxablePaise,
    {
      cgstPercent: input.cgstPercent,
      sgstPercent: input.sgstPercent,
      igstPercent: input.igstPercent,
      cessPercent: "0",
    },
    input.supply,
  );
  return { taxablePaise, gst };
}

export function invoiceTotals(
  lines: InvoiceLineMath[],
  tdsPaise: bigint,
): {
  taxablePaise: bigint;
  cgstPaise: bigint;
  sgstPaise: bigint;
  igstPaise: bigint;
  cessPaise: bigint;
  totalPaise: bigint;
  tdsPaise: bigint;
  netPayablePaise: bigint;
} {
  if (tdsPaise < 0n) throw new Error("TDS cannot be negative");
  let taxablePaise = 0n;
  let cgstPaise = 0n;
  let sgstPaise = 0n;
  let igstPaise = 0n;
  let cessPaise = 0n;
  for (const line of lines) {
    taxablePaise += line.taxablePaise;
    cgstPaise += line.gst.cgstPaise;
    sgstPaise += line.gst.sgstPaise;
    igstPaise += line.gst.igstPaise;
    cessPaise += line.gst.cessPaise;
  }
  const totalPaise = taxablePaise + cgstPaise + sgstPaise + igstPaise + cessPaise;
  if (tdsPaise > totalPaise) throw new Error("TDS cannot be more than the bill");
  return {
    taxablePaise,
    cgstPaise,
    sgstPaise,
    igstPaise,
    cessPaise,
    totalPaise,
    tdsPaise,
    netPayablePaise: totalPaise - tdsPaise,
  };
}

export type MatchVerdict = "MATCHED" | "QTY_VARIANCE" | "RATE_VARIANCE" | "MISSING_GRN" | "MISSING_PO";

/** A line matches only when the purchase order and the accepted goods are both present and equal. */
export function matchLine(input: {
  invoiceQty: string;
  invoiceRateRupees: string;
  poQty: string | null;
  poRateRupees: string | null;
  grnAcceptedQty: string | null;
}): MatchVerdict {
  if (input.poQty == null || input.poRateRupees == null) return "MISSING_PO";
  if (input.grnAcceptedQty == null) return "MISSING_GRN";
  const invoiceQty = new Decimal(input.invoiceQty);
  if (!invoiceQty.eq(input.poQty) || !invoiceQty.eq(input.grnAcceptedQty)) return "QTY_VARIANCE";
  if (!new Decimal(input.invoiceRateRupees).eq(input.poRateRupees)) return "RATE_VARIANCE";
  return "MATCHED";
}

export function matchHeader(lines: MatchVerdict[]): MatchVerdict {
  if (lines.length === 0) return "MISSING_PO";
  const order: MatchVerdict[] = ["MISSING_PO", "MISSING_GRN", "QTY_VARIANCE", "RATE_VARIANCE"];
  for (const status of order) {
    if (lines.includes(status)) return status;
  }
  return "MATCHED";
}
