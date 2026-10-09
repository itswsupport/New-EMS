import { NextResponse, type NextRequest } from "next/server";
import { getTopology } from "@/lib/topology";
import { getSelectedPlant } from "@/lib/plant";
import { RAW_COLUMNS, telemetryRowsForExport, winLabel, windowFromParams } from "@/lib/queries";
import { buildStyledXlsx } from "@/lib/xlsx";

export const dynamic = "force-dynamic";

/**
 * Full filtered range for one meter as a styled .xlsx. The window comes from the
 * same params the page uses, capped so a huge span can't exhaust memory.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ meter: string }> },
) {
  const { meter } = await params;

  const { plant, config } = await getSelectedPlant();
  const topo = await getTopology(plant);
  if (!topo.allIds.includes(meter)) {
    return new NextResponse("Unknown meter", { status: 404 });
  }

  const q = req.nextUrl.searchParams;
  const { win } = windowFromParams({
    range: q.get("range") ?? undefined,
    from: q.get("from") ?? undefined,
    to: q.get("to") ?? undefined,
  });
  const sort = q.get("sort") ?? "timestamp";
  const dir = q.get("dir") === "asc" ? "asc" : "desc";

  const { rows, capped, cap } = await telemetryRowsForExport(plant, meter, win, {
    sort,
    dir,
    cap: 100_000,
  });

  const buf = await buildStyledXlsx({
    columns: RAW_COLUMNS,
    rows,
    sheetName: "Readings",
    title: `${config?.name ?? "EMS"} — ${meter} readings`,
    subtitle: `${winLabel(win)} · ${rows.length.toLocaleString()} readings`,
    capped,
    cap,
  });

  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="ems_${meter}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
