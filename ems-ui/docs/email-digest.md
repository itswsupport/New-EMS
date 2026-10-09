# Daily e-mail (shop-day summary and alerts)

> **Before deploying this version**: create `secrets/smtp_password.txt` on the
> server (it may be empty — the UI container will not start without the file),
> and run database migration 0008 (`alert_settings` table), which the `migrate`
> compose job applies on the next deploy.

Every morning the dashboard e-mails one message per plant covering the shop day
that has just ended (06:00 → 06:00 IST). It is built from the same 15-minute
blocks as the Readings page, so its figures match the screen.

What is in it:

- **Alerts** at the top — power factor below the plant's limit on an incomer
  (near-idle blocks under 10% of the day's peak load are ignored), demand above
  the plant's contract demand (only when one is entered), and any meter short of
  readings for the plant's offline time. The subject line says how many.
- **By meter** — peak demand (30-minute kVA), highest and base load, average PF
  for the whole day, lowest PF block, highest V-THD and I-THD, and how many
  blocks were full, partly filled or missing.
- Detail tables for each alert type, and a link to that day on the Readings page.

There are no immediate alerts: everything goes in this one daily message. If the
mail server or the database cannot be reached at send time, the send is retried
every 30 minutes, three times.

## Changing who gets it, when, and the limits — on the dashboard

Open **Admin → E-mail alerts**. For the selected plant it has:

- **Send the daily e-mail** on/off
- **Send to** — any number of addresses
- **Send at (IST)** — 06:00 or later
- **Contract demand (kVA)** — from the electricity bill; the high-demand alert
  compares with it, and the Overview's "% of contract" uses it too
- **Power factor alert below** (default 0.90) and **Meter offline after**
  (default 30 minutes)
- **Save**, **Send test e-mail**, **Send yesterday's digest now**, and a link to
  **Preview the e-mail** as a web page

Changes take effect at once — no restart. The settings are per plant and live
in the database (`alert_settings`), like the device registry. The **Status**
panel shows the sending mailbox, when the next e-mail is due and the last result.

The server environment only supplies the mailbox that sends and the first-time
defaults (`EMS_ALERT_TO`, `EMS_DIGEST_TIME_IST`), used until settings are saved.

## Setting up the sending mailbox (Microsoft 365) — once, on the server

1. Pick the mailbox that will send, for example `ems@ruchagroup.com`. The
   Microsoft 365 admin must allow it to send over SMTP: in the Exchange admin
   centre open the mailbox → *Manage email apps* → tick **Authenticated SMTP**.
   If the account uses multi-factor sign-in, create an **app password** for it
   (My account → Security info) and use that instead of the normal password.

   > Microsoft has announced that password sign-in for SMTP ("Basic
   > authentication for SMTP AUTH") is being retired during 2026 and may be
   > switched off for the tenant. If the daily e-mail stops with an
   > "authentication unsuccessful" error, the admin can re-enable it for the
   > tenant, or we switch the dashboard to OAuth sign-in (a small code change).

2. Put that password in the secret file. The container runs as a non-root user,
   so the file must be world-readable (0444); the `secrets/` directory itself
   stays 0700, as for the other secrets:

   ```sh
   cd /opt/ems-edge-platform
   printf '%s\n' 'the-app-password' | install -m 0444 /dev/stdin secrets/smtp_password.txt
   ```

3. In `/opt/ems-edge-platform/.env` set:

   ```ini
   EMS_SMTP_USER=ems@ruchagroup.com
   EMS_ALERT_TO=gsbarhate@ruchagroup.com      # first-time default; change it on the dashboard later
   EMS_ALERT_TOKEN=some-long-random-text       # needed only for sending with curl (below)
   EMS_PUBLIC_URL=http://192.168.100.30:3500
   # optional: EMS_ALERT_FROM, EMS_DIGEST_TIME_IST (default 06:15)
   ```

   The host and port default to `smtp.office365.com:587`. Another mail server
   works the same way with `EMS_SMTP_HOST` / `EMS_SMTP_PORT` (465 = implicit TLS).
   `EMS_ALERT_FROM` may only differ from `EMS_SMTP_USER` if that mailbox has
   "Send As" permission for the other address.

4. Rebuild and restart the UI:

   ```sh
   docker compose -f docker-compose.yml -f docker-compose.prod.yml \
                  -f docker-compose.grafana.yml -f docker-compose.ui.yml up -d --build migrate ui
   docker logs ems-ui | grep digest
   ```

   The log says either `daily e-mail scheduler started` / `armed for …` or
   `daily e-mail is off: …` with what is still missing (for example a secret
   file the server cannot read).

5. On the dashboard, open **E-mail alerts**, check the addresses, **Save**, then
   **Send test e-mail**. A failed send shows the mail server's reply (for
   example `535 5.7.3` or `535 5.7.139 Authentication unsuccessful` when the password or the
   "Authenticated SMTP" setting is wrong). Sends by hand are limited to one a
   minute.

## Sending with curl instead

```sh
curl -X POST -H 'X-EMS-Token: some-long-random-text' 'http://192.168.100.30:3500/alerts/digest?test=1'
curl -X POST -H 'X-EMS-Token: some-long-random-text' 'http://192.168.100.30:3500/alerts/digest?day=2026-10-05'
```

`GET …/alerts/digest` (optionally `?day=YYYY-MM-DD`, `?plant=plant01`,
`?format=text`) shows the e-mail without sending. In production, `POST` is
refused until `EMS_ALERT_TOKEN` is set.

## How it runs

`src/instrumentation.ts` starts `src/lib/digest-scheduler.ts` when the Next.js
server boots. The scheduler re-reads each plant's settings at every hop (at most
15 minutes apart, and immediately after a save), builds the digest
(`src/lib/digest.ts`) at the plant's send time and sends it with
`src/lib/mail.ts` (nodemailer over SMTP), retrying a failed plant every 30
minutes up to three times. Nothing is stored about what was sent — the UI's
database role is read-only on telemetry — so if the server is down through all
of that the day's message is missed; "Send yesterday's digest now" covers it.

A development machine without the mail settings never sends anything; the page
and the preview still work and say so.
