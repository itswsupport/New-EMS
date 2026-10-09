import {
  BLOCK_SECONDS,
  isRange,
  istDayStart6am,
  windowFromParams,
  type Block,
  type RawColumn,
  type Series,
  type Win,
} from "@/lib/queries";

/**
 * Everything the Readings page derives from its one block fetch: which blocks are
 * full averages, the sort, the per-meter high/low, the chart series and the
 * columns. Pure functions, shared by the page and the Excel export so the two
 * cannot drift apart.
 */

const IST_OFFSET_MS = 5.5 * 3600_000;
const BLOCK_MS = BLOCK_SECONDS * 1000;

/** `datetime-local` string (IST wall clock) for an instant — the URL/picker form. */
export function istLocal(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 16);
}

/* ---- Window ---------------------------------------------------------------- */

/**
 * The page's window: a valid custom from→to, else a valid preset, else the shop
 * day (06:00 IST → now). Anything invalid falls back to that same default, and
 * the warning says so.
 */
export function readingsWindow(
  sp: { range?: string; from?: string; to?: string },
  now = new Date(),
): { win: Win; isDefault: boolean; warnings: string[]; dayStart: Date } {
  const parsed = windowFromParams(sp);
  const dayStart = istDayStart6am();
  if (typeof parsed.win !== "string") {
    return { win: parsed.win, isDefault: false, warnings: parsed.warnings, dayStart };
  }
  if (isRange(sp.range)) {
    // The shared warning assumes a 24H fallback; here the preset is what shows.
    const warnings = parsed.warnings.map((w) => w.replace(" — showing 24H", ""));
    return { win: sp.range, isDefault: false, warnings, dayStart };
  }
  return {
    win: { fromTs: dayStart, toTs: now },
    isDefault: true,
    warnings: parsed.warnings.map((w) => w.replace("showing 24H", "showing today from 6 am")),
    dayStart,
  };
}

/** True while the window's last block can still change (plus a short grace) —
    measured to the END of the block `toTs` falls in, because that whole block is
    read. A window that closed in the past is not worth re-querying on a timer. */
export function windowIsLive(toTs: Date, now = new Date()): boolean {
  return Math.ceil(toTs.getTime() / BLOCK_MS) * BLOCK_MS >= now.getTime() - 120_000;
}

/* ---- Coverage: is a block a full 15-minute average? ------------------------ */

const pollSeconds = Number(process.env.EMS_POLL_SECONDS);
/** Samples in a block when every 5-second poll tick lands (EMS_POLL_SECONDS
    overrides the 5). The most a block is ever expected to hold. */
const NOMINAL_SAMPLES = Math.round(BLOCK_SECONDS / (pollSeconds > 0 ? pollSeconds : 5));
/** Share of the expected samples a closed block needs to count as a full average. */
const COMPLETE_AT = 0.8;

/**
 * Samples a full block should hold on this plant's meter bus.
 *
 * Nominally one reading every 5 s — but the poller skips a tick while its previous
 * cycle is still running, so a long bus legitimately delivers fewer, evenly, to
 * every meter. A fixed 180 would mark such a plant "partial" all day. The
 * yardstick is therefore what the best-supplied meter achieves in its better
 * blocks (90th percentile of its closed blocks):
 *  - a meter starved relative to its bus-mates is still flagged;
 *  - blocks hit by an outage are flagged even if they are most of the window;
 *  - a uniformly slower bus is not.
 * Capped at nominal (double sampling is not "more than full") and floored at a
 * quarter of it, so a bus that has all but stopped reads as partial, not 100%.
 * Pass the blocks of EVERY meter on the plant, not just the ones on screen.
 */
function expectedSamples(closed: Block[]): number {
  const byMeter = new Map<string, number[]>();
  for (const b of closed) {
    const counts = byMeter.get(b.meter) ?? [];
    counts.push(b.n);
    byMeter.set(b.meter, counts);
  }
  let best = 0;
  for (const counts of byMeter.values()) {
    if (counts.length < 2) continue; // one block is not evidence of a rate
    counts.sort((a, b) => a - b);
    best = Math.max(best, counts[Math.min(counts.length - 1, Math.floor(counts.length * 0.9))]);
  }
  if (best === 0) return NOMINAL_SAMPLES;
  return Math.min(NOMINAL_SAMPLES, Math.max(best, NOMINAL_SAMPLES / 4));
}

export type BlockStatus = "complete" | "partial" | "open";

export type BlockRow = Block & {
  /** Share of the expected samples received, 0–1. */
  coverage: number;
  /** open = the block is still filling; partial = closed but short of samples. */
  status: BlockStatus;
  /** Maximum demand so far: the highest demand-block average kVA this meter has
      reached in the window up to the end of this block. It only ever rises, like
      the MD reading on the meter, and its last value is the summary's peak demand.
      Null until the first full demand block has ended. */
  md: number | null;
  /** Energy in this block: its average power over the time it covers — the
      whole 15 minutes for a full block, the share received for a partial one
      or the one still filling. */
  kwh: number | null;
  kvah: number | null;
  /** Running total of kWh from the first block of the window up to and
      including this one, per meter: starts near 0, ends at the window's total. */
  totalKwh: number | null;
};

/** `blockMin` is the plant's demand block, used for the running MD. Pass the
    blocks of every meter on the plant (see expectedSamples). */
export function annotateBlocks(blocks: Block[], blockMin: number, now = new Date()): BlockRow[] {
  const nowMs = now.getTime();
  const isOpen = (b: Block) => Date.parse(b.t) + BLOCK_MS > nowMs;
  const expected = expectedSamples(blocks.filter((b) => !isOpen(b)));
  const rows = blocks.map((b): BlockRow => {
    const coverage = Math.min(1, b.n / expected);
    const status: BlockStatus = isOpen(b) ? "open" : coverage >= COMPLETE_AT ? "complete" : "partial";
    // A full block counts its whole 15 minutes; any other only the share of
    // readings it holds, so a gap is not filled in with its neighbours' load.
    const hours = (BLOCK_SECONDS / 3600) * (status === "complete" ? 1 : coverage);
    const kwh = b.kw === null ? null : b.kw * hours;
    const kvah = b.kva === null ? null : b.kva * hours;
    return { ...b, coverage, status, md: null, kwh, kvah, totalKwh: null };
  });
  setRunningDemand(rows, demandMinutesFor(blockMin));
  setRunningEnergy(rows);
  return rows;
}

/** Fill each row's `totalKwh`: per meter, the energy from the window's first
    block up to the end of that row. */
function setRunningEnergy(rows: BlockRow[]): void {
  const byMeter = new Map<string, BlockRow[]>();
  for (const r of rows) {
    const mine = byMeter.get(r.meter) ?? [];
    mine.push(r);
    byMeter.set(r.meter, mine);
  }
  for (const mine of byMeter.values()) {
    mine.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
    let total = 0;
    for (const r of mine) {
      total += r.kwh ?? 0;
      r.totalKwh = total;
    }
  }
}

/** First and last block start (ms) the window should hold that have already closed. */
export type BlockGrid = { first: number; last: number };

/** Start (ms) of the window's first block. */
export function windowStartBlock(fromTs: Date): number {
  return Math.floor(fromTs.getTime() / BLOCK_MS) * BLOCK_MS;
}

/**
 * The closed blocks a window ought to contain. Its end comes from the window, not
 * from the rows that came back, so an outage at the end of the window — or one
 * that covers all of it — still counts as missing and still shows on the charts.
 * Its start is the later of the window start and `firstData` (the plant's first
 * block in the window), so asking for a year before the meters existed does not
 * report that year as an outage; the page says where the readings begin instead.
 */
export function closedGrid(
  fromTs: Date,
  toTs: Date,
  now = new Date(),
  firstData: number | null = null,
): BlockGrid | null {
  const first = Math.max(windowStartBlock(fromTs), firstData ?? -Infinity);
  const end = Math.min(Math.ceil(toTs.getTime() / BLOCK_MS) * BLOCK_MS, now.getTime());
  const last = Math.floor(end / BLOCK_MS) * BLOCK_MS - BLOCK_MS;
  return last >= first ? { first, last } : null;
}

/** Closed blocks in the grid for which a meter sent nothing at all. Counted, not
    walked: a silly window must not cost a loop over every block in it. */
export function missingBlocks(rows: BlockRow[], meters: string[], grid: BlockGrid | null): number {
  if (!grid) return 0;
  const wanted = new Set(meters);
  let present = 0;
  for (const r of rows) {
    const ms = Date.parse(r.t);
    if (wanted.has(r.meter) && ms >= grid.first && ms <= grid.last) present++;
  }
  const blocks = Math.round((grid.last - grid.first) / BLOCK_MS) + 1;
  return Math.max(0, blocks * meters.length - present);
}

/* ---- Columns and sorting --------------------------------------------------- */

/** `col` is the BlockRow property each column reads. */
export const READING_COLUMNS: readonly RawColumn[] = [
  { key: "meter", col: "meter", label: "Meter", unit: "", kind: "text" },
  { key: "block", col: "t", label: "Block start", unit: "IST", kind: "time" },
  { key: "kw", col: "kw", label: "kW", unit: "kW", kind: "num", decimals: 1 },
  { key: "kva", col: "kva", label: "kVA", unit: "kVA", kind: "num", decimals: 1 },
  { key: "kvar", col: "kvar", label: "kVAr", unit: "kVAr", kind: "num", decimals: 1 },
  { key: "md", col: "md", label: "MD", unit: "kVA", kind: "num", decimals: 1 },
  { key: "total", col: "totalKwh", label: "Total used", unit: "kWh", kind: "num", decimals: 1 },
  { key: "peak", col: "peakKva", label: "Inst. peak", unit: "kVA", kind: "num", decimals: 1 },
  { key: "pf", col: "pf", label: "PF", unit: "", kind: "num", decimals: 3 },
  { key: "vthd", col: "vthd", label: "V-THD", unit: "%", kind: "num", decimals: 1 },
  { key: "ithd", col: "ithd", label: "I-THD", unit: "%", kind: "num", decimals: 1 },
  { key: "v", col: "v", label: "V", unit: "V", kind: "num", decimals: 1 },
  { key: "a", col: "a", label: "A", unit: "A", kind: "num", decimals: 1 },
  { key: "freq", col: "freq", label: "Freq", unit: "Hz", kind: "num", decimals: 2 },
];

const COLUMN_BY_KEY = new Map(READING_COLUMNS.map((c) => [c.key, c]));

export function isReadingSortKey(v: string | undefined): boolean {
  return !!v && COLUMN_BY_KEY.has(v);
}

/** Sorted copy. Empty cells go last in either direction; ties fall back to
    newest block first, then meter, so paging is stable. */
export function sortBlocks(rows: BlockRow[], key: string, dir: "asc" | "desc"): BlockRow[] {
  const col = COLUMN_BY_KEY.get(key);
  const value = (r: BlockRow): number | string | null => {
    if (key === "block") return Date.parse(r.t);
    if (key === "meter") return r.meter;
    return col ? ((r as unknown as Record<string, number | null>)[col.col] ?? null) : null;
  };
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va === null || vb === null) {
      if (va !== vb) return va === null ? 1 : -1;
    } else if (va !== vb) {
      const c =
        typeof va === "string" ? va.localeCompare(String(vb)) : (va as number) - (vb as number);
      if (c !== 0) return c * sign;
    }
    return Date.parse(b.t) - Date.parse(a.t) || a.meter.localeCompare(b.meter);
  });
}

/* ---- Per-meter high / low -------------------------------------------------- */

export type Extreme = { v: number; t: string };

export type MeterSummary = {
  meter: string;
  blocks: number;
  /** Blocks that are full averages — the only ones the figures below use. */
  complete: number;
  /** Highest average kVA over the plant's demand block (`demandMinutes`). */
  peakDemand: Extreme | null;
  peakLoad: Extreme | null;
  /** Lowest 15-minute kW: what the meter draws at its quietest. */
  baseLoad: Extreme | null;
  /** Load-weighted PF over the whole window. */
  pf: number | null;
  lowPf: Extreme | null;
  maxVthd: Extreme | null;
  maxIthd: Extreme | null;
  /** Energy used over the whole window (every block, partial ones by their share). */
  kwh: number | null;
  kvah: number | null;
};

/** The demand block the summary can build from 15-minute blocks: the plant's own
    setting when it is a whole number of them (15, 30, 45, 60, …), otherwise 15. */
export function demandMinutesFor(blockMin: number): number {
  return blockMin % 15 === 0 && blockMin >= 15 && blockMin <= 1440 ? blockMin : 15;
}

function pick(
  rows: BlockRow[],
  get: (r: BlockRow) => number | null,
  want: "max" | "min",
): Extreme | null {
  let best: Extreme | null = null;
  for (const r of rows) {
    const v = get(r);
    if (v === null || !Number.isFinite(v)) continue;
    if (!best || (want === "max" ? v > best.v : v < best.v)) best = { v, t: r.t };
  }
  return best;
}

export type DemandBlock = { start: number; end: number; v: number };

/**
 * The demand blocks one meter completed, oldest first. A demand block longer
 * than 15 minutes is the sample-weighted mean kVA of its 15-minute parts and
 * counts only when every part is a full average. IST-aligned, so a 30- or
 * 60-minute block starts on the IST clock boundary.
 */
export function demandBlocks(complete: BlockRow[], minutes: number): DemandBlock[] {
  const parts = minutes / 15;
  const blockMs = minutes * 60_000;
  const acc = new Map<number, { sum: number; n: number; parts: number }>();
  for (const r of complete) {
    if (r.kva === null) continue;
    const key = Math.floor((Date.parse(r.t) + IST_OFFSET_MS) / blockMs);
    const b = acc.get(key) ?? { sum: 0, n: 0, parts: 0 };
    b.sum += r.kva * r.n;
    b.n += r.n;
    b.parts += 1;
    acc.set(key, b);
  }
  const out: DemandBlock[] = [];
  for (const [key, b] of acc) {
    if (b.parts < parts || b.n === 0) continue;
    const start = key * blockMs - IST_OFFSET_MS;
    out.push({ start, end: start + blockMs, v: b.sum / b.n });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Highest demand-block average, with the time that demand block started. */
function peakDemand(complete: BlockRow[], minutes: number): Extreme | null {
  let best: Extreme | null = null;
  for (const b of demandBlocks(complete, minutes)) {
    if (!best || b.v > best.v) best = { v: b.v, t: new Date(b.start).toISOString() };
  }
  return best;
}

/** Fill each row's `md`: per meter, the highest demand block that had ended by
    the end of that row's 15 minutes. */
function setRunningDemand(rows: BlockRow[], minutes: number): void {
  const byMeter = new Map<string, BlockRow[]>();
  for (const r of rows) {
    const mine = byMeter.get(r.meter) ?? [];
    mine.push(r);
    byMeter.set(r.meter, mine);
  }
  for (const mine of byMeter.values()) {
    const demand = demandBlocks(
      mine.filter((r) => r.status === "complete"),
      minutes,
    );
    mine.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
    let next = 0;
    let running: number | null = null;
    for (const r of mine) {
      const rowEnd = Date.parse(r.t) + BLOCK_MS;
      for (; next < demand.length && demand[next].end <= rowEnd; next++) {
        if (running === null || demand[next].v > running) running = demand[next].v;
      }
      r.md = running;
    }
  }
}

export function summarise(rows: BlockRow[], meters: string[], blockMin: number): MeterSummary[] {
  const minutes = demandMinutesFor(blockMin);
  return meters.map((meter) => {
    const mine = rows.filter((r) => r.meter === meter);
    const complete = mine.filter((r) => r.status === "complete");
    let pfNum = 0;
    let pfDen = 0;
    let kwh: number | null = null;
    let kvah: number | null = null;
    for (const r of mine) {
      if (r.kwh !== null) kwh = (kwh ?? 0) + r.kwh;
      if (r.kvah !== null) kvah = (kvah ?? 0) + r.kvah;
    }
    for (const r of mine) {
      if (r.pfNum === null || r.pfDen === null) continue;
      pfNum += r.pfNum;
      pfDen += r.pfDen;
    }
    return {
      meter,
      blocks: mine.length,
      complete: complete.length,
      peakDemand: peakDemand(complete, minutes),
      peakLoad: pick(complete, (r) => r.kw, "max"),
      baseLoad: pick(complete, (r) => r.kw, "min"),
      pf: pfDen > 0 ? Math.min(pfNum / pfDen, 1) : null,
      lowPf: pick(complete, (r) => r.pf, "min"),
      maxVthd: pick(complete, (r) => r.vthd, "max"),
      maxIthd: pick(complete, (r) => r.ithd, "max"),
      kwh,
      kvah,
    };
  });
}

/* ---- Chart series ---------------------------------------------------------- */

/** How many blocks one chart point may stand for on a long window: steps of
    15 or 30 minutes, 1, 2, 4 or 8 hours, or a day. */
const MERGE_STEPS = [1, 2, 4, 8, 16, 32, 96];

/** The table's number columns, as a chart can draw them: named by the BlockRow
    property they read. */
export type ChartMetric =
  | "kw"
  | "kva"
  | "kvar"
  | "md"
  | "totalKwh"
  | "peakKva"
  | "pf"
  | "vthd"
  | "ithd"
  | "v"
  | "a"
  | "freq";

/** Columns that are already a highest-so-far or highest-reading figure: merged
    into a longer step they keep the highest, where an average would mean nothing. */
const HIGHEST: ReadonlySet<ChartMetric> = new Set<ChartMetric>(["md", "totalKwh", "peakKva"]);

/**
 * One line per meter over the window's own time grid, from full blocks only —
 * the same blocks the high/low summary uses. The block in progress, partial
 * blocks and missing blocks stay null: a gap in the data reads as a gap in the
 * line (including an outage that runs to the end of the window), and every meter
 * lines up on the time axis.
 *
 * A long window merges neighbouring blocks into IST-clock-aligned steps to stay
 * under `maxPoints` (PF load-weighted, MD and the instantaneous peak by their
 * highest, everything else weighted by samples). Each point still carries the
 * lowest and highest block it covers, so the legend's peak/low is always a real
 * 15-minute block and matches the table and the summary whatever the step.
 */
export function blockSeries(
  rows: BlockRow[],
  meters: string[],
  metric: ChartMetric,
  grid: BlockGrid | null,
  maxPoints = 600,
): { series: Series[]; stepMinutes: number } {
  // Nothing to draw: the chart says "No data in range" rather than a flat axis.
  if (!grid || !rows.some((r) => r.status === "complete")) return { series: [], stepMinutes: 15 };

  const blocks = Math.round((grid.last - grid.first) / BLOCK_MS) + 1;
  const merge =
    MERGE_STEPS.find((m) => Math.ceil(blocks / m) <= maxPoints) ??
    MERGE_STEPS[MERGE_STEPS.length - 1];
  const stepMs = BLOCK_MS * merge;
  const origin = Math.floor((grid.first + IST_OFFSET_MS) / stepMs) * stepMs - IST_OFFSET_MS;
  const slots = Math.floor((grid.last - origin) / stepMs) + 1;

  type Slot = { num: number; den: number; min: number; max: number };
  const names = [...meters].sort((a, b) => a.localeCompare(b));
  const acc = new Map(
    names.map((name) => [
      name,
      Array.from({ length: slots }, (): Slot => ({ num: 0, den: 0, min: Infinity, max: -Infinity })),
    ]),
  );
  for (const r of rows) {
    // The running total counts every block (partial ones by their share), so
    // its line follows the table's Total used column rather than breaking at a gap.
    if (r.status !== "complete" && metric !== "totalKwh") continue;
    const ms = Date.parse(r.t);
    if (ms < grid.first || ms > grid.last) continue;
    const slot = acc.get(r.meter)?.[Math.floor((ms - origin) / stepMs)];
    const value = r[metric];
    if (!slot || value === null) continue;
    if (metric === "pf") {
      if (r.pfNum === null || r.pfDen === null) continue;
      slot.num += r.pfNum;
      slot.den += r.pfDen;
    } else {
      slot.num += value * r.n;
      slot.den += r.n;
    }
    if (value < slot.min) slot.min = value;
    if (value > slot.max) slot.max = value;
  }

  const series = names.map((name) => ({
    name,
    points: acc.get(name)!.map((s, i) => {
      const t = new Date(origin + i * stepMs).toISOString();
      if (s.den <= 0) return { t, v: null, lo: null, hi: null };
      if (HIGHEST.has(metric)) return { t, v: s.max, lo: s.min, hi: s.max };
      const mean = s.num / s.den;
      return { t, v: metric === "pf" ? Math.min(mean, 1) : mean, lo: s.min, hi: s.max };
    }),
  }));
  return { series, stepMinutes: 15 * merge };
}

export function meanLabel(stepMinutes: number): string {
  return stepMinutes >= 60 && stepMinutes % 60 === 0
    ? `${stepMinutes / 60}-hour mean`
    : `${stepMinutes}-min mean`;
}

/* ---- Export ---------------------------------------------------------------- */

/** e.g. ems_readings_plant-6_20261005-0600_to_20261005-1143.xlsx */
export function exportFileName(plantName: string, fromTs: Date, toTs: Date): string {
  const slug = plantName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "plant";
  const stamp = (d: Date) => istLocal(d).replace(/[-:]/g, "").replace("T", "-");
  return `ems_readings_${slug}_${stamp(fromTs)}_to_${stamp(toTs)}.xlsx`;
}
