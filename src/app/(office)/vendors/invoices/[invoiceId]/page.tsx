import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OfficeFrame } from "@/components/office-frame";
import { requireOffice } from "@/server/office";
import { canBuy, canPay, getInvoice, listBanks } from "@/server/vendors";

import { decidePaymentAction, matchInvoiceAction, payInvoiceAction, postInvoiceAction } from "../../actions";

export const dynamic = "force-dynamic";

export default async function InvoicePage({
  params,
  searchParams,
}: {
  params: { invoiceId: string };
  searchParams: { error?: string };
}) {
  const office = await requireOffice();
  const [invoice, banks] = await Promise.all([getInvoice(office.ctx, params.invoiceId), listBanks(office.ctx)]);
  return (
    <OfficeFrame person={office.session.user.name ?? office.session.user.email} firm={office.membership.organizationName} role={office.membership.role}>
      <Link href="/vendors" className="text-sm text-[#8a5a2a]">All vendors</Link>
      <h1 className="text-3xl font-semibold">{invoice.number}</h1>
      <p className="text-[#3f3a33]">{invoice.vendor} · {invoice.order} · {invoice.status.toLowerCase()}</p>
      {searchParams.error ? <p className="rounded-2xl border border-[#e2b4a0] bg-white px-4 py-3 text-sm text-[#6b2d1a]">{searchParams.error}</p> : null}
      <section className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-2xl bg-white p-5"><p className="text-sm text-[#8a5a2a]">Bill total</p><p className="mt-2 text-3xl font-semibold">{invoice.total}</p><p className="mt-2 text-sm">Taxable {invoice.taxable} · GST {invoice.gst} · tax withheld {invoice.tds}</p></div>
        <div className="rounded-2xl bg-[#1c1915] p-5 text-[#f3efe4]"><p className="text-sm text-[#d7b089]">Still to pay the vendor</p><p className="mt-2 text-3xl font-semibold">{invoice.net}</p><p className="mt-2 text-sm">Match: {invoice.match ?? "not matched yet"}</p></div>
      </section>
      {canBuy(office.ctx.role) && !invoice.match ? (
        <form action={matchInvoiceAction}><input type="hidden" name="invoiceId" value={invoice.id} /><Button type="submit">Match the order, the goods, and the bill</Button></form>
      ) : null}
      {canPay(office.ctx.role) && invoice.match === "MATCHED" && invoice.status === "MATCHED" ? (
        <form action={postInvoiceAction}><input type="hidden" name="invoiceId" value={invoice.id} /><Button type="submit">Put the bill on the books</Button></form>
      ) : null}
      {canPay(office.ctx.role) && invoice.status === "APPROVED" && !invoice.paymentStatus ? (
        <form action={payInvoiceAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">Pay the vendor</h2>
          <input type="hidden" name="invoiceId" value={invoice.id} />
          <div className="flex flex-col gap-2">
            <Label htmlFor="bankAccountId">Paid from</Label>
            <select id="bankAccountId" name="bankAccountId" className="min-h-11 rounded-xl border border-[#e2d8c6] bg-white px-3">
              {banks.map((bank) => <option key={bank.id} value={bank.id}>{bank.displayName}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-2"><Label htmlFor="paidOn">Date</Label><Input id="paidOn" name="paidOn" type="date" defaultValue="2026-04-20" /></div>
          <div className="flex flex-col gap-2 sm:col-span-2"><Label htmlFor="reference">Bank reference</Label><Input id="reference" name="reference" placeholder="UTR example" /></div>
          <div className="sm:col-span-2"><Button type="submit">Ask to pay {invoice.net}</Button></div>
        </form>
      ) : null}
      {invoice.paymentStatus ? <p className="rounded-2xl bg-white p-4">Payment {invoice.paymentStatus.toLowerCase()}{invoice.approvalStatus ? ` · approval ${invoice.approvalStatus.toLowerCase()}` : ""}.</p> : null}
      {canPay(office.ctx.role) && invoice.approvalId && invoice.approvalStatus === "PENDING" ? (
        <form action={decidePaymentAction} className="grid gap-3 rounded-2xl bg-white p-5">
          <input type="hidden" name="invoiceId" value={invoice.id} />
          <input type="hidden" name="requestId" value={invoice.approvalId} />
          <Label htmlFor="comment">Reason, if you are the only owner approving your own payment</Label>
          <Input id="comment" name="comment" />
          <div className="flex gap-3">
            <Button type="submit" name="decision" value="APPROVED">Approve</Button>
            <Button type="submit" name="decision" value="REJECTED">Reject</Button>
          </div>
        </form>
      ) : null}
    </OfficeFrame>
  );
}
