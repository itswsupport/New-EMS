import { describe, it, expect } from "vitest";
import type { ResolvedDevice } from "@ems/config";
import {
  parseExtraListeners,
  planListeners,
} from "../../apps/ingestion-service/src/listeners.js";

const dev = (id: string, slave: number): ResolvedDevice => ({
  id,
  slave,
  tenant: "t",
  plant: "p",
  functionCode: 3,
  batch: true,
  registers: [],
});

describe("parseExtraListeners", () => {
  it("returns nothing for an empty spec", () => {
    expect(parseExtraListeners("")).toEqual([]);
    expect(parseExtraListeners("  ;  ")).toEqual([]);
  });

  it("parses port=id,id entries", () => {
    expect(parseExtraListeners("4197=meter15, meter16,meter18 ; 4198=meter20")).toEqual([
      { port: 4197, deviceIds: ["meter15", "meter16", "meter18"] },
      { port: 4198, deviceIds: ["meter20"] },
    ]);
  });

  it("rejects malformed entries, so a typo fails at boot", () => {
    expect(() => parseExtraListeners("meter18")).toThrow();
    expect(() => parseExtraListeners("abc=meter18")).toThrow();
    expect(() => parseExtraListeners("70000=meter18")).toThrow();
    expect(() => parseExtraListeners("4197=meter18;4197=meter15")).toThrow();
    expect(() => parseExtraListeners("4197=meter18;4198=meter18")).toThrow();
  });
});

describe("planListeners", () => {
  const devices = [dev("meter05", 5), dev("meter07", 7), dev("meter18", 18)];

  it("keeps every meter on the main port when nothing is routed", () => {
    expect(planListeners(devices, 4196, [])).toEqual([{ port: 4196, devices }]);
  });

  it("polls a routed meter only on its own port", () => {
    const plans = planListeners(devices, 4196, parseExtraListeners("4197=meter15,meter18"));
    expect(plans.map((p) => [p.port, p.devices.map((d) => d.id)])).toEqual([
      [4196, ["meter05", "meter07"]],
      [4197, ["meter18"]], // meter15 is not in the registry (or hidden): ignored
    ]);
  });

  it("refuses to reuse the main port", () => {
    expect(() => planListeners(devices, 4196, parseExtraListeners("4196=meter18"))).toThrow();
  });
});
