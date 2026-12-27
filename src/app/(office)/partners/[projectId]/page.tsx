import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OfficeFrame } from "@/components/office-frame";
import { requireOffice } from "@/server/office";
import { canWritePartners, listBanksForPartners, listPartners, partnerDesk } from "@/server/partners";

import { agreementAction, allocateAction, computeAction, contributeAction } from "../actions";

export const dynamic = "force-dynamic";

export default async function PartnerProjectPage({
  params,
  searchParams,
}: {
  params: { projectId: string };
  searchParams: { error?: string };
}) {
  const office = await requireOffice();
  const [desk, partners, banks] = await Promise.all([
    partnerDesk(office.ctx, params.projectId),
    listPartners(office.ctx),
    listBanksForPartners(office.ctx),
  ]);
  const write = canWritePartners(office.ctx.role);
  return (
    <OfficeFrame person={office.session.user.name ?? office.session.user.email} firm={office.membership.organizationName} role={office.membership.role}>
      <Link href="/partners" className="text-sm text-[#8a5a2a]">All partners</Link>
      <h1 className="text-3xl font-semibold">{desk.projectName}</h1>
      <p className="text-[#3f3a33]">Project margin used for the share: {desk.margin}</p>
      {searchParams.error ? <p className="rounded-2xl border border-[#e2b4a0] bg-white px-4 py-3 text-sm text-[#6b2d1a]">{searchParams.error}</p> : null}
      <section className="rounded-2xl bg-white p-5">
        <h2 className="text-lg font-semibold">Agreement</h2>
        {desk.agreement ? desk.agreement.rules.map((rule) => (
          <p key={`${rule.partner}-${rule.percent}-${rule.hurdle}`} className="mt-2 text-sm">{rule.partner}{rule.hurdle ? ` · hurdle ${rule.hurdle}%` : ""}{rule.percent ? ` · residual ${rule.percent}%` : ""}</p>
        )) : <p className="mt-2">No agreement yet.</p>}
      </section>
      <section className="rounded-2xl bg-white p-5">
        <h2 className="text-lg font-semibold">Current share</h2>
        {desk.computation ? (
          <>
            <p className="mt-2 text-sm">As of {desk.computation.asOf} on profit {desk.computation.profit}</p>
            {desk.computation.entries.map((entry) => (
              <p key={`${entry.partner}-${entry.type}`} className="mt-1 text-sm">{entry.partner} · {entry.type.toLowerCase()} · {entry.amount}</p>
            ))}
          </>
        ) : <p className="mt-2">The share has not been worked out yet.</p>}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Partner ledger</h2>
        {desk.ledger.map((row) => (
          <p key={row.id} className="rounded-2xl bg-white px-4 py-3 text-sm">{row.date} · {row.partner} · {row.narration} · {row.amount}</p>
        ))}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Flats set aside</h2>
        {desk.allocations.length === 0 ? <p className="rounded-2xl bg-white p-4">No flat is set aside yet.</p> : null}
        {desk.allocations.map((row) => <p key={row.flat} className="rounded-2xl bg-white px-4 py-3 text-sm">Flat {row.flat} · {row.partner}</p>)}
      </section>
      {write ? (
        <>
          <form action={contributeAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
            <h2 className="text-lg font-semibold sm:col-span-2">Record money in</h2>
            <input type="hidden" name="projectId" value={params.projectId} />
            <div className="flex flex-col gap-2">
              <Label htmlFor="partnerPartyId">Partner</Label>
              <select id="partnerPartyId" name="partnerPartyId" className="min-h-11 rounded-xl border border-[#e2d8c6] px-3">
                {partners.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-2"><Label htmlFor="rupees">Rupees</Label><Input id="rupees" name="rupees" required /></div>
            <div className="flex flex-col gap-2"><Label htmlFor="contributedOn">Date</Label><Input id="contributedOn" name="contributedOn" type="date" defaultValue="2026-04-05" /></div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="instrument">Kind</Label>
              <select id="instrument" name="instrument" className="min-h-11 rounded-xl border border-[#e2d8c6] px-3">
                <option value="EQUITY">Capital</option>
                <option value="LOAN">Loan</option>
                <option value="LAND">Land</option>
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="bankAccountId">Landed in</Label>
              <select id="bankAccountId" name="bankAccountId" className="min-h-11 rounded-xl border border-[#e2d8c6] px-3">
                {banks.map((bank) => <option key={bank.id} value={bank.id}>{bank.displayName}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-2"><Label htmlFor="note">Note</Label><Input id="note" name="note" /></div>
            <div className="sm:col-span-2"><Button type="submit">Save the contribution</Button></div>
          </form>
          <form action={agreementAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
            <h2 className="text-lg font-semibold sm:col-span-2">Profit-sharing agreement</h2>
            <input type="hidden" name="projectId" value={params.projectId} />
            <div className="flex flex-col gap-2"><Label htmlFor="name">Name</Label><Input id="name" name="name" defaultValue="Saffron share" /></div>
            <div className="flex flex-col gap-2"><Label htmlFor="effectiveFrom">From</Label><Input id="effectiveFrom" name="effectiveFrom" type="date" defaultValue="2026-04-01" /></div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="hurdlePartnerId">Hurdle partner</Label>
              <select id="hurdlePartnerId" name="hurdlePartnerId" className="min-h-11 rounded-xl border border-[#e2d8c6] px-3">
                <option value="">No hurdle</option>
                {partners.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-2"><Label htmlFor="hurdleRate">Hurdle percent</Label><Input id="hurdleRate" name="hurdleRate" placeholder="12" /></div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="residualA">Residual partner</Label>
              <select id="residualA" name="residualA" className="min-h-11 rounded-xl border border-[#e2d8c6] px-3">
                {partners.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-2"><Label htmlFor="percentA">Percent</Label><Input id="percentA" name="percentA" defaultValue="60" /></div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="residualB">Partner who takes rounding</Label>
              <select id="residualB" name="residualB" className="min-h-11 rounded-xl border border-[#e2d8c6] px-3">
                {partners.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-2"><Label htmlFor="percentB">Percent</Label><Input id="percentB" name="percentB" defaultValue="40" /></div>
            <div className="sm:col-span-2"><Button type="submit">Save the agreement</Button></div>
          </form>
          <form action={computeAction} className="flex flex-col gap-3 rounded-2xl bg-white p-5">
            <input type="hidden" name="projectId" value={params.projectId} />
            <Label htmlFor="asOf">Work out the share as of</Label>
            <Input id="asOf" name="asOf" type="date" defaultValue="2026-04-30" />
            <Button type="submit">Work out the share</Button>
          </form>
          <form action={allocateAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
            <h2 className="text-lg font-semibold sm:col-span-2">Set a flat aside</h2>
            <input type="hidden" name="projectId" value={params.projectId} />
            <div className="flex flex-col gap-2">
              <Label htmlFor="unitId">Flat</Label>
              <select id="unitId" name="unitId" className="min-h-11 rounded-xl border border-[#e2d8c6] px-3">
                {desk.units.map((unit) => <option key={unit.id} value={unit.id}>{unit.flatNumber}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="partnerPartyId">Partner</Label>
              <select id="partnerPartyId" name="partnerPartyId" className="min-h-11 rounded-xl border border-[#e2d8c6] px-3">
                {partners.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
              </select>
            </div>
            <input type="hidden" name="effectiveFrom" value="2026-04-01" />
            <div className="sm:col-span-2"><Button type="submit">Set the flat aside</Button></div>
          </form>
        </>
      ) : null}
    </OfficeFrame>
  );
}
