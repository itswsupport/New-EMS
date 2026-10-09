import { NextResponse, type NextRequest } from "next/server";
import { istDateTime } from "@/lib/format";
import { getTopology, PLANT_DEFAULTS } from "@/lib/topology";
import { getSelectedPlant } from "@/lib/plant";
import {
  BLOCK_SECONDS,
  BLOCK_WINDOW_MAX_DAYS,
  resolveWin,
  telemetryBlocks,
  type RawRow,
} from "@/lib/queries";
import {
  READING_COLUMNS,
  annotateBlocks,
  demandMinutesFor,
  exportFileName,
  isReadingSortKey,
  readingsWindow,
  sortBlocks,
} from "@/lib/readings";
import { buildStyledXlsx } from "@/lib/xlsx";

export const dynamic = "force-dynamic";

/**
 * The Readings table as a styled .xlsx: one row per meter per 15-minute block.
 * It is built from the same block fetch and the same helpers as the page, so the
 * numbers, the greying of blocks that are not full averages and the sort all
 * match what is on screen. The page's export link carries the window it resolved;
 * a bare request falls back to the shop day (06:00 IST → now) as the page does.
 */
export async function GET(req: NextRequest) {
  try {
    const { plant, config } = await getSelectedPlant();
    const topo = await getTopology(plant);
    if (topo.allIds.length === 0) {
      return new NextResponse("No meters for this plant", { status: 404 });
    }

    const q = req.nextUrl.searchParams;
    const now = new Date();
    const { win } = readingsWindow(
      {
        range: q.get("range") ?? undefined,
        from: q.get("from") ?? undefined,
        to: q.get("to") ?? undefined,
      },
      now,
    );
    const { fromTs, toTs } = resolveWin(win);

    const sortParam = q.get("sort") ?? undefined;
    const sort = isReadingSortKey(sortParam) ? (sortParam as string) : "block";
    const dir = q.get("dir") === "asc" ? "asc" : "desc";

    // Respect the Filters meter multi-select (?meter CSV); empty/unknown → all meters.
    const picked = (q.get("meter") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((id) => topo.allIds.includes(id));
    const shown = picked.length ? picked : topo.allIds;

    // Every meter on the plant is read (as on the page): what counts as a full
    // block is judged against the best-supplied meter on the bus.
    const { blocks, capped, coveredFrom } = await telemetryBlocks(plant, topo.allIds, fromTs, toTs);
    const blockMin = config?.demandBlockMin ?? PLANT_DEFAULTS.demandBlockMin;
    const rows = sortBlocks(
      annotateBlocks(blocks, blockMin, now).filter((r) => shown.includes(r.meter)),
      sort,
      dir,
    );

    // Describe the blocks actually in the file: whole blocks are exported, so the
    // range can start a little before and end a little after the window asked for.
    const starts = rows.map((r) => Date.parse(r.t));
    const span = rows.length
      ? `Blocks ${istDateTime(new Date(Math.min(...starts)))} → ` +
        `${istDateTime(new Date(Math.max(...starts) + BLOCK_SECONDS * 1000))} IST`
      : `${istDateTime(fromTs)} → ${istDateTime(toTs)} IST (no readings)`;

    const plantName = config?.name ?? plant;
    const buf = await buildStyledXlsx({
      columns: READING_COLUMNS,
      rows: rows as unknown as RawRow[],
      sheetName: "15-min readings",
      title: `${plantName} — 15-minute averages`,
      subtitle:
        `${span} · meters: ${shown.join(", ")} · ` +
        `${rows.length.toLocaleString()} rows · exported ${istDateTime(now)} IST · ` +
        `MD = highest ${demandMinutesFor(blockMin)}-minute demand so far · ` +
        `rows in grey italics are not full 15-minute averages (block still filling, or readings missing)`,
      // The same rows the on-screen table greys.
      mutedRow: (row) => row.status !== "complete",
      capped,
      capNote:
        `The window asked for is longer than ${BLOCK_WINDOW_MAX_DAYS} days, so only its newest part ` +
        `is included, from ${istDateTime(coveredFrom)} IST. Export a shorter range for an earlier period.`,
    });

    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${exportFileName(plantName, fromTs, toTs)}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("[readings/export] failed:", err);
    return new NextResponse("The export could not be created. Please try again.", {
      status: 500,
    });
  }
}
