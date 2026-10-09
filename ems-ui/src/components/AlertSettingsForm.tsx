"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveAlerts, sendDigestNow, sendTestMail, type AlertsForm } from "@/lib/alert-actions";

/**
 * Edits one plant's daily e-mail settings (who gets it, when, the alert
 * limits, the contract demand) and sends a test or the last shop day's digest
 * on demand. Saves write the registry; on success the page refreshes so the
 * status panel shows the new plan.
 */
export default function AlertSettingsForm({
  plant,
  initial,
  canSend,
  canSave = true,
}: {
  plant: string;
  initial: AlertsForm;
  /** The server has a mailbox configured, so the send buttons can work. */
  canSend: boolean;
  /** The settings table exists (migration 0008 has been run). */
  canSave?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [form, setForm] = useState<AlertsForm>(initial);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const set = <K extends keyof AlertsForm>(key: K, value: AlertsForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const input =
    "w-full rounded-sm border border-border bg-card px-2 py-1 text-[11.5px] normal-case focus:border-brand focus:outline-none";
  const label = "mb-1 block text-[10px] text-muted-foreground";
  const button = "rounded-sm border border-border px-2.5 py-1 text-[11px] hover:bg-secondary disabled:opacity-50";

  const run = (fn: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>, doneText: string) => {
    setNote(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) setNote({ ok: false, text: r.error });
      else {
        setNote({ ok: true, text: r.message ?? doneText });
        router.refresh();
      }
    });
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveAlerts(plant, form), "Saved. The next send follows the new settings.");
      }}
      // The server checks every field and answers in plain words; the browser's
      // own pop-up checks would show a second, different style of message.
      noValidate
      className="text-[11.5px]"
    >
      <label className="mb-3 flex items-center gap-2">
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={(e) => set("enabled", e.target.checked)}
          className="h-3.5 w-3.5"
        />
        <span>Send the daily e-mail for this plant</span>
      </label>

      <div className="grid grid-cols-12 gap-3">
        <div className="col-span-12 lg:col-span-7">
          <label className={label} htmlFor="al-to">
            Send to (one address per line, or separated by commas)
          </label>
          <textarea
            id="al-to"
            value={form.recipients}
            onChange={(e) => set("recipients", e.target.value)}
            rows={3}
            placeholder="name@ruchagroup.com"
            className={input}
          />
        </div>
        <div className="col-span-6 lg:col-span-2">
          <label className={label} htmlFor="al-time">
            Send at (IST)
          </label>
          <input
            id="al-time"
            type="time"
            value={form.sendTime}
            min="06:00"
            onChange={(e) => set("sendTime", e.target.value)}
            className={input}
          />
          <p className="mt-1 text-[10px] text-muted-foreground">After 06:00, when the shop day ends.</p>
        </div>
        <div className="col-span-6 lg:col-span-3">
          <label className={label} htmlFor="al-kva">
            Contract demand (kVA)
          </label>
          <input
            id="al-kva"
            value={form.contractKva}
            onChange={(e) => set("contractKva", e.target.value)}
            inputMode="decimal"
            placeholder="not set"
            className={input}
          />
          <p className="mt-1 text-[10px] text-muted-foreground">
            From the electricity bill. Demand above it is an alert; blank = no demand alert.
          </p>
        </div>
        <div className="col-span-6 lg:col-span-3">
          <label className={label} htmlFor="al-pf">
            Power factor alert below
          </label>
          <input
            id="al-pf"
            value={form.pfMin}
            onChange={(e) => set("pfMin", e.target.value)}
            inputMode="decimal"
            className={input}
          />
          <p className="mt-1 text-[10px] text-muted-foreground">
            On an incomer, for a full 15-minute block (near-idle blocks ignored).
          </p>
        </div>
        <div className="col-span-6 lg:col-span-3">
          <label className={label} htmlFor="al-off">
            Meter offline after
          </label>
          <select
            id="al-off"
            value={form.offlineMinutes}
            onChange={(e) => set("offlineMinutes", e.target.value)}
            className={input}
          >
            {[15, 30, 45, 60, 120, 240].map((m) => (
              <option key={m} value={String(m)}>
                {m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? "s" : ""}`}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[10px] text-muted-foreground">Without readings for this long.</p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={pending || !canSave}
          className={`${button} bg-brand text-white hover:bg-brand`}
          title={canSave ? undefined : "Run database migration 0008 on the server first"}
        >
          Save
        </button>
        <button
          type="button"
          disabled={pending || !canSend}
          onClick={() => run(() => sendTestMail(plant), "Test e-mail sent.")}
          className={button}
          title={canSend ? "Send a short test message to the saved addresses" : "E-mail is not set up on this server"}
        >
          Send test e-mail
        </button>
        <button
          type="button"
          disabled={pending || !canSend}
          onClick={() => run(() => sendDigestNow(plant), "Digest sent.")}
          className={button}
          title={canSend ? "Send the last shop day's digest now" : "E-mail is not set up on this server"}
        >
          Send yesterday&apos;s digest now
        </button>
        <a href="/alerts/digest" target="_blank" rel="noreferrer" className={button}>
          Preview the e-mail ↗
        </a>
        {pending && <span className="text-[10.5px] text-muted-foreground">Working…</span>}
      </div>

      {note && (
        <p
          role={note.ok ? "status" : "alert"}
          className={`mt-3 text-[11px] normal-case ${note.ok ? "text-good" : "text-bad"}`}
        >
          {note.text}
        </p>
      )}
      <p className="mt-3 text-[10.5px] normal-case text-muted-foreground">
        The send buttons use the addresses as last saved. Sends by hand are limited to one a minute.
      </p>
    </form>
  );
}
