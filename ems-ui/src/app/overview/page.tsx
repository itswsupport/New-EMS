import { Fragment } from "react";
import Filters from "@/components/Filters";
import TimeSeries from "@/components/TimeSeries";
import { Panel } from "@/components/Panel";
import DbError from "@/components/DbError";
import EmptyPlant from "@/components/EmptyPlant";
import { getTopology, meterNames } from "@/lib/topology";
import { getSelectedPlant } from "@/lib/plant";
import {
  apparentPowerByMeter,
  bucketLabel,
  currentThdByMeter,
  frequencyByMeter,
  perPhaseActivePower,
  perPhaseCurrent,
  perPhasePowerFactor,
  perPhaseVoltage,
  pfByMeter,
  powerByMeter,
  reactivePowerByMeter,
  voltageByMeter,
  windowFromParams,
  windowParams,
} from "@/lib/queries";

export const dynamic = "force-dynamic";

export default async function Overview({
  searchParams,
}: {
  searchParams: Promise<{ range?: string; meter?: string; from?: string; to?: string }>;
}) {
  const sp = await searchParams;
  const { win, warnings } = windowFromParams(sp);
  const winQs = windowParams(sp);
  const rangeForUi = typeof win === "string" ? win : "24h";

  try {
    const { plant, config } = await getSelectedPlant();
    const topo = await getTopology(plant);
    const allIds = topo.allIds;

    if (allIds.length === 0) {
      return (
        <>
          <Filters title="Overview" range={rangeForUi} warnings={warnings} />
          <EmptyPlant plantName={config?.name} />
        </>
      );
    }

    // ?meter is a CSV of selected meters (from the Filters multi-select); empty or
    // unknown → all. The by-meter charts show the selection; the per-phase panels
    // repeat once per selected meter.
    const picked = (sp.meter ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((id) => allIds.includes(id));
    const shown = picked.length ? picked : allIds;
    const meter = shown[0] ?? "";

    const [kw, kva, kvar, freq, pf, volts, ithd] = await Promise.all([
      powerByMeter(plant, shown, win),
      apparentPowerByMeter(plant, shown, win),
      reactivePowerByMeter(plant, shown, win),
      frequencyByMeter(plant, shown, win),
      pfByMeter(plant, shown, win),
      voltageByMeter(plant, shown, win),
      currentThdByMeter(plant, shown, win),
    ]);

    // Per-phase detail for each selected meter — one set of 4 panels per meter.
    const perPhase = await Promise.all(
      shown.map(async (m) => {
        const [v, i, p, pfx] = await Promise.all([
          perPhaseVoltage(plant, win, m),
          perPhaseCurrent(plant, win, m),
          perPhaseActivePower(plant, win, m),
          perPhasePowerFactor(plant, win, m),
        ]);
        return { meter: m, v, i, p, pf: pfx };
      }),
    );

    const stat = bucketLabel(win);

    return (
      <>
        <Filters
          title="Overview"
          range={rangeForUi}
          meters={allIds}
          meterNames={meterNames(topo)}
          meter={meter}
          warnings={warnings}
        />

        <div className="grid grid-cols-12 gap-3 pb-4">
          <Panel
            title="Active power by meter — incomer and sub-meters"
            help="How much useful power (kW) each meter is drawing over time — the part of the electricity that actually does work."
            span="col-span-12 lg:col-span-6"
          >
            <TimeSeries
              id="ov-kw"
              tableHref={`/chart/power${winQs ? `?${winQs}` : ""}`}
              series={kw}
              unit="kW"
              decimals={0}
              height={210}
              statLabel={stat}
              showBand={false}
            />
          </Panel>

          <Panel
            title="Power factor by meter"
            help="How efficiently each meter uses the power it draws. 1.0 is perfect; below 0.9 the utility charges a penalty."
            span="col-span-12 lg:col-span-6"
          >
            <TimeSeries
              id="ov-pf"
              tableHref={`/chart/pf${winQs ? `?${winQs}` : ""}`}
              series={pf}
              unit=""
              decimals={3}
              height={210}
              statLabel={stat}
              showBand={false}
              threshold={{ value: 0.9, label: "KEEP ABOVE 0.90", tone: "warn" }}
            />
          </Panel>

          <Panel
            title="Apparent power by meter (kVA)"
            help="The total power pulled from the grid (kVA), including the part that does no useful work. It is always at or above the active power (kW)."
            span="col-span-12 lg:col-span-6"
          >
            <TimeSeries
              id="ov-kva"
              tableHref={`/chart/apparent-power${winQs ? `?${winQs}` : ""}`}
              series={kva}
              unit="kVA"
              decimals={1}
              height={210}
              statLabel={stat}
              showBand={false}
            />
          </Panel>

          <Panel
            title="Reactive power by meter (kVAr, derived from kVA & kW)"
            help="The 'non-working' part of the power (kVAr). It does no useful work but still loads the cables and drags down your power factor — mostly caused by motors."
            span="col-span-12 lg:col-span-6"
          >
            <TimeSeries
              id="ov-kvar"
              tableHref={`/chart/reactive-power${winQs ? `?${winQs}` : ""}`}
              series={kvar}
              unit="kVAr"
              decimals={1}
              height={210}
              statLabel={stat}
              showBand={false}
            />
          </Panel>

          <Panel
            title="Grid frequency by meter"
            help="How steady the grid supply is, measured in Hz. It should stay right at 50 Hz; drifting up or down points to a supply problem."
            span="col-span-12 lg:col-span-6"
          >
            <TimeSeries
              id="ov-freq"
              tableHref={`/chart/frequency${winQs ? `?${winQs}` : ""}`}
              series={freq}
              unit="Hz"
              decimals={2}
              height={210}
              statLabel={stat}
              showBand={false}
              threshold={{ value: 50, label: "TARGET 50 Hz", tone: "good" }}
            />
          </Panel>

          <Panel
            title="System average voltage by meter"
            help="The supply voltage at each meter. It should stay close to its normal level; sustained highs or lows can damage equipment."
            span="col-span-12 lg:col-span-6"
          >
            <TimeSeries
              id="ov-v"
              tableHref={`/chart/voltage${winQs ? `?${winQs}` : ""}`}
              series={volts}
              unit="V"
              decimals={1}
              height={210}
              statLabel={stat}
              showBand={false}
            />
          </Panel>

          <Panel
            title="Current THD by meter"
            help="Distortion in the current your machines pull. This routinely runs high (20–40%) on equipment with electronics and is usually **not a problem by itself** — what matters is whether it distorts the supply voltage, so check Voltage THD instead."
            span="col-span-12 lg:col-span-6"
          >
            <TimeSeries
              id="ov-thd"
              tableHref={`/chart/current-thd${winQs ? `?${winQs}` : ""}`}
              series={ithd}
              unit="%"
              decimals={2}
              height={210}
              zeroBased
              statLabel={stat}
              showBand={false}
            />
          </Panel>

          {perPhase.map((pp) => (
            <Fragment key={pp.meter}>
              <Panel title={`Per-phase voltage — ${pp.meter}`} span="col-span-12 lg:col-span-6">
                <TimeSeries
                  id={`ov-phv-${pp.meter}`}
                  tableHref={`/chart/per-phase-voltage?meter=${pp.meter}${winQs ? `&${winQs}` : ""}`}
                  series={pp.v}
                  unit="V"
                  decimals={1}
                  height={210}
                  statLabel={stat}
                  showBand={false}
                />
              </Panel>

              <Panel title={`Per-phase current — ${pp.meter}`} span="col-span-12 lg:col-span-6">
                <TimeSeries
                  id={`ov-phi-${pp.meter}`}
                  tableHref={`/chart/per-phase-current?meter=${pp.meter}${winQs ? `&${winQs}` : ""}`}
                  series={pp.i}
                  unit="A"
                  decimals={1}
                  height={210}
                  statLabel={stat}
                  showBand={false}
                />
              </Panel>

              <Panel title={`Per-phase active power — ${pp.meter}`} span="col-span-12 lg:col-span-6">
                <TimeSeries
                  id={`ov-php-${pp.meter}`}
                  tableHref={`/chart/per-phase-power?meter=${pp.meter}${winQs ? `&${winQs}` : ""}`}
                  series={pp.p}
                  unit="kW"
                  decimals={1}
                  height={210}
                  statLabel={stat}
                  showBand={false}
                />
              </Panel>

              <Panel title={`Per-phase power factor — ${pp.meter}`} span="col-span-12 lg:col-span-6">
                <TimeSeries
                  id={`ov-phpf-${pp.meter}`}
                  tableHref={`/chart/per-phase-pf?meter=${pp.meter}${winQs ? `&${winQs}` : ""}`}
                  series={pp.pf}
                  unit=""
                  decimals={3}
                  height={210}
                  statLabel={stat}
                  showBand={false}
                  threshold={{ value: 0.9, label: "KEEP ABOVE 0.90", tone: "warn" }}
                />
              </Panel>
            </Fragment>
          ))}
        </div>
      </>
    );
  } catch (err) {
    return <DbError error={err} />;
  }
}
