import { fmt } from "@/lib/format";
import type { HourlyPoint } from "@/lib/queries";

/**
 * Energy used per hour over the last 24 h — one bar per IST clock-hour. Unlike
 * the power (kW) trend, this answers "how much did we consume each hour" in kWh,
 * which is what an operator reads for load-shifting and bill sanity. Bars are
 * plain HTML/CSS (like Distribution/heatmap), coloured with the chart-1 token.
 */
export default function HourlyBars({ data }: { data: HourlyPoint[] }) {
  const pts = data.filter((d) => d.kwh !== null);
  if (pts.length === 0)
    return (
      <p className="text-[11.5px] leading-relaxed text-muted-foreground">
        No consumption recorded in the last 24 hours yet.
      </p>
    );

  const max = Math.max(...pts.map((d) => d.kwh ?? 0), 1);
  const total = pts.reduce((a, d) => a + (d.kwh ?? 0), 0);
  const peak = pts.reduce((m, d) => ((d.kwh ?? 0) > (m.kwh ?? 0) ? d : m), pts[0]);

  return (
    <>
      <div className="flex h-40 items-end gap-[3px]">
        {data.map((d) => {
          const v = d.kwh ?? 0;
          const isPeak = d.hour === peak.hour;
          return (
            <div
              key={d.hour}
              className="flex h-full flex-1 flex-col justify-end"
              title={`${d.label}:00 IST — ${fmt(d.kwh, 0)} kWh`}
            >
              <div
                className="rounded-t-[2px] transition-[height]"
                style={{
                  height: `${Math.max((v / max) * 100, v > 0 ? 2 : 0)}%`,
                  background: isPeak ? "var(--chart-1)" : "color-mix(in srgb, var(--chart-1) 62%, transparent)",
                }}
              />
            </div>
          );
        })}
      </div>

      {/* Hour-of-day axis — labelled every 3 h to stay legible. */}
      <div className="mt-1 flex gap-[3px]">
        {data.map((d) => (
          <span key={d.hour} className="flex-1 text-center text-[8.5px] tnum text-muted-foreground">
            {Number(d.label) % 3 === 0 ? d.label : ""}
          </span>
        ))}
      </div>

      <p className="mt-2.5 text-[10.5px] text-muted-foreground">
        Total <b className="font-medium text-foreground tnum">{fmt(total, 0)} kWh</b> over the last
        24 h · peak <b className="font-medium text-foreground tnum">{fmt(peak.kwh, 0)} kWh</b> at{" "}
        {peak.label}:00 IST
      </p>
    </>
  );
}
