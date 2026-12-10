"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RefreshCw, ChevronDown, Clock } from "lucide-react";
import PlantSelect from "./PlantSelect";
import { usePlant } from "./PlantContext";

// Pages reachable from the header view switcher (next to the Plant selector).
const VIEWS = [
  { href: "/overview", label: "Overview" },
  { href: "/cost", label: "Cost & Demand" },
  { href: "/power-quality", label: "Power Quality" },
  { href: "/group", label: "Summary" },
] as const;

const RANGE_KEYS = ["1h", "6h", "24h"] as const;
// Short chip labels inside the menu grid.
const RANGE_LABEL: Record<string, string> = {
  "1h": "1H",
  "6h": "6H",
  "24h": "24H",
  today: "Today",
  "7d": "7D",
  "30d": "30D",
};
// Plain-language label for the closed trigger, so the current window reads at a
// glance without opening the menu.
const RANGE_LONG: Record<string, string> = {
  "1h": "Hourly consumption",
  "6h": "Hourly consumption",
  "24h": "Hourly consumption",
  today: "Today",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
};

/** A page-specific window offered in the range menu, e.g. the shop day. Without
 *  from/to it means "the page's own default" and simply clears the range params. */
export type DayPreset = {
  /** Chip text in the menu. */
  label: string;
  /** Text on the closed trigger while this window is active. */
  long: string;
  from?: string;
  to?: string;
  active: boolean;
};

/** Today in IST as datetime-local strings (00:00 → now) — used to pre-fill the
 *  custom-range pickers with the current date instead of leaving them blank.
 *  Computed client-side to avoid an SSR/now() hydration mismatch. */
function istTodayDefaults(): { from: string; to: string } {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  const date = `${g("year")}-${g("month")}-${g("day")}`;
  return { from: `${date}T00:00`, to: `${date}T${g("hour")}:${g("minute")}` };
}

/**
 * Page header plus the single filter row that sits above every chart.
 * State lives in the URL, so a view is linkable and the server component
 * re-runs real SQL instead of the client filtering an oversized payload.
 *
 * The time window is a compact quick-range dropdown plus an inline custom From→To
 * range, rather than a long row of preset buttons, so the header stays tidy on the
 * narrow shop-floor view.
 */
export default function Filters({
  title,
  range,
  meters,
  meterNames = {},
  meter,
  warnings = [],
  refreshSeconds = 30,
  windowFrom,
  windowTo,
  dayPresets = [],
  dayPresetsLabel = "Day",
  rangeLabel,
}: {
  title: string;
  /** Active preset key; "" when the page is on a window that is not a preset. */
  range: string;
  meters?: string[];
  /** Device id → display name for the meter menu. The URL keeps ids; a meter
      with no name here is shown by its id. */
  meterNames?: Record<string, string>;
  meter?: string;
  /** Requests that were ignored, e.g. ?range=bogus — never fail silently. */
  warnings?: string[];
  /** 0 turns auto-refresh off — for a window that ended in the past. */
  refreshSeconds?: number;
  /** The window the page actually resolved, as IST `datetime-local` strings.
      With no custom range in the URL the pickers show this, so they always agree
      with the data — including a page default that is not "today from 00:00". */
  windowFrom?: string;
  windowTo?: string;
  /** Extra page-specific windows for the range menu, and the heading over them. */
  dayPresets?: DayPreset[];
  dayPresetsLabel?: string;
  /** Overrides the range button's text (e.g. for a page's own default window). */
  rangeLabel?: string;
}) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const { plants, selected: selectedPlant } = usePlant();
  const qs = params.toString();
  const [now, setNow] = useState("");
  const [busy, setBusy] = useState(false);
  const [openRange, setOpenRange] = useState(false);
  const [openMeter, setOpenMeter] = useState(false);
  const rangeRef = useRef<HTMLDivElement>(null);
  const meterRef = useRef<HTMLDivElement>(null);

  // Meter multi-select — selection lives in ?meter as a CSV; absent = all meters.
  const meterList = meters ?? [];
  const selectedMeters = (params.get("meter") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((m) => meterList.includes(m));
  const allMetersSelected =
    selectedMeters.length === 0 || selectedMeters.length === meterList.length;
  const meterLabel = allMetersSelected ? "All" : `${selectedMeters.length} selected`;
  const setMeterParam = (ids: string[]) => {
    const p = new URLSearchParams(params.toString());
    if (ids.length === 0 || ids.length === meterList.length) p.delete("meter");
    else p.set("meter", ids.join(","));
    p.delete("page"); // a different row set — page 3 of the old one may not exist
    router.push(`${path}?${p.toString()}`);
  };
  const toggleMeter = (id: string) => {
    const base = allMetersSelected ? meterList : selectedMeters;
    const next = base.includes(id) ? base.filter((m) => m !== id) : [...base, id];
    setMeterParam(next);
  };

  // Presets clear any custom from→to so the preset takes over.
  const presetHref = (k: string) => {
    const p = new URLSearchParams(params.toString());
    p.set("range", k);
    p.delete("from");
    p.delete("to");
    p.delete("page");
    return `${path}?${p.toString()}`;
  };
  const dayHref = (d: DayPreset) => {
    const p = new URLSearchParams(params.toString());
    p.delete("range");
    p.delete("page");
    if (d.from && d.to) {
      p.set("from", d.from);
      p.set("to", d.to);
    } else {
      p.delete("from");
      p.delete("to");
    }
    const s = p.toString();
    return s ? `${path}?${s}` : path;
  };
  const activeDay = dayPresets.find((d) => d.active);

  const curFrom = params.get("from") ?? "";
  const curTo = params.get("to") ?? "";
  const isCustom = !!(curFrom && curTo);
  const [fromVal, setFromVal] = useState(curFrom);
  const [toVal, setToVal] = useState(curTo);
  // True once the user edits a picker — gates auto-apply so the pre-filled "today"
  // default never applies on its own (only a real selection does).
  const touched = useRef(false);
  // The from|to pairs auto-apply has sent to the URL and not yet seen come back.
  // When the URL arrives carrying one of them it is our own navigation landing,
  // and anything the user has typed since must be left alone.
  const pushed = useRef<string[]>([]);

  // Both endpoints, filled and in order, before the range can be applied.
  const asDate = (v: string) => (v ? new Date(`${v}:00+05:30`) : null);
  const fromDt = asDate(fromVal);
  const toDt = asDate(toVal);
  const rangeInvalid = !!(fromDt && toDt && fromDt >= toDt);
  const canApply = !!fromVal && !!toVal && !rangeInvalid;

  // Auto-apply: as soon as both ends are picked and valid, load that window — no
  // Apply button. Guarded so it fires only when the selection differs from the URL,
  // which also stops it re-firing after the navigation lands.
  useEffect(() => {
    if (!touched.current) return;
    if (!canApply) return;
    if (fromVal === curFrom && toVal === curTo) return;
    const p = new URLSearchParams(params.toString());
    p.set("from", fromVal);
    p.set("to", toVal);
    p.delete("range");
    p.delete("page");
    pushed.current.push(`${fromVal}|${toVal}`);
    router.push(`${path}?${p.toString()}`);
  }, [canApply, fromVal, toVal, curFrom, curTo, params, path, router]);

  useEffect(() => {
    const tick = () =>
      setNow(
        new Date().toLocaleTimeString("en-IN", {
          timeZone: "Asia/Kolkata",
          hour12: false,
        }),
      );
    tick();
    const clock = setInterval(tick, 1000);
    // Refresh the server component: one pass re-runs every query on the page.
    // Off for a closed window (nothing can change), and idle while the tab is hidden.
    const refresh =
      refreshSeconds > 0
        ? setInterval(() => {
            if (document.hidden) return;
            setBusy(true);
            router.refresh();
            setTimeout(() => setBusy(false), 900);
          }, refreshSeconds * 1000)
        : null;
    return () => {
      clearInterval(clock);
      if (refresh) clearInterval(refresh);
    };
  }, [router, refreshSeconds]);

  // Sync the pickers to the URL window. With a custom range active, show it;
  // otherwise show the window the page resolved (or, for pages that don't pass
  // one, today 00:00 → now) so the pickers start on real dates instead of blank.
  // Resetting `touched` keeps the auto-apply dormant until the user edits a picker.
  useEffect(() => {
    const own = isCustom ? pushed.current.indexOf(`${curFrom}|${curTo}`) : -1;
    if (own >= 0) {
      if (fromVal === curFrom && toVal === curTo) {
        // Nothing typed since: the edit is finished. Leaving `touched` set would
        // make the next URL change (e.g. Back) look like a fresh edit and re-apply it.
        pushed.current = [];
        touched.current = false;
      } else {
        pushed.current = pushed.current.slice(own + 1);
      }
      return;
    }
    pushed.current = [];
    touched.current = false;
    if (isCustom) {
      setFromVal(curFrom);
      setToVal(curTo);
    } else if (windowFrom && windowTo) {
      setFromVal(windowFrom);
      setToVal(windowTo);
    } else {
      const d = istTodayDefaults();
      setFromVal(d.from);
      setToVal(d.to);
    }
    // Keyed on the URL only: the resolved window also changes on every refresh,
    // and that must not reset `touched` (the effect below follows it instead).
  }, [curFrom, curTo, isCustom]);

  // A live window moves with every refresh; the pickers follow it unless the user
  // is part-way through an edit.
  useEffect(() => {
    if (isCustom || touched.current || !windowFrom || !windowTo) return;
    setFromVal(windowFrom);
    setToVal(windowTo);
  }, [isCustom, windowFrom, windowTo]);

  // Close the range / meter menus on an outside click or Escape.
  useEffect(() => {
    if (!openRange && !openMeter) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (rangeRef.current && !rangeRef.current.contains(t)) setOpenRange(false);
      if (meterRef.current && !meterRef.current.contains(t)) setOpenMeter(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenRange(false);
        setOpenMeter(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openRange, openMeter]);

  const rangeTriggerLabel = rangeLabel
    ? rangeLabel
    : activeDay
    ? activeDay.long
    : isCustom
      ? "Hourly consumption"
      : RANGE_LONG[range] ?? "Select range";

  return (
    <div className="sticky top-0 z-10 bg-secondary pt-4 pb-3 mb-3 border-b border-border">
      <div className="flex items-baseline gap-3 flex-wrap">
        <h1 className="text-[16px] font-medium tracking-wide">{title}</h1>
        <span className="text-[10.5px] text-muted-foreground tnum inline-flex items-center gap-1.5">
          <RefreshCw
            size={11}
            strokeWidth={2}
            className={busy ? "animate-spin" : ""}
            style={{ color: busy ? "var(--brand)" : "var(--good)" }}
          />
          {now} IST · {refreshSeconds > 0 ? `auto ${refreshSeconds}s` : "past window — not refreshing"}
        </span>
      </div>

      <div className="mt-2.5 flex items-center gap-3 flex-wrap">
        {/* Custom range — inline; auto-applies once both dates are picked. IST. */}
        <div className="flex items-center gap-1.5" title="Custom range — times are IST">
          <label className="flex items-center gap-1.5">
            <span className={`text-[10px] ${isCustom ? "text-brand" : "text-muted-foreground"}`}>
              From date
            </span>
            <input
              type="datetime-local"
              value={fromVal}
              max={toVal || undefined}
              onChange={(e) => {
                touched.current = true;
                setFromVal(e.target.value);
              }}
              className="rounded-md border border-border bg-card px-2 py-1 text-[11px]"
              aria-label="From date"
            />
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-[10px] text-muted-foreground">To date</span>
            <input
              type="datetime-local"
              value={toVal}
              min={fromVal || undefined}
              onChange={(e) => {
                touched.current = true;
                setToVal(e.target.value);
              }}
              className="rounded-md border border-border bg-card px-2 py-1 text-[11px]"
              aria-label="To date"
            />
          </label>
          {/* Only for the user's own entry: a pre-filled window can legitimately
              start and end in the same minute (a day that began seconds ago). */}
          {rangeInvalid && touched.current && (
            <span className="text-[9.5px] text-bad">From must be before To</span>
          )}
        </div>

        {/* Plant switcher — moved here from the sidebar, next to the range controls. */}
        {plants.length > 0 && (
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-muted-foreground">Plant</span>
            <PlantSelect plants={plants} selected={selectedPlant} />
          </div>
        )}

        {/* View switcher — jump between the main pages, next to Plant. */}
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-muted-foreground">View</span>
          <select
            value={VIEWS.find((v) => v.href === path)?.href ?? ""}
            onChange={(e) => {
              if (e.target.value) router.push(qs ? `${e.target.value}?${qs}` : e.target.value);
            }}
            className="rounded-md border border-border bg-card px-2.5 py-1.5 text-[11px] transition-colors hover:border-brand"
            aria-label="View"
          >
            {!VIEWS.some((v) => v.href === path) && <option value="">Go to…</option>}
            {VIEWS.map((v) => (
              <option key={v.href} value={v.href}>
                {v.label}
              </option>
            ))}
          </select>
        </div>

        {/* Meter multi-select — pick which meters the charts show; Select all resets. */}
        {meterList.length > 0 && (
          <div className="relative" ref={meterRef}>
            <button
              type="button"
              onClick={() => setOpenMeter((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={openMeter}
              className="inline-flex items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-[11px] text-foreground transition-colors hover:border-brand"
            >
              <span className="text-[10px] text-muted-foreground">Meter</span>
              <span className="font-medium">{meterLabel}</span>
              <ChevronDown
                size={12}
                strokeWidth={2}
                className={`text-muted-foreground transition-transform ${openMeter ? "rotate-180" : ""}`}
              />
            </button>

            {openMeter && (
              <div
                role="menu"
                className="absolute left-0 top-full z-30 mt-1.5 max-h-72 w-64 overflow-auto rounded-lg border border-border bg-card p-1.5 shadow-lg"
              >
                <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[11px] hover:bg-secondary">
                  <input
                    type="checkbox"
                    checked={allMetersSelected}
                    onChange={() => setMeterParam([])}
                    style={{ accentColor: "var(--brand)" }}
                  />
                  <span className="font-medium">Select all</span>
                </label>
                <div className="my-1 border-t border-border" />
                {meterList.map((m) => {
                  // Name first, id underneath: the name is what people know the
                  // meter by, the id is what the table and the URL use.
                  const name = meterNames[m]?.trim() || m;
                  return (
                    <label
                      key={m}
                      className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[11px] hover:bg-secondary"
                    >
                      <input
                        type="checkbox"
                        checked={allMetersSelected || selectedMeters.includes(m)}
                        onChange={() => toggleMeter(m)}
                        style={{ accentColor: "var(--brand)" }}
                      />
                      <span className="min-w-0 normal-case">
                        <span className="block break-words">{name}</span>
                        {name !== m && (
                          <span className="block text-[10px] text-muted-foreground">{m}</span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Time-range dropdown — last in the row. */}
        <div className="relative" ref={rangeRef}>
          <button
            type="button"
            onClick={() => setOpenRange((v) => !v)}
            aria-haspopup="menu"
            aria-expanded={openRange}
            className="inline-flex items-center gap-2 rounded-md border border-border bg-card px-3 py-1.5 text-[11px] text-foreground transition-colors hover:border-brand"
          >
            <Clock size={13} strokeWidth={2} style={{ color: "var(--brand)", flex: "none" }} />
            <span className="font-medium">{rangeTriggerLabel}</span>
            <ChevronDown
              size={12}
              strokeWidth={2}
              className={`text-muted-foreground transition-transform ${openRange ? "rotate-180" : ""}`}
            />
          </button>

          {openRange && (
            <div
              role="menu"
              className="absolute right-0 top-full z-30 mt-1.5 w-60 rounded-lg border border-border bg-card p-2 shadow-lg"
            >
              {dayPresets.length > 0 && (
                <>
                  <p className="px-1 pb-1.5 text-[9.5px] tracking-wider text-muted-foreground">
                    {dayPresetsLabel}
                  </p>
                  <div className="mb-2 grid grid-cols-2 gap-1">
                    {dayPresets.map((d) => (
                      <a
                        key={d.label}
                        href={dayHref(d)}
                        onClick={() => setOpenRange(false)}
                        className={`flex items-center justify-center rounded-md px-2 py-1.5 text-[11px] transition-colors ${
                          d.active
                            ? "bg-brand text-white"
                            : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                        }`}
                      >
                        {d.label}
                      </a>
                    ))}
                  </div>
                </>
              )}
              <p className="px-1 pb-1.5 text-[9.5px] tracking-wider text-muted-foreground">
                Hourly consumption
              </p>
              <div className="grid grid-cols-3 gap-1">
                {RANGE_KEYS.map((k) => {
                  const active = range === k && !isCustom;
                  return (
                    <a
                      key={k}
                      href={presetHref(k)}
                      onClick={() => setOpenRange(false)}
                      className={`flex items-center justify-center rounded-md px-2 py-1.5 text-[11px] transition-colors ${
                        active
                          ? "bg-brand text-white"
                          : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                      }`}
                    >
                      {RANGE_LABEL[k]}
                    </a>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {warnings.length > 0 && (
        <p className="mt-2 text-[10.5px] text-bad" role="status">
          {warnings.join(" · ")}
        </p>
      )}
    </div>
  );
}
