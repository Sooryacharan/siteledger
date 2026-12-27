import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OfficeFrame } from "@/components/office-frame";
import { requireOffice } from "@/server/office";
import { canRecordReceipt, canWriteLeads, getBooking, listBanksForReceipt } from "@/server/sales";

import { raiseDemandAction, recordReceiptAction } from "../../actions";

export const dynamic = "force-dynamic";

export default async function BookingPage({
  params,
  searchParams,
}: {
  params: { bookingId: string };
  searchParams: { error?: string };
}) {
  const office = await requireOffice();
  const [booking, banks] = await Promise.all([
    getBooking(office.ctx, params.bookingId),
    listBanksForReceipt(office.ctx),
  ]);
  const canDemand = canWriteLeads(office.ctx.role);
  const canReceipt = canRecordReceipt(office.ctx.role);
  return (
    <OfficeFrame person={office.session.user.name ?? office.session.user.email} firm={office.membership.organizationName} role={office.membership.role}>
      <Link href="/sales" className="text-sm text-[#8a5a2a]">All sales</Link>
      <div>
        <h1 className="text-3xl font-semibold">{booking.bookingNumber} · Flat {booking.flatNumber}</h1>
        <p className="mt-2 text-[#3f3a33]">{booking.buyer} · {booking.projectName}</p>
      </div>
      {searchParams.error ? <p className="rounded-2xl border border-[#e2b4a0] bg-white px-4 py-3 text-sm text-[#6b2d1a]">{searchParams.error}</p> : null}
      <section className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-2xl bg-[#1c1915] p-5 text-[#f3efe4]">
          <p className="text-xs uppercase tracking-[0.14em] text-[#d7b089]">Agreement value</p>
          <p className="mt-2 text-3xl font-semibold">{booking.totalLabel}</p>
        </div>
        <div className="rounded-2xl bg-white p-5">
          <p className="text-xs uppercase tracking-[0.14em] text-[#8a5a2a]">Still to collect</p>
          <p className="mt-2 text-3xl font-semibold">{booking.duesLabel}</p>
          <p className="mt-2 text-sm text-[#3f3a33]">Raised demands, minus money received and tax the buyer withheld.</p>
        </div>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Payment schedule</h2>
        {booking.lines.map((line) => (
          <div key={line.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white px-4 py-3">
            <div>
              <p className="font-medium">{line.label}</p>
              <p className="text-sm text-[#3f3a33]">{line.totalLabel}{line.demanded ? " · letter sent" : ""}</p>
            </div>
            {canDemand && !line.demanded ? (
              <form action={raiseDemandAction}>
                <input type="hidden" name="bookingId" value={booking.id} />
                <input type="hidden" name="scheduleItemId" value={line.id} />
                <Button type="submit">Send demand letter</Button>
              </form>
            ) : null}
          </div>
        ))}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Customer ledger</h2>
        <p className="text-sm text-[#3f3a33]">Each demand letter is charged. Money received and tax the buyer withheld come off the balance.</p>
        {booking.ledger.length === 0 ? <p className="rounded-2xl bg-white p-4">Nothing on the ledger yet.</p> : null}
        {booking.ledger.map((row) => (
          <div key={row.id} className="grid gap-1 rounded-2xl bg-white px-4 py-3 sm:grid-cols-[7rem_1fr_auto_auto_auto] sm:items-center sm:gap-4">
            <p className="text-sm text-[#3f3a33]">{row.date}</p>
            <p className="font-medium">{row.label}</p>
            <p className="text-sm">{row.chargeLabel}</p>
            <p className="text-sm">{row.creditLabel}</p>
            <p className="text-sm font-medium">{row.balanceLabel}</p>
          </div>
        ))}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Money received</h2>
        {booking.receipts.length === 0 ? <p className="rounded-2xl bg-white p-4">No receipts yet.</p> : null}
        {booking.receipts.map((receipt) => (
          <p key={receipt.id} className="rounded-2xl bg-white px-4 py-3 text-sm">
            {receipt.number} · {receipt.date} · {receipt.amountLabel} received
            {receipt.reference ? ` · ${receipt.reference}` : ""}
            {receipt.tdsLabel !== "₹0.00" ? ` · ${receipt.tdsLabel} tax withheld` : ""}
          </p>
        ))}
      </section>
      {canReceipt && banks.length > 0 ? (
        <form action={recordReceiptAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">Record a receipt</h2>
          <input type="hidden" name="bookingId" value={booking.id} />
          <div className="flex flex-col gap-2">
            <Label htmlFor="bankAccountId">Landed in</Label>
            <select id="bankAccountId" name="bankAccountId" className="min-h-11 rounded-xl border border-[#e2d8c6] bg-white px-3">
              {banks.map((bank) => (
                <option key={bank.id} value={bank.id}>{bank.name}</option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-2"><Label htmlFor="receivedOn">Date</Label><Input id="receivedOn" name="receivedOn" type="date" required defaultValue="2026-04-10" /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="rupees">Rupees received</Label><Input id="rupees" name="rupees" required placeholder="500000" /></div>
          <div className="flex flex-col gap-2"><Label htmlFor="buyerTdsRupees">Tax the buyer withheld</Label><Input id="buyerTdsRupees" name="buyerTdsRupees" placeholder="0" /></div>
          <div className="flex flex-col gap-2 sm:col-span-2"><Label htmlFor="reference">Bank reference</Label><Input id="reference" name="reference" placeholder="UTR example" /></div>
          <div className="sm:col-span-2"><Button type="submit" size="large">Save the receipt</Button></div>
        </form>
      ) : null}
    </OfficeFrame>
  );
}
