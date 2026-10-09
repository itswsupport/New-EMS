# EMS Dashboard — Plain-Language Metrics Guide

The dashboard is read by shop-floor operators and managers, not only electrical
engineers. Every technical metric must be understandable **without an energy
background**. This file is the standard for that, plus a definition list and an
honest audit of how much of the UI currently follows it.

---

## Conventions (the standard)

1. **Every chart / KPI title carries an ⓘ** (`HelpTip`) with a one-line,
   jargon-free explanation tied to *why it matters* — cost, utility penalties, or
   equipment damage. Hover on desktop, tap on touch.
2. **Threshold lines use directive labels** — say what to do, not the standard's
   name. e.g. `STAY BELOW 8%`, `KEEP ABOVE 0.90`, `INVESTIGATE ABOVE 10%`,
   `TARGET 50 Hz`. The reader knows which side is good without knowing the code.
3. **Methodology/caveats are collapsed** into a "How this is calculated" note at
   the *foot* of each page — never an always-on banner.
4. **Only real, conditional alerts** appear as banners (active alarms, the
   14–18 Aug corrupt-data window, orphaned/silent meters), and only when they apply.
5. **Precise technical references** (IEEE 519, etc.) live in the ⓘ tooltip and the
   foot note — not on the chart face.

Components: `HelpTip.tsx` (the ⓘ + popover), `help` prop on `Panel` and `StatTile`,
`InfoDisclosure.tsx` (the collapsed foot note).

---

## Glossary (plain-language definitions)

| Metric | Plain meaning | Good range | Why it matters |
|---|---|---|---|
| **Active power (kW)** | The useful power that actually does work. | — | What you're really running. |
| **Apparent power (kVA)** | Total power pulled from the grid, incl. the part that does no work. Always ≥ kW. | — | The grid has to supply all of it. |
| **Reactive power (kVAr)** | The "non-working" power. Does no work but loads the cables; mostly from motors. | Lower | Drags down power factor. |
| **Power factor** | How efficiently you use the power you draw. | **Keep above 0.90** | Below 0.9 → utility penalty. |
| **Energy / kVAh** | Total electricity used; kVAh is the billed unit, kWh is the useful part. | — | This is what you pay for. |
| **Maximum demand** | Highest sustained draw in any 30-min block. | Below contract | Billed on the peak; penalty if over the sanctioned limit. |
| **Voltage THD** | How clean/distorted the supply wave is. | **Stay below ~8%** (IEEE 519) | High → overheats motors, transformers, cables. |
| **Current THD** | Distortion in the current equipment draws (electronics, VFDs). | **Stay below ~8%** | Stresses wiring and transformers. |
| **Voltage imbalance** | How evenly voltage is shared across the 3 lines. | **Stay below 2%** | Even a few % overheats motors. |
| **Current imbalance** | How evenly the load is split across the 3 lines. | **Investigate above 10%** | One phase overworked. |
| **Frequency** | Mains frequency. | **~50 Hz** | Drift signals a supply problem. |
| **Per-phase V / I / P / PF** | The value on each of the 3 lines (L1/L2/L3). | Close together | Big gaps = unbalanced load. |

---

## Coverage — are we following this?

**Partly.** The convention is established and applied to the main jargon-heavy
panels; several tiles and the per-phase panels still need the ⓘ.

| Page | Covered (ⓘ + directive labels) | Not yet |
|---|---|---|
| **Power Quality** | ✅ all 6 panels; all threshold labels directive | — |
| **Overview** | ✅ 7 by-meter panels (active/apparent/reactive power, PF, frequency, voltage, current THD); PF/freq/THD labels directive | ✗ 4 per-phase panels (voltage, current, power, PF) |
| **Cost & Demand** | ✅ Utility-billed cost tile, Maximum demand, Power factor; PF label directive | ✗ Cost-allocation panel |
| **Plant Rollup** | ✅ Plant energy, Plant power factor, Hourly consumption | ✗ Plant active power, Meters reporting, Energy today, Energy this month, distribution/power-trend panels |
| **Device Tree / Summary** | n/a (no energy-metric charts) | — |

### Gaps / TODO
- Add ⓘ to the **Overview per-phase** panels.
- Add ⓘ to the remaining **Plant Rollup tiles** (active power, meters reporting,
  energy today/this month) and the **Cost allocation** panel.
- Consider a one-time "?" help toggle that opens *all* tooltips at once for a
  first-time walkthrough.

---

_Last reviewed: 2026-09-29. Keep this in sync when adding a new chart — a new
metric ships with its plain-language `help` and a directive threshold label._
