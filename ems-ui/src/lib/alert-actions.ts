"use server";

import {
  getAlertSettings,
  saveAlertSettings,
  saveContractKva,
  splitAddresses,
  validateSettings,
  type AlertSettingsInput,
} from "@/lib/alert-settings";
import { shopDayEndedBy } from "@/lib/digest";
import { replan, sendDigestFor } from "@/lib/digest-scheduler";
import { mailProblems, sendGate, sendMail } from "@/lib/mail";
import { listPlants, type ActionResult, type PlantInfo } from "@/lib/topology";

/**
 * The E-mail alerts page's actions: save a plant's settings (and its contract
 * demand), send a test message, send the last shop day's digest now. Like the
 * Device Tree editor, they write straight to the registry as the UI's own
 * database role; the migration 0008 grants are what make that possible.
 */

const DAY_MS = 86_400_000;

export type AlertsForm = {
  enabled: boolean;
  /** Addresses separated by commas, spaces or new lines. */
  recipients: string;
  sendTime: string;
  pfMin: string;
  offlineMinutes: string;
  /** Blank = not set. */
  contractKva: string;
};

type Done = { ok: true; message: string };
export type AlertsResult = Done | { ok: false; error: string };

/** Turn a database refusal into something a person can act on. */
function dbError(err: unknown): string {
  const code = (err as { code?: string }).code;
  if (code === "42P01") return "The settings table does not exist yet — run database migration 0008 on the server.";
  if (code === "42501") return "The database does not let the dashboard save this yet — run migration 0008 (or reader-role.sql) on the server.";
  return (err as Error).message;
}

/** The mail server's reply, plus what it usually means in plain words. */
function mailError(err: unknown): string {
  const msg = (err as Error).message;
  if (/\b535\b/.test(msg)) {
    return (
      `Could not send: the mail server refused the sign-in (${msg}). ` +
      `For Microsoft 365 this means one of: the password or app password is wrong; ` +
      `"Authenticated SMTP" is not enabled for the mailbox (Exchange admin centre → mailbox → Manage email apps); ` +
      `or multi-factor sign-in / Security defaults block password sign-in for SMTP — then an app password or OAuth is needed.`
    );
  }
  if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH/.test(msg)) {
    return `Could not send: the mail server could not be reached (${msg}). Check EMS_SMTP_HOST / EMS_SMTP_PORT and the server's internet access.`;
  }
  return `Could not send: ${msg}`;
}

async function plantOrError(plantId: string): Promise<{ plant: PlantInfo } | { error: string }> {
  const plant = (await listPlants()).find((p) => p.id === plantId) ?? null;
  return plant ? { plant } : { error: "unknown plant" };
}

/** Server-action arguments arrive from the network: take them as text, whatever was sent. */
const text = (v: unknown) => (v === null || v === undefined ? "" : String(v)).trim();

export async function saveAlerts(plantId: string, form: AlertsForm): Promise<ActionResult> {
  const input: AlertSettingsInput = {
    enabled: !!form.enabled,
    recipients: splitAddresses(text(form.recipients)),
    sendTime: text(form.sendTime),
    pfMin: Number(text(form.pfMin)),
    offlineMinutes: Number(text(form.offlineMinutes)),
  };
  const problems = validateSettings(input);
  const kvaText = text(form.contractKva);
  const kva = kvaText === "" ? null : Number(kvaText);
  if (kva !== null && (!Number.isFinite(kva) || kva <= 0 || kva > 1_000_000)) {
    problems.push("Contract demand must be a number of kVA, or left blank.");
  }
  if (problems.length) return { ok: false, error: problems.join(" ") };

  const p = await plantOrError(plantId);
  if ("error" in p) return { ok: false, error: p.error };
  try {
    await saveAlertSettings(plantId, input);
    if (kva !== p.plant.contractKva) await saveContractKva(plantId, kva);
  } catch (err) {
    return { ok: false, error: dbError(err) };
  }
  // Re-plan before answering, so the refreshed page already shows the new "next at".
  await replan();
  return { ok: true };
}

export async function sendTestMail(plantId: string): Promise<AlertsResult> {
  const problems = mailProblems();
  if (problems.length) return { ok: false, error: `E-mail is not set up on this server: ${problems.join("; ")}.` };
  try {
    const { recipients } = await getAlertSettings(plantId);
    if (!recipients.length) return { ok: false, error: "Save at least one address first." };
    const wait = sendGate();
    if (wait > 0) return { ok: false, error: `Please wait ${wait} s between sends.` };
    const stamp = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
    await sendMail(
      {
        subject: "EMS test e-mail",
        text: `This is a test from the EMS dashboard, sent at ${stamp} IST. The daily digest will come from this address.`,
        html: `<p>This is a test from the EMS dashboard, sent at ${stamp} IST.</p><p>The daily digest will come from this address.</p>`,
      },
      recipients,
    );
    return { ok: true, message: `Test e-mail sent to ${recipients.join(", ")}.` };
  } catch (err) {
    return { ok: false, error: mailError(err) };
  }
}

export async function sendDigestNow(plantId: string): Promise<AlertsResult> {
  const problems = mailProblems();
  if (problems.length) return { ok: false, error: `E-mail is not set up on this server: ${problems.join("; ")}.` };
  const p = await plantOrError(plantId);
  if ("error" in p) return { ok: false, error: p.error };
  const wait = sendGate();
  if (wait > 0) return { ok: false, error: `Please wait ${wait} s between sends.` };
  try {
    const now = new Date();
    const dayStart = new Date(shopDayEndedBy(now).getTime() - DAY_MS);
    const { to, subject } = await sendDigestFor(p.plant, dayStart, now);
    return { ok: true, message: `Sent "${subject}" to ${to.join(", ")}.` };
  } catch (err) {
    return { ok: false, error: mailError(err) };
  }
}
