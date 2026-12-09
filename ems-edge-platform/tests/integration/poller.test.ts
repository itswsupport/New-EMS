import { describe, it, expect } from "vitest";
import { DevicePoller } from "@ems/gateway-listener";
import type { PipelineHooks, Transactor } from "@ems/gateway-listener";
import type { ResolvedDevice } from "@ems/config";
import type { TelemetryRecord } from "@ems/telemetry";
import { createLogger } from "@ems/logger";
import { createModbusCodec } from "@ems/modbus";
import { buildExceptionResponse, buildFloatResponse } from "../helpers/modbus-frame.js";

const log = createLogger({ level: "silent", service: "test" });

const noopHooks: PipelineHooks = {
  onFrameDecoded: () => {}, onCrcError: () => {}, onModbusException: () => {},
  onDecodeError: () => {}, onRecordProduced: () => {}, onPollCycle: () => {},
  onReadFailure: () => {},
};

const device: ResolvedDevice = {
  id: "meter07", slave: 7, tenant: "rucha", plant: "plant01", functionCode: 3, batch: true,
  registers: [
    { metric: "voltage", address: 0, quantity: 2, datatype: "float32", byteOrder: "ABCD", scale: 1 },
    { metric: "current", address: 6, quantity: 2, datatype: "float32", byteOrder: "ABCD", scale: 1 },
  ],
};

/** Fake Modbus slave: answers each request with a preset value per address. */
class FakeTransactor implements Transactor {
  readonly connectionId = "conn_test";
  readonly remoteAddress = "127.0.0.1:0";
  constructor(private readonly byAddress: Record<number, number>) {}
  async transact(request: Uint8Array): Promise<Uint8Array> {
    const address = (request[2]! << 8) | request[3]!;
    return buildFloatResponse(7, this.byAddress[address] ?? 0);
  }
}

describe("DevicePoller (transport-isolated end-to-end decode)", () => {
  it("produces a validated GOOD record from Modbus responses", async () => {
    const produced: TelemetryRecord[] = [];
    const transactor = new FakeTransactor({ 0: 230.5, 6: 4.2 });
    const poller = new DevicePoller(
      transactor, createModbusCodec("rtu"), [device],
      async (r: TelemetryRecord) => void produced.push(r),
      noopHooks, log,
      { intervalMs: 10_000, timeoutMs: 500, maxRetries: 1, slaveFailThreshold: 3, slaveCooldownCycles: 20 },
    );

    // start() fires an immediate tick; wait for the async cycle to complete.
    poller.start();
    await new Promise((r) => setTimeout(r, 50));
    poller.stop();

    expect(produced.length).toBeGreaterThanOrEqual(1);
    const rec = produced[0]!;
    expect(rec.deviceId).toBe("meter07");
    expect(rec.quality).toBe("GOOD");
    expect(rec.voltage).toBeCloseTo(230.5, 2);
    expect(rec.current).toBeCloseTo(4.2, 2);
  });

  it("cools a chronically-failing register while the others keep polling", async () => {
    // voltage@0 always answers; current@6 always fails. Count reads per address.
    const calls = new Map<number, number>();
    const transactor: Transactor = {
      connectionId: "conn_test",
      remoteAddress: "127.0.0.1:0",
      async transact(request: Uint8Array): Promise<Uint8Array> {
        const address = (request[2]! << 8) | request[3]!;
        calls.set(address, (calls.get(address) ?? 0) + 1);
        if (address === 6) throw new Error("simulated dead register");
        return buildFloatResponse(7, 230.5);
      },
    };
    const perReg: ResolvedDevice = { ...device, batch: false };
    const poller = new DevicePoller(
      transactor, createModbusCodec("rtu"), [perReg],
      async () => {}, noopHooks, log,
      { intervalMs: 5, timeoutMs: 200, maxRetries: 1, slaveFailThreshold: 3, slaveCooldownCycles: 50 },
    );

    poller.start();
    await new Promise((r) => setTimeout(r, 300)); // ~dozens of 5ms cycles
    poller.stop();

    const good = calls.get(0) ?? 0;
    const bad = calls.get(6) ?? 0;
    // The good register keeps polling every cycle; the bad one is skipped after
    // ~slaveFailThreshold cycles (x2 attempts each) and then cooled, so it's read
    // far fewer times — a dead register no longer stalls the cycle forever.
    expect(good).toBeGreaterThan(10);
    expect(bad).toBeLessThan(good);
    expect(bad).toBeLessThanOrEqual((3 + 1) * 2); // threshold cycles * (maxRetries+1)
  });
});

describe("DevicePoller — an absent slave costs little", () => {
  // Five non-adjacent registers: five blocks, each falling back to one
  // register — what an unwired meter used to cost on every attempt.
  const wide: ResolvedDevice = {
    id: "meter18", slave: 18, tenant: "rucha", plant: "plant01", functionCode: 3, batch: true,
    registers: [0, 10, 20, 30, 40].map((address, i) => ({
      metric: ["voltage", "current", "frequency", "power_factor", "active_power"][i]!,
      address, quantity: 2, datatype: "float32" as const, byteOrder: "ABCD" as const, scale: 1,
    })),
  };

  /** Counts requests per address; `answer` returns a frame or throws (no reply). */
  function counting(answer: (address: number) => Uint8Array): { t: Transactor; calls: Map<number, number>; total: () => number } {
    const calls = new Map<number, number>();
    return {
      calls,
      total: () => [...calls.values()].reduce((a, b) => a + b, 0),
      t: {
        connectionId: "conn_test",
        remoteAddress: "127.0.0.1:0",
        async transact(request: Uint8Array): Promise<Uint8Array> {
          const address = (request[2]! << 8) | request[3]!;
          calls.set(address, (calls.get(address) ?? 0) + 1);
          return answer(address);
        },
      },
    };
  }
  const silent = (): never => { throw new Error("modbus response timed out"); };

  async function runCycles(
    t: Transactor, devices: ResolvedDevice[], ms: number, opts: Partial<{ intervalMs: number; slaveCooldownCycles: number }> = {},
  ): Promise<TelemetryRecord[]> {
    const produced: TelemetryRecord[] = [];
    const poller = new DevicePoller(
      t, createModbusCodec("rtu"), devices,
      async (r: TelemetryRecord) => void produced.push(r), noopHooks, log,
      { intervalMs: opts.intervalMs ?? 10_000, timeoutMs: 200, maxRetries: 2, slaveFailThreshold: 3, slaveCooldownCycles: opts.slaveCooldownCycles ?? 1000 },
    );
    poller.start();
    await new Promise((r) => setTimeout(r, ms));
    poller.stop();
    return produced;
  }

  it("gives up on a silent slave after two unanswered requests", async () => {
    const { t, total } = counting(silent);
    await runCycles(t, [wide], 50); // one cycle
    // Before: 5 blocks + 5 fallbacks, x 3 attempts = 30 requests. Now: 2 x 3.
    expect(total()).toBe(2 * 3);
  });

  it("drops the retries once the slave is failing, then cools it", async () => {
    const { t, total } = counting(silent);
    await runCycles(t, [wide], 300, { intervalMs: 5 });
    // cycle 1: 2 requests x 3 attempts; cycles 2-3: 2 x 1; then cooled (1000 cycles).
    expect(total()).toBe(6 + 2 + 2);
  });

  it("still polls the other meters every cycle", async () => {
    const { t, calls } = counting((address) => {
      if (address >= 100) return buildFloatResponse(7, 230.5); // meter07 lives at 100+
      return silent();
    });
    const live: ResolvedDevice = {
      ...device,
      registers: device.registers.map((r) => ({ ...r, address: r.address + 100 })),
    };
    const produced = await runCycles(t, [wide, live], 300, { intervalMs: 5 });
    const good = produced.filter((r) => r.deviceId === "meter07" && r.quality === "GOOD");
    expect(good.length).toBeGreaterThan(10);
    // Only the first block and its per-register fallback (both @0) ever go out:
    // cycle 1 with retries, cycles 2-3 without, then the slave is cooled.
    expect(calls.get(0)).toBe(2 * 3 + 2 + 2);
    expect(calls.get(10)).toBeUndefined();
  });

  it("keeps reading a slave that ignores only its first register", async () => {
    const { t, calls } = counting((address) => (address === 0 ? silent() : buildFloatResponse(18, 0.5)));
    const [rec] = await runCycles(t, [{ ...wide, batch: false }], 50);
    expect(calls.get(0)).toBe(3);
    for (const a of [10, 20, 30, 40]) expect(calls.get(a)).toBe(1);
    expect(rec!.voltage ?? null).toBeNull();
    expect(rec!.current).toBeCloseTo(0.5, 5);
    expect(rec!.quality).toBe("UNCERTAIN");
  });

  it("reads everything after a register that answered, even if later ones time out", async () => {
    const { t, calls } = counting((address) => (address === 0 ? buildFloatResponse(18, 230) : silent()));
    await runCycles(t, [{ ...wide, batch: false }], 50);
    for (const a of [10, 20, 30, 40]) expect(calls.get(a)).toBe(3); // the slave is there: full retries
  });

  it("treats a gateway 'device did not respond' exception as silence", async () => {
    const { t, total } = counting(() => buildExceptionResponse(18, 0x0b));
    await runCycles(t, [wide], 50);
    expect(total()).toBe(2 * 3);
  });

  it("treats a real Modbus exception as the slave being there", async () => {
    const { t, total } = counting(() => buildExceptionResponse(18, 0x02));
    await runCycles(t, [wide], 50);
    expect(total()).toBe(30); // all blocks and fallbacks tried, as before
  });
});
