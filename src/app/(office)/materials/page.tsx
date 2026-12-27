import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OfficeFrame } from "@/components/office-frame";
import { canIssueMaterial, materialsDesk } from "@/server/materials";
import { requireOffice } from "@/server/office";

import { issueMaterialAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function MaterialsPage({ searchParams }: { searchParams: { error?: string } }) {
  const office = await requireOffice();
  const desk = await materialsDesk(office.ctx);
  return (
    <OfficeFrame person={office.session.user.name ?? office.session.user.email} firm={office.membership.organizationName} role={office.membership.role}>
      <div>
        <p className="text-xs uppercase tracking-[0.14em] text-[#8a5a2a]">Materials</p>
        <h1 className="text-3xl font-semibold">Stock on site</h1>
        <p className="mt-2 max-w-2xl text-[#3f3a33]">Goods received come in at the order rate. An issue leaves at the average rate. Use above the BOQ allowance is flagged.</p>
      </div>
      {searchParams.error ? <p className="rounded-2xl border border-[#e2b4a0] bg-white px-4 py-3 text-sm text-[#6b2d1a]">{searchParams.error}</p> : null}
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">On hand</h2>
        {desk.stock.length === 0 ? <p className="rounded-2xl bg-white p-4">No stock on hand.</p> : null}
        {desk.stock.map((row) => (
          <p key={`${row.storeId}-${row.materialId}`} className="rounded-2xl bg-white px-4 py-3">
            {row.project} · {row.material} · {row.quantity} {row.uom} · average ₹{row.average}
          </p>
        ))}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Against the BOQ</h2>
        {desk.flags.map((flag) => (
          <p key={`${flag.project}-${flag.material}`} className="rounded-2xl bg-white px-4 py-3 text-sm">
            {flag.material}: used {flag.actual}, allowed {flag.expected} on {flag.area} sqft.
            {flag.excess ? " This is above the allowance." : " This is within the allowance."}
          </p>
        ))}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Issues</h2>
        {desk.issues.map((issue) => (
          <p key={issue.id} className="rounded-2xl bg-white px-4 py-3 text-sm">{issue.date} · {issue.project} · {issue.line}</p>
        ))}
      </section>
      {canIssueMaterial(office.ctx.role) && desk.stores[0] && desk.materials[0] ? (
        <form action={issueMaterialAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">Issue material</h2>
          <div className="flex flex-col gap-2">
            <Label htmlFor="storeId">Store</Label>
            <select id="storeId" name="storeId" className="min-h-11 rounded-xl border border-[#e2d8c6] px-3">
              {desk.stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="materialId">Material</Label>
            <select id="materialId" name="materialId" className="min-h-11 rounded-xl border border-[#e2d8c6] px-3">
              {desk.materials.map((material) => <option key={material.id} value={material.id}>{material.name}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-2"><Label htmlFor="quantity">Quantity used</Label><Input id="quantity" name="quantity" required /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="wastageQuantity">Wastage</Label><Input id="wastageQuantity" name="wastageQuantity" placeholder="0" /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="wastageReason">Why it was wasted</Label><Input id="wastageReason" name="wastageReason" /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="issuedOn">Date</Label><Input id="issuedOn" name="issuedOn" type="date" defaultValue="2026-04-22" /></div>
          <div className="sm:col-span-2"><Button type="submit">Save the issue</Button></div>
        </form>
      ) : null}
    </OfficeFrame>
  );
}
