import { halfUpPaise, paiseDecimal, parsePercent } from "./rounding";
import { splitGst } from "./formulas";
import { lineAmountPaise } from "./procurement";

/** Retention is a percent of the gross work value, half-up to paise. */
export function retentionPaise(grossPaise: bigint, retentionPercent: string): bigint {
  if (grossPaise < 0n) throw new Error("grossPaise cannot be negative");
  return halfUpPaise(paiseDecimal(grossPaise).mul(parsePercent(retentionPercent)).div(100));
}

export function raBillMath(input: {
  quantity: string;
  rateRupees: string;
  retentionPercent: string;
  supply: "INTRA_STATE" | "INTER_STATE";
  tdsPaise: bigint;
  advanceOpenPaise: bigint;
}): {
  grossPaise: bigint;
  cgstPaise: bigint;
  sgstPaise: bigint;
  igstPaise: bigint;
  retentionPaise: bigint;
  advanceRecoveryPaise: bigint;
  tdsPaise: bigint;
  netPayablePaise: bigint;
} {
  const grossPaise = lineAmountPaise(input.quantity, input.rateRupees);
  const gst = splitGst(
    grossPaise,
    { cgstPercent: "9", sgstPercent: "9", igstPercent: "18", cessPercent: "0" },
    input.supply,
  );
  const held = retentionPaise(grossPaise, input.retentionPercent);
  const billBeforeRecovery = grossPaise + gst.gstPaise - held - input.tdsPaise;
  if (billBeforeRecovery < 0n) throw new Error("deductions are more than the bill");
  const recovery = input.advanceOpenPaise < billBeforeRecovery ? input.advanceOpenPaise : billBeforeRecovery;
  return {
    grossPaise,
    cgstPaise: gst.cgstPaise,
    sgstPaise: gst.sgstPaise,
    igstPaise: gst.igstPaise,
    retentionPaise: held,
    advanceRecoveryPaise: recovery,
    tdsPaise: input.tdsPaise,
    netPayablePaise: billBeforeRecovery - recovery,
  };
}
