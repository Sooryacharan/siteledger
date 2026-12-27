"use server";

import { redirect } from "next/navigation";

import type { AttendanceStatus } from "@prisma/client";

import {
  addContractor,
  addWorker,
  createRaBill,
  createWorkOrder,
  markAttendance,
  postRaBill,
  recordMeasurement,
} from "@/server/contractors";
import { requireOffice } from "@/server/office";

async function run(work: () => Promise<unknown>) {
  try {
    await work();
  } catch (error) {
    const message = error instanceof Error ? error.message : "That did not save";
    redirect(`/contractors?error=${encodeURIComponent(message)}`);
  }
  redirect("/contractors");
}

export async function addContractorAction(formData: FormData) {
  const office = await requireOffice();
  await run(() => addContractor(office.ctx, String(formData.get("name") ?? ""), String(formData.get("retention") ?? "5")));
}

export async function workOrderAction(formData: FormData) {
  const office = await requireOffice();
  await run(() =>
    createWorkOrder(office.ctx, {
      projectId: String(formData.get("projectId") ?? ""),
      contractorPartyId: String(formData.get("contractorPartyId") ?? ""),
      title: String(formData.get("title") ?? ""),
      quantity: String(formData.get("quantity") ?? ""),
      rateRupees: String(formData.get("rateRupees") ?? ""),
      uom: String(formData.get("uom") ?? "sqft"),
    }),
  );
}

export async function measureAction(formData: FormData) {
  const office = await requireOffice();
  await run(() =>
    recordMeasurement(office.ctx, {
      workOrderId: String(formData.get("workOrderId") ?? ""),
      quantity: String(formData.get("quantity") ?? ""),
      measuredOn: String(formData.get("measuredOn") ?? ""),
      locationNote: String(formData.get("locationNote") ?? ""),
    }),
  );
}

export async function billAction(formData: FormData) {
  const office = await requireOffice();
  await run(() =>
    createRaBill(office.ctx, {
      workOrderId: String(formData.get("workOrderId") ?? ""),
      periodEnd: String(formData.get("periodEnd") ?? ""),
    }),
  );
}

export async function postBillAction(formData: FormData) {
  const office = await requireOffice();
  await run(() => postRaBill(office.ctx, String(formData.get("billId") ?? "")));
}

export async function addWorkerAction(formData: FormData) {
  const office = await requireOffice();
  await run(() =>
    addWorker(office.ctx, {
      name: String(formData.get("name") ?? ""),
      rupees: String(formData.get("rupees") ?? ""),
      contractorPartyId: String(formData.get("contractorPartyId") ?? ""),
    }),
  );
}

export async function attendanceAction(formData: FormData) {
  const office = await requireOffice();
  await run(() =>
    markAttendance(office.ctx, {
      projectId: String(formData.get("projectId") ?? ""),
      workerId: String(formData.get("workerId") ?? ""),
      workDate: String(formData.get("workDate") ?? ""),
      status: String(formData.get("status") ?? "PRESENT") as AttendanceStatus,
      overtimeHours: String(formData.get("overtimeHours") ?? "0"),
    }),
  );
}
