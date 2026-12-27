import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OfficeFrame } from "@/components/office-frame";
import { requireOffice } from "@/server/office";
import { canBuy, canSite, getIndent, listVendors } from "@/server/vendors";

import { addQuoteAction, chooseQuoteAction, receiveGoodsAction, recordInvoiceAction } from "../../actions";

export const dynamic = "force-dynamic";

export default async function IndentPage({
  params,
  searchParams,
}: {
  params: { indentId: string };
  searchParams: { error?: string };
}) {
  const office = await requireOffice();
  const [indent, vendors] = await Promise.all([getIndent(office.ctx, params.indentId), listVendors(office.ctx)]);
  const order = indent.purchaseOrders[0];
  return (
    <OfficeFrame person={office.session.user.name ?? office.session.user.email} firm={office.membership.organizationName} role={office.membership.role}>
      <Link href="/vendors" className="text-sm text-[#8a5a2a]">All vendors</Link>
      <h1 className="text-3xl font-semibold">{indent.indentNumber}</h1>
      <p className="text-[#3f3a33]">{indent.project.name} · {indent.lines[0]?.quantity.toString()} {indent.lines[0]?.uom} {indent.lines[0]?.description}</p>
      {searchParams.error ? <p className="rounded-2xl border border-[#e2b4a0] bg-white px-4 py-3 text-sm text-[#6b2d1a]">{searchParams.error}</p> : null}
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Quotes</h2>
        {indent.quotes.length === 0 ? <p className="rounded-2xl bg-white p-4">No quotes yet.</p> : null}
        {indent.quotes.map((quote) => (
          <div key={quote.id} className="rounded-2xl bg-white px-4 py-3">
            <p className="font-medium">{quote.vendor.displayName} · {quote.quoteNumber}</p>
            <p className="text-sm text-[#3f3a33]">₹{quote.lines[0]?.rateRupees.toString()} a bag · {quote.status.toLowerCase()}</p>
            {canBuy(office.ctx.role) && quote.status === "RECEIVED" ? (
              <form action={chooseQuoteAction} className="mt-3 flex flex-col gap-2">
                <input type="hidden" name="indentId" value={indent.id} />
                <input type="hidden" name="quoteId" value={quote.id} />
                <Label htmlFor={`reason-${quote.id}`}>Why this quote</Label>
                <Input id={`reason-${quote.id}`} name="reason" required placeholder="Lowest rate that can deliver this week" />
                <Button type="submit">Choose this quote</Button>
              </form>
            ) : null}
          </div>
        ))}
      </section>
      {canBuy(office.ctx.role) && !order ? (
        <form action={addQuoteAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">Add a quote</h2>
          <input type="hidden" name="indentId" value={indent.id} />
          <div className="flex flex-col gap-2">
            <Label htmlFor="vendorPartyId">Vendor</Label>
            <select id="vendorPartyId" name="vendorPartyId" className="min-h-11 rounded-xl border border-[#e2d8c6] bg-white px-3">
              {vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-2"><Label htmlFor="rateRupees">Rate in rupees</Label><Input id="rateRupees" name="rateRupees" required placeholder="400" /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="quoteDate">Quote date</Label><Input id="quoteDate" name="quoteDate" type="date" defaultValue="2026-04-12" /></div>
          <div className="self-end"><Button type="submit">Save the quote</Button></div>
        </form>
      ) : null}
      {order ? (
        <section className="rounded-2xl bg-white p-5">
          <h2 className="text-lg font-semibold">{order.poNumber} · {order.vendor.displayName}</h2>
          <p className="mt-1 text-sm text-[#3f3a33]">{order.status.toLowerCase()} · {order.goodsReceipts.length} goods receipt</p>
          {indent.comparisons[0] ? <p className="mt-2 text-sm">{indent.comparisons[0].reason}</p> : null}
        </section>
      ) : null}
      {order && canSite(office.ctx.role) && order.goodsReceipts.length === 0 ? (
        <form action={receiveGoodsAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">Receive the goods</h2>
          <input type="hidden" name="indentId" value={indent.id} />
          <input type="hidden" name="purchaseOrderId" value={order.id} />
          <div className="flex flex-col gap-2"><Label htmlFor="acceptedQuantity">Bags accepted</Label><Input id="acceptedQuantity" name="acceptedQuantity" required defaultValue={order.lines[0]?.quantity.toString()} /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="receivedOn">Received on</Label><Input id="receivedOn" name="receivedOn" type="date" defaultValue="2026-04-16" /></div>
          <div className="sm:col-span-2"><Button type="submit">Save the goods receipt</Button></div>
        </form>
      ) : null}
      {order && canBuy(office.ctx.role) && order.goodsReceipts.length > 0 ? (
        <form action={recordInvoiceAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">Record the bill</h2>
          <input type="hidden" name="indentId" value={indent.id} />
          <input type="hidden" name="purchaseOrderId" value={order.id} />
          <div className="flex flex-col gap-2"><Label htmlFor="invoiceNumber">Bill number</Label><Input id="invoiceNumber" name="invoiceNumber" required /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="invoiceDate">Bill date</Label><Input id="invoiceDate" name="invoiceDate" type="date" defaultValue="2026-04-17" /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="quantity">Bags billed</Label><Input id="quantity" name="quantity" required defaultValue={order.lines[0]?.quantity.toString()} /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="rateRupees">Rate in rupees</Label><Input id="rateRupees" name="rateRupees" required defaultValue={order.lines[0]?.rateRupees.toString()} /></div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" name="intraState" defaultChecked /> Vendor is in the same state</label>
          <div className="sm:col-span-2"><Button type="submit">Save the bill</Button></div>
        </form>
      ) : null}
    </OfficeFrame>
  );
}
