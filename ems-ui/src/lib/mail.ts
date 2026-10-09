import fs from "node:fs";
import nodemailer from "nodemailer";

/**
 * Outgoing mail for the daily digest. The mailbox that sends comes from the
 * environment — the password only ever from a secret file
 * (EMS_SMTP_PASSWORD_FILE), the way the database credential does — and nothing
 * here is logged. Who receives the mail is a per-plant setting (alert-settings.ts).
 *
 *   EMS_SMTP_HOST            default smtp.office365.com
 *   EMS_SMTP_PORT            default 587 (STARTTLS); 465 means implicit TLS
 *   EMS_SMTP_USER            the mailbox that signs in and sends
 *   EMS_SMTP_PASSWORD_FILE   file holding its password or app password
 *   EMS_ALERT_FROM           optional; defaults to EMS_SMTP_USER
 */
export type MailConfig = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  from: string;
};

/** A secret from `${name}_FILE`; the message says exactly why it is unusable
    (the server runs as a non-root user, so a 0600 file is the classic mistake). */
function secret(name: string): { value: string | null; problem?: string } {
  const file = process.env[`${name}_FILE`];
  if (file) {
    try {
      const v = fs.readFileSync(file, "utf8").trim();
      return v ? { value: v } : { value: null, problem: `${name}_FILE (${file}) is empty` };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      let why = `could not be read (${code ?? (err as Error).message})`;
      if (code === "ENOENT") why = "does not exist";
      if (code === "EACCES") why = "is not readable by the server user — make it mode 0444";
      return { value: null, problem: `${name}_FILE (${file}) ${why}` };
    }
  }
  // A bare environment value is for local testing only: in production the
  // password comes from a mounted secret file, like the database credential.
  if (process.env.NODE_ENV !== "production") {
    const v = process.env[name]?.trim();
    if (v) return { value: v };
  }
  return { value: null, problem: `${name}_FILE is not set` };
}

/** What is still missing on the server before mail can be sent — empty when
    configured. Recipients are a plant setting and are checked at send time. */
export function mailProblems(): string[] {
  const out: string[] = [];
  if (!process.env.EMS_SMTP_USER?.trim()) out.push("EMS_SMTP_USER is not set");
  const pw = secret("EMS_SMTP_PASSWORD");
  if (pw.problem) out.push(pw.problem);
  const port = Number(process.env.EMS_SMTP_PORT ?? 587);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) out.push("EMS_SMTP_PORT is not a port number");
  return out;
}

export function mailConfig(): MailConfig | null {
  if (mailProblems().length) return null;
  const user = process.env.EMS_SMTP_USER!.trim();
  const port = Number(process.env.EMS_SMTP_PORT ?? 587);
  return {
    host: process.env.EMS_SMTP_HOST?.trim() || "smtp.office365.com",
    port,
    secure: port === 465,
    user,
    password: secret("EMS_SMTP_PASSWORD").value!,
    from: process.env.EMS_ALERT_FROM?.trim() || user,
  };
}

export type Mail = { subject: string; html: string; text: string };

/** Send one message. Throws on failure, with the mail server's reply. */
export async function sendMail(mail: Mail, to: string[]): Promise<{ to: string[]; messageId: string }> {
  const cfg = mailConfig();
  if (!cfg) throw new Error(`Mail is not configured on this server: ${mailProblems().join("; ")}`);
  if (!to.length) throw new Error("No recipients are set for this plant");
  // A plain-text, no-TLS server is only ever a local test catcher: refused in production.
  const noTls = process.env.NODE_ENV !== "production" && process.env.EMS_SMTP_INSECURE_NO_TLS === "1";
  const transport = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    requireTLS: !cfg.secure && !noTls,
    ignoreTLS: noTls,
    auth: { user: cfg.user, pass: cfg.password },
    tls: { minVersion: "TLSv1.2" },
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 60_000,
  });
  const info = await transport.sendMail({
    from: cfg.from,
    to: to.join(", "),
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
  });
  return { to, messageId: info.messageId };
}

/** Sends started by hand (the page's buttons, POST /alerts/digest) are at most
    one a minute: the dashboard has no login, so nothing on it may be usable to
    flood the recipients or the mailbox. Returns the seconds still to wait. */
const SEND_GAP_MS = 60_000;
const g = globalThis as unknown as { __emsLastSend?: number };
export function sendGate(): number {
  const since = Date.now() - (g.__emsLastSend ?? 0);
  if (since < SEND_GAP_MS) return Math.ceil((SEND_GAP_MS - since) / 1000);
  g.__emsLastSend = Date.now();
  return 0;
}
