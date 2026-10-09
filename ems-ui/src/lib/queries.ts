import { q, num } from "./db";

/* ---------------------------------------------------------------------------
 * Time ranges
 *
 * Postgres runs in Etc/UTC; every dashboard here reads in IST. A bare
 * date_trunc('day', now()) therefore rolls over at 05:30 IST, so the "today"
 * bound is anchored to Asia/Kolkata explicitly. This is the most expensive
 * mistake available in this schema, because it under-reports silently.
 * ------------------------------------------------------------------------- */

export const RANGES = {
  "1h": { label: "1 hour", from: "now() - interval '1 hour'", bucket: 30 },
  "6h": { label: "6 hours", from: "now() - interval '6 hours'", bucket: 180 },
  "24h": { label: "24 hours", from: "now() - interval '24 hours'", bucket: 600 },
  today: {
    label: "Today (IST)",
    from: "date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'",
    bucket: 600,
  },
  "7d": { label: "7 days", from: "now() - interval '7 days'", bucket: 3600 },
  "30d": { label: "30 days", from: "now() - interval '30 days'", bucket: 14400 },
} as const;

export type RangeKey = keyof typeof RANGES;

export function isRange(v: string | undefined): v is RangeKey {
  // Own keys only: `in` also accepts "constructor", "toString" and friends from
  // the prototype, which then resolve to no range at all.
  return !!v && Object.prototype.hasOwnProperty.call(RANGES, v);
}

/* ---- Time window: a preset range OR an explicit from→to span -------------- */

/** Everything time-bounded takes a Win: either a preset key or a custom span. */
export type Win = RangeKey | { fromTs: Date; toTs: Date };

export interface ResolvedWin {
  /** Full `"timestamp" >= … [AND … <= …]` SQL fragment. Safe: presets are the
      closed-enum exprs; custom bounds are interpolated from machine-generated
      ISO strings (a Date, never raw user text). */
  clause: string;
  bucket: number;
  label: string;
  fromTs: Date;
  toTs: Date;
  custom: boolean;
}

const RANGE_HOURS: Record<RangeKey, number> = {
  "1h": 1,
  "6h": 6,
  "24h": 24,
  today: 24,
  "7d": 168,
  "30d": 720,
};

/** Bucket width for a custom span, aiming for ~200 points across the chart. */
function pickBucket(spanSec: number): number {
  const steps = [30, 60, 180, 300, 600, 900, 1800, 3600, 7200, 14400, 43200, 86400];
  const target = spanSec / 200;
  return steps.find((s) => s >= target) ?? 86400;
}

function istShort(d: Date): string {
  return d.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** UTC instant of the start of today in IST (UTC+5:30) — matches the SQL "today"
    lower bound, so the corrupt-window overlap test uses the same anchor the query
    does, not a naive now−24h (which is up to 5.5h too early). */
function istDayStartTs(): Date {
  const shift = 5.5 * 3600_000;
  const ist = new Date(Date.now() + shift);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - shift);
}

/** Resolve a Win to its SQL clause, bucket and display metadata. */
export function resolveWin(win: Win): ResolvedWin {
  if (typeof win === "string") {
    const r = RANGES[win];
    const toTs = new Date();
    const fromTs =
      win === "today" ? istDayStartTs() : new Date(toTs.getTime() - RANGE_HOURS[win] * 3600_000);
    return {
      clause: `"timestamp" >= ${r.from}`,
      bucket: r.bucket as number,
      label: r.label,
      fromTs,
      toTs,
      custom: false,
    };
  }
  const fromISO = win.fromTs.toISOString();
  const toISO = win.toTs.toISOString();
  const spanSec = Math.max(60, (win.toTs.getTime() - win.fromTs.getTime()) / 1000);
  return {
    clause: `"timestamp" >= '${fromISO}'::timestamptz AND "timestamp" <= '${toISO}'::timestamptz`,
    bucket: pickBucket(spanSec),
    label: `${istShort(win.fromTs)} → ${istShort(win.toTs)}`,
    fromTs: win.fromTs,
    toTs: win.toTs,
    custom: true,
  };
}

export function winLabel(win: Win): string {
  return resolveWin(win).label;
}

/** A `datetime-local` value is IST wall-clock with no zone; anchor it to IST. */
function parseIstLocal(v: string | undefined): Date | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
  const d = new Date(`${v}:00+05:30`);
  if (Number.isNaN(d.getTime())) return null;
  // A hand-edited URL can carry year 0000, which toISOString() renders as a
  // signed year Postgres rejects. No telemetry exists outside this band anyway.
  const year = d.getUTCFullYear();
  return year >= 2000 && year <= 2100 ? d : null;
}

/**
 * Resolve the page's time window from its search params: a valid `from`+`to`
 * pair wins (custom span), else the `range` preset, else 24h. Anything ignored
 * is surfaced as a warning rather than failing silently.
 */
export function windowFromParams(sp: { range?: string; from?: string; to?: string }): {
  win: Win;
  warnings: string[];
} {
  const warnings: string[] = [];
  if (sp.from || sp.to) {
    const fromTs = parseIstLocal(sp.from);
    const toTs = parseIstLocal(sp.to);
    if (fromTs && toTs && fromTs < toTs) return { win: { fromTs, toTs }, warnings };
    warnings.push("Ignored an invalid custom range — showing 24H.");
  }
  if (sp.range && !isRange(sp.range)) {
    warnings.push(`Ignored unknown range "${sp.range}" — showing 24H.`);
  }
  return { win: isRange(sp.range) ? sp.range : "24h", warnings };
}

/** URL query fragment describing the current window, for child-page links. */
export function windowParams(sp: { range?: string; from?: string; to?: string }): string {
  const p = new URLSearchParams();
  if (sp.from && sp.to) {
    p.set("from", sp.from);
    p.set("to", sp.to);
  } else if (sp.range) {
    p.set("range", sp.range);
  }
  return p.toString();
}

/** Buckets are wide on long ranges, so say which statistic a chart is showing. */
export function bucketLabel(win: Win): string {
  const s = resolveWin(win).bucket;
  return s < 60 ? `${s}s mean` : s < 3600 ? `${s / 60}-min mean` : `${s / 3600}-hour mean`;
}

/* Energy data destroyed by the 2026-08-14 register probe. Any window overlapping
 * this shows garbage kWh/kVAh/cost. Power, PF and current are unaffected. */
export const CORRUPT_FROM = new Date("2026-08-14T05:37:00Z");
export const CORRUPT_TO = new Date("2026-08-18T04:50:00Z");

export function rangeTouchesCorruptWindow(win: Win): boolean {
  const { fromTs, toTs } = resolveWin(win);
  return fromTs < CORRUPT_TO && toTs > CORRUPT_FROM;
}

/* ---- Robust cumulative-energy delta --------------------------------------- *
 * active_energy is a monotonic Wh counter, but the meters occasionally emit a
 * spurious low/zero reading; one such glitch makes max(ae)-min(ae) explode by
 * the whole counter (~8 GWh for a ~200 MWh month). So energy over a window is
 * the sum of consecutive POSITIVE increments, discarding any above a generous
 * 10 MW rate over the sample gap (a glitch-down is negative → dropped; its
 * recovery is impossibly large → dropped). On clean data this equals max-min.
 *
 * power_factor has the same glitch class (spurious values > 1), so PF here is
 * load-weighted sum(P)/sum(P/PF) — robust to outliers — never avg(power_factor).
 * ------------------------------------------------------------------------- */
const ENERGY_RATE_CAP_W = 10_000_000; // 10 MW ceiling on a single sample gap

/** CTE `d`: per-row active_energy increment + its time gap, for the given WHERE
    clause. Callers must bind $1 = device-id array, $2 = plant id. */
const deltaCte = (clause: string): string => `
  WITH d AS (
    SELECT device_id, active_power, power_factor,
           active_energy - lag(active_energy)
             OVER (PARTITION BY device_id ORDER BY "timestamp") AS ae_delta,
           extract(epoch from ("timestamp" - lag("timestamp")
             OVER (PARTITION BY device_id ORDER BY "timestamp"))) AS ae_dt
      FROM energy_telemetry
     WHERE ${clause} AND device_id = ANY($1) AND plant_id = $2 AND active_energy IS NOT NULL
  )`;
/** Robust energy (kWh) over CTE `d` — spike-filtered sum of increments. */
const ROBUST_KWH = `sum(ae_delta) FILTER (WHERE ae_delta >= 0 AND ae_delta <= ${ENERGY_RATE_CAP_W} * ae_dt / 3600.0) / 1000.0`;
/** Load-weighted power factor — robust to glitchy PF, matches the meter's kVAh. */
const LW_PF = `sum(active_power) / nullif(sum(active_power / nullif(power_factor, 0)), 0)`;
/** Physically-valid PF band. The meters emit glitch PF readings (≤0 or up to
    ~235,000); real PF is 0 < pf ≤ 1. Wrap a raw-PF column so out-of-band samples
    become NULL and are ignored by avg/min/max on the display charts + stats. */
const pfClamp = (col: string): string => `(CASE WHEN ${col} > 0 AND ${col} <= 1.05 THEN ${col} END)`;
/** Physical sanity band. The edge validator range-checks only a few fields, so
    glitches in THD / frequency / voltage (e.g. voltage_thd 493,487%, frequency
    243,634 Hz, V 1e38) are stored with a non-BAD quality and survive a quality
    filter. Wrap the column so values outside [lo,hi] become NULL and drop out of
    chart/alarm aggregates. Bands are generous — they catch only the astronomical
    glitches, never a real reading. */
const sane = (col: string, lo: number, hi: number): string =>
  `(CASE WHEN ${col} BETWEEN ${lo} AND ${hi} THEN ${col} END)`;

/* --------------------------------------------------------------------------- */

/** `v` is the bucket mean; `lo`/`hi` are the true extremes inside that bucket. */
export type Point = { t: string; v: number | null; lo: number | null; hi: number | null };
export type Series = { name: string; points: Point[] };

type Row = {
  bucket: Date;
  metric: string;
  value: string | number | null;
  lo: string | number | null;
  hi: string | number | null;
};

/**
 * Bucketed multi-series read carrying min/max/avg.
 *
 * Carrying the extremes matters: taking max() of bucket *means* makes peaks shrink
 * as the range widens, so a 30-day window can report a lower maximum than a 1-hour
 * window inside it. With per-bucket min/max, max(hi) is the true peak at every zoom.
 */
async function multi(
  plantId: string,
  metricExpr: string,
  valueExpr: string,
  deviceIds: string[],
  win: Win,
): Promise<Series[]> {
  if (deviceIds.length === 0) return [];
  const { clause, bucket } = resolveWin(win);
  const rows = await q<Row>(
    `SELECT to_timestamp(floor(extract(epoch from "timestamp") / ${bucket}) * ${bucket}) AS bucket,
            ${metricExpr} AS metric,
            avg(${valueExpr}) AS value,
            min(${valueExpr}) AS lo,
            max(${valueExpr}) AS hi
       FROM energy_telemetry
      WHERE ${clause} AND device_id = ANY($1) AND plant_id = $2 AND quality <> 'BAD'
      GROUP BY 1, 2
      ORDER BY 1, 2`,
    [deviceIds, plantId],
  );

  const byMetric = new Map<string, Point[]>();
  for (const r of rows) {
    const list = byMetric.get(r.metric) ?? [];
    list.push({
      t: new Date(r.bucket).toISOString(),
      v: num(r.value),
      lo: num(r.lo),
      hi: num(r.hi),
    });
    byMetric.set(r.metric, list);
  }
  return [...byMetric.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, points]) => ({ name, points }));
}

/* ---- Plant rollup (ROOT devices only — see docs/arch.md §4) --------------- */

export async function plantActivePowerKw(plantId: string, rootIds: string[]): Promise<number | null> {
  if (!rootIds.length) return null;
  const [r] = await q(
    `SELECT sum(p)/1000.0 AS kw
       FROM (SELECT DISTINCT ON (device_id) device_id, active_power AS p
               FROM energy_telemetry
              WHERE "timestamp" > now() - interval '30 seconds' AND device_id = ANY($1) AND plant_id = $2
              ORDER BY device_id, "timestamp" DESC) s`,
    [rootIds, plantId],
  );
  return num(r?.kw);
}

/**
 * Plant energy over the selected window, as BOTH active (kWh) and apparent
 * (kVAh). kVAh is the billing basis, derived per root meter as kWh ÷
 * **load-weighted** PF (sum(P)/sum(P/PF)) rather than a simple average — this
 * matches the meter's own apparent-power register to <0.1% and the integrated
 * apparent energy, whereas a flat avg(PF) under-reads by ~0.5%. (The reactive
 * register is the wrong counter, so kVAh is derived, not read.)
 */
export async function plantEnergyKvah(
  plantId: string,
  rootIds: string[],
  win: Win,
): Promise<{ kwh: number | null; kvah: number | null }> {
  if (!rootIds.length) return { kwh: null, kvah: null };
  const { clause } = resolveWin(win);
  const rows = await q<{ kwh: string | number | null; lw_pf: string | number | null }>(
    `${deltaCte(clause)}
     SELECT ${ROBUST_KWH} AS kwh, ${LW_PF} AS lw_pf
       FROM d GROUP BY device_id`,
    [rootIds, plantId],
  );
  let kwh = 0;
  let kvah = 0;
  let any = false;
  for (const r of rows) {
    const k = num(r.kwh);
    const pf = num(r.lw_pf);
    if (k === null) continue;
    any = true;
    kwh += k;
    kvah += pf && pf > 0 ? k / pf : k;
  }
  return any ? { kwh, kvah } : { kwh: null, kvah: null };
}

export type HourlyPoint = { hour: string; label: string; kwh: number | null };

/**
 * Energy consumed per clock-hour over the last 24 hours — one value per IST hour,
 * summed across the incomer set (the plant total). Same spike-filtered
 * sum-of-increments as the energy totals (see ROBUST_KWH), just bucketed by the
 * IST hour of each sample, so a glitch can't inflate a bar. For an at-a-glance
 * "how much did we use each hour" view. `hour` is a sortable IST key; `label` is
 * the hour of day (00–23) for the axis.
 */
export async function hourlyConsumption(
  plantId: string,
  rootIds: string[],
): Promise<HourlyPoint[]> {
  if (!rootIds.length) return [];
  const rows = await q<{ hour: string; label: string; kwh: string | number | null }>(
    `WITH d AS (
       SELECT date_trunc('hour', "timestamp" AT TIME ZONE 'Asia/Kolkata') AS ist_hour,
              active_energy - lag(active_energy)
                OVER (PARTITION BY device_id ORDER BY "timestamp") AS ae_delta,
              extract(epoch from ("timestamp" - lag("timestamp")
                OVER (PARTITION BY device_id ORDER BY "timestamp"))) AS ae_dt
         FROM energy_telemetry
        WHERE "timestamp" >= now() - interval '24 hours'
          AND device_id = ANY($1) AND plant_id = $2 AND active_energy IS NOT NULL
     )
     SELECT to_char(ist_hour, 'YYYY-MM-DD"T"HH24:00') AS hour,
            to_char(ist_hour, 'HH24')                 AS label,
            sum(ae_delta) FILTER (
              WHERE ae_delta >= 0 AND ae_delta <= ${ENERGY_RATE_CAP_W} * ae_dt / 3600.0
            ) / 1000.0 AS kwh
       FROM d
      WHERE ist_hour IS NOT NULL
      GROUP BY ist_hour
      ORDER BY ist_hour`,
    [rootIds, plantId],
  );
  return rows.map((r) => ({ hour: r.hour, label: r.label, kwh: num(r.kwh) }));
}

/**
 * 15-minute load-weighted PF over the given devices. Plant PF is genuinely
 * bimodal — roughly a third of samples sit near unity, the rest at 0.87-0.92 —
 * so an instantaneous snapshot swings 0.87 to 0.99 and reads as a fault.
 */
export async function plantPowerFactor(plantId: string, deviceIds: string[]): Promise<number | null> {
  if (!deviceIds.length) return null;
  const [r] = await q(
    `SELECT sum(active_power) / nullif(sum(active_power / nullif(power_factor, 0)), 0) AS pf
       FROM energy_telemetry
      WHERE "timestamp" > now() - interval '15 minutes' AND device_id = ANY($1) AND plant_id = $2`,
    [deviceIds, plantId],
  );
  return num(r?.pf);
}

export async function metersOnline(
  plantId: string,
  deviceIds: string[],
): Promise<{ online: number; total: number }> {
  if (!deviceIds.length) return { online: 0, total: 0 };
  // NOTE: `count(DISTINCT device_id) FILTER (WHERE ...)` mis-plans to 0 on a
  // TimescaleDB hypertable — put the recency test in the WHERE clause instead of
  // an aggregate FILTER, which counts correctly across chunks.
  const [r] = await q(
    `SELECT count(DISTINCT device_id) AS online
       FROM energy_telemetry
      WHERE "timestamp" > now() - interval '60 seconds' AND device_id = ANY($1) AND plant_id = $2`,
    [deviceIds, plantId],
  );
  return { online: Number(r?.online ?? 0), total: deviceIds.length };
}

/** Coincident plant load: the summed instantaneous draw of the root set. */
export async function plantPowerSeries(
  plantId: string,
  rootIds: string[],
  win: Win,
): Promise<Series[]> {
  if (!rootIds.length) return [];
  const { clause, bucket } = resolveWin(win);
  const rows = await q<{ bucket: Date; kw: string; lo: string; hi: string }>(
    `SELECT bucket, sum(kw) AS kw, sum(lo) AS lo, sum(hi) AS hi FROM (
        SELECT to_timestamp(floor(extract(epoch from "timestamp") / ${bucket}) * ${bucket}) AS bucket,
               device_id,
               avg(active_power)/1000.0 AS kw,
               min(active_power)/1000.0 AS lo,
               max(active_power)/1000.0 AS hi
          FROM energy_telemetry
         WHERE ${clause} AND device_id = ANY($1) AND plant_id = $2
         GROUP BY 1, 2) s
      GROUP BY bucket ORDER BY bucket`,
    [rootIds, plantId],
  );
  return [
    {
      name: "Plant kW",
      points: rows.map((r) => ({
        t: new Date(r.bucket).toISOString(),
        v: num(r.kw),
        lo: num(r.lo),
        hi: num(r.hi),
      })),
    },
  ];
}

export const powerByMeter = (plantId: string, ids: string[], w: Win) =>
  multi(plantId, "device_id", "active_power/1000.0", ids, w);

/* ---- Overview and power quality ------------------------------------------ */

export const pfByMeter = (plantId: string, ids: string[], w: Win) =>
  multi(plantId, "device_id", pfClamp("power_factor"), ids, w);
export const voltageByMeter = (plantId: string, ids: string[], w: Win) =>
  multi(plantId, "device_id", sane("voltage", 0, 1000), ids, w);
export const currentThdByMeter = (plantId: string, ids: string[], w: Win) =>
  multi(plantId, "device_id", sane("current_thd", 0, 1000), ids, w);
export const voltageThdByMeter = (plantId: string, ids: string[], w: Win) =>
  multi(plantId, "device_id", sane("voltage_thd", 0, 100), ids, w);

/** Grid frequency (Hz) per meter — should hug 50 Hz; drift flags a supply issue. */
export const frequencyByMeter = (plantId: string, ids: string[], w: Win) =>
  multi(plantId, "device_id", sane("frequency", 40, 70), ids, w);
/** Reactive power (kVAr) per meter, DERIVED as sqrt(S^2 - P^2) from apparent and
    active power. The meter's raw reactive_power register reads ~8x low and is
    inconsistent with the kW/kVA/PF triangle (which is self-consistent), so kVAr
    is computed from the trustworthy registers instead of read directly. */
export const reactivePowerByMeter = (plantId: string, ids: string[], w: Win) =>
  multi(
    plantId,
    "device_id",
    "sqrt(greatest(apparent_power*apparent_power - active_power*active_power, 0))/1000.0",
    ids,
    w,
  );
/** Instantaneous apparent power (kVA) per meter — completes the kW/kVAr/kVA triangle. */
export const apparentPowerByMeter = (plantId: string, ids: string[], w: Win) =>
  multi(plantId, "device_id", "apparent_power/1000.0", ids, w);

export const voltageImbalance = (plantId: string, ids: string[], w: Win) =>
  multi(
    plantId,
    "device_id",
    sane(
      `(greatest(voltage_l1,voltage_l2,voltage_l3) - least(voltage_l1,voltage_l2,voltage_l3))
       / nullif((voltage_l1+voltage_l2+voltage_l3)/3.0, 0) * 100`,
      0,
      1000,
    ),
    ids,
    w,
  );

export const currentImbalance = (plantId: string, ids: string[], w: Win) =>
  multi(
    plantId,
    "device_id",
    sane(
      `(greatest(current_l1,current_l2,current_l3) - least(current_l1,current_l2,current_l3))
       / nullif((current_l1+current_l2+current_l3)/3.0, 0) * 100`,
      0,
      1000,
    ),
    ids,
    w,
  );

async function perPhase(
  plantId: string,
  cols: [string, string, string],
  win: Win,
  meter: string,
): Promise<Series[]> {
  const { clause, bucket } = resolveWin(win);
  const rows = await q<Record<string, unknown>>(
    `SELECT to_timestamp(floor(extract(epoch from "timestamp") / ${bucket}) * ${bucket}) AS bucket,
            avg(${cols[0]}) AS l1, min(${cols[0]}) AS l1lo, max(${cols[0]}) AS l1hi,
            avg(${cols[1]}) AS l2, min(${cols[1]}) AS l2lo, max(${cols[1]}) AS l2hi,
            avg(${cols[2]}) AS l3, min(${cols[2]}) AS l3lo, max(${cols[2]}) AS l3hi
       FROM energy_telemetry
      WHERE ${clause} AND device_id = $1 AND plant_id = $2 AND quality <> 'BAD'
      GROUP BY 1 ORDER BY 1`,
    [meter, plantId],
  );
  const at = (k: "l1" | "l2" | "l3") =>
    rows.map((r) => ({
      t: new Date(r.bucket as Date).toISOString(),
      v: num(r[k]),
      lo: num(r[`${k}lo`]),
      hi: num(r[`${k}hi`]),
    }));
  return [
    { name: "L1", points: at("l1") },
    { name: "L2", points: at("l2") },
    { name: "L3", points: at("l3") },
  ];
}

export const perPhaseVoltage = (plantId: string, w: Win, m: string) =>
  perPhase(plantId, [sane("voltage_l1", 0, 1000), sane("voltage_l2", 0, 1000), sane("voltage_l3", 0, 1000)], w, m);
export const perPhaseCurrent = (plantId: string, w: Win, m: string) =>
  perPhase(plantId, [sane("current_l1", 0, 100000), sane("current_l2", 0, 100000), sane("current_l3", 0, 100000)], w, m);
/** Per-phase active power (kW) — reveals load balance across L1/L2/L3. */
export const perPhaseActivePower = (plantId: string, w: Win, m: string) =>
  perPhase(plantId, ["active_power_l1/1000.0", "active_power_l2/1000.0", "active_power_l3/1000.0"], w, m);
/** Per-phase power factor — a single bad phase can drag the whole meter's PF. */
export const perPhasePowerFactor = (plantId: string, w: Win, m: string) =>
  perPhase(plantId, [pfClamp("power_factor_l1"), pfClamp("power_factor_l2"), pfClamp("power_factor_l3")], w, m);

/**
 * Downside statistics for power factor. A chart about penalty risk should report
 * how low it went and how long it stayed there, not its maximum.
 */
export type PfStat = {
  deviceId: string;
  min: number | null;
  avg: number | null;
  pctBelow: number | null;
};

export async function pfStats(
  plantId: string,
  deviceIds: string[],
  win: Win,
  threshold = 0.9,
): Promise<PfStat[]> {
  if (!deviceIds.length) return [];
  const { clause } = resolveWin(win);
  const rows = await q(
    `SELECT device_id, min(power_factor) AS lo, avg(power_factor) AS mean,
            100.0 * count(*) FILTER (WHERE power_factor < $2) / nullif(count(*),0) AS pct_below
       FROM energy_telemetry
      WHERE ${clause} AND device_id = ANY($1) AND plant_id = $3
        AND power_factor > 0 AND power_factor <= 1.05
      GROUP BY device_id ORDER BY device_id`,
    [deviceIds, threshold, plantId],
  );
  return rows.map((r) => ({
    deviceId: String(r.device_id),
    min: num(r.lo),
    avg: num(r.mean),
    pctBelow: num(r.pct_below),
  }));
}

/**
 * Distinct device ids that have written telemetry, scoped to one plant. Used to
 * find drift between the plant's register map and what is actually reporting, so
 * it MUST be plant-scoped — otherwise another plant's meters surface here as
 * bogus "orphans" (device_id is only unique within a plant).
 */
export async function meterList(plantId: string): Promise<string[]> {
  const rows = await q<{ device_id: string }>(
    `SELECT DISTINCT device_id FROM energy_telemetry WHERE plant_id = $1 ORDER BY 1`,
    [plantId],
  );
  return rows.map((r) => r.device_id);
}

/* ---- Distribution: a node against its children ---------------------------- */

export type Distribution = {
  nodeId: string;
  nodeKwh: number | null;
  children: { deviceId: string; kwh: number | null; pct: number | null }[];
  unattributedKwh: number | null;
  unattributedPct: number | null;
};

/**
 * Energy balance for one node. Compared on energy deltas, never instantaneous
 * power: minute-level parent/child ratios swing 0.46-1.30 purely from poll skew
 * between meters, while the same comparison on energy is stable.
 */
export async function distributionFor(
  plantId: string,
  nodeId: string,
  childIds: string[],
  win: Win,
): Promise<Distribution> {
  const { clause } = resolveWin(win);
  const rows = await q(
    `${deltaCte(clause)}
     SELECT device_id, ${ROBUST_KWH} AS kwh FROM d GROUP BY device_id`,
    [[nodeId, ...childIds], plantId],
  );
  const kwhOf = (id: string) => num(rows.find((r) => r.device_id === id)?.kwh ?? null);

  const nodeKwh = kwhOf(nodeId);
  const children = childIds.map((id) => {
    const kwh = kwhOf(id);
    return {
      deviceId: id,
      kwh,
      pct: nodeKwh && kwh !== null ? (kwh / nodeKwh) * 100 : null,
    };
  });
  const childSum = children.reduce((a, c) => a + (c.kwh ?? 0), 0);
  const unattributedKwh = nodeKwh === null ? null : nodeKwh - childSum;

  return {
    nodeId,
    nodeKwh,
    children,
    unattributedKwh,
    unattributedPct:
      nodeKwh && unattributedKwh !== null ? (unattributedKwh / nodeKwh) * 100 : null,
  };
}

/* ---- Incomer breakdown: the plant split across its roots ------------------ */

export type IncomerShare = { deviceId: string; kwh: number | null; pct: number | null };
export type PlantBreakdown = { totalKwh: number | null; incomers: IncomerShare[] };

/**
 * Plant energy split across its incomers (root meters). Each root is an
 * independent utility incomer whose feed does not overlap the others, so the
 * plant total is their sum and each root's share is a real fraction of plant
 * consumption — not a parent/child ratio. Energy deltas, never instantaneous
 * power (poll skew between meters makes minute-level ratios unreliable).
 *
 * This is the correct "where the energy comes in" view for a multi-incomer
 * plant; `distributionFor` remains the view for a true parent-vs-children tree.
 */
export async function incomerBreakdown(
  plantId: string,
  rootIds: string[],
  win: Win,
): Promise<PlantBreakdown> {
  if (!rootIds.length) return { totalKwh: null, incomers: [] };
  const { clause } = resolveWin(win);
  const rows = await q<{ device_id: string; kwh: string | number | null }>(
    `${deltaCte(clause)}
     SELECT device_id, ${ROBUST_KWH} AS kwh FROM d GROUP BY device_id`,
    [rootIds, plantId],
  );
  const kwhOf = (id: string) => num(rows.find((r) => r.device_id === id)?.kwh ?? null);
  const rawer = rootIds.map((id) => ({ deviceId: id, kwh: kwhOf(id) }));
  const total = rawer.reduce((a, c) => a + (c.kwh ?? 0), 0);
  const totalKwh = rawer.some((c) => c.kwh !== null) ? total : null;
  const incomers = rawer
    .map((c) => ({
      deviceId: c.deviceId,
      kwh: c.kwh,
      pct: totalKwh && totalKwh > 0 && c.kwh !== null ? (c.kwh / totalKwh) * 100 : null,
    }))
    // Largest incomer first — reads as a ranked contribution list.
    .sort((a, b) => (b.kwh ?? -1) - (a.kwh ?? -1));
  return { totalKwh, incomers };
}

/* ---- Period comparison (this period vs the last, to the same point) ------- */

// IST-anchored period starts (Postgres runs UTC; a bare date_trunc rolls at 05:30 IST).
const IST_DAY_START =
  "date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'";
const IST_MONTH_START =
  "date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'";

/** Plant energy (kWh, summed over roots) in [fromSql, toSql); returns the window
    bounds too so the caller can reject a window that overlaps corrupt data.
 *
 * Uses spike-filtered sum-of-increments, NOT max-min: active_energy is a
 * monotonic cumulative counter, but the meters occasionally emit a spurious low
 * (even 0) reading, and a single such glitch makes max-min explode by the whole
 * counter value (~8 GWh). Summing consecutive positive deltas and discarding any
 * that exceed a generous 10 MW rate over the sample gap ignores the glitch-down
 * (negative) and its recovery (impossibly large), while matching max-min exactly
 * on clean data. */
async function windowEnergyKwh(
  plantId: string,
  rootIds: string[],
  fromSql: string,
  toSql: string,
): Promise<{ kwh: number | null; from: Date; to: Date }> {
  if (!rootIds.length) return { kwh: null, from: new Date(0), to: new Date(0) };
  const rows = await q<{ total: string | number | null; wfrom: Date; wto: Date }>(
    `${deltaCte(`"timestamp" >= ${fromSql} AND "timestamp" < ${toSql}`)}
     SELECT ${ROBUST_KWH} AS total, ${fromSql} AS wfrom, ${toSql} AS wto FROM d`,
    [rootIds, plantId],
  );
  const r = rows[0]!;
  return { kwh: num(r.total ?? null), from: new Date(r.wfrom), to: new Date(r.wto) };
}

export type PeriodDelta = {
  current: number | null;
  previous: number | null;
  deltaPct: number | null;
  /** false when the previous window overlaps the known corrupt-energy window. */
  previousReliable: boolean;
};

function toDelta(
  cur: { kwh: number | null },
  prv: { kwh: number | null; from: Date; to: Date },
): PeriodDelta {
  const previousReliable = !(prv.from < CORRUPT_TO && prv.to > CORRUPT_FROM);
  const previous = previousReliable ? prv.kwh : null;
  const current = cur.kwh;
  const deltaPct =
    current !== null && previous !== null && previous > 0
      ? ((current - previous) / previous) * 100
      : null;
  return { current, previous, deltaPct, previousReliable };
}

/** Energy so far today vs the same clock window yesterday. */
export async function energyVsYesterday(plantId: string, rootIds: string[]): Promise<PeriodDelta> {
  const cur = await windowEnergyKwh(plantId, rootIds, IST_DAY_START, "now()");
  const prv = await windowEnergyKwh(
    plantId,
    rootIds,
    `(${IST_DAY_START}) - interval '1 day'`,
    "now() - interval '1 day'",
  );
  return toDelta(cur, prv);
}

/** Energy month-to-date vs the same point last month. */
export async function energyVsLastMonth(plantId: string, rootIds: string[]): Promise<PeriodDelta> {
  const cur = await windowEnergyKwh(plantId, rootIds, IST_MONTH_START, "now()");
  const prv = await windowEnergyKwh(
    plantId,
    rootIds,
    `(${IST_MONTH_START}) - interval '1 month'`,
    "now() - interval '1 month'",
  );
  return toDelta(cur, prv);
}

/* ---- Load profile heatmap (IST hour-of-day x date) ------------------------ */

export type Heatmap = {
  /** Newest date first; each has 24 hourly cells (index = IST hour 0-23). */
  days: { date: string; cells: (number | null)[] }[];
  maxKw: number;
};

/** Average plant load (kW) by IST hour-of-day and date, over the last N days —
    the classic "when do we use power" view. Plant kW = sum of the roots. */
export async function loadHeatmap(
  plantId: string,
  rootIds: string[],
  days = 14,
): Promise<Heatmap> {
  if (!rootIds.length) return { days: [], maxKw: 0 };
  const n = Math.max(1, Math.min(60, Math.floor(days)));
  const rows = await q<{ ist_date: string; hod: number; kw: string | number | null }>(
    `SELECT ist_date, hod, sum(avg_kw) AS kw FROM (
        -- as text 'YYYY-MM-DD' (not ::date): node-postgres parses a date column to
        -- a JS Date, whose String() is not ISO, so the label read "INVALID DATE".
        SELECT to_char("timestamp" AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS ist_date,
               extract(hour from ("timestamp" AT TIME ZONE 'Asia/Kolkata'))::int AS hod,
               device_id, avg(active_power)/1000.0 AS avg_kw
          FROM energy_telemetry
         WHERE "timestamp" >= now() - interval '${n} days'
           AND device_id = ANY($1) AND plant_id = $2
         GROUP BY 1, 2, 3) s
      GROUP BY ist_date, hod ORDER BY ist_date, hod`,
    [rootIds, plantId],
  );
  const byDate = new Map<string, (number | null)[]>();
  let maxKw = 0;
  for (const r of rows) {
    const d = String(r.ist_date).slice(0, 10);
    const arr = byDate.get(d) ?? new Array<number | null>(24).fill(null);
    const kw = num(r.kw);
    arr[r.hod] = kw;
    if (kw !== null && kw > maxKw) maxKw = kw;
    byDate.set(d, arr);
  }
  const daysArr = [...byDate.entries()]
    .map(([date, cells]) => ({ date, cells }))
    .sort((a, b) => (a.date < b.date ? 1 : -1)); // newest first
  return { days: daysArr, maxKw };
}

/* ---- Cost and demand ------------------------------------------------------ */

export type MeterCost = {
  deviceId: string;
  kwh: number | null;
  pf: number | null;
  kvah: number | null;
  cost: number | null;
};

/**
 * kVAh derived as kWh / PF, NOT sqrt(kWh^2 + kVArh^2).
 *
 * The meter's reactive_energy register is the CAPACITIVE counter, which barely
 * moves on an inductive plant, so the sqrt form collapses to kWh and understates
 * the bill by roughly 7%. The correct long-term fix is the meter's own VAh counter,
 * which is not yet mapped.
 */
export async function costByMeter(
  plantId: string,
  deviceIds: string[],
  win: Win,
  tariff: number,
): Promise<MeterCost[]> {
  if (!deviceIds.length) return [];
  const { clause } = resolveWin(win);
  const rows = await q(
    `${deltaCte(clause)}
     SELECT device_id, ${ROBUST_KWH} AS kwh, ${LW_PF} AS pf,
            (${ROBUST_KWH}) / nullif(${LW_PF}, 0) AS kvah
       FROM d GROUP BY device_id ORDER BY device_id`,
    [deviceIds, plantId],
  );
  return rows.map((r) => {
    const kvah = num(r.kvah);
    return {
      deviceId: String(r.device_id),
      kwh: num(r.kwh),
      pf: num(r.pf),
      kvah,
      cost: kvah === null ? null : kvah * tariff,
    };
  });
}

export type DemandResult = {
  /** Coincident: the summed load of the device set, peaked over fixed blocks. */
  coincidentKva: number | null;
  atBlock: string | null;
  blockMinutes: number;
  /** Each device's own peak block — a diversity diagnostic, NOT additive. */
  perDevice: { deviceId: string; kva: number | null; atBlock: string | null }[];
};

/**
 * Maximum demand over fixed, clock-aligned blocks.
 *
 * Two things this deliberately does not do. It does not sum each meter's
 * individual peak — those peaks occur at different times, and summing them
 * overstates demand. And it does not read the meter's `maximum_demand` register,
 * which is a latched lifetime peak that ignores the selected range entirely.
 *
 * Block kVA is the measured apparent_power register, sanity-clamped. It equals
 * avg(active_power/PF) on clean data (validated to ~0.05%), but that per-sample
 * form (and the algebraically-identical load-weighted PF) explodes on a low-PF
 * glitch and would win this DESC-ordered peak — a bogus billing-grade demand.
 * apparent_power carries no PF division, so it can't be poisoned that way.
 */
export async function coincidentMaxDemand(
  plantId: string,
  deviceIds: string[],
  win: Win,
  blockMinutes = 30,
): Promise<DemandResult> {
  const empty: DemandResult = {
    coincidentKva: null,
    atBlock: null,
    blockMinutes,
    perDevice: [],
  };
  if (!deviceIds.length) return empty;

  const { clause } = resolveWin(win);
  const secs = blockMinutes * 60;
  const blocks = `
    SELECT to_timestamp(floor(extract(epoch from "timestamp") / ${secs}) * ${secs}) AS blk,
           device_id,
           avg(${sane("apparent_power", 0, 1000000000)})/1000.0 AS kva
      FROM energy_telemetry
     WHERE ${clause} AND device_id = ANY($1) AND plant_id = $2
     GROUP BY 1, 2`;

  const [top] = await q(
    `SELECT blk, sum(kva) AS kva FROM (${blocks}) d
      GROUP BY blk ORDER BY sum(kva) DESC NULLS LAST LIMIT 1`,
    [deviceIds, plantId],
  );

  const per = await q(
    `SELECT DISTINCT ON (device_id) device_id, blk, kva
       FROM (${blocks}) d ORDER BY device_id, kva DESC NULLS LAST`,
    [deviceIds, plantId],
  );

  return {
    coincidentKva: num(top?.kva),
    atBlock: top?.blk ? new Date(top.blk as Date).toISOString() : null,
    blockMinutes,
    perDevice: per.map((r) => ({
      deviceId: String(r.device_id),
      kva: num(r.kva),
      atBlock: r.blk ? new Date(r.blk as Date).toISOString() : null,
    })),
  };
}


/* ---- Per-device snapshot (Topology section) ------------------------------- */

export type DeviceSnapshot = {
  deviceId: string;
  lastSeen: string | null;
  ageSeconds: number | null;
  kw: number | null;
  pf: number | null;
  kwhToday: number | null;
  samplesToday: number;
};

/**
 * One row per device: liveness plus today's contribution.
 *
 * Bound to the device list from the register map rather than to whatever happens
 * to be in the telemetry table, so a configured meter that has never reported
 * still appears — as a gap, which is the point.
 */
export async function deviceSnapshots(plantId: string, ids: string[]): Promise<DeviceSnapshot[]> {
  if (!ids.length) return [];
  const rows = await q(
    `WITH latest AS (
        SELECT DISTINCT ON (device_id) device_id, "timestamp", active_power, power_factor
          FROM energy_telemetry
         WHERE "timestamp" > now() - interval '7 days' AND device_id = ANY($1) AND plant_id = $2
         ORDER BY device_id, "timestamp" DESC
     ), today AS (
        -- Robust energy: spike-filtered sum of positive active_energy increments,
        -- NOT max-min (a single spurious low/0 reading would otherwise inflate it
        -- to the whole counter, ~8 GWh). Matches the shared ROBUST_KWH method.
        SELECT device_id,
               sum(ae_delta) FILTER (
                 WHERE ae_delta >= 0 AND ae_delta <= ${ENERGY_RATE_CAP_W} * ae_dt / 3600.0
               ) AS wh,
               count(*) AS samples
          FROM (
            SELECT device_id,
                   active_energy - lag(active_energy)
                     OVER (PARTITION BY device_id ORDER BY "timestamp") AS ae_delta,
                   extract(epoch from ("timestamp" - lag("timestamp")
                     OVER (PARTITION BY device_id ORDER BY "timestamp"))) AS ae_dt
              FROM energy_telemetry
             WHERE device_id = ANY($1) AND plant_id = $2
               AND "timestamp" >= date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata')
                                  AT TIME ZONE 'Asia/Kolkata'
          ) e
         GROUP BY device_id
     )
     SELECT d.id AS device_id, l."timestamp" AS last_seen,
            extract(epoch from (now() - l."timestamp")) AS age_s,
            l.active_power/1000.0 AS kw, l.power_factor AS pf,
            t.wh/1000.0 AS kwh_today, coalesce(t.samples, 0) AS samples
       FROM unnest($1::text[]) AS d(id)
       LEFT JOIN latest l ON l.device_id = d.id
       LEFT JOIN today  t ON t.device_id = d.id
      ORDER BY d.id`,
    [ids, plantId],
  );
  return rows.map((r) => ({
    deviceId: String(r.device_id),
    lastSeen: r.last_seen ? new Date(r.last_seen as Date).toISOString() : null,
    ageSeconds: num(r.age_s),
    kw: num(r.kw),
    pf: num(r.pf),
    kwhToday: num(r.kwh_today),
    samplesToday: Number(r.samples ?? 0),
  }));
}

/* ---- Alarm snapshot (per-meter recent state for rule evaluation) ---------- */

export type AlarmSnapshot = {
  deviceId: string;
  lastSeen: string | null;
  /** Seconds since the last reading; null = never reported. */
  ageSeconds: number | null;
  recentSamples: number; // rows in the last 5 minutes
  goodSamples: number; // GOOD-quality rows in the last 5 minutes
  badSamples: number; // BAD-quality (all-null) rows in the last 5 minutes
  freq: number | null;
  vMin: number | null;
  vMax: number | null;
  vThdMax: number | null;
  lwPf: number | null;
};

/**
 * One recent snapshot per configured device for the alarm engine: liveness
 * (age since last reading, over a long lookback so an offline meter still
 * appears) plus 5-minute smoothed extremes for the power-quality rules.
 * count(*) FILTER is safe on the hypertable — only count(DISTINCT) FILTER is not.
 */
export async function alarmSnapshots(plantId: string, ids: string[]): Promise<AlarmSnapshot[]> {
  if (!ids.length) return [];
  const rows = await q(
    `WITH recent AS (
        SELECT device_id,
               -- PQ extremes from PHYSICALLY-SANE samples only. The edge doesn't
               -- range-check THD/frequency, so a glitch (voltage_thd 493,487% or
               -- frequency 243,634 Hz) is stored non-BAD and would otherwise fire a
               -- false alarm; a quality filter can't catch it. good_n/n stay over
               -- all rows for the "connected but no valid data" rule.
               avg(frequency) FILTER (WHERE frequency BETWEEN 40 AND 70) AS freq,
               min(least(voltage_l1, voltage_l2, voltage_l3))
                 FILTER (WHERE least(voltage_l1, voltage_l2, voltage_l3) BETWEEN 0 AND 1000) AS vmin,
               max(greatest(voltage_l1, voltage_l2, voltage_l3))
                 FILTER (WHERE greatest(voltage_l1, voltage_l2, voltage_l3) BETWEEN 0 AND 1000) AS vmax,
               max(voltage_thd) FILTER (WHERE voltage_thd BETWEEN 0 AND 100) AS vthd,
               sum(active_power) FILTER (WHERE power_factor BETWEEN 0 AND 1.05)
                 / nullif(sum(active_power / nullif(power_factor, 0)) FILTER (WHERE power_factor BETWEEN 0 AND 1.05), 0) AS lw_pf,
               count(*) FILTER (WHERE quality = 'GOOD') AS good_n,
               count(*) FILTER (WHERE quality = 'BAD') AS bad_n,
               count(*) AS n
          FROM energy_telemetry
         WHERE "timestamp" > now() - interval '5 minutes' AND device_id = ANY($1) AND plant_id = $2
         GROUP BY device_id
     ), seen AS (
        SELECT device_id, max("timestamp") AS last_seen
          FROM energy_telemetry
         WHERE "timestamp" > now() - interval '30 days' AND device_id = ANY($1) AND plant_id = $2
         GROUP BY device_id
     )
     SELECT d.id AS device_id, s.last_seen,
            extract(epoch from (now() - s.last_seen)) AS age_s,
            r.freq, r.vmin, r.vmax, r.vthd, r.lw_pf,
            coalesce(r.good_n, 0) AS good_n, coalesce(r.bad_n, 0) AS bad_n, coalesce(r.n, 0) AS n
       FROM unnest($1::text[]) AS d(id)
       LEFT JOIN recent r ON r.device_id = d.id
       LEFT JOIN seen s ON s.device_id = d.id
      ORDER BY d.id`,
    [ids, plantId],
  );
  return rows.map((r) => ({
    deviceId: String(r.device_id),
    lastSeen: r.last_seen ? new Date(r.last_seen as Date).toISOString() : null,
    ageSeconds: num(r.age_s),
    recentSamples: Number(r.n ?? 0),
    goodSamples: Number(r.good_n ?? 0),
    badSamples: Number(r.bad_n ?? 0),
    freq: num(r.freq),
    vMin: num(r.vmin),
    vMax: num(r.vmax),
    vThdMax: num(r.vthd),
    lwPf: num(r.lw_pf),
  }));
}

/* ---- Raw reading log (the /data/[meter] Data Table page) ------------------
 *
 * One row per polled sample, straight from energy_telemetry — for auditing a
 * reading against the meter LCD and exporting for reports. Columns are DATA
 * (RAW_COLUMNS), shared by the page header, the cells, the sort whitelist and
 * the CSV export so the four never drift apart. `sort`/`dir` come from the URL,
 * so both are resolved through the whitelist before touching SQL (ORDER BY
 * cannot be parameterised); device id and limits are bound as $1/$2/$3.
 * ------------------------------------------------------------------------- */

export type RawColKind = "time" | "text" | "num";

export interface RawColumn {
  /** URL sort key and the property read off each row. */
  key: string;
  /** Physical column in energy_telemetry — a FIXED literal, never user input. */
  col: string;
  label: string;
  unit: string;
  kind: RawColKind;
  /** Multiply the stored value for display (W→kW, VA→kVA, Wh→kWh…). */
  scale?: number;
  decimals?: number;
}

export const RAW_COLUMNS: readonly RawColumn[] = [
  { key: "timestamp", col: "timestamp", label: "Time", unit: "IST", kind: "time" },
  { key: "quality", col: "quality", label: "Quality", unit: "", kind: "text" },
  { key: "voltage", col: "voltage", label: "V", unit: "V", kind: "num", decimals: 1 },
  { key: "current", col: "current", label: "A", unit: "A", kind: "num", decimals: 1 },
  { key: "active_power", col: "active_power", label: "kW", unit: "kW", kind: "num", scale: 0.001, decimals: 2 },
  { key: "apparent_power", col: "apparent_power", label: "kVA", unit: "kVA", kind: "num", scale: 0.001, decimals: 2 },
  { key: "reactive_power", col: "reactive_power", label: "kVAr (raw reg)", unit: "kVAr", kind: "num", scale: 0.001, decimals: 2 },
  { key: "power_factor", col: "power_factor", label: "PF", unit: "", kind: "num", decimals: 3 },
  { key: "frequency", col: "frequency", label: "Freq", unit: "Hz", kind: "num", decimals: 2 },
  { key: "active_energy", col: "active_energy", label: "Energy", unit: "kWh", kind: "num", scale: 0.001, decimals: 1 },
  { key: "voltage_thd", col: "voltage_thd", label: "V-THD", unit: "%", kind: "num", decimals: 1 },
  { key: "current_thd", col: "current_thd", label: "I-THD", unit: "%", kind: "num", decimals: 1 },
] as const;

const RAW_BY_KEY = new Map(RAW_COLUMNS.map((c) => [c.key, c]));
const RAW_SELECT = RAW_COLUMNS.map((c) => `"${c.col}"`).join(", ");

export type SortDir = "asc" | "desc";
export type RawRow = Record<string, unknown>;

export function isSortKey(v: string | undefined): boolean {
  return !!v && RAW_BY_KEY.has(v);
}

/** Scale a stored value for display/export (null-safe). */
export function rawNumber(col: RawColumn, v: unknown): number | null {
  const n = num(v);
  return n === null ? null : n * (col.scale ?? 1);
}

/** Column heading with its unit — without the "kW (kW)" echo when the label
 *  already is the unit. */
export function columnHeader(c: RawColumn): string {
  return c.unit && c.unit !== c.label ? `${c.label} (${c.unit})` : c.label;
}

/** Build a whitelisted ORDER BY. Unknown keys fall back to timestamp DESC. */
function rawOrderBy(sort: string | undefined, dir: string | undefined): string {
  const key = isSortKey(sort) ? (sort as string) : "timestamp";
  const col = RAW_BY_KEY.get(key)!.col;
  const d: SortDir = dir === "asc" ? "asc" : "desc";
  // A timestamp tiebreak keeps paging stable when the sort column ties. Empty
  // readings go last either way — Postgres would otherwise put them first on DESC.
  const tiebreak = col === "timestamp" ? "" : ` NULLS LAST, "timestamp" DESC`;
  return `ORDER BY "${col}" ${d}${tiebreak}`;
}

export interface RawPageOpts {
  sort?: string;
  dir?: string;
  page?: number;
  pageSize?: number;
}

/** One page of raw readings for a single device, plus the total row count. */
export async function telemetryRows(
  plantId: string,
  deviceId: string,
  win: Win,
  opts: RawPageOpts = {},
): Promise<{ rows: RawRow[]; total: number }> {
  const { clause } = resolveWin(win);
  const pageSize = Math.min(Math.max(opts.pageSize ?? 50, 1), 500);
  const page = Math.max(opts.page ?? 1, 1);

  const rows = await q<RawRow>(
    `SELECT ${RAW_SELECT}
       FROM energy_telemetry
      WHERE ${clause} AND device_id = $1 AND plant_id = $4
      ${rawOrderBy(opts.sort, opts.dir)}
      LIMIT $2 OFFSET $3`,
    [deviceId, pageSize, (page - 1) * pageSize, plantId],
  );
  const [c] = await q<{ n: string }>(
    `SELECT count(*) AS n
       FROM energy_telemetry
      WHERE ${clause} AND device_id = $1 AND plant_id = $2`,
    [deviceId, plantId],
  );
  return { rows, total: Number(c?.n ?? 0) };
}

/** The whole range for CSV export (no paging), hard-capped so it can't OOM. */
export async function telemetryRowsForExport(
  plantId: string,
  deviceId: string,
  win: Win,
  opts: { sort?: string; dir?: string; cap?: number } = {},
): Promise<{ rows: RawRow[]; capped: boolean; cap: number }> {
  const { clause } = resolveWin(win);
  const cap = Math.min(Math.max(opts.cap ?? 100_000, 1), 500_000);
  const rows = await q<RawRow>(
    `SELECT ${RAW_SELECT}
       FROM energy_telemetry
      WHERE ${clause} AND device_id = $1 AND plant_id = $3
      ${rawOrderBy(opts.sort, opts.dir)}
      LIMIT $2`,
    [deviceId, cap + 1, plantId],
  );
  const capped = rows.length > cap;
  return { rows: capped ? rows.slice(0, cap) : rows, capped, cap };
}

/* ---- All-meters readings table (the "Readings" tab) ----------------------- *
 * Same raw rows as telemetryRows but across every selected meter at once, each
 * row tagged with its meter, in the column order the shop floor asked for
 * (kW, kVA, kVAr, MD, PF, THD, then voltage/current/…). `maximum_demand` is the
 * meter's own stored peak register (VA → kVA); it is near-constant per row.
 * ------------------------------------------------------------------------- */
export const ALL_COLUMNS: readonly RawColumn[] = [
  { key: "meter", col: "device_id", label: "Meter", unit: "", kind: "text" },
  { key: "timestamp", col: "timestamp", label: "Time", unit: "IST", kind: "time" },
  { key: "active_power", col: "active_power", label: "kW", unit: "kW", kind: "num", scale: 0.001, decimals: 2 },
  { key: "apparent_power", col: "apparent_power", label: "kVA", unit: "kVA", kind: "num", scale: 0.001, decimals: 2 },
  { key: "reactive_power", col: "reactive_power", label: "kVAr (raw reg)", unit: "kVAr", kind: "num", scale: 0.001, decimals: 2 },
  { key: "maximum_demand", col: "maximum_demand", label: "MD", unit: "kVA", kind: "num", scale: 0.001, decimals: 1 },
  { key: "power_factor", col: "power_factor", label: "PF", unit: "", kind: "num", decimals: 3 },
  { key: "voltage_thd", col: "voltage_thd", label: "V-THD", unit: "%", kind: "num", decimals: 1 },
  { key: "current_thd", col: "current_thd", label: "I-THD", unit: "%", kind: "num", decimals: 1 },
  { key: "voltage", col: "voltage", label: "V", unit: "V", kind: "num", decimals: 1 },
  { key: "current", col: "current", label: "A", unit: "A", kind: "num", decimals: 1 },
  { key: "frequency", col: "frequency", label: "Freq", unit: "Hz", kind: "num", decimals: 2 },
  { key: "active_energy", col: "active_energy", label: "Energy", unit: "kWh", kind: "num", scale: 0.001, decimals: 1 },
] as const;

const ALL_BY_KEY = new Map(ALL_COLUMNS.map((c) => [c.key, c]));
const ALL_SELECT = ALL_COLUMNS.map((c) => `"${c.col}"`).join(", ");

export function isAllSortKey(v: string | undefined): boolean {
  return !!v && ALL_BY_KEY.has(v);
}

/** Whitelisted ORDER BY for the all-meters table, with a stable paging tiebreak. */
function allOrderBy(sort: string | undefined, dir: string | undefined): string {
  const key = isAllSortKey(sort) ? (sort as string) : "timestamp";
  const col = ALL_BY_KEY.get(key)!.col;
  const d: SortDir = dir === "asc" ? "asc" : "desc";
  const tiebreak =
    col === "timestamp" ? `, "device_id" ASC` : ` NULLS LAST, "timestamp" DESC, "device_id" ASC`;
  return `ORDER BY "${col}" ${d}${tiebreak}`;
}

/** One page of raw readings across several devices, plus the total row count. */
export async function telemetryRowsAll(
  plantId: string,
  deviceIds: string[],
  win: Win,
  opts: RawPageOpts = {},
): Promise<{ rows: RawRow[]; total: number }> {
  if (!deviceIds.length) return { rows: [], total: 0 };
  const { clause } = resolveWin(win);
  const pageSize = Math.min(Math.max(opts.pageSize ?? 50, 1), 500);
  const page = Math.max(opts.page ?? 1, 1);

  const rows = await q<RawRow>(
    `SELECT ${ALL_SELECT}
       FROM energy_telemetry
      WHERE ${clause} AND device_id = ANY($1) AND plant_id = $4
      ${allOrderBy(opts.sort, opts.dir)}
      LIMIT $2 OFFSET $3`,
    [deviceIds, pageSize, (page - 1) * pageSize, plantId],
  );
  const [c] = await q<{ n: string }>(
    `SELECT count(*) AS n
       FROM energy_telemetry
      WHERE ${clause} AND device_id = ANY($1) AND plant_id = $2`,
    [deviceIds, plantId],
  );
  return { rows, total: Number(c?.n ?? 0) };
}

/* ---- 15-minute blocks (the "Readings" load survey) ------------------------- *
 * One row per meter per 15-minute block. Every part of the Readings page — the
 * table, the per-meter high/low, the charts and the Excel export — is derived
 * from this ONE result (see lib/readings.ts), so they cannot disagree and the
 * window is scanned once per request instead of once per panel.
 *
 * `n` is the number of power samples behind the averages. A block that is still
 * filling, or that lost samples to a comms gap, is not a full 15-minute average,
 * and the caller has to be able to say so. BAD-quality rows are excluded and the
 * power columns are sanity-clamped, the same as the charts elsewhere.
 *
 * Power factor is LOAD-WEIGHTED (sum P / sum(P/PF)), never a naive avg(PF); its
 * two sums are returned so a whole-window PF can be re-derived exactly. kVAr is
 * derived from the block's average S and P.
 * ------------------------------------------------------------------------- */

/** 06:00 IST of the current shift-day — yesterday's 06:00 if it isn't 06:00 yet.
 *  The default window for the Readings page (shop day starts at 6 am). */
export function istDayStart6am(): Date {
  const sixToday = new Date(istDayStartTs().getTime() + 6 * 3600_000);
  return new Date() < sixToday ? new Date(sixToday.getTime() - 24 * 3600_000) : sixToday;
}

export const BLOCK_SECONDS = 900;
/** The longest span of 15-minute blocks one view or export covers. */
export const BLOCK_WINDOW_MAX_DAYS = 35;

export type Block = {
  meter: string;
  /** Block start (ISO instant). Epoch-aligned, which lands on IST :00/:15/:30/:45. */
  t: string;
  /** Power samples received in the block — the basis for its coverage figure. */
  n: number;
  kw: number | null;
  kva: number | null;
  kvar: number | null;
  /** Highest single reading inside the block: a momentary peak, NOT demand. */
  peakKva: number | null;
  pf: number | null;
  /** Load-weighted PF = pfNum / pfDen; summing both over blocks gives a window PF. */
  pfNum: number | null;
  pfDen: number | null;
  vthd: number | null;
  ithd: number | null;
  v: number | null;
  a: number | null;
  freq: number | null;
};

/**
 * Every 15-minute block in the window for the given meters, newest first.
 *
 * At most BLOCK_WINDOW_MAX_DAYS of blocks (a billing month and a margin), and at
 * most `cap` rows. A longer window is shortened BEFORE it is scanned — only its
 * newest part is read — so the database's work is bounded by what can be shown;
 * `capped` says so and `coveredFrom` is where the part read starts. (Trimming the
 * result afterwards would still aggregate the whole range first: ~17 s for 70 days.)
 */
export async function telemetryBlocks(
  plantId: string,
  deviceIds: string[],
  fromTs: Date,
  toTs: Date,
  cap = 30_000,
): Promise<{ blocks: Block[]; capped: boolean; coveredFrom: Date }> {
  if (!deviceIds.length) return { blocks: [], capped: false, coveredFrom: fromTs };

  // The window is widened to whole blocks: every block that overlaps it is read
  // in full. Otherwise a window that starts or ends mid-block (any rolling
  // preset does) would show its edge blocks as short of samples when nothing is
  // missing. The upper bound is exclusive, so "06:00 → 06:00" does not open a
  // new block for one sample stamped exactly on the closing boundary.
  //
  // The caller resolves the window to instants ONCE and passes them here, and
  // works out which blocks it expects from the same instants — two readings of
  // the clock (or the database's own now()) could disagree across a boundary.
  // Both bounds are machine-generated ISO strings, and they only change every 15
  // minutes, so a long window still hits the query cache between refreshes.
  const blockMs = BLOCK_SECONDS * 1000;
  const iso = (ms: number) => `'${new Date(ms).toISOString()}'::timestamptz`;
  const wantedMs = Math.floor(fromTs.getTime() / blockMs) * blockMs;
  const upperMs = Math.ceil(toTs.getTime() / blockMs) * blockMs;
  // One row per meter per block, so this many blocks back is all the limits allow.
  const blocksPerMeter = Math.max(
    1,
    Math.min(Math.floor(cap / deviceIds.length), (BLOCK_WINDOW_MAX_DAYS * 86_400) / BLOCK_SECONDS),
  );
  const lowerMs = Math.max(wantedMs, upperMs - blocksPerMeter * blockMs);
  const capped = lowerMs > wantedMs;
  const lower = iso(lowerMs);
  const upper = iso(upperMs);

  const P = sane("active_power", -1000000000, 1000000000);
  const S = sane("apparent_power", 0, 1000000000);
  // CASE rather than an aggregate FILTER: a FILTERed aggregate has mis-planned on
  // this hypertable before (count(DISTINCT) FILTER returned 0).
  const PF_OK = `power_factor > 0 AND power_factor <= 1.05`;

  const rows = await q<Record<string, unknown>>(
    `SELECT device_id,
            to_timestamp(floor(extract(epoch from "timestamp") / ${BLOCK_SECONDS}) * ${BLOCK_SECONDS}) AS block,
            count(${P}) AS n,
            avg(${P}) / 1000.0 AS kw,
            avg(${S}) / 1000.0 AS kva,
            CASE WHEN avg(${S}) IS NOT NULL AND avg(${P}) IS NOT NULL
                 THEN sqrt(greatest(avg(${S}) ^ 2 - avg(${P}) ^ 2, 0)) / 1000.0 END AS kvar,
            max(${S}) / 1000.0 AS peak_kva,
            sum(CASE WHEN ${PF_OK} THEN ${P} END) AS pf_num,
            sum(CASE WHEN ${PF_OK} THEN ${P} / power_factor END) AS pf_den,
            avg(${sane("voltage_thd", 0, 100)}) AS vthd,
            avg(${sane("current_thd", 0, 1000)}) AS ithd,
            avg(${sane("voltage", 0, 1000)}) AS v,
            avg(${sane("current", 0, 1000000)}) AS a,
            avg(${sane("frequency", 40, 70)}) AS freq
       FROM energy_telemetry
      WHERE "timestamp" >= ${lower} AND "timestamp" < ${upper}
        AND device_id = ANY($1) AND plant_id = $2 AND quality <> 'BAD'
      GROUP BY 1, 2
      ORDER BY 2 DESC, 1`,
    [deviceIds, plantId],
  );

  const blocks = rows.map((r): Block => {
    const pfNum = num(r.pf_num);
    const pfDen = num(r.pf_den);
    return {
      meter: String(r.device_id),
      t: new Date(r.block as Date).toISOString(),
      n: Number(r.n ?? 0),
      kw: num(r.kw),
      kva: num(r.kva),
      kvar: num(r.kvar),
      peakKva: num(r.peak_kva),
      // Capped at 1: the accepted band reaches 1.05 to tolerate meter rounding.
      pf: pfNum !== null && pfDen !== null && pfDen > 0 ? Math.min(pfNum / pfDen, 1) : null,
      pfNum,
      pfDen,
      vthd: num(r.vthd),
      ithd: num(r.ithd),
      v: num(r.v),
      a: num(r.a),
      freq: num(r.freq),
    };
  });
  return { blocks, capped, coveredFrom: capped ? new Date(lowerMs) : fromTs };
}

