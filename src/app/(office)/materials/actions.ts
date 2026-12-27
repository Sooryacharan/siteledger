"use server";

import { redirect } from "next/navigation";

import { requireOffice } from "@/server/office";
import { issueMaterial } from "@/server/materials";

export async function issueMaterialAction(formData: FormData) {
  const office = await requireOffice();
  try {
    await issueMaterial(office.ctx, {
      storeId: String(formData.get("storeId") ?? ""),
      materialId: String(formData.get("materialId") ?? ""),
      quantity: String(formData.get("quantity") ?? ""),
      wastageQuantity: String(formData.get("wastageQuantity") ?? ""),
      wastageReason: String(formData.get("wastageReason") ?? ""),
      issuedOn: String(formData.get("issuedOn") ?? ""),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "That did not save";
    redirect(`/materials?error=${encodeURIComponent(message)}`);
  }
  redirect("/materials");
}
