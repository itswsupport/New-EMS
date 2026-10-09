import { getAlertSettings } from "@/lib/alert-settings";
import { buildDigest, digestHtml, digestSubject, digestText, shopDayEndedBy } from "@/lib/digest";
import { mailConfig, mailProblems, sendMail } from "@/lib/mail";
import { listPlants, plantsWithDevices, type PlantInfo } from "@/lib/topology";

/**
 * Sends each plant's shop-day digest once a day at the time in its settings
 * (alert_settings, edited on the E-mail alerts page). Started from
 * instrumentation.ts when the server boots; idle unless the server has a
 * mailbox configured, so a dev box never sends.
 *
 * The plan is re-read from the settings at every hop (at most 15 minutes
 * apart) and right after a save (`replan()`), so a change of time or
 * recipients takes effect without a restart. A plant whose send fails (mail
 * server or database not reachable at that moment) is retried every 30
 * minutes, up to RETRIES times, for the same shop day. Nothing is stored about
 * what was sent (the UI's database role cannot write telemetry tables), so a
 * server that is down through all of that misses the day; the page's
 * "Send now" button covers it.
 */

const IST_OFFSET_MS = 5.5 * 3600_000;
const DAY_MS = 86_400_000;
const HOP_MS = 15 * 60_000;
const RETRY_MS = 30 * 60_000;
const DB_RETRY_MS = 5 * 60_000;
const RETRIES = 3;

/** "HH:MM" IST → the next instant it occurs after `now`. */
export function nextFireTime(now: Date, hhmm: string): Date {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  const h = m ? Math.min(23, Number(m[1])) : 6;
  const min = m ? Math.min(59, Number(m[2])) : 15;
  const istMidnight = Math.floor((now.getTime() + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS;
  let t = istMidnight + (h * 60 + min) * 60_000;
  if (t <= now.getTime()) t += DAY_MS;
  return new Date(t);
}

/** Build and send one plant's digest for one shop day to its saved recipients. */
export async function sendDigestFor(
  plant: PlantInfo,
  dayStart: Date,
  now = new Date(),
): Promise<{ to: string[]; subject: string }> {
  const settings = await getAlertSettings(plant.id);
  const d = await buildDigest(plant, dayStart, now, settings);
  const subject = digestSubject(d);
  const { to } = await sendMail({ subject, html: digestHtml(d), text: digestText(d) }, settings.recipients);
  return { to, subject };
}

export type LastResult = { at: Date; ok: boolean; subject?: string; to?: string[]; error?: string };

type PlantState = {
  fireAt: number;
  /** The send time the plan was made from, to notice a change. */
  sendTime: string;
  /** Start (ms) of the last shop day this plant was sent — or given up on —
      so a time moved later the same day cannot send it twice, and one moved
      earlier does not skip it. Starts at the day due at boot: a restart never
      re-sends. */
  doneDay: number;
  pending: { dayStart: Date; attempt: number } | null;
  last: LastResult | null;
};
type Sched = {
  timer: NodeJS.Timeout | null;
  states: Map<string, PlantState>;
  running: boolean;
  /** A replan asked for while a tick was running: run once more afterwards. */
  rerun: boolean;
};
const g = globalThis as unknown as { __emsDigest?: Sched };

/** Start (ms) of the shop day whose digest is due now. */
const dueDay = (now: Date) => shopDayEndedBy(now).getTime() - DAY_MS;
/** Given the NEXT occurrence of a send time, has today's occurrence (the one in
    the current shop day, which began at the last 06:00) already passed? */
const slotPassedToday = (now: Date, next: Date) => next.getTime() - DAY_MS >= shopDayEndedBy(now).getTime();

/** What the E-mail alerts page shows about the scheduler for one plant. */
export function digestStatus(plantId: string): {
  active: boolean;
  nextFireAt: Date | null;
  retrying: boolean;
  last: LastResult | null;
} {
  const st = g.__emsDigest?.states.get(plantId);
  return {
    active: !!g.__emsDigest,
    nextFireAt: st ? new Date(st.fireAt) : null,
    retrying: !!st?.pending,
    last: st?.last ?? null,
  };
}

export function startDigestScheduler(): void {
  if (g.__emsDigest) return; // already running (dev reloads call register() again)
  if (!mailConfig()) {
    console.info(`[digest] daily e-mail is off: ${mailProblems().join("; ")}`);
    return;
  }
  g.__emsDigest = { timer: null, states: new Map(), running: false, rerun: false };
  console.info("[digest] daily e-mail scheduler started");
  void tick();
}

/** Re-read the settings and re-plan now — called after a save on the page.
    Resolves once the new plan is in place (or queued behind a running tick). */
export async function replan(): Promise<void> {
  const s = g.__emsDigest;
  if (!s) return;
  if (s.running) {
    s.rerun = true;
    return;
  }
  if (s.timer) clearTimeout(s.timer);
  s.timer = null;
  await tick();
}

function arm(s: Sched, now: number): void {
  let next = now + HOP_MS;
  for (const st of s.states.values()) next = Math.min(next, st.fireAt);
  s.timer = setTimeout(tick, Math.max(1000, next - now));
  s.timer.unref?.();
}

async function tick(): Promise<void> {
  const s = g.__emsDigest;
  if (!s || s.running) return;
  s.running = true;
  const now = new Date();
  try {
    // Refresh the plan from the settings.
    let plants: PlantInfo[];
    try {
      const withDevices = await plantsWithDevices();
      plants = (await listPlants()).filter((p) => withDevices.has(p.id));
      if (!plants.length) throw new Error("no plants with meters — is the database reachable?");
    } catch (err) {
      console.error(`[digest] could not read the plant list (retry in 5 min): ${(err as Error).message}`);
      s.timer = setTimeout(tick, DB_RETRY_MS);
      s.timer.unref?.();
      return;
    }
    const seen = new Set<string>();
    for (const plant of plants) {
      let settings;
      try {
        settings = await getAlertSettings(plant.id);
      } catch (err) {
        // Keep the existing plan (and any retry in progress) through a blip.
        console.error(`[digest] could not read settings for ${plant.id}: ${(err as Error).message}`);
        seen.add(plant.id);
        continue;
      }
      if (!settings.enabled) continue;
      seen.add(plant.id);
      const st = s.states.get(plant.id);
      if (!st) {
        const next = nextFireTime(now, settings.sendTime);
        // Booting after today's send time: assume that mail went out before the
        // restart, so it is not sent again. Booting before it: today is still due.
        const doneDay = slotPassedToday(now, next) ? dueDay(now) : dueDay(now) - DAY_MS;
        s.states.set(plant.id, {
          fireAt: next.getTime(),
          sendTime: settings.sendTime,
          doneDay,
          pending: null,
          last: null,
        });
        console.info(`[digest] ${plant.id}: armed for ${settings.sendTime} IST (${next.toISOString()})`);
      } else if (st.sendTime !== settings.sendTime && !st.pending) {
        st.sendTime = settings.sendTime;
        const next = nextFireTime(now, settings.sendTime);
        // Moved to a time that has already passed today, and today's digest
        // has not gone: send it now rather than silently skipping a day.
        const sendNow = slotPassedToday(now, next) && dueDay(now) > st.doneDay;
        st.fireAt = sendNow ? now.getTime() : next.getTime();
        console.info(`[digest] ${plant.id}: time changed, armed for ${settings.sendTime} IST (${new Date(st.fireAt).toISOString()})`);
      }
    }
    for (const id of [...s.states.keys()]) if (!seen.has(id)) s.states.delete(id);

    // Send whatever is due.
    for (const plant of plants) {
      const st = s.states.get(plant.id);
      if (!st || st.fireAt > now.getTime()) continue;
      const target = dueDay(now);
      if (!st.pending && target <= st.doneDay) {
        // Already sent (or given up) for this shop day — a time moved later
        // the same day must not send it again.
        st.fireAt = nextFireTime(new Date(), st.sendTime).getTime();
        continue;
      }
      const run = st.pending ?? { dayStart: new Date(target), attempt: 1 };
      try {
        const { to, subject } = await sendDigestFor(plant, run.dayStart, now);
        st.last = { at: now, ok: true, subject, to };
        st.pending = null;
        st.doneDay = run.dayStart.getTime();
        st.fireAt = nextFireTime(new Date(), st.sendTime).getTime();
        console.info(`[digest] sent for ${plant.id} to ${to.join(", ")}: ${subject}`);
      } catch (err) {
        const error = (err as Error).message;
        st.last = { at: now, ok: false, error };
        console.error(`[digest] not sent for ${plant.id} (attempt ${run.attempt}): ${error}`);
        if (run.attempt < RETRIES) {
          st.pending = { dayStart: run.dayStart, attempt: run.attempt + 1 };
          st.fireAt = Date.now() + RETRY_MS;
          console.info(`[digest] ${plant.id}: retrying in 30 min (attempt ${st.pending.attempt} of ${RETRIES})`);
        } else {
          console.error(`[digest] ${plant.id}: giving up on this shop day after ${RETRIES} attempts; use "Send now" on the E-mail alerts page`);
          st.pending = null;
          st.doneDay = run.dayStart.getTime();
          st.fireAt = nextFireTime(new Date(), st.sendTime).getTime();
        }
      }
    }
    arm(s, Date.now());
  } catch (err) {
    console.error("[digest] scheduler tick failed:", err);
    arm(s, Date.now());
  } finally {
    s.running = false;
    if (s.rerun) {
      s.rerun = false;
      void replan();
    }
  }
}
