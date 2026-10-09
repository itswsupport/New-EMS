import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getAlertSettings } from "@/lib/alert-settings";
import {
  buildDigest,
  digestHtml,
  digestSubject,
  digestText,
  shopDayDate,
  shopDayEndedBy,
  shopDayStart,
} from "@/lib/digest";
import { sendDigestFor } from "@/lib/digest-scheduler";
import { mailProblems, sendGate, sendMail } from "@/lib/mail";
import { getSelectedPlant } from "@/lib/plant";
import { listPlants, type PlantInfo } from "@/lib/topology";

export const dynamic = "force-dynamic";

const DAY_MS = 86_400_000;

/**
 * The daily digest on demand (the E-mail alerts page has buttons for the same).
 *
 *   GET  /alerts/digest?day=YYYY-MM-DD&plant=plant01   preview the e-mail in the browser
 *   GET  /alerts/digest?format=text                     the plain-text version
 *   POST /alerts/digest?day=YYYY-MM-DD&plant=plant01   send it now, to the plant's recipients
 *   POST /alerts/digest?test=1                          send a short test message
 *
 * `day` is the shop day's start date (IST); default = the last shop day that
 * ended. `plant` defaults to the dashboard's selected plant. POST needs
 * EMS_ALERT_TOKEN as an X-EMS-Token header (or ?token=); in production it is
 * refused altogether until that token is set.
 */
type Target = { plant: PlantInfo; dayStart: Date; now: Date } | { error: string };

async function target(req: NextRequest): Promise<Target> {
  const q = req.nextUrl.searchParams;
  const now = new Date();
  const dayParam = q.get("day");
  const dayStart = dayParam ? shopDayStart(dayParam) : new Date(shopDayEndedBy(now).getTime() - DAY_MS);
  if (!dayStart) return { error: "day must be YYYY-MM-DD" };
  if (dayStart.getTime() + DAY_MS > now.getTime()) return { error: "that shop day has not ended yet" };

  const wanted = q.get("plant");
  const plant = wanted
    ? ((await listPlants()).find((p) => p.id === wanted) ?? null)
    : (await getSelectedPlant()).config;
  if (!plant) return { error: "unknown plant" };
  return { plant, dayStart, now };
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

export async function GET(req: NextRequest) {
  try {
    const t = await target(req);
    if ("error" in t) return new NextResponse(t.error, { status: 400 });
    const settings = await getAlertSettings(t.plant.id);
    const d = await buildDigest(t.plant, t.dayStart, t.now, settings);
    if (req.nextUrl.searchParams.get("format") === "text") {
      return new NextResponse(`Subject: ${digestSubject(d)}\n\n${digestText(d)}`, {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    const problems = mailProblems();
    const style = "font-family:Segoe UI,Arial,sans-serif;font-size:12px;padding:8px 16px;";
    let banner: string;
    if (problems.length) {
      banner = `<div style="${style}background:#fef2f2;color:#991b1b">Preview only — e-mail is not configured on this server: ${esc(problems.join("; "))}.</div>`;
    } else if (!settings.enabled || !settings.recipients.length) {
      banner = `<div style="${style}background:#fef2f2;color:#991b1b">Preview only — the daily e-mail is ${settings.enabled ? "on but has no recipients" : "switched off"} for this plant (E-mail alerts page).</div>`;
    } else {
      banner = `<div style="${style}background:#eff6ff;color:#1e3a8a">Preview of the e-mail that goes to ${esc(settings.recipients.join(", "))} at ${esc(settings.sendTime)} IST. Subject: ${esc(digestSubject(d))}</div>`;
    }
    return new NextResponse(digestHtml(d).replace(/<body[^>]*>/, (m) => `${m}${banner}`), {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error("[alerts/digest] preview failed:", err);
    return new NextResponse("The digest could not be built. Please try again.", { status: 500 });
  }
}

const same = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function POST(req: NextRequest) {
  const token = process.env.EMS_ALERT_TOKEN?.trim();
  if (!token && process.env.NODE_ENV === "production") {
    return NextResponse.json(
      { error: "sending by hand is off until EMS_ALERT_TOKEN is set on the server" },
      { status: 503 },
    );
  }
  if (token) {
    const given = req.headers.get("x-ems-token") ?? req.nextUrl.searchParams.get("token") ?? "";
    if (!same(given, token)) return NextResponse.json({ error: "token required" }, { status: 401 });
  }
  const problems = mailProblems();
  if (problems.length) return NextResponse.json({ error: "mail not configured", problems }, { status: 503 });
  const wait = sendGate();
  if (wait > 0) return NextResponse.json({ error: `please wait ${wait} s between sends` }, { status: 429 });

  try {
    if (req.nextUrl.searchParams.get("test") === "1") {
      const plant = (await getSelectedPlant()).config;
      const to = plant ? (await getAlertSettings(plant.id)).recipients : [];
      const stamp = new Date().toISOString();
      const { messageId } = await sendMail(
        {
          subject: "EMS test e-mail",
          text: `This is a test from the EMS dashboard, sent at ${stamp}. The daily digest will come from this address.`,
          html: `<p>This is a test from the EMS dashboard, sent at ${stamp}.</p><p>The daily digest will come from this address.</p>`,
        },
        to,
      );
      return NextResponse.json({ sent: true, to, messageId });
    }
    const t = await target(req);
    if ("error" in t) return NextResponse.json({ error: t.error }, { status: 400 });
    const { to, subject } = await sendDigestFor(t.plant, t.dayStart, t.now);
    return NextResponse.json({ sent: true, plant: t.plant.id, day: shopDayDate(t.dayStart), to, subject });
  } catch (err) {
    console.error("[alerts/digest] send failed:", err);
    // The mail server's reply (e.g. "535 authentication failed") is what the
    // person setting this up needs; it is shown only to a caller with the token.
    const detail = token ? (err as Error).message : "see the server log";
    return NextResponse.json({ error: "send failed", detail }, { status: 500 });
  }
}
