import Filters, { type DayPreset } from "@/components/Filters";
import ServerDataTable from "@/components/ServerDataTable";
import TimeSeries from "@/components/TimeSeries";
import { Panel, Notice } from "@/components/Panel";
import DbError from "@/components/DbError";
import EmptyPlant from "@/components/EmptyPlant";
import { fmt, istDateTime } from "@/lib/format";
import { getTopology, PLANT_DEFAULTS } from "@/lib/topology";
import { getSelectedPlant } from "@/lib/plant";
import {
  BLOCK_WINDOW_MAX_DAYS,
  columnHeader,
  rawNumber,
  resolveWin,
  telemetryBlocks,
  winLabel,
  type Series,
} from "@/lib/queries";
import {
  READING_COLUMNS,
  annotateBlocks,
  blockSeries,
  closedGrid,
  demandMinutesFor,
  isReadingSortKey,
  istLocal,
  meanLabel,
  missingBlocks,
  readingsWindow,
  sortBlocks,
  summarise,
  windowIsLive,
  windowStartBlock,
  type ChartMetric,
  type Extreme,
} from "@/lib/readings";
import { numCell, textCell, timeCell, type DataColumn, type DataRow } from "@/lib/datatable";

export const dynamic = "force-dynamic";

const PAGE_SIZES = [25, 50, 100];

/** Narrow enough that all 13 columns fit a laptop screen beside the sidebar. */
const COL_WIDTH: Record<string, number> = { meter: 80, block: 112, peak: 112, total: 96 };
const NUM_WIDTH = 76;
/** On screen the whole page is IST (the header clock says so); the export keeps
    the unit in its heading. */
const SCREEN_LABEL: Record<string, string> = { block: "Block start" };

/** One chart under the table: a table column drawn over time. */
type Chart = {
  id: string;
  title: string;
  help: string;
  series: Series[];
  unit: string;
  decimals: number;
  /** Which statistic the line is, shown beside the legend. */
  stat: string;
  legend?: "peak" | "low" | "both";
  zeroBased?: boolean;
  threshold?: { value: number; label: string; tone: "warn" };
};

/** One summary-table figure: the value, and a quieter second line (when or what). */
function Fig({ value, sub }: { value: string | null; sub?: string | null }) {
  return (
    <td className="whitespace-nowrap px-2 py-2 normal-case">
      <div className="font-medium normal-case text-foreground">{value ?? "—"}</div>
      {value !== null && sub && <div className="mt-0.5 text-[10px] normal-case text-muted-foreground">{sub}</div>}
    </td>
  );
}

type Params = Record<string, string | string[] | undefined>;
/** A repeated query key (?meter=a&meter=b) arrives as an array; take the first. */
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** "15-minute", "1-hour", … for a chart step. */
const stepName = (minutes: number) =>
  minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute`;

export default async function ReadingsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const raw = await searchParams;
  const sp = {
    range: one(raw.range),
    from: one(raw.from),
    to: one(raw.to),
    meter: one(raw.meter),
    page: one(raw.page),
    pageSize: one(raw.pageSize),
    sort: one(raw.sort),
    dir: one(raw.dir),
  };

  // Default window = the current shop day: the last 06:00 IST → now. A preset or
  // a custom from/to in the URL overrides it.
  const now = new Date();
  const { win, isDefault, warnings, dayStart } = readingsWindow(sp, now);
  const { fromTs, toTs } = resolveWin(win);

  const prevStart = new Date(dayStart.getTime() - 86_400_000);
  const dayPresets: DayPreset[] = [
    { label: "Current", long: "Shop day so far", active: isDefault },
    {
      label: "Previous",
      long: "Previous shop day",
      from: istLocal(prevStart),
      to: istLocal(dayStart),
      active: sp.from === istLocal(prevStart) && sp.to === istLocal(dayStart),
    },
  ];
  const filters = {
    title: "Readings",
    range: typeof win === "string" ? win : "",
    warnings,
    windowFrom: istLocal(fromTs),
    windowTo: istLocal(toTs),
    dayPresets,
    dayPresetsLabel: "Shop day (6 am to 6 am)",
    refreshSeconds: windowIsLive(toTs, now) ? 30 : 0,
  };

  const wanted = Number.parseInt(sp.pageSize ?? "50", 10);
  const pageSize = PAGE_SIZES.includes(wanted) ? wanted : 50;
  const sort = isReadingSortKey(sp.sort) ? (sp.sort as string) : "block";
  const dir: "asc" | "desc" = sp.dir === "asc" ? "asc" : "desc";

  try {
    const { plant, config } = await getSelectedPlant();
    const topo = await getTopology(plant);
    const allIds = topo.allIds;

    if (allIds.length === 0) {
      return (
        <>
          <Filters {...filters} />
          <EmptyPlant plantName={config?.name} />
        </>
      );
    }

    // Respect the Filters meter multi-select (?meter CSV); empty/unknown → all.
    const picked = (sp.meter ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((id) => allIds.includes(id));
    const shown = picked.length ? picked : allIds;

    // One scan of the window. The table, the per-meter summary and the charts
    // are all cut from these blocks, so they always describe the same thing.
    // Every meter on the plant is read, even when only some are on screen: what
    // counts as a full block is judged against the best-supplied meter on the bus.
    // A window too long to show is shortened to its newest part (`capped`).
    const { blocks, capped, coveredFrom } = await telemetryBlocks(plant, allIds, fromTs, toTs);
    // The plant's first block in the part read (rows are newest first): readings
    // that begin after the window does are reported, not counted as an outage.
    const firstData = blocks.length ? Date.parse(blocks[blocks.length - 1].t) : null;
    const startsLate = firstData !== null && firstData > windowStartBlock(coveredFrom);
    const blockMin = config?.demandBlockMin ?? PLANT_DEFAULTS.demandBlockMin;
    const demandMin = demandMinutesFor(blockMin);
    const all = annotateBlocks(blocks, blockMin, now).filter((r) => shown.includes(r.meter));
    const grid = closedGrid(coveredFrom, toTs, now, firstData);

    const sorted = sortBlocks(all, sort, dir);
    const lastPage = Math.max(1, Math.ceil(sorted.length / pageSize));
    const page = Math.min(Math.max(Number.parseInt(sp.page ?? "1", 10) || 1, 1), lastPage);
    const pageRows = sorted.slice((page - 1) * pageSize, page * pageSize);

    // Incomers first: their figures are the plant's, a sub-meter's are a share of it.
    const isRoot = (id: string) => topo.rootIds.includes(id);
    const summary = summarise(
      all,
      [...shown].sort((a, b) => Number(isRoot(b)) - Number(isRoot(a)) || a.localeCompare(b)),
      blockMin,
    );
    // One chart per number column of the table, cut from the same full blocks.
    // They share the window's time grid, so they all step alike.
    const plot = (metric: ChartMetric) => blockSeries(all, shown, metric, grid);
    const kw = plot("kw");
    const step = kw.stepMinutes;

    const blockCount = new Set(all.map((r) => r.t)).size;
    const partial = all.filter((r) => r.status === "partial").length;
    const missing = missingBlocks(all, shown, grid);
    const label = capped
      ? `${istDateTime(coveredFrom)} → ${istDateTime(toTs)}`
      : winLabel(win);
    const meterLabel = shown.length === allIds.length ? "all meters" : shown.join(", ");

    const columns: DataColumn[] = READING_COLUMNS.map((c) => ({
      key: c.key,
      label: SCREEN_LABEL[c.key] ?? columnHeader(c),
      align: c.kind === "num" ? ("right" as const) : ("left" as const),
      preserveCase: c.kind === "text",
      minWidth: COL_WIDTH[c.key] ?? NUM_WIDTH,
    }));

    const rows: DataRow[] = pageRows.map((r) => {
      const rec = r as unknown as Record<string, unknown>;
      // Grey out a block that is not a full 15-minute average: the one still
      // filling, or one that lost readings.
      const dim = r.status === "complete" ? undefined : "text-muted-foreground";
      const out: DataRow = {};
      for (const c of READING_COLUMNS) {
        if (c.kind === "time") {
          out[c.key] = timeCell(istDateTime(r.t), r.t, dim);
        } else if (c.kind === "text") {
          out[c.key] = textCell(String(rec[c.col] ?? "—"), dim);
        } else {
          const n = rawNumber(c, rec[c.col]);
          out[c.key] = numCell(n, fmt(n, c.decimals ?? 1), dim);
        }
      }
      return out;
    });

    // Export downloads the window on screen, not a window re-resolved at click
    // time — otherwise an export started just after 06:00 would be a new, empty day.
    const exportParams = new URLSearchParams();
    if (typeof win === "string") {
      exportParams.set("range", win);
    } else {
      exportParams.set("from", istLocal(fromTs));
      exportParams.set("to", istLocal(toTs));
    }
    if (picked.length) exportParams.set("meter", picked.join(","));
    exportParams.set("sort", sort);
    exportParams.set("dir", dir);
    const exportHref = `/readings/export?${exportParams.toString()}`;

    // A figure on top, the block it came from underneath.
    const cell = (e: Extreme | null, unit: string, decimals: number) => ({
      value: e ? `${fmt(e.v, decimals)}${unit ? ` ${unit}` : ""}` : null,
      sub: e ? istDateTime(e.t) : null,
    });
    const anyBlank = summary.some(
      (s) => !s.peakDemand || !s.peakLoad || !s.baseLoad || !s.lowPf,
    );

    const demandHelp =
      demandMin === blockMin
        ? `**Peak demand** is the highest ${demandMin}-minute average kVA, the demand block set for this plant: compare it with the maximum demand on your electricity bill.`
        : `**Peak demand** is the highest 15-minute average kVA. This plant's demand block is set to ${blockMin} minutes, which is not a whole number of 15-minute blocks, so it will not match the bill exactly.`;
    const merged = step !== 15;
    const tooLong = "this window is too long to draw every 15-minute block";
    const chartStep = (what: string) =>
      merged
        ? `${what} in ${stepName(step)} steps, because ${tooLong}. The peak or low quoted in the legend is still a single 15-minute block.`
        : `${what} per 15-minute block — the same figures as the table.`;
    const demandBill =
      demandMin === blockMin
        ? `For an incomer, over a full billing month, it is the figure to compare with the maximum demand on your electricity bill.`
        : `This plant's demand block is set to ${blockMin} minutes, which is not a whole number of 15-minute blocks, so it will not match the bill exactly.`;
    const mean = meanLabel(step);

    // The table's number columns, in the table's order.
    const charts: Chart[] = [
      {
        id: "rd-kw",
        title: "Load — active power (kW) by meter",
        help: `${chartStep("Each meter's average load")} The shape shows when you run heavy and when you idle. A break in the line means readings were missing.`,
        series: kw.series,
        unit: "kW",
        decimals: 1,
        stat: mean,
      },
      {
        id: "rd-kva",
        title: "Apparent power (kVA) by meter",
        help: `${chartStep("Each meter's average apparent power")} kVA is the total power drawn: the useful part (kW) together with the part that does no useful work (kVAr). Maximum demand is built from it, but averaged over ${demandMin} minutes — see the MD graph.`,
        series: plot("kva").series,
        unit: "kVA",
        decimals: 1,
        stat: mean,
      },
      {
        id: "rd-kvar",
        title: "Reactive power (kVAr) by meter",
        help: `${chartStep("Each meter's average reactive power")} This is the part of the power that does no useful work but still loads the cables and the transformer, and it is what pulls the power factor down. **Lower is better.** On an incomer it normally drops when the capacitor (power-factor correction) panel switches in; a meter on a single feeder may not show that. It is worked out from each block's kW and kVA, so it cannot tell too little correction from too much, and it includes distortion from electronic loads, which capacitors do not remove.`,
        series: plot("kvar").series,
        unit: "kVAr",
        decimals: 1,
        stat: mean,
      },
      {
        id: "rd-md",
        title: "Maximum demand so far (MD, kVA) by meter",
        help: `The maximum demand so far: the highest ${demandMin}-minute average kVA each meter has reached in this window up to that time — the table's MD column.${merged ? ` Each point is the figure at the end of a ${stepName(step)} step, because ${tooLong}.` : ""} The line only ever goes up, like the MD reading on the meter, and where it ends is the **peak demand** in the summary above. ${demandBill}`,
        series: plot("md").series,
        unit: "kVA",
        decimals: 1,
        stat: `highest ${demandMin}-min demand so far`,
      },
      {
        id: "rd-total",
        title: "Total consumption (kWh) by meter — from the start of the period",
        help: `The energy each meter has used since the start of the chosen period, added up block by block — the table's Total used column. It starts at 0 and climbs; where it ends is the period's total, also in the summary above. A steep stretch means heavy use, a flat one means the load was off.${merged ? ` Each point is the total at the end of a ${stepName(step)} step, because ${tooLong}.` : ""} An incomer's total is the plant's; a sub-meter's is already inside its incomer's, so do not add them up.`,
        series: plot("totalKwh").series,
        unit: "kWh",
        decimals: 1,
        stat: "running total",
      },
      {
        id: "rd-peak",
        title: "Inst. peak (kVA) by meter",
        help: `The single highest reading inside each 15-minute block — a momentary spike, such as a motor starting.${merged ? ` Each point is the highest reading in a ${stepName(step)} step, because ${tooLong}.` : ""} It is **not the figure used for demand**: the MD graph uses the ${demandMin}-minute average instead, which smooths such spikes out.`,
        series: plot("peakKva").series,
        unit: "kVA",
        decimals: 1,
        stat: merged ? `highest reading per ${stepName(step)} step` : "highest reading per 15 min",
      },
      {
        id: "rd-pf",
        title: "Power factor (PF) by meter",
        help: `${chartStep("Load-weighted power factor")} HT consumers are billed on kVAh, so there is no separate power-factor penalty: a lower PF simply means more billed units — about **11% more at 0.90** than at 1.00.`,
        series: plot("pf").series,
        unit: "",
        decimals: 3,
        stat: mean,
        legend: "low",
        threshold: { value: 0.9, label: "KEEP ABOVE 0.90", tone: "warn" },
      },
      {
        id: "rd-vthd",
        title: "Voltage THD (V-THD, %) by meter",
        help: `${chartStep("Each meter's average voltage distortion")} It shows how clean the supply is: ideal power is a smooth wave, and this measures how distorted it has become. Above about 8% can overheat motors, transformers and cables — **lower is better**. The dashed line at 8% is the commonly used guide (IEEE 519) for 415 V systems like the one these meters are on — a guide, not a compliance test.`,
        series: plot("vthd").series,
        unit: "%",
        decimals: 1,
        stat: mean,
        zeroBased: true,
        threshold: { value: 8, label: "STAY BELOW 8%", tone: "warn" },
      },
      {
        id: "rd-ithd",
        title: "Current THD (I-THD, %) by meter",
        help: `${chartStep("Each meter's average current distortion")} This is distortion in the current your machines draw. Equipment with electronics routinely shows 20–40%, and the percentage climbs when the load is light because it is a share of a smaller current. **A high figure at light load is usually harmless.** A high figure while the load is also high is worth raising with your electrical team: it heats transformers and capacitor panels, and it is what pushes Voltage THD up.`,
        series: plot("ithd").series,
        unit: "%",
        decimals: 1,
        stat: mean,
        zeroBased: true,
      },
      {
        id: "rd-v",
        title: "Voltage (V) by meter",
        help: `${chartStep("Each meter's average supply voltage")} This is the voltage from each line to neutral (the “230 V” figure, not “415 V”), averaged over the three lines. It should stay steady and near its normal level (about 230–240 V). A dip when the load rises, or a voltage that sits high for hours, is worth showing to your electrical team. The Power Quality page shows each line separately.`,
        series: plot("v").series,
        unit: "V",
        decimals: 1,
        stat: mean,
        legend: "both",
      },
      {
        id: "rd-a",
        title: "Current (A) by meter",
        help: `${chartStep("Each meter's current, averaged across the three lines,")} It follows the load. As a rough check, compare its peak with the rating of the cable, breaker or transformer that feeds the meter — but this is an average of the three lines over 15 minutes, so one line, or a short surge, can be higher. The Power Quality page shows each line.`,
        series: plot("a").series,
        unit: "A",
        decimals: 1,
        stat: mean,
      },
      {
        id: "rd-freq",
        title: "Frequency (Freq, Hz) by meter",
        help: `${chartStep("Each meter's average supply frequency")} On grid supply it is set by the electricity grid, not by the plant, so every meter reads almost the same. It is always moving slightly around 50 Hz, and swings of a few tenths of a hertz are normal. A meter that reads far from the others usually points to a meter or wiring fault. On the plant's own generator, expect larger swings.`,
        series: plot("freq").series,
        unit: "Hz",
        decimals: 2,
        stat: mean,
        legend: "both",
      },
    ];

    return (
      <>
        <Filters {...filters} meters={allIds} />

        {(partial > 0 || missing > 0 || startsLate) && (
          <Notice>
            <span>
              <strong className="font-medium text-foreground">Data gaps in this window.</strong>{" "}
              {startsLate && firstData !== null && (
                <>Readings start at {istDateTime(new Date(firstData))}; there is nothing before that. </>
              )}
              {partial > 0 && (
                <>
                  {fmt(partial, 0)} block{partial === 1 ? " is" : "s are"} only partly filled (shown in
                  grey).{" "}
                </>
              )}
              {missing > 0 && (
                <>
                  {fmt(missing, 0)} block{missing === 1 ? " has" : "s have"} no readings at all and
                  {missing === 1 ? " does" : " do"} not appear in the table.{" "}
                </>
              )}
              The high / low figures below use full blocks only.
            </span>
          </Notice>
        )}

        {capped && (
          <Notice>
            <span>
              <strong className="font-medium text-foreground">This window is too long to show in full.</strong>{" "}
              This page covers at most {BLOCK_WINDOW_MAX_DAYS} days at a time, so the table, the high /
              low figures and the charts show only the newest part, from {istDateTime(coveredFrom)}.
              Choose a shorter range to see an earlier period.
            </span>
          </Notice>
        )}

        <div className="grid grid-cols-12 gap-3 pb-4">
          <Panel
            title={`15-minute averages — ${meterLabel} — ${fmt(blockCount, 0)} blocks — ${label}`}
            help={`Each row is one meter's average over one 15-minute block; every block that overlaps the chosen window is shown in full. **Rows in grey** are not full 15-minute averages: the block still filling, or one where readings were missing. **kVA** is the block's average apparent power, the total power drawn. **MD** is the maximum demand so far — the highest ${demandMin}-minute average kVA the meter has reached in this window up to that row. It only ever goes up, like the MD reading on the meter, and its last value is the peak demand in the summary below. **Total used** is the energy used from the start of the chosen period up to the end of that row — it starts near 0 and its newest value is the period's total consumption. **Inst. peak** is the single highest reading inside the block — a momentary spike, not what the utility bills. **PF** is load-weighted, not a plain average, and kVAr is worked out from the block's kW and kVA.`}
            span="col-span-12"
          >
            <ServerDataTable
              columns={columns}
              rows={rows}
              rowCount={sorted.length}
              page={page}
              pageSize={pageSize}
              sort={sort}
              dir={dir}
              exportHref={exportHref}
            />
          </Panel>

          <Panel
            title={`High / low by meter — ${label}`}
            help={`The high and low points of each meter, taken from full blocks only — the block in progress and partial blocks are left out. **Energy used** is the total consumption over the whole period (kWh, and kVAh — the unit the utility bills), counting partial blocks and the one still filling for the readings they hold; an incomer's figure is the plant's. ${demandHelp} **Base load** is the lowest 15-minute kW, what the meter draws at its quietest. **Average PF** is the power factor over the whole period shown, weighted by load over every reading (partly filled blocks included), not at one moment, so it has no date and time. **Lowest PF block** is the worst single 15-minute block in that period.`}
            span="col-span-12"
          >
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[11px] tnum">
                <thead>
                  <tr className="text-[10px] text-muted-foreground">
                    {[
                      "Meter",
                      "Energy used",
                      `Peak demand (${demandMin}-min)`,
                      "Highest load",
                      "Base load",
                      "Average PF",
                      "Lowest PF block",
                    ].map((h) => (
                      <th key={h} className="whitespace-nowrap px-2 pb-2 text-left font-medium first:pl-0">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {summary.map((s) => (
                    <tr key={s.meter} className="border-t border-border align-top">
                      <td className="whitespace-nowrap py-2 pr-2 normal-case">
                        <div className="font-medium normal-case text-foreground">{s.meter}</div>
                        {isRoot(s.meter) && (
                          <span className="mt-0.5 inline-block rounded-sm bg-brand px-1.5 py-px text-[9px] text-white">
                            Incomer
                          </span>
                        )}
                      </td>
                      <Fig
                        value={s.kwh === null ? null : `${fmt(s.kwh, 1)} kWh`}
                        sub={s.kvah === null ? null : `${fmt(s.kvah, 1)} kVAh`}
                      />
                      <Fig {...cell(s.peakDemand, "kVA", 1)} />
                      <Fig {...cell(s.peakLoad, "kW", 1)} />
                      <Fig {...cell(s.baseLoad, "kW", 1)} />
                      <Fig value={s.pf === null ? null : fmt(s.pf, 3)} sub="whole period" />
                      <Fig {...cell(s.lowPf, "", 3)} />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {anyBlank && (
              <p className="mt-2 text-[10.5px] normal-case text-muted-foreground">
                “—” means there is nothing in this window to work the figure out from: no full
                block yet, or the meter does not report that reading. Peak demand needs one whole{" "}
                {demandMin}-minute block.
              </p>
            )}
          </Panel>

          {charts.map((c) => (
            <Panel key={c.id} title={c.title} help={c.help} span="col-span-12 lg:col-span-6">
              <TimeSeries
                id={c.id}
                series={c.series}
                unit={c.unit}
                decimals={c.decimals}
                height={220}
                statLabel={c.stat}
                showBand={false}
                legendStat={c.legend}
                zeroBased={c.zeroBased}
                threshold={c.threshold}
              />
            </Panel>
          ))}
        </div>
      </>
    );
  } catch (err) {
    return <DbError error={err} />;
  }
}
