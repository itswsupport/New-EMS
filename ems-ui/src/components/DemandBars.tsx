import type { DemandResult } from "@/lib/queries";
import { fmt } from "@/lib/format";

const istBlock = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "—";

/**
 * Maximum demand against the contract.
 *
 * Only the coincident figure is compared to the contract: contract demand is a
 * property of the utility service connection, not of an internal feeder, so a
 * "meter07 is at 92% of contract" reading is meaningless. Per-meter peaks are shown
 * underneath purely as a diversity diagnostic and are deliberately NOT summed —
 * they occur at different times, so their sum overstates plant demand.
 */
export default function DemandBars({
  demand,
  contractKva,
  rootIds,
}: {
  demand: DemandResult;
  contractKva: number | null;
  rootIds: string[];
}) {
  const kva = demand.coincidentKva;
  // A meaningful %-of-contract needs a confirmed sanctioned demand. Until one is
  // entered, show the measured demand only — never a % against a placeholder.
  const hasContract = contractKva !== null && contractKva > 0;
  const pct = kva === null || !hasContract ? null : (kva / contractKva!) * 100;
  const scaleMax = Math.max(hasContract ? contractKva! * 1.15 : 0, kva ?? 0, 1);
  const pos = (v: number) => `${Math.min(100, (v / scaleMax) * 100)}%`;

  const tone =
    pct === null ? "var(--muted-foreground)"
    : pct >= 100 ? "var(--bad)"
    : pct >= 85 ? "var(--warn)"
    : "var(--good)";
  const valueColor = hasContract ? tone : "var(--foreground)";

  return (
    <>
      <div className="mb-1 flex items-baseline gap-2">
        <span className="text-[24px] font-medium tnum" style={{ color: valueColor }}>
          {fmt(kva, 0)} <span className="text-[12px]">kVA</span>
        </span>
        <span className="text-[11px] tnum" style={{ color: hasContract ? tone : "var(--muted-foreground)" }}>
          {hasContract
            ? `${fmt(pct, 0)}% of ${fmt(contractKva, 0)} kVA contract`
            : "contract demand not set"}
        </span>
      </div>

      {/* The bar is a fill-against-a-scale; with no contract there is nothing to
          scale against, so a full-width solid bar just reads as broken. Draw it
          only when a contract exists — otherwise the number alone carries it. */}
      {hasContract && (
        <div className="relative mb-1.5 h-3.5 overflow-hidden rounded-[3px] bg-secondary">
          <div
            className="absolute inset-y-0 left-0 rounded-r-[3px]"
            style={{ width: pos(kva ?? 0), background: valueColor }}
          />
          <div
            className="absolute -top-1 -bottom-1 w-0.5 bg-foreground"
            style={{ left: pos(contractKva!) }}
          />
        </div>
      )}

      <p className="text-[10.5px] text-muted-foreground">
        Peak block <b className="font-medium text-foreground">{istBlock(demand.atBlock)} IST</b>.
        {!hasContract && " Set the sanctioned demand to compare against contract."}
      </p>

      {demand.perDevice.length > 0 && (
        <div className="mt-3 border-t border-border pt-2.5">
          <p className="mb-1.5 text-[10px] text-muted-foreground">
            Individual peaks — diagnostic only, not additive
          </p>
          <table className="table text-[11px] tnum">
            <tbody>
              {demand.perDevice.map((d) => (
                <tr key={d.deviceId}>
                  <td className="py-1">{d.deviceId}</td>
                  <td className="py-1 text-right">{fmt(d.kva, 0)} kVA</td>
                  <td className="py-1 text-right text-muted-foreground">
                    {istBlock(d.atBlock)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
