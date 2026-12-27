"use server";

import { redirect } from "next/navigation";

import type { CapitalInstrument } from "@prisma/client";

import { requireOffice } from "@/server/office";
import { addPartner, allocateUnit, computeShare, recordContribution, saveAgreement } from "@/server/partners";

function isNextRedirect(error: unknown): boolean {
  return typeof error === "object" && error !== null && "digest" in error && String((error as { digest: unknown }).digest).startsWith("NEXT_REDIRECT");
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

export async function addPartnerAction(formData: FormData) {
  const office = await requireOffice();
  await run("/partners", () => addPartner(office.ctx, String(formData.get("name") ?? "")));
  redirect("/partners");
}

export async function contributeAction(formData: FormData) {
  const office = await requireOffice();
  const projectId = String(formData.get("projectId") ?? "");
  await run(`/partners/${projectId}`, () =>
    recordContribution(office.ctx, {
      projectId,
      partnerPartyId: String(formData.get("partnerPartyId") ?? ""),
      contributedOn: String(formData.get("contributedOn") ?? ""),
      rupees: String(formData.get("rupees") ?? ""),
      instrument: String(formData.get("instrument") ?? "EQUITY") as CapitalInstrument,
      bankAccountId: String(formData.get("bankAccountId") ?? ""),
      note: String(formData.get("note") ?? ""),
    }),
  );
  redirect(`/partners/${projectId}`);
}

export async function agreementAction(formData: FormData) {
  const office = await requireOffice();
  const projectId = String(formData.get("projectId") ?? "");
  const first = String(formData.get("residualA") ?? "");
  const second = String(formData.get("residualB") ?? "");
  await run(`/partners/${projectId}`, () =>
    saveAgreement(office.ctx, {
      projectId,
      name: String(formData.get("name") ?? ""),
      effectiveFrom: String(formData.get("effectiveFrom") ?? ""),
      hurdlePartnerId: String(formData.get("hurdlePartnerId") ?? ""),
      hurdleRate: String(formData.get("hurdleRate") ?? ""),
      residual: [
        { partnerPartyId: first, percent: String(formData.get("percentA") ?? ""), absorbsRounding: false },
        { partnerPartyId: second, percent: String(formData.get("percentB") ?? ""), absorbsRounding: true },
      ],
    }),
  );
  redirect(`/partners/${projectId}`);
}

export async function computeAction(formData: FormData) {
  const office = await requireOffice();
  const projectId = String(formData.get("projectId") ?? "");
  await run(`/partners/${projectId}`, () =>
    computeShare(office.ctx, { projectId, asOf: String(formData.get("asOf") ?? "") }),
  );
  redirect(`/partners/${projectId}`);
}

export async function allocateAction(formData: FormData) {
  const office = await requireOffice();
  const projectId = String(formData.get("projectId") ?? "");
  await run(`/partners/${projectId}`, () =>
    allocateUnit(office.ctx, {
      projectId,
      unitId: String(formData.get("unitId") ?? ""),
      partnerPartyId: String(formData.get("partnerPartyId") ?? ""),
      effectiveFrom: String(formData.get("effectiveFrom") ?? ""),
    }),
  );
  redirect(`/partners/${projectId}`);
}
