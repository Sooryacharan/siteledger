import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OfficeFrame } from "@/components/office-frame";
import { requireOffice } from "@/server/office";
import { canWritePartners, listPartnerProjects, listPartners } from "@/server/partners";

import { addPartnerAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function PartnersPage({ searchParams }: { searchParams: { error?: string } }) {
  const office = await requireOffice();
  const [partners, projects] = await Promise.all([listPartners(office.ctx), listPartnerProjects(office.ctx)]);
  return (
    <OfficeFrame person={office.session.user.name ?? office.session.user.email} firm={office.membership.organizationName} role={office.membership.role}>
      <div>
        <p className="text-xs uppercase tracking-[0.14em] text-[#8a5a2a]">Partners</p>
        <h1 className="text-3xl font-semibold">Capital and share</h1>
        <p className="mt-2 max-w-2xl text-[#3f3a33]">Each partner’s money in, and the share worked out from the agreement. A later run replaces the earlier share. It does not add to it.</p>
      </div>
      {searchParams.error ? <p className="rounded-2xl border border-[#e2b4a0] bg-white px-4 py-3 text-sm text-[#6b2d1a]">{searchParams.error}</p> : null}
      <section className="flex flex-col gap-2">
        {partners.map((partner) => (
          <div key={partner.id} className="rounded-2xl bg-white px-4 py-3">
            <p className="font-medium">{partner.name}</p>
            <p className="text-sm text-[#3f3a33]">Money in {partner.capital}</p>
          </div>
        ))}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Projects</h2>
        {projects.map((project) => (
          <Link key={project.id} href={`/partners/${project.id}`} className="rounded-2xl bg-white px-4 py-3 font-medium">{project.name}</Link>
        ))}
      </section>
      {canWritePartners(office.ctx.role) ? (
        <form action={addPartnerAction} className="flex flex-col gap-3 rounded-2xl bg-white p-5">
          <Label htmlFor="name">Partner name</Label>
          <Input id="name" name="name" required />
          <Button type="submit">Save the partner</Button>
        </form>
      ) : null}
    </OfficeFrame>
  );
}
