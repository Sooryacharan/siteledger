"use server";

import { redirect } from "next/navigation";

import type { LeadStatus } from "@prisma/client";

import { requireOffice } from "@/server/office";
import { addLead, bookFlat, moveLead, raiseDemand, recordReceipt } from "@/server/sales";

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

export async function addLeadAction(formData: FormData) {
  const office = await requireOffice();
  await run("/sales", async () => {
    await addLead(office.ctx, {
      name: String(formData.get("name") ?? ""),
      phone: String(formData.get("phone") ?? ""),
      projectId: String(formData.get("projectId") ?? ""),
      source: String(formData.get("source") ?? ""),
    });
  });
  redirect("/sales");
}

export async function moveLeadAction(formData: FormData) {
  const leadId = String(formData.get("leadId") ?? "");
  const office = await requireOffice();
  await run(`/sales/leads/${leadId}`, () =>
    moveLead(office.ctx, leadId, String(formData.get("status") ?? "CONTACTED") as LeadStatus),
  );
  redirect(`/sales/leads/${leadId}`);
}

export async function bookFlatAction(formData: FormData) {
  const leadId = String(formData.get("leadId") ?? "");
  const office = await requireOffice();
  let bookingId = "";
  await run(`/sales/leads/${leadId}`, async () => {
    const booking = await bookFlat(office.ctx, {
      leadId,
      unitId: String(formData.get("unitId") ?? ""),
      buyerName: String(formData.get("buyerName") ?? ""),
      baseRupees: String(formData.get("baseRupees") ?? ""),
      chargesRupees: String(formData.get("chargesRupees") ?? ""),
      intraState: formData.get("intraState") === "on",
    });
    bookingId = booking.id;
  });
  redirect(`/sales/bookings/${bookingId}`);
}

export async function raiseDemandAction(formData: FormData) {
  const bookingId = String(formData.get("bookingId") ?? "");
  const office = await requireOffice();
  await run(`/sales/bookings/${bookingId}`, () => raiseDemand(office.ctx, String(formData.get("scheduleItemId") ?? "")));
  redirect(`/sales/bookings/${bookingId}`);
}

export async function recordReceiptAction(formData: FormData) {
  const bookingId = String(formData.get("bookingId") ?? "");
  const office = await requireOffice();
  await run(`/sales/bookings/${bookingId}`, () =>
    recordReceipt(office.ctx, {
      bookingId,
      bankAccountId: String(formData.get("bankAccountId") ?? ""),
      rupees: String(formData.get("rupees") ?? ""),
      buyerTdsRupees: String(formData.get("buyerTdsRupees") ?? ""),
      receivedOn: String(formData.get("receivedOn") ?? ""),
      reference: String(formData.get("reference") ?? ""),
    }),
  );
  redirect(`/sales/bookings/${bookingId}`);
}
