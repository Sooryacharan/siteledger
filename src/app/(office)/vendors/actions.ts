"use server";

import { redirect } from "next/navigation";

import { requireOffice, requireVendor } from "@/server/office";
import {
  addQuote,
  addVendor,
  chooseQuote,
  decideVendorPayment,
  ensureCement,
  matchInvoice,
  payInvoice,
  postInvoice,
  raiseIndent,
  receiveGoods,
  recordInvoice,
} from "@/server/vendors";

function isNextRedirect(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    String((error as { digest: unknown }).digest).startsWith("NEXT_REDIRECT")
  );
}

async function run(path: string, work: () => Promise<unknown>) {
  try {
    await work();
  } catch (error) {
    if (isNextRedirect(error)) throw error;
    const message = error instanceof Error ? error.message : "That did not save";
    redirect(`${path}?error=${encodeURIComponent(message)}`);
  }
}

export async function addVendorAction(formData: FormData) {
  const office = await requireOffice();
  await run("/vendors", () =>
    addVendor(office.ctx, {
      name: String(formData.get("name") ?? ""),
      pan: String(formData.get("pan") ?? ""),
      gstin: String(formData.get("gstin") ?? ""),
      phone: String(formData.get("phone") ?? ""),
      bankName: String(formData.get("bankName") ?? ""),
      accountNumber: String(formData.get("accountNumber") ?? ""),
      ifsc: String(formData.get("ifsc") ?? ""),
      related: formData.get("related") === "on",
      kycNote: String(formData.get("kycNote") ?? ""),
    }),
  );
  redirect("/vendors");
}

export async function raiseIndentAction(formData: FormData) {
  const office = await requireOffice();
  const projectId = String(formData.get("projectId") ?? "");
  await run("/vendors", async () => {
    const ready = await ensureCement(office.ctx, projectId);
    await raiseIndent(office.ctx, {
      projectId,
      materialId: ready.material.id,
      quantity: String(formData.get("quantity") ?? ""),
      neededOn: String(formData.get("neededOn") ?? ""),
    });
  });
  redirect("/vendors");
}

export async function addQuoteAction(formData: FormData) {
  const office = await requireOffice();
  const indentId = String(formData.get("indentId") ?? "");
  await run(`/vendors/indents/${indentId}`, () =>
    addQuote(office.ctx, {
      indentId,
      vendorPartyId: String(formData.get("vendorPartyId") ?? ""),
      rateRupees: String(formData.get("rateRupees") ?? ""),
      quoteDate: String(formData.get("quoteDate") ?? ""),
    }),
  );
  redirect(`/vendors/indents/${indentId}`);
}

export async function chooseQuoteAction(formData: FormData) {
  const office = await requireOffice();
  const indentId = String(formData.get("indentId") ?? "");
  await run(`/vendors/indents/${indentId}`, () =>
    chooseQuote(office.ctx, {
      indentId,
      quoteId: String(formData.get("quoteId") ?? ""),
      reason: String(formData.get("reason") ?? ""),
    }),
  );
  redirect(`/vendors/indents/${indentId}`);
}

export async function receiveGoodsAction(formData: FormData) {
  const office = await requireOffice();
  const indentId = String(formData.get("indentId") ?? "");
  await run(`/vendors/indents/${indentId}`, () =>
    receiveGoods(office.ctx, {
      purchaseOrderId: String(formData.get("purchaseOrderId") ?? ""),
      receivedOn: String(formData.get("receivedOn") ?? ""),
      acceptedQuantity: String(formData.get("acceptedQuantity") ?? ""),
    }),
  );
  redirect(`/vendors/indents/${indentId}`);
}

export async function recordInvoiceAction(formData: FormData) {
  const office = await requireOffice();
  const indentId = String(formData.get("indentId") ?? "");
  let invoiceId = "";
  await run(`/vendors/indents/${indentId}`, async () => {
    const invoice = await recordInvoice(office.ctx, {
      purchaseOrderId: String(formData.get("purchaseOrderId") ?? ""),
      invoiceNumber: String(formData.get("invoiceNumber") ?? ""),
      invoiceDate: String(formData.get("invoiceDate") ?? ""),
      quantity: String(formData.get("quantity") ?? ""),
      rateRupees: String(formData.get("rateRupees") ?? ""),
      intraState: formData.get("intraState") === "on",
    });
    invoiceId = invoice.id;
  });
  redirect(`/vendors/invoices/${invoiceId}`);
}

export async function matchInvoiceAction(formData: FormData) {
  const office = await requireOffice();
  const invoiceId = String(formData.get("invoiceId") ?? "");
  await run(`/vendors/invoices/${invoiceId}`, () => matchInvoice(office.ctx, invoiceId));
  redirect(`/vendors/invoices/${invoiceId}`);
}

export async function postInvoiceAction(formData: FormData) {
  const office = await requireOffice();
  const invoiceId = String(formData.get("invoiceId") ?? "");
  await run(`/vendors/invoices/${invoiceId}`, () => postInvoice(office.ctx, invoiceId));
  redirect(`/vendors/invoices/${invoiceId}`);
}

export async function payInvoiceAction(formData: FormData) {
  const office = await requireOffice();
  const invoiceId = String(formData.get("invoiceId") ?? "");
  await run(`/vendors/invoices/${invoiceId}`, () =>
    payInvoice(office.ctx, {
      invoiceId,
      bankAccountId: String(formData.get("bankAccountId") ?? ""),
      paidOn: String(formData.get("paidOn") ?? ""),
      reference: String(formData.get("reference") ?? ""),
    }),
  );
  redirect(`/vendors/invoices/${invoiceId}`);
}

export async function decidePaymentAction(formData: FormData) {
  const office = await requireOffice();
  const invoiceId = String(formData.get("invoiceId") ?? "");
  await run(`/vendors/invoices/${invoiceId}`, () =>
    decideVendorPayment(office.ctx, {
      requestId: String(formData.get("requestId") ?? ""),
      decision: String(formData.get("decision") ?? "") === "REJECTED" ? "REJECTED" : "APPROVED",
      comment: String(formData.get("comment") ?? ""),
    }),
  );
  redirect(`/vendors/invoices/${invoiceId}`);
}

export async function vendorUploadAction(formData: FormData) {
  const portal = await requireVendor();
  await run("/portal/vendor", () =>
    recordInvoice(portal.ctx, {
      purchaseOrderId: String(formData.get("purchaseOrderId") ?? ""),
      invoiceNumber: String(formData.get("invoiceNumber") ?? ""),
      invoiceDate: String(formData.get("invoiceDate") ?? ""),
      quantity: String(formData.get("quantity") ?? ""),
      rateRupees: String(formData.get("rateRupees") ?? ""),
      intraState: formData.get("intraState") === "on",
    }),
  );
  redirect("/portal/vendor");
}
