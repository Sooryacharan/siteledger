import { dashboardCsv } from "@/server/dashboard";
import { requireOffice } from "@/server/office";

export const dynamic = "force-dynamic";

export async function GET() {
  const office = await requireOffice();
  const csv = await dashboardCsv(office.ctx);
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": "attachment; filename=siteledger-dashboard.csv",
    },
  });
}
