import { exceptionCentre, ownerDashboard } from "@/server/dashboard";
import { requireOffice } from "@/server/office";

export const dynamic = "force-dynamic";

export default async function PrintPage() {
  const office = await requireOffice();
  const [dash, exceptions] = await Promise.all([ownerDashboard(office.ctx), exceptionCentre(office.ctx)]);
  return (
    <main className="mx-auto max-w-3xl px-8 py-10 text-[#1c1915]">
      <h1 className="text-3xl font-semibold">SiteLedger report</h1>
      <p className="mt-2">Cash {dash.cash}</p>
      <p>Buyers still owe {dash.receivables}</p>
      <p>Still to pay {dash.payables}</p>
      <p>Flats booked {dash.sold}, agreement value {dash.soldValue}</p>
      {dash.margins.map((row) => <p key={row.id}>{row.name} margin {row.margin}</p>)}
      <h2 className="mt-6 text-xl font-semibold">Exceptions</h2>
      {exceptions.map((item) => <p key={item.detail}>{item.title}. {item.detail}</p>)}
    </main>
  );
}
