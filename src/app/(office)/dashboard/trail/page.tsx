import Link from "next/link";

import { OfficeFrame } from "@/components/office-frame";
import { moneyTrail } from "@/server/dashboard";
import { requireOffice } from "@/server/office";

export const dynamic = "force-dynamic";

export default async function TrailPage({ searchParams }: { searchParams: { partyId?: string } }) {
  const office = await requireOffice();
  const trail = await moneyTrail(office.ctx, searchParams.partyId);
  return (
    <OfficeFrame person={office.session.user.name ?? office.session.user.email} firm={office.membership.organizationName} role={office.membership.role}>
      <Link href="/dashboard" className="text-sm text-[#8a5a2a]">Dashboard</Link>
      <h1 className="text-3xl font-semibold">Money trail</h1>
      <p className="text-[#3f3a33]">Every posted line in the books. Choose a vendor, partner, contractor, or buyer to see their payments and money in.</p>
      <div className="flex flex-wrap gap-2">
        {trail.parties.map((party) => (
          <Link key={party.id} href={`/dashboard/trail?partyId=${party.id}`} className="rounded-full bg-white px-3 py-1 text-sm">{party.displayName}</Link>
        ))}
      </div>
      {trail.partyName ? (
        <section className="rounded-2xl bg-white p-4">
          <h2 className="font-semibold">{trail.partyName}</h2>
          {trail.partyLines.length === 0 ? <p className="mt-2 text-sm">No payment or contribution on this name.</p> : null}
          {trail.partyLines.map((line) => <p key={line} className="mt-1 text-sm">{line}</p>)}
        </section>
      ) : null}
      <section className="flex flex-col gap-2">
        {trail.lines.map((line) => (
          <p key={`${line.number}-${line.account}-${line.debit}-${line.credit}`} className="rounded-2xl bg-white px-4 py-3 text-sm">
            {line.date} · {line.number} · {line.account} · {line.narration} · debit {line.debit} · credit {line.credit}
          </p>
        ))}
      </section>
    </OfficeFrame>
  );
}
