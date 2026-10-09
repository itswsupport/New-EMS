import { ALARM_LIMITS } from "@/lib/alarms";
import { fmt, istDateTime, istTime } from "@/lib/format";
import { BLOCK_SECONDS, telemetryBlocks } from "@/lib/queries";
import {
  annotateBlocks,
  closedGrid,
  demandBlocks,
  demandMinutesFor,
  istLocal,
  summarise,
  type BlockRow,
  type MeterSummary,
} from "@/lib/readings";
import { getTopology, PLANT_DEFAULTS, type PlantInfo } from "@/lib/topology";

/**
 * The daily e-mail: one shop day (06:00 → 06:00 IST) of one plant, cut from the
 * same blocks and helpers as the Readings page, so the figures in the mail are
 * the ones on screen. Built once a day by the scheduler, or on demand by the
 * /alerts/digest route (which also previews it in the browser).
 */

const IST_OFFSET_MS = 5.5 * 3600_000;
const BLOCK_MS = BLOCK_SECONDS * 1000;
const DAY_MS = 86_400_000;
/** Low-PF blocks count only above this share of the meter's peak kW for the day. */
export const PF_LOAD_FLOOR = 0.1;

/** The limits the day is judged against — the plant's saved settings. */
export type DigestLimits = {
  /** A full 15-minute block on an incomer below this PF is an alert. */
  pfMin: number;
  /** A meter short of readings for this long (a multiple of 15) is offline. */
  offlineMinutes: number;
};

/** The 06:00 IST that most recently passed: the end of the last shop day. */
export function shopDayEndedBy(now: Date): Date {
  const istMidnight = Math.floor((now.getTime() + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS;
  const six = istMidnight + 6 * 3600_000;
  return new Date(now.getTime() < six ? six - DAY_MS : six);
}

/** 06:00 IST on an IST calendar date "YYYY-MM-DD", or null when it is not one. */
export function shopDayStart(date: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const t = Date.parse(`${date}T06:00:00+05:30`);
  return Number.isFinite(t) ? new Date(t) : null;
}

/** "YYYY-MM-DD" (IST) of a shop day's start. */
export function shopDayDate(dayStart: Date): string {
  return istLocal(dayStart).slice(0, 10);
}

/** A run of consecutive blocks with the same problem. `worst` is the span's
    lowest (or highest) figure and `worstAt` the block it was in; `zeros` counts
    the blocks whose figure was 0 (for readings gaps: blocks with nothing at all). */
export type Span = { from: string; to: string; blocks: number; worst: number; worstAt: string; zeros: number };
type Item = { start: number; end: number; v: number };

/** Group items that follow on from each other (next start = previous end). */
export function spans(items: Item[], worst: "min" | "max"): Span[] {
  const iso = (ms: number) => new Date(ms).toISOString();
  const beats = (v: number, w: number) => (worst === "min" ? v < w : v > w);
  const out: Span[] = [];
  let cur: (Span & { endMs: number }) | null = null;
  const finish = (s: Span & { endMs: number }): Span => ({
    from: s.from,
    to: s.to,
    blocks: s.blocks,
    worst: s.worst,
    worstAt: s.worstAt,
    zeros: s.zeros,
  });
  for (const it of [...items].sort((a, b) => a.start - b.start)) {
    if (cur && it.start === cur.endMs) {
      cur.endMs = it.end;
      cur.to = iso(it.end);
      cur.blocks += 1;
      if (it.v === 0) cur.zeros += 1;
      if (beats(it.v, cur.worst)) {
        cur.worst = it.v;
        cur.worstAt = iso(it.start);
      }
      continue;
    }
    if (cur) out.push(finish(cur));
    cur = {
      from: iso(it.start),
      to: iso(it.end),
      endMs: it.end,
      blocks: 1,
      worst: it.v,
      worstAt: iso(it.start),
      zeros: it.v === 0 ? 1 : 0,
    };
  }
  if (cur) out.push(finish(cur));
  return out;
}

export type MeterDigest = MeterSummary & {
  incomer: boolean;
  /** Closed blocks of the day with no readings at all. */
  missing: number;
  /** Closed blocks that were short of readings. */
  partial: number;
};

export type Digest = {
  plant: PlantInfo;
  dayStart: Date;
  dayEnd: Date;
  generatedAt: Date;
  demandMin: number;
  pfMin: number;
  /** Blocks in a row short of readings before a meter is reported as offline. */
  offlineBlocks: number;
  /** The demand limit the day was judged against; null when no contract demand is set. */
  limitKva: number | null;
  meters: MeterDigest[];
  /** Incomer blocks with PF below `pfMin`. */
  lowPf: { meter: string; spans: Span[] }[];
  /** Incomer demand blocks above `limitKva`. */
  highDemand: { meter: string; spans: Span[] }[];
  /** Blocks without full readings, every meter. `worst` is the share received (0 = nothing). */
  gaps: { meter: string; spans: Span[] }[];
  /** One plain line per alert, for the subject and the top of the mail. */
  alerts: string[];
  /** The day had no readings at all. */
  noData: boolean;
};

export async function buildDigest(
  plant: PlantInfo,
  dayStart: Date,
  now = new Date(),
  limits: DigestLimits = { pfMin: ALARM_LIMITS.pfMin, offlineMinutes: 30 },
): Promise<Digest> {
  const dayEnd = new Date(dayStart.getTime() + DAY_MS);
  const topo = await getTopology(plant.id);
  const { blocks } = await telemetryBlocks(plant.id, topo.allIds, dayStart, dayEnd);
  const blockMin = plant.demandBlockMin ?? PLANT_DEFAULTS.demandBlockMin;
  const demandMin = demandMinutesFor(blockMin);
  const pfMin = limits.pfMin;
  const offlineBlocks = Math.max(1, Math.round(limits.offlineMinutes / 15));
  const limitKva = plant.contractKva !== null && plant.contractKva > 0 ? plant.contractKva : null;

  const rows = annotateBlocks(blocks, blockMin, now);
  const isRoot = (id: string) => topo.rootIds.includes(id);
  const order = [...topo.allIds].sort(
    (a, b) => Number(isRoot(b)) - Number(isRoot(a)) || a.localeCompare(b),
  );
  const grid = closedGrid(dayStart, dayEnd, now);

  const byMeter = new Map<string, Map<number, BlockRow>>();
  for (const r of rows) {
    const mine = byMeter.get(r.meter) ?? new Map<number, BlockRow>();
    mine.set(Date.parse(r.t), r);
    byMeter.set(r.meter, mine);
  }

  const gaps: Digest["gaps"] = [];
  const quality = new Map<string, { missing: number; partial: number }>();
  for (const meter of order) {
    const mine = byMeter.get(meter) ?? new Map<number, BlockRow>();
    const items: Item[] = [];
    let missing = 0;
    let partial = 0;
    if (grid) {
      for (let ms = grid.first; ms <= grid.last; ms += BLOCK_MS) {
        const r = mine.get(ms);
        if (r?.status === "complete") continue;
        if (r) partial += 1;
        else missing += 1;
        items.push({ start: ms, end: ms + BLOCK_MS, v: r?.coverage ?? 0 });
      }
    }
    quality.set(meter, { missing, partial });
    const s = spans(items, "min");
    if (s.length) gaps.push({ meter, spans: s });
  }

  const lowPf: Digest["lowPf"] = [];
  const highDemand: Digest["highDemand"] = [];
  for (const meter of order.filter(isRoot)) {
    const complete = [...(byMeter.get(meter)?.values() ?? [])].filter((r) => r.status === "complete");
    // Near-idle blocks are left out: PF is naturally poor at a few kW and costs
    // next to nothing there, and flagging every quiet night would bury real events.
    const peakKw = Math.max(0, ...complete.map((r) => r.kw ?? 0));
    const floorKw = peakKw * PF_LOAD_FLOOR;
    const pfItems: Item[] = complete
      .filter((r) => r.pf !== null && r.pf < pfMin && r.kw !== null && r.kw >= floorKw)
      .map((r) => ({ start: Date.parse(r.t), end: Date.parse(r.t) + BLOCK_MS, v: r.pf as number }));
    const p = spans(pfItems, "min");
    if (p.length) lowPf.push({ meter, spans: p });
    if (limitKva !== null) {
      const d = spans(
        demandBlocks(complete, demandMin).filter((b) => b.v > limitKva),
        "max",
      );
      if (d.length) highDemand.push({ meter, spans: d });
    }
  }

  const meters: MeterDigest[] = summarise(rows, order, blockMin).map((s) => ({
    ...s,
    incomer: isRoot(s.meter),
    missing: quality.get(s.meter)?.missing ?? 0,
    partial: quality.get(s.meter)?.partial ?? 0,
  }));

  const when = (s: Span) => `${istTime(s.from)} to ${istTime(s.to)}`;
  const n = (count: number) => `${count} block${count === 1 ? "" : "s"}`;
  // One line per meter for PF and demand (the tables below list every span);
  // outages are rarer and get a line each.
  const total = (ss: Span[]) => ss.reduce((sum, s) => sum + s.blocks, 0);
  const hours = (blocks: number) => {
    const h = Math.floor(blocks / 4);
    const m = (blocks % 4) * 15;
    return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
  };
  const alerts: string[] = [];
  for (const { meter, spans: ss } of lowPf) {
    const worst = ss.reduce((w, s) => (s.worst < w.worst ? s : w));
    alerts.push(
      `${meter}: power factor below ${fmt(pfMin, 2)} for ${n(total(ss))} (${hours(total(ss))}), lowest ${fmt(worst.worst, 3)} at ${istTime(worst.worstAt)}`,
    );
  }
  for (const { meter, spans: ss } of highDemand) {
    const worst = ss.reduce((w, s) => (s.worst > w.worst ? s : w));
    alerts.push(
      `${meter}: demand above ${fmt(limitKva, 0)} kVA in ${total(ss)} ${demandMin}-minute block${total(ss) === 1 ? "" : "s"}, highest ${fmt(worst.worst, 1)} kVA at ${istTime(worst.worstAt)}`,
    );
  }
  for (const { meter, spans: ss } of gaps) {
    for (const s of ss) {
      if (s.blocks < offlineBlocks) continue;
      alerts.push(`${meter}: readings missing from ${when(s)} (${gapWhat(s)})`);
    }
  }

  return {
    plant,
    dayStart,
    dayEnd,
    generatedAt: now,
    demandMin,
    pfMin,
    offlineBlocks,
    limitKva,
    meters,
    lowPf,
    highDemand,
    gaps,
    alerts,
    noData: rows.length === 0,
  };
}

/** "no readings for 7 blocks, 12 partly filled" — what a readings gap was made of. */
function gapWhat(s: Span): string {
  const blocks = (count: number) => `${count} block${count === 1 ? "" : "s"}`;
  const part = s.blocks - s.zeros;
  if (s.zeros === s.blocks) return `no readings for ${blocks(s.blocks)}`;
  if (s.zeros === 0) return `partly filled for ${blocks(s.blocks)} (lowest ${Math.round(s.worst * 100)}% of expected)`;
  return `no readings for ${blocks(s.zeros)}, ${part} partly filled`;
}

/* ---- Rendering ------------------------------------------------------------- */

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

/** "Mon 05 Oct 2026" in IST (or "Mon 05 Oct" without the year). */
function dayLabel(d: Date, withYear = true): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")}${withYear ? ` ${get("year")}` : ""}`;
}

const at = (e: { v: number; t: string } | null, unit: string, decimals: number) =>
  e ? `${fmt(e.v, decimals)}${unit ? ` ${unit}` : ""} at ${istTime(e.t)}` : "—";

/** The Readings page for this day, when the dashboard's address is known. */
function readingsLink(d: Digest): string | null {
  const base = process.env.EMS_PUBLIC_URL?.trim().replace(/\/+$/, "");
  if (!base) return null;
  return `${base}/readings?from=${istLocal(d.dayStart)}&to=${istLocal(d.dayEnd)}`;
}

function noAlertText(d: Digest): string {
  const bits = [`power factor stayed at or above ${fmt(d.pfMin, 2)} on the incomers (near-idle blocks aside)`];
  bits.push(
    d.limitKva !== null
      ? `demand stayed within ${fmt(d.limitKva, 0)} kVA`
      : "demand was not checked because no contract demand is set for this plant",
  );
  bits.push(`no meter was short of readings for ${d.offlineBlocks * 15} minutes or more`);
  return `${bits.join(", ")}.`;
}

export function digestSubject(d: Digest): string {
  // The incomer with the highest peak demand speaks for the plant; a sub-meter
  // only when the plant has no incomer at all.
  const incomers = d.meters.filter((m) => m.incomer);
  const pool = incomers.length ? incomers : d.meters;
  const top = pool.filter((m) => m.peakDemand).sort((a, b) => b.peakDemand!.v - a.peakDemand!.v)[0];
  const who = incomers.length > 1 && top ? ` (${top.meter})` : "";
  const parts = [`EMS ${d.plant.name}`, `shop day ${dayLabel(d.dayStart, false)}`];
  if (d.noData) {
    parts.push("no readings");
  } else {
    if (top?.peakDemand) parts.push(`peak ${fmt(top.peakDemand.v, 1)} kVA${who}`);
    if (top && top.pf !== null) parts.push(`PF ${fmt(top.pf, 3)}`);
    parts.push(d.alerts.length ? `${d.alerts.length} alert${d.alerts.length === 1 ? "" : "s"}` : "no alerts");
  }
  return parts.join(" · ");
}

export function digestText(d: Digest): string {
  const L: string[] = [];
  L.push(`${d.plant.name} — shop day ${dayLabel(d.dayStart)}, 06:00 to 06:00 IST`);
  L.push("");
  if (d.noData) {
    L.push("No readings were recorded for this shop day. Check that the meters and the data collector (poller) are running.");
  } else if (d.alerts.length) {
    L.push(`ALERTS (${d.alerts.length})`);
    for (const a of d.alerts) L.push(`- ${a}`);
  } else {
    L.push(`No alerts: ${noAlertText(d)}`);
  }
  L.push("");
  L.push("BY METER");
  for (const m of d.meters) {
    L.push(`${m.meter}${m.incomer ? " (incomer)" : ""}`);
    L.push(`  Peak demand (${d.demandMin}-min kVA): ${at(m.peakDemand, "kVA", 1)}`);
    L.push(`  Highest load: ${at(m.peakLoad, "kW", 1)} · Base load: ${at(m.baseLoad, "kW", 1)}`);
    L.push(`  Average PF (whole day): ${fmt(m.pf, 3)} · Lowest PF block: ${at(m.lowPf, "", 3)}`);
    L.push(`  Highest V-THD: ${at(m.maxVthd, "%", 1)} · Highest I-THD: ${at(m.maxIthd, "%", 1)}`);
    L.push(`  Blocks: ${m.complete} full, ${m.partial} partly filled, ${m.missing} missing`);
  }
  const link = readingsLink(d);
  if (link) {
    L.push("");
    L.push(`Readings page: ${link}`);
  }
  L.push("");
  L.push(`Sent by EMS at ${istDateTime(d.generatedAt)} IST.`);
  return L.join("\n");
}

export function digestHtml(d: Digest): string {
  const td = 'style="padding:6px 8px;border-bottom:1px solid #e2e8f0;vertical-align:top"';
  const th = 'style="padding:6px 8px;background:#3482ae;color:#fff;text-align:left;font-weight:600"';
  const muted = 'style="color:#6b7280"';
  const table = (head: string[], rows: string[][]) =>
    `<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%;font-size:13px;margin:6px 0 16px">` +
    `<tr>${head.map((h) => `<th ${th}>${esc(h)}</th>`).join("")}</tr>` +
    rows.map((r) => `<tr>${r.map((c) => `<td ${td}>${c}</td>`).join("")}</tr>`).join("") +
    `</table>`;
  const spanRows = (list: { meter: string; spans: Span[] }[], worstLabel: (s: Span) => string) =>
    list.flatMap(({ meter, spans: ss }) =>
      ss.map((s) => [esc(meter), istTime(s.from), istTime(s.to), String(s.blocks), esc(worstLabel(s))]),
    );

  const parts: string[] = [];
  parts.push(
    `<div style="font-family:Segoe UI,Arial,sans-serif;color:#1a202c;max-width:860px;margin:0 auto;padding:16px">`,
    `<div style="background:#3482ae;color:#fff;padding:12px 16px;border-radius:4px 4px 0 0">`,
    `<div style="font-size:18px;font-weight:600">${esc(d.plant.name)} — shop day ${esc(dayLabel(d.dayStart))}</div>`,
    `<div style="font-size:12px;opacity:.9">06:00 to 06:00 IST · from the EMS Readings page</div></div>`,
    `<div style="border:1px solid #e2e8f0;border-top:0;padding:16px;border-radius:0 0 4px 4px">`,
  );

  if (d.noData) {
    parts.push(
      `<p style="font-size:14px"><b>No readings were recorded for this shop day.</b> Check that the meters and the data collector (poller) are running.</p>`,
    );
  } else if (d.alerts.length) {
    parts.push(
      `<div style="background:#fff7ed;border:1px solid #fdba74;border-radius:4px;padding:10px 14px;margin-bottom:16px">`,
      `<div style="font-weight:600;margin-bottom:6px">Alerts (${d.alerts.length})</div><ul style="margin:0;padding-left:18px;font-size:13px">`,
      ...d.alerts.map((a) => `<li style="margin:2px 0">${esc(a)}</li>`),
      `</ul></div>`,
    );
  } else {
    parts.push(
      `<div style="background:#f0fdf4;border:1px solid #86efac;border-radius:4px;padding:10px 14px;margin-bottom:16px;font-size:13px"><b>No alerts.</b> ${esc(noAlertText(d))}</div>`,
    );
  }

  parts.push(`<div style="font-weight:600;font-size:14px">By meter</div>`);
  parts.push(
    table(
      [
        "Meter",
        `Peak demand (${d.demandMin}-min kVA)`,
        "Highest load",
        "Base load",
        "Average PF (whole day)",
        "Lowest PF block",
        "Highest V-THD",
        "Highest I-THD",
        "Blocks",
      ],
      d.meters.map((m) => [
        `${esc(m.meter)}${m.incomer ? ` <span ${muted}>· incomer</span>` : ""}`,
        at(m.peakDemand, "kVA", 1),
        at(m.peakLoad, "kW", 1),
        at(m.baseLoad, "kW", 1),
        fmt(m.pf, 3),
        at(m.lowPf, "", 3),
        at(m.maxVthd, "%", 1),
        at(m.maxIthd, "%", 1),
        `${m.complete} full` +
          (m.partial ? `, <span ${muted}>${m.partial} partly filled</span>` : "") +
          (m.missing ? `, <span ${muted}>${m.missing} missing</span>` : ""),
      ]),
    ),
  );
  parts.push(
    `<p ${muted} style="font-size:12px;margin:-8px 0 16px">Peak demand is the highest ${d.demandMin}-minute average kVA. Base load is the lowest 15-minute kW. Average PF is weighted by load over every reading of the day, including partly filled blocks; the other figures use full 15-minute blocks only.</p>`,
  );

  if (d.lowPf.length) {
    parts.push(
      `<div style="font-weight:600;font-size:14px">Power factor below ${fmt(d.pfMin, 2)} (incomers, blocks above ${Math.round(PF_LOAD_FLOOR * 100)}% of the day's peak load)</div>`,
    );
    parts.push(
      table(
        ["Meter", "From", "To", "Blocks", "Lowest"],
        spanRows(d.lowPf, (s) => `${fmt(s.worst, 3)} at ${istTime(s.worstAt)}`),
      ),
    );
  }
  if (d.highDemand.length) {
    parts.push(`<div style="font-weight:600;font-size:14px">Demand above ${fmt(d.limitKva, 0)} kVA (incomers)</div>`);
    parts.push(
      table(
        ["Meter", "From", "To", `${d.demandMin}-min blocks`, "Highest"],
        spanRows(d.highDemand, (s) => `${fmt(s.worst, 1)} kVA at ${istTime(s.worstAt)}`),
      ),
    );
  }
  if (d.gaps.length) {
    parts.push(`<div style="font-weight:600;font-size:14px">Readings missing</div>`);
    parts.push(
      table(
        ["Meter", "From", "To", "Blocks", "What"],
        spanRows(d.gaps, gapWhat),
      ),
    );
  }

  const link = readingsLink(d);
  parts.push(`<p style="font-size:12px;color:#6b7280">`);
  if (link) parts.push(`<a href="${esc(link)}" style="color:#3482ae">Open this day on the Readings page</a><br>`);
  parts.push(`Sent by EMS at ${esc(istDateTime(d.generatedAt))} IST.</p>`);
  parts.push(`</div></div>`);
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>${esc(digestSubject(d))}</title></head>` +
    `<body style="margin:0;background:#f4f8fb">${parts.join("")}</body></html>`
  );
}
