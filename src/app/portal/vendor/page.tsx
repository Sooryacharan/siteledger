import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { requireVendor } from "@/server/office";
import { vendorPortal } from "@/server/vendors";

import { vendorUploadAction } from "@/app/(office)/vendors/actions";

export const dynamic = "force-dynamic";

export default async function VendorPortalPage({ searchParams }: { searchParams: { error?: string } }) {
  const portal = await requireVendor();
  const view = await vendorPortal(portal.ctx);
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-6 bg-[#f3efe4] px-5 py-8 text-[#1c1915]">
      <h1 className="text-3xl font-semibold">{view.name}</h1>
      <p>Your orders, bills, and payments. You can send a bill. You cannot change a payment.</p>
      {searchParams.error ? <p className="rounded-2xl border border-[#e2b4a0] bg-white px-4 py-3 text-sm text-[#6b2d1a]">{searchParams.error}</p> : null}
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Orders</h2>
        {view.orders.map((order) => <p key={order.id} className="rounded-2xl bg-white px-4 py-3">{order.number} · {order.line}</p>)}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Bills</h2>
        {view.invoices.length === 0 ? <p className="rounded-2xl bg-white p-4">No bills yet.</p> : null}
        {view.invoices.map((invoice) => <p key={invoice.id} className="rounded-2xl bg-white px-4 py-3">{invoice.number} · {invoice.net} · {invoice.status.toLowerCase()}</p>)}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Payments</h2>
        {view.payments.length === 0 ? <p className="rounded-2xl bg-white p-4">No payments yet.</p> : null}
        {view.payments.map((payment) => <p key={payment.id} className="rounded-2xl bg-white px-4 py-3">{payment.date} · {payment.amount} · {payment.status.toLowerCase()}</p>)}
      </section>
      {view.orders[0] ? (
        <form action={vendorUploadAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">Send a bill</h2>
          <input type="hidden" name="purchaseOrderId" value={view.orders[0].id} />
          <div className="flex flex-col gap-2"><Label htmlFor="invoiceNumber">Bill number</Label><Input id="invoiceNumber" name="invoiceNumber" required /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="invoiceDate">Bill date</Label><Input id="invoiceDate" name="invoiceDate" type="date" defaultValue="2026-04-17" /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="quantity">Quantity</Label><Input id="quantity" name="quantity" required /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="rateRupees">Rate in rupees</Label><Input id="rateRupees" name="rateRupees" required /></div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" name="intraState" defaultChecked /> Same state</label>
          <div className="sm:col-span-2"><Button type="submit">Send the bill</Button></div>
        </form>
      ) : null}
    </main>
  );
}
