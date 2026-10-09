"use client";

import { useState, type ReactNode } from "react";
import { Info } from "lucide-react";

/**
 * Render help text with emphasis: the opening definition sentence is bolded
 * automatically (it's the takeaway), and any `**word**` spans are bolded too — so
 * key terms and numbers stand out without hand-formatting every string.
 */
function renderRich(text: string): ReactNode[] {
  const out: { s: string; bold: boolean }[] = [];
  const pushMarked = (chunk: string, lead: boolean) => {
    for (const seg of chunk.split(/(\*\*[^*]+\*\*)/g)) {
      if (!seg) continue;
      if (seg.startsWith("**") && seg.endsWith("**")) out.push({ s: seg.slice(2, -2), bold: true });
      else out.push({ s: seg, bold: lead });
    }
  };
  // Split off the first sentence as the (bold) lead.
  const m = /^(.+?[.!?])(\s+)([\s\S]*)$/.exec(text);
  if (m) {
    pushMarked(m[1], true);
    out.push({ s: m[2], bold: false });
    if (m[3]) pushMarked(m[3], false);
  } else {
    pushMarked(text, false);
  }
  return out.map((p, i) =>
    p.bold ? (
      <strong key={i} className="font-semibold text-foreground">
        {p.s}
      </strong>
    ) : (
      <span key={i}>{p.s}</span>
    ),
  );
}

/**
 * A small ⓘ next to a chart/metric title. Hover (desktop) or tap (touch) reveals
 * a jargon-free explanation of what the metric means and why it matters, so
 * someone new to energy management can read the dashboard. Experts ignore it.
 */
export default function HelpTip({ text }: { text: string }) {
  const [open, setOpen] = useState(false);

  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label="What is this?"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex text-muted-foreground transition-colors hover:text-brand"
      >
        <Info size={12} strokeWidth={2} />
      </button>
      {open && (
        <span
          role="tooltip"
          className="absolute left-1/2 top-full z-40 mt-1.5 w-[320px] max-w-[90vw] -translate-x-1/2 rounded-md border border-border bg-card px-3.5 py-2.5 text-[11px] font-normal normal-case leading-relaxed text-muted-foreground shadow-lg"
        >
          {renderRich(text)}
        </span>
      )}
    </span>
  );
}
