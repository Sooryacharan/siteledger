import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OfficeFrame } from "@/components/office-frame";
import { requireOffice } from "@/server/office";
import { canReadSales, canWriteLeads, listBookings, listLeads } from "@/server/sales";
import { listProjects } from "@/server/projects";

import { addLeadAction } from "./actions";

export const dynamic = "force-dynamic";

const STATUS: Record<string, string> = {
  NEW: "New enquiry",
  CONTACTED: "Spoken to",
  VISIT_PLANNED: "Visit planned",
  VISITED: "Visited",
  NEGOTIATING: "Talking price",
  BOOKED: "Booked",
  LOST: "Not going ahead",
};

export default async function SalesPage({ searchParams }: { searchParams: { error?: string } }) {
  const office = await requireOffice();
  if (!canReadSales(office.ctx.role)) {
    return (
      <OfficeFrame person={office.session.user.name ?? office.session.user.email} firm={office.membership.organizationName} role={office.membership.role}>
        <h1 className="text-3xl font-semibold">Sales</h1>
        <p>Enquiries and bookings are for sales, finance, the owner, and the auditor.</p>
      </OfficeFrame>
    );
  }
  const [leads, bookings, projects] = await Promise.all([
    listLeads(office.ctx),
    listBookings(office.ctx),
    listProjects(office.ctx),
  ]);
  const canWrite = canWriteLeads(office.ctx.role);
  return (
    <OfficeFrame person={office.session.user.name ?? office.session.user.email} firm={office.membership.organizationName} role={office.membership.role}>
      <div>
        <p className="text-xs font-medium uppercase tracking-[0.16em] text-[#8a5a2a]">Sales</p>
        <h1 className="text-3xl font-semibold">Enquiries and bookings</h1>
        <p className="mt-2 max-w-2xl text-base leading-7 text-[#3f3a33]">
          A flat can be booked once. The payment schedule is worked out from the price and GST, and it adds up to what the buyer owes.
        </p>
      </div>
      {searchParams.error ? <p className="rounded-2xl border border-[#e2b4a0] bg-white px-4 py-3 text-sm text-[#6b2d1a]">{searchParams.error}</p> : null}
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Enquiries</h2>
        {leads.length === 0 ? <p className="rounded-2xl bg-white p-4">No enquiries yet.</p> : null}
        <ul className="flex flex-col gap-2">
          {leads.map((lead) => (
            <li key={lead.id}>
              <Link href={`/sales/leads/${lead.id}`} className="flex justify-between rounded-2xl bg-white px-4 py-3 hover:border-[#8a5a2a]">
                <span className="font-medium">{lead.name}</span>
                <span className="text-sm text-[#3f3a33]">{lead.projectName} · {STATUS[lead.status] ?? lead.status}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Bookings</h2>
        <ul className="flex flex-col gap-2">
          {bookings.map((booking) => (
            <li key={booking.id}>
              <Link href={`/sales/bookings/${booking.id}`} className="flex justify-between rounded-2xl bg-white px-4 py-3">
                <span className="font-medium">{booking.number} · Flat {booking.flat}</span>
                <span className="text-sm text-[#3f3a33]">{booking.buyer}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
      {canWrite && projects.length > 0 ? (
        <form action={addLeadAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">New enquiry</h2>
          <div className="flex flex-col gap-2"><Label htmlFor="name">Name</Label><Input id="name" name="name" required placeholder="Meera Iyer" /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="phone">Phone</Label><Input id="phone" name="phone" placeholder="+919800011122" /></div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="projectId">Project</Label>
            <select id="projectId" name="projectId" className="min-h-11 rounded-xl border border-[#e2d8c6] bg-white px-3">
              {projects.filter((project) => !project.removed).map((project) => (
                <option key={project.id} value={project.id}>{project.name}</option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-2"><Label htmlFor="source">How they found us</Label><Input id="source" name="source" placeholder="Walk-in" /></div>
          <div className="sm:col-span-2"><Button type="submit" size="large">Save the enquiry</Button></div>
        </form>
      ) : null}
    </OfficeFrame>
  );
}
