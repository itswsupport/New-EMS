import { Fragment } from "react";
import Filters from "@/components/Filters";
import TimeSeries from "@/components/TimeSeries";
import { Panel } from "@/components/Panel";
import InfoDisclosure from "@/components/InfoDisclosure";
import DbError from "@/components/DbError";
import EmptyPlant from "@/components/EmptyPlant";
import { getTopology, meterNames } from "@/lib/topology";
import { getSelectedPlant } from "@/lib/plant";
import {
  bucketLabel,
  currentImbalance,
  currentThdByMeter,
  perPhaseCurrent,
  perPhaseVoltage,
  voltageImbalance,
  voltageThdByMeter,
  windowFromParams,
  windowParams,
} from "@/lib/queries";

export const dynamic = "force-dynamic";

export default async function PowerQuality({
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
          <Filters title="Power Quality" range={rangeForUi} warnings={warnings} />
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

    const [vthd, ithd, vimb, iimb] = await Promise.all([
      voltageThdByMeter(plant, shown, win),
      currentThdByMeter(plant, shown, win),
      voltageImbalance(plant, shown, win),
      currentImbalance(plant, shown, win),
    ]);

    // Per-phase detail for each selected meter — a voltage + current panel each.
    const perPhase = await Promise.all(
      shown.map(async (m) => {
        const [v, i] = await Promise.all([
          perPhaseVoltage(plant, win, m),
          perPhaseCurrent(plant, win, m),
        ]);
        return { meter: m, v, i };
      }),
    );

    const stat = bucketLabel(win);

    return (
      <>
        <Filters
          title="Power Quality"
          range={rangeForUi}
          meters={allIds}
          meterNames={meterNames(topo)}
          warnings={warnings}
        />

        <div className="grid grid-cols-12 gap-3 pb-4">
          <Panel
            title="Voltage THD by meter"
            help="How clean your electricity supply is. Ideal power is a smooth wave; this measures how distorted it has become. Above about 8% can overheat motors, transformers and cables — **lower is better**. The dashed line at 8% follows the IEEE 519 guideline for low-voltage systems."
            span="col-span-12 lg:col-span-6"
          >
            <TimeSeries
              id="vthd"
              tableHref={`/chart/voltage-thd${winQs ? `?${winQs}` : ""}`}
              series={vthd}
              unit="%"
              decimals={2}
              height={210}
              zeroBased
              statLabel={stat}
              showBand={false}
              threshold={{ value: 8, label: "STAY BELOW 8%", tone: "warn" }}
            />
          </Panel>

          <Panel
            title="Current THD by meter"
            help="Distortion in the current your machines pull. This routinely runs high (20–40%) on equipment with electronics and is usually **not a problem by itself** — what matters is whether it distorts the supply voltage, so check Voltage THD instead."
            span="col-span-12 lg:col-span-6"
          >
            <TimeSeries
              id="ithd"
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

          <Panel
            title="Voltage imbalance by meter"
            help="How evenly voltage is shared across the three supply lines. Even a few percent of imbalance can **overheat and shorten the life of motors**."
            span="col-span-12 lg:col-span-6"
          >
            <TimeSeries
              id="vimb"
              tableHref={`/chart/voltage-imbalance${winQs ? `?${winQs}` : ""}`}
              series={vimb}
              unit="%"
              decimals={2}
              height={210}
              zeroBased
              statLabel={stat}
              showBand={false}
              threshold={{ value: 2, label: "STAY BELOW 2%", tone: "warn" }}
            />
          </Panel>

          <Panel
            title="Current imbalance by meter"
            help="How evenly the load is split across the three supply lines. A large imbalance means **one phase is overworked** while others sit idle."
            span="col-span-12 lg:col-span-6"
          >
            <TimeSeries
              id="iimb"
              tableHref={`/chart/current-imbalance${winQs ? `?${winQs}` : ""}`}
              series={iimb}
              unit="%"
              decimals={2}
              height={210}
              zeroBased
              statLabel={stat}
              showBand={false}
              threshold={{ value: 10, label: "INVESTIGATE ABOVE 10%", tone: "warn" }}
            />
          </Panel>

          {perPhase.map((pp) => (
            <Fragment key={pp.meter}>
              <Panel
                title={`Per-phase voltage — ${pp.meter}`}
                help="The voltage on each of the three supply lines (L1, L2, L3). They should **sit close together and near their normal level (around 230 V)**."
                span="col-span-12 lg:col-span-6"
              >
                <TimeSeries
                  id={`phv-${pp.meter}`}
                  tableHref={`/chart/per-phase-voltage?meter=${pp.meter}${winQs ? `&${winQs}` : ""}`}
                  series={pp.v}
                  unit="V"
                  decimals={1}
                  height={210}
                  statLabel={stat}
                  showBand={false}
                />
              </Panel>

              <Panel
                title={`Per-phase current — ${pp.meter}`}
                help="The current drawn on each of the three lines. Big differences between them mean the **load isn't evenly balanced** across the phases."
                span="col-span-12 lg:col-span-6"
              >
                <TimeSeries
                  id={`phi-${pp.meter}`}
                  tableHref={`/chart/per-phase-current?meter=${pp.meter}${winQs ? `&${winQs}` : ""}`}
                  series={pp.i}
                  unit="A"
                  decimals={1}
                  height={210}
                  statLabel={stat}
                  showBand={false}
                />
              </Panel>
            </Fragment>
          ))}
        </div>

        {/* What the threshold lines mean — a quiet, collapsed note at the foot, not
            an always-on banner. The lines are diagnostic references, not a compliance
            test, and this keeps that caveat available without shouting it every visit. */}
        <InfoDisclosure summary="How to read these limits (diagnostic, not compliance)">
          <p>
            <strong className="text-foreground">These are diagnostic limits, not a compliance
            test.</strong> IEEE 519 applies at the point of common coupling, on 10-minute values
            at the 95th percentile over a week, and limits current distortion as TDD against
            maximum demand load current — not as THD on each internal feeder. Use these lines to
            spot trends and outliers, not to make a compliance claim.
          </p>
        </InfoDisclosure>
      </>
    );
  } catch (err) {
    return <DbError error={err} />;
  }
}
