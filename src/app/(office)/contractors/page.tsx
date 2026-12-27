import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OfficeFrame } from "@/components/office-frame";
import { canOfficeContract, canPayContract, canSiteContract, contractorsDesk } from "@/server/contractors";
import { requireOffice } from "@/server/office";

import {
  addContractorAction,
  addWorkerAction,
  attendanceAction,
  billAction,
  measureAction,
  postBillAction,
  workOrderAction,
} from "./actions";

export const dynamic = "force-dynamic";

export default async function ContractorsPage({ searchParams }: { searchParams: { error?: string } }) {
  const office = await requireOffice();
  const desk = await contractorsDesk(office.ctx);
  return (
    <OfficeFrame person={office.session.user.name ?? office.session.user.email} firm={office.membership.organizationName} role={office.membership.role}>
      <div>
        <p className="text-xs uppercase tracking-[0.14em] text-[#8a5a2a]">Contractors</p>
        <h1 className="text-3xl font-semibold">Work, measurement, and wages</h1>
        <p className="mt-2 max-w-2xl text-[#3f3a33]">A bill uses checked measurements. Retention and any open advance come off before the contractor is paid. A wage follows the attendance rule.</p>
      </div>
      {searchParams.error ? <p className="rounded-2xl border border-[#e2b4a0] bg-white px-4 py-3 text-sm text-[#6b2d1a]">{searchParams.error}</p> : null}
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Work orders</h2>
        {desk.orders.map((order) => (
          <div key={order.id} className="rounded-2xl bg-white px-4 py-3">
            <p className="font-medium">{order.number} · {order.title}</p>
            <p className="text-sm text-[#3f3a33]">{order.contractor} · {order.line} · advance still open {order.advanceOpen}</p>
            {canSiteContract(office.ctx.role) ? (
              <form action={measureAction} className="mt-3 grid gap-2 sm:grid-cols-3">
                <input type="hidden" name="workOrderId" value={order.id} />
                <Input name="quantity" placeholder="Quantity measured" required />
                <Input name="measuredOn" type="date" defaultValue="2026-04-24" />
                <Input name="locationNote" placeholder="Where" defaultValue="Tower A" />
                <Button type="submit">Save the measurement</Button>
              </form>
            ) : null}
            {canOfficeContract(office.ctx.role) ? (
              <form action={billAction} className="mt-2">
                <input type="hidden" name="workOrderId" value={order.id} />
                <input type="hidden" name="periodEnd" value="2026-04-25" />
                <Button type="submit">Bill the checked measurements</Button>
              </form>
            ) : null}
          </div>
        ))}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Bills</h2>
        {desk.bills.map((bill) => (
          <div key={bill.id} className="rounded-2xl bg-white px-4 py-3">
            <p className="font-medium">{bill.number} · {bill.order} · {bill.status.toLowerCase()}</p>
            <p className="text-sm text-[#3f3a33]">Still to pay {bill.net} · retention held {bill.retention} · advance recovered {bill.recovery}</p>
            {canPayContract(office.ctx.role) && bill.status === "SUBMITTED" ? (
              <form action={postBillAction} className="mt-2">
                <input type="hidden" name="billId" value={bill.id} />
                <Button type="submit">Put the bill on the books</Button>
              </form>
            ) : null}
          </div>
        ))}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Attendance</h2>
        {desk.attendance.map((row) => (
          <p key={row.id} className="rounded-2xl bg-white px-4 py-3 text-sm">{row.date} · {row.worker} · {row.status.toLowerCase()} · {row.wage}</p>
        ))}
      </section>
      {canOfficeContract(office.ctx.role) ? (
        <form action={addContractorAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">Add a contractor</h2>
          <Input name="name" placeholder="Name" required />
          <Input name="retention" placeholder="Retention percent" defaultValue="5" />
          <Button type="submit">Save the contractor</Button>
        </form>
      ) : null}
      {canOfficeContract(office.ctx.role) && desk.contractors[0] && desk.projects[0] ? (
        <form action={workOrderAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">Issue a work order</h2>
          <select name="projectId" className="min-h-11 rounded-xl border border-[#e2d8c6] px-3">
            {desk.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
          <select name="contractorPartyId" className="min-h-11 rounded-xl border border-[#e2d8c6] px-3">
            {desk.contractors.map((contractor) => <option key={contractor.id} value={contractor.id}>{contractor.name}</option>)}
          </select>
          <Input name="title" placeholder="Work" defaultValue="Blockwork" />
          <Input name="quantity" placeholder="Quantity" required />
          <Input name="rateRupees" placeholder="Rate in rupees" required />
          <Input name="uom" defaultValue="sqft" />
          <Button type="submit">Save the work order</Button>
        </form>
      ) : null}
      {canSiteContract(office.ctx.role) && desk.contractors[0] ? (
        <form action={addWorkerAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">Add a worker</h2>
          <Input name="name" required placeholder="Name" />
          <Input name="rupees" required placeholder="Daily wage" />
          <input type="hidden" name="contractorPartyId" value={desk.contractors[0].id} />
          <Button type="submit">Save the worker</Button>
        </form>
      ) : null}
      {canSiteContract(office.ctx.role) && desk.workers[0] && desk.projects[0] ? (
        <form action={attendanceAction} className="grid gap-3 rounded-2xl bg-white p-5 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">Mark attendance</h2>
          <input type="hidden" name="projectId" value={desk.projects[0].id} />
          <select name="workerId" className="min-h-11 rounded-xl border border-[#e2d8c6] px-3">
            {desk.workers.map((worker) => <option key={worker.id} value={worker.id}>{worker.name}</option>)}
          </select>
          <Input name="workDate" type="date" defaultValue="2026-04-24" />
          <select name="status" className="min-h-11 rounded-xl border border-[#e2d8c6] px-3">
            <option value="PRESENT">Present</option>
            <option value="HALF_DAY">Half day</option>
            <option value="ABSENT">Absent</option>
          </select>
          <Label htmlFor="overtimeHours">Overtime hours</Label>
          <Input id="overtimeHours" name="overtimeHours" defaultValue="0" />
          <Button type="submit">Save attendance</Button>
        </form>
      ) : null}
    </OfficeFrame>
  );
}
