import Link from "next/link";

import { OfficeFrame } from "@/components/office-frame";
import { exceptionCentre, ownerDashboard } from "@/server/dashboard";
import { requireOffice } from "@/server/office";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const office = await requireOffice();
  const [dash, exceptions] = await Promise.all([ownerDashboard(office.ctx), exceptionCentre(office.ctx)]);
  return (
    <OfficeFrame person={office.session.user.name ?? office.session.user.email} firm={office.membership.organizationName} role={office.membership.role}>
      <div>
        <p className="text-xs uppercase tracking-[0.14em] text-[#8a5a2a]">Dashboard</p>
        <h1 className="text-3xl font-semibold">Where the money stands</h1>
        <p className="mt-2 text-[#3f3a33]">{dash.next}</p>
      </div>
      <section className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-2xl bg-[#1c1915] p-5 text-[#f3efe4]"><p className="text-sm text-[#d7b089]">Cash</p><p className="mt-2 text-3xl font-semibold">{dash.cash}</p></div>
        <div className="rounded-2xl bg-white p-5"><p className="text-sm text-[#8a5a2a]">Buyers still owe</p><p className="mt-2 text-3xl font-semibold">{dash.receivables}</p></div>
        <div className="rounded-2xl bg-white p-5"><p className="text-sm text-[#8a5a2a]">Still to pay</p><p className="mt-2 text-3xl font-semibold">{dash.payables}</p></div>
        <div className="rounded-2xl bg-white p-5"><p className="text-sm text-[#8a5a2a]">Flats booked</p><p className="mt-2 text-3xl font-semibold">{dash.sold}</p><p className="mt-1 text-sm">Agreement value {dash.soldValue}</p></div>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Project margin</h2>
        {dash.margins.map((row) => <p key={row.id} className="rounded-2xl bg-white px-4 py-3">{row.name} · {row.margin}</p>)}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Exceptions</h2>
        {exceptions.length === 0 ? <p className="rounded-2xl bg-white p-4">No exceptions.</p> : null}
        {exceptions.map((item) => <p key={item.detail} className="rounded-2xl bg-white px-4 py-3 text-sm"><span className="font-medium">{item.title}.</span> {item.detail}</p>)}
      </section>
      <p className="flex gap-4 text-sm">
        <Link href="/dashboard/trail" className="text-[#8a5a2a]">Money trail</Link>
        <a href="/dashboard/export" className="text-[#8a5a2a]">Download the spreadsheet</a>
        <Link href="/dashboard/print" className="text-[#8a5a2a]">Printable report</Link>
      </p>
    </OfficeFrame>
  );
}
