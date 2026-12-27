import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OfficeFrame } from "@/components/office-frame";
import { requireOffice } from "@/server/office";
import { canBuy, canSite, listIndents, listInvoices, listProjectsForBuy, listVendors } from "@/server/vendors";

import { addVendorAction, raiseIndentAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function VendorsPage({ searchParams }: { searchParams: { error?: string } }) {
  const office = await requireOffice();
  const [vendors, indents, invoices, projects] = await Promise.all([
    listVendors(office.ctx),
    listIndents(office.ctx),
    listInvoices(office.ctx),
    listProjectsForBuy(office.ctx),
  ]);
  return (
    <OfficeFrame person={office.session.user.name ?? office.session.user.email} firm={office.membership.organizationName} role={office.membership.role}>
      <div>
        <p className="text-xs uppercase tracking-[0.14em] text-[#8a5a2a]">Vendors</p>
        <h1 className="text-3xl font-semibold">Buying for the site</h1>
        <p className="mt-2 max-w-2xl text-[#3f3a33]">Ask for material, compare quotes, receive the goods, match the bill, and pay only what is left after tax withheld.</p>
      </div>
      {searchParams.error ? <p className="rounded-2xl border border-[#e2b4a0] bg-white px-4 py-3 text-sm text-[#6b2d1a]">{searchParams.error}</p> : null}
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Vendors</h2>
        {vendors.map((vendor) => (
          <div key={vendor.id} className="rounded-2xl bg-white px-4 py-3">
            <p className="font-medium">{vendor.name}</p>
            <p className="text-sm text-[#3f3a33]">{vendor.gstin} · KYC {vendor.kyc.toLowerCase()}{vendor.related ? " · related party" : ""}</p>
            {vendor.duplicate.length > 0 ? <p className="text-sm text-[#6b2d1a]">Same PAN, GSTIN, phone, or bank as {vendor.duplicate.join(", ")}.</p> : null}
          </div>
        ))}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Indents</h2>
        {indents.map((indent) => (
          <Link key={indent.id} href={`/vendors/indents/${indent.id}`} className="rounded-2xl bg-white px-4 py-3">
            <p className="font-medium">{indent.number} · {indent.project}</p>
            <p className="text-sm text-[#3f3a33]">{indent.line} · {indent.status.toLowerCase()}</p>
          </Link>
        ))}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Bills</h2>
        {invoices.map((invoice) => (
          <Link key={invoice.id} href={`/vendors/invoices/${invoice.id}`} className="rounded-2xl bg-white px-4 py-3">
            <p className="font-medium">{invoice.number} · {invoice.vendor}</p>
            <p className="text-sm text-[#3f3a33]">{invoice.total} · still to pay {invoice.net} · {invoice.status.toLowerCase()} · {invoice.match}</p>
          </Link>
        ))}
      </section>
      {canSite(office.ctx.role) ? (
        <form action={raiseIndentAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">Ask for cement</h2>
          <div className="flex flex-col gap-2">
            <Label htmlFor="projectId">Project</Label>
            <select id="projectId" name="projectId" className="min-h-11 rounded-xl border border-[#e2d8c6] bg-white px-3">
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-2"><Label htmlFor="quantity">Bags</Label><Input id="quantity" name="quantity" required placeholder="100" /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="neededOn">Needed on</Label><Input id="neededOn" name="neededOn" type="date" defaultValue="2026-04-18" /></div>
          <div className="self-end"><Button type="submit">Save the indent</Button></div>
        </form>
      ) : null}
      {canBuy(office.ctx.role) ? (
        <form action={addVendorAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">Add a vendor</h2>
          <div className="flex flex-col gap-2"><Label htmlFor="name">Name</Label><Input id="name" name="name" required /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="pan">PAN</Label><Input id="pan" name="pan" required /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="gstin">GSTIN</Label><Input id="gstin" name="gstin" required /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="phone">Phone</Label><Input id="phone" name="phone" required /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="bankName">Bank</Label><Input id="bankName" name="bankName" required /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="accountNumber">Account number</Label><Input id="accountNumber" name="accountNumber" required /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="ifsc">IFSC</Label><Input id="ifsc" name="ifsc" required /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="kycNote">KYC checked</Label><Input id="kycNote" name="kycNote" required placeholder="PAN and GSTIN checked" /></div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" name="related" /> Related party</label>
          <div className="sm:col-span-2"><Button type="submit">Save the vendor</Button></div>
        </form>
      ) : null}
    </OfficeFrame>
  );
}
