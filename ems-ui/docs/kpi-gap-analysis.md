# EMS Dashboard — Best-Practice KPI Gap Analysis

Benchmarks the current EMS dashboard against the standard manufacturing-EMS KPI
set (total use, energy intensity, peak demand, utility breakdown, cost
allocation, machine-level insight, sustainability). Verdict per item:
✅ **Have** · ⚠️ **Partial** · ❌ **Missing**.

> **Reviewed:** 2026-09-29 · Plant: Rucha Engineers (single plant live; meters
> meter10/meter11). The platform monitors **electrical energy only** (RISH LM1360
> meters over Modbus) — that single fact drives most of the gaps below.

---

## Bottom line

**We're strong on the electrical fundamentals, thin on everything that needs
extra data or sensors.**

- ✅ Solid: total electrical energy, live per-meter power, **peak/maximum demand
  vs contract**, power factor, power quality, per-meter/incomer **cost
  allocation**, hourly consumption.
- ⚠️ Half-there: department/line breakdown, demand-peak history, anomaly alerts.
- ❌ Absent: **energy intensity & cost per unit produced**, **multi-utility
  (gas/steam/compressed air/water)**, **TOD tariff optimization**, shift analysis,
  **CO₂ / sustainability**, savings-opportunity tracking.

Roughly **~40% of the best-practice set is covered**, concentrated in the
electrical/cost core; the missing 60% needs either production data, a tariff
model, or additional metering.

---

## 1 · Core KPIs

| KPI | Status | Where / what's missing |
|---|---|---|
| Total energy consumption (kWh) | ✅ Have | Plant energy, Energy today / this month, hourly consumption |
| Peak demand (kVA/MW) | ✅ Have | Maximum demand — coincident, 30-min blocks, vs contract |
| Energy intensity (kWh per unit produced) | ❌ Missing | No production-count input. Needs a units-produced feed (MES/PLC/manual). |
| Energy cost per unit | ❌ Missing | Same blocker — we have total cost, not per-unit. |
| Load factor & idle consumption | ⚠️ Partial | Hourly consumption reveals idle patterns, but no explicit load-factor or idle-kWh metric. |

## 2 · Process- & Utility-Level Breakdown

| KPI | Status | Notes |
|---|---|---|
| Energy usage by line / department | ⚠️ Partial | Per-meter + incomer→sub-meter allocation; device "area" tag exists, but no formal department rollup. |
| Utility breakdown (electricity, **gas, steam, compressed air, water**) | ❌ Missing | **Electricity only.** No gas/steam/air/water metering — needs sensors + ingestion. Compressed-air leaks are a top Indian-plant cost driver. |
| Energy intensity by process (assembly vs paint, etc.) | ❌ Missing | Needs production/process mapping. |
| Energy usage vs on-site generation (solar/waste-heat) | ❌ Missing | No generation metering. |

## 3 · Peak Load & Demand

| KPI | Status | Notes |
|---|---|---|
| Coincident max demand + timestamp | ✅ Have | For the selected window, with the peak block + per-device peaks. |
| Daily / weekly / monthly / **seasonal** peak history | ⚠️ Partial | Max demand is per selected window; no dedicated peak-over-time / seasonal trend. |
| Headroom vs transformer capacity | ⚠️ Partial | Compares vs **contract kVA** (when set) — currently NULL; not transformer rating. |
| Spikes at shift change / startup | ⚠️ Partial | Visible in power trends; no dedicated spike/shift analysis. |

## 4 · Cost Allocation & Financial

| KPI | Status | Notes |
|---|---|---|
| Cost allocation by meter / incomer | ✅ Have | Cost & Demand page — one bill split by energy share. |
| Cost per machine | ⚠️ Partial | Per-meter allocation ≈ per-machine where a meter = a machine. |
| Cost by **department** with variance / savings | ⚠️ Partial | Allocation yes; no variance vs baseline or savings potential. |
| **TOD (time-of-day) tariff optimization** | ❌ Missing | Flat ₹/kVAh proxy only. No TOD tariff model or load-shift guidance — a major Indian-plant lever. |
| Cost per product / per shift | ❌ Missing | Needs production + shift definitions. |

## 5 · Real-Time Machine-Level Monitoring

| KPI | Status | Notes |
|---|---|---|
| Live kWh / kW per machine | ✅ Have | Per-meter live power + energy; Device Tree health. |
| Anomaly / dead-meter alerts | ⚠️ Partial | PF-below-0.9 and no-data alarms + glitch filtering; **no delivery** (alarms only show in-UI), and no usage-pattern anomaly detection. |
| Shift-wise comparisons | ❌ Missing | No shift concept. |
| Asset fingerprints / degradation trends | ❌ Missing | No per-asset efficiency scoring. |

## 6 · Sustainability & Compliance

| KPI | Status | Notes |
|---|---|---|
| CO₂ emissions / carbon intensity | ❌ Missing | CO₂ factor is a known-needed input; not implemented. |
| Renewable share | ❌ Missing | No generation metering. |
| ISO 50001 (baseline, EnPIs, action plan) | ❌ Missing | No compliance module. |

## 7 · Energy Savings & Opportunity

| KPI | Status |
|---|---|
| Savings opportunity cards (est. savings, payback, ROI) | ❌ Missing |
| Realized vs projected savings | ❌ Missing |
| Benchmarking vs design / peers | ❌ Missing |

---

## What each gap needs (so we can prioritise)

**A — Just data/config (cheap, high value):**
- Contract kVA, TOD tariff schedule, CO₂ factor → unlocks demand-headroom %,
  TOD cost analysis, and carbon intensity with no new hardware.
- Shift definitions → unlocks shift-wise comparison + cost per shift.

**B — Feature build (software only, data already present):**
- Peak-demand history / seasonal trend view.
- Load factor & idle-consumption metric (derivable from existing telemetry).
- Anomaly detection + real-time **alert delivery** (email/SMS/Telegram — today
  alarms go nowhere).
- Savings-opportunity + baseline/variance tracking.

**C — New metering / integration (capital + install):**
- **Compressed air, gas, steam, water** sub-metering → the multi-utility
  breakdown (biggest single gap for an Indian plant).
- **Production counts** (from MES/PLC/manual) → energy intensity, cost per unit.
- On-site generation metering → renewable share, energy-vs-production.

## Recommended next steps (Maharashtra plant priorities)

1. **Enter the numbers we already support** — contract kVA, TOD tariff, CO₂
   factor. Immediate wins, zero hardware. *(Category A)*
2. **TOD cost view** — highest financial lever given Indian TOD tariffs. *(B, needs A)*
3. **Compressed-air metering** — the classic hidden cost; needs a flow/energy
   meter but pays back fast. *(C)*
4. **Production feed → energy intensity & cost per unit** — connects energy to
   output. *(C)*
5. **Alert delivery + anomaly detection** — turn the existing alarms into action. *(B)*
