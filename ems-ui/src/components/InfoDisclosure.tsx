import type { ReactNode } from "react";
import { Info, ChevronDown } from "lucide-react";

/**
 * Collapsed-by-default "how this is calculated" note. Methodology/caveats belong
 * out of the way — not as always-on amber warnings that dominate the page. Uses
 * native <details> (no client JS), a sentence-case body for readability (the app
 * otherwise uppercases everything), and opens on click.
 */
export default function InfoDisclosure({
  summary,
  children,
}: {
  summary: string;
  children: ReactNode;
}) {
  return (
    <details className="group mb-3 rounded-lg border border-border bg-card">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
        <Info size={13} strokeWidth={2} style={{ color: "var(--brand)", flex: "none" }} />
        {summary}
        <ChevronDown
          size={13}
          strokeWidth={2}
          className="ml-auto transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="space-y-2 border-t border-border px-4 py-3 text-[11.5px] normal-case leading-relaxed text-muted-foreground">
        {children}
      </div>
    </details>
  );
}
