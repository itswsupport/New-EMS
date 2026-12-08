import type { ResolvedDevice } from "@ems/config";

/** One TCP listener and the meters polled on the gateways that dial it. */
export interface ListenerPlan {
  readonly port: number;
  readonly devices: readonly ResolvedDevice[];
}

export interface ExtraListener {
  readonly port: number;
  readonly deviceIds: readonly string[];
}

/**
 * Parse GATEWAY_EXTRA_LISTENERS: `port=id,id;port=id,…`, e.g.
 * `4197=meter15,meter16,meter18`. Empty string means no extra listener.
 * Throws on a malformed entry so a typo fails at boot, not silently.
 */
export function parseExtraListeners(spec: string): ExtraListener[] {
  const out: ExtraListener[] = [];
  const seenPorts = new Set<number>();
  const seenIds = new Set<string>();
  for (const raw of spec.split(";")) {
    const entry = raw.trim();
    if (entry === "") continue;
    const eq = entry.indexOf("=");
    if (eq < 0) throw new Error(`GATEWAY_EXTRA_LISTENERS: "${entry}" is not port=id,id`);
    const port = Number(entry.slice(0, eq).trim());
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`GATEWAY_EXTRA_LISTENERS: bad port in "${entry}"`);
    }
    if (seenPorts.has(port)) throw new Error(`GATEWAY_EXTRA_LISTENERS: port ${port} listed twice`);
    seenPorts.add(port);
    const deviceIds = entry
      .slice(eq + 1)
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "");
    for (const id of deviceIds) {
      if (seenIds.has(id)) throw new Error(`GATEWAY_EXTRA_LISTENERS: device ${id} listed twice`);
      seenIds.add(id);
    }
    out.push({ port, deviceIds });
  }
  return out;
}

/**
 * Split the device set across listeners. A meter named for an extra port is
 * polled ONLY on gateways dialling that port; every other meter stays on the
 * main port. Each RS-485 bus has its own gateway, and a meter that is not on a
 * gateway's bus never answers there — polling it would stall that bus's cycle.
 */
export function planListeners(
  devices: readonly ResolvedDevice[],
  mainPort: number,
  extras: readonly ExtraListener[],
): ListenerPlan[] {
  for (const e of extras) {
    if (e.port === mainPort) {
      throw new Error(`GATEWAY_EXTRA_LISTENERS: port ${e.port} is the main gateway port`);
    }
  }
  const routed = new Set(extras.flatMap((e) => e.deviceIds));
  const plans: ListenerPlan[] = [
    { port: mainPort, devices: devices.filter((d) => !routed.has(d.id)) },
  ];
  for (const e of extras) {
    const ids = new Set(e.deviceIds);
    plans.push({ port: e.port, devices: devices.filter((d) => ids.has(d.id)) });
  }
  return plans;
}
