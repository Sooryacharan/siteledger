import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OfficeFrame } from "@/components/office-frame";
import { requireOffice } from "@/server/office";
import { canWriteLeads, listOpenUnits } from "@/server/sales";
import { withTenant } from "@/server/db";

import { bookFlatAction, moveLeadAction } from "../../actions";

export const dynamic = "force-dynamic";

const STEPS = ["NEW", "CONTACTED", "VISIT_PLANNED", "VISITED", "NEGOTIATING", "BOOKED", "LOST"] as const;
const LABEL: Record<string, string> = {
  NEW: "New enquiry",
  CONTACTED: "Spoken to",
  VISIT_PLANNED: "Visit planned",
  VISITED: "Visited",
  NEGOTIATING: "Talking price",
  BOOKED: "Booked",
  LOST: "Not going ahead",
};

export default async function LeadPage({
  params,
  searchParams,
}: {
  params: { leadId: string };
  searchParams: { error?: string };
}) {
  const office = await requireOffice();
  const lead = await withTenant(office.ctx, (tx) =>
    tx.lead.findFirst({ where: { id: params.leadId }, include: { project: true } }),
  );
  if (!lead) {
    return (
      <OfficeFrame person={office.session.user.name ?? office.session.user.email} firm={office.membership.organizationName} role={office.membership.role}>
        <p>That enquiry is not in this firm.</p>
      </OfficeFrame>
    );
  }
  const units = lead.projectId ? await listOpenUnits(office.ctx, lead.projectId) : [];
  const canWrite = canWriteLeads(office.ctx.role);
  return (
    <OfficeFrame person={office.session.user.name ?? office.session.user.email} firm={office.membership.organizationName} role={office.membership.role}>
      <Link href="/sales" className="text-sm text-[#8a5a2a]">All enquiries</Link>
      <h1 className="text-3xl font-semibold">{lead.name}</h1>
      <p className="text-[#3f3a33]">{lead.project?.name ?? "No project"} · {lead.phoneE164 ?? "No phone"} · {LABEL[lead.status]}</p>
      {searchParams.error ? <p className="rounded-2xl border border-[#e2b4a0] bg-white px-4 py-3 text-sm text-[#6b2d1a]">{searchParams.error}</p> : null}
      {canWrite ? (
        <div className="flex flex-wrap gap-2">
          {STEPS.map((status) => (
            <form key={status} action={moveLeadAction}>
              <input type="hidden" name="leadId" value={lead.id} />
              <input type="hidden" name="status" value={status} />
              <Button type="submit" variant={lead.status === status ? "default" : "outline"}>{LABEL[status]}</Button>
            </form>
          ))}
        </div>
      ) : null}
      {canWrite && units.length > 0 ? (
        <form action={bookFlatAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">Book a flat</h2>
          <input type="hidden" name="leadId" value={lead.id} />
          <div className="flex flex-col gap-2">
            <Label htmlFor="unitId">Flat</Label>
            <select id="unitId" name="unitId" className="min-h-11 rounded-xl border border-[#e2d8c6] bg-white px-3">
              {units.map((unit) => (
                <option key={unit.id} value={unit.id}>{unit.flatNumber}</option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-2"><Label htmlFor="buyerName">Buyer</Label><Input id="buyerName" name="buyerName" required defaultValue={lead.name} /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="baseRupees">Flat price, rupees</Label><Input id="baseRupees" name="baseRupees" required placeholder="5000000" /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="chargesRupees">Other charges, rupees</Label><Input id="chargesRupees" name="chargesRupees" placeholder="0" /></div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" name="intraState" defaultChecked /> Buyer is in the same state, so GST splits into CGST and SGST</label>
          <div className="sm:col-span-2"><Button type="submit" size="large">Book this flat</Button></div>
        </form>
      ) : null}
    </OfficeFrame>
  );
}
