import { ALARM_LIMITS } from "@/lib/alarms";
import { q } from "@/lib/db";

/**
 * Per-plant settings for the daily e-mail, kept in the `alert_settings` table
 * (migration 0008) and edited on the E-mail alerts page. Without a row — or
 * before the table exists — the server defaults apply: EMS_ALERT_TO,
 * EMS_DIGEST_TIME_IST and the alarm limits.
 */

export type AlertSettings = {
  enabled: boolean;
  recipients: string[];
  /** "HH:MM" on the IST clock, 06:00 or later. */
  sendTime: string;
  /** A full 15-minute block on an incomer below this PF is an alert. */
  pfMin: number;
  /** A meter short of readings for this long is reported as offline. */
  offlineMinutes: number;
  /** True when these came from a saved row rather than the server defaults. */
  stored: boolean;
  /** The alert_settings table does not exist yet (migration not run). */
  tableMissing: boolean;
  updatedAt: Date | null;
};

export type AlertSettingsInput = Pick<
  AlertSettings,
  "enabled" | "recipients" | "sendTime" | "pfMin" | "offlineMinutes"
>;

const DEFAULT_TIME = "06:15";
const DEFAULT_OFFLINE_MINUTES = 30;
const MAX_RECIPIENTS = 20;

export const splitAddresses = (v: string | null | undefined): string[] =>
  (v ?? "")
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** "HH:MM" normalised, or null when it is not a time between 06:00 and 23:59. */
export function normaliseSendTime(raw: string | null | undefined): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((raw ?? "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59 || h * 60 + min < 6 * 60) return null;
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

const looksLikeEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

/** Problems with a settings form, in plain words; empty when it can be saved. */
export function validateSettings(s: AlertSettingsInput): string[] {
  const out: string[] = [];
  if (s.enabled && s.recipients.length === 0) out.push("Add at least one e-mail address, or switch the e-mail off.");
  if (s.recipients.length > MAX_RECIPIENTS) out.push(`At most ${MAX_RECIPIENTS} addresses.`);
  for (const r of s.recipients) if (!looksLikeEmail(r)) out.push(`"${r}" is not an e-mail address.`);
  if (normaliseSendTime(s.sendTime) === null) out.push("Send time must be a clock time between 06:00 and 23:59.");
  if (!Number.isFinite(s.pfMin) || s.pfMin < 0.5 || s.pfMin > 1) out.push("Power factor limit must be between 0.50 and 1.00.");
  if (!Number.isInteger(s.offlineMinutes) || s.offlineMinutes < 15 || s.offlineMinutes % 15 !== 0 || s.offlineMinutes > 1440) {
    out.push("Missing-readings time must be a whole number of 15-minute blocks (15, 30, 45 …).");
  }
  return out;
}

export function defaultSettings(): AlertSettings {
  return {
    enabled: true,
    recipients: splitAddresses(process.env.EMS_ALERT_TO),
    sendTime: normaliseSendTime(process.env.EMS_DIGEST_TIME_IST) ?? DEFAULT_TIME,
    pfMin: ALARM_LIMITS.pfMin,
    offlineMinutes: DEFAULT_OFFLINE_MINUTES,
    stored: false,
    tableMissing: false,
    updatedAt: null,
  };
}

type Row = {
  enabled: boolean;
  recipients: string;
  send_time_ist: string;
  pf_min: string | number;
  offline_minutes: number;
  updated_at: Date;
};

const UNDEFINED_TABLE = "42P01";

/** The plant's settings, or the defaults when nothing is saved yet. Only a
    missing table is tolerated; any other database error is thrown. */
export async function getAlertSettings(plantId: string): Promise<AlertSettings> {
  const dflt = defaultSettings();
  let rows: Row[];
  try {
    rows = await q<Row>(
      `SELECT enabled, recipients, send_time_ist, pf_min, offline_minutes, updated_at
         FROM alert_settings WHERE plant_id = $1`,
      [plantId],
    );
  } catch (err) {
    if ((err as { code?: string }).code === UNDEFINED_TABLE) return { ...dflt, tableMissing: true };
    throw err;
  }
  const r = rows[0];
  if (!r) return dflt;
  return {
    enabled: r.enabled,
    recipients: splitAddresses(r.recipients),
    sendTime: normaliseSendTime(r.send_time_ist) ?? DEFAULT_TIME,
    pfMin: Number(r.pf_min) || dflt.pfMin,
    offlineMinutes: r.offline_minutes || DEFAULT_OFFLINE_MINUTES,
    stored: true,
    tableMissing: false,
    updatedAt: new Date(r.updated_at),
  };
}

/** Save (insert or update) a plant's settings. Validate first. */
export async function saveAlertSettings(plantId: string, s: AlertSettingsInput): Promise<void> {
  await q(
    `INSERT INTO alert_settings (plant_id, enabled, recipients, send_time_ist, pf_min, offline_minutes, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, now())
     ON CONFLICT (plant_id) DO UPDATE SET
       enabled = EXCLUDED.enabled, recipients = EXCLUDED.recipients, send_time_ist = EXCLUDED.send_time_ist,
       pf_min = EXCLUDED.pf_min, offline_minutes = EXCLUDED.offline_minutes, updated_at = now()`,
    [plantId, s.enabled, s.recipients.join(", "), normaliseSendTime(s.sendTime) ?? DEFAULT_TIME, s.pfMin, s.offlineMinutes],
  );
}

/** Set (or clear) the plant's contract demand, which the high-demand alert
    and the Overview's %-of-contract are judged against. */
export async function saveContractKva(plantId: string, kva: number | null): Promise<void> {
  await q(`UPDATE plant SET contract_kva = $2 WHERE id = $1`, [plantId, kva]);
}
