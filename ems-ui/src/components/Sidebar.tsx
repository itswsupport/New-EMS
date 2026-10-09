"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { LayoutGrid, Mail, Network, Table, Zap } from "lucide-react";

const MAIN_LINKS = [
  { href: "/overview", label: "Overview", Icon: LayoutGrid },
  { href: "/readings", label: "Readings", Icon: Table },
];
// Admin group — device/config management + cross-plant views. The per-plant Data
// Table is reached by clicking a plant in All Plants, not a standalone nav item.
const ADMIN_LINKS = [
  { href: "/topology", label: "Device Tree", Icon: Network },
  { href: "/alerts", label: "E-mail alerts", Icon: Mail },
];

export default function Sidebar({ tenantName = "Rucha Engineers" }: { tenantName?: string }) {
  const path = usePathname();
  const params = useSearchParams();
  const qs = params.toString();

  const NavLink = ({ href, label, Icon }: { href: string; label: string; Icon: typeof Network }) => {
    const active = href === "/" ? path === "/" : path === href || path.startsWith(href + "/");
    return (
      <Link
        href={qs ? `${href}?${qs}` : href}
        aria-current={active ? "page" : undefined}
        className={`flex items-center gap-2.5 border-l-[3px] py-2.5 pl-[13px] pr-4 text-[12px] font-normal transition-colors ${
          active ? "border-white bg-white/20" : "border-transparent hover:bg-white/10"
        }`}
      >
        <Icon size={14} strokeWidth={2} className="shrink-0" />
        {label}
      </Link>
    );
  };

  return (
    <aside
      data-slot="sidebar"
      className="flex w-[190px] shrink-0 flex-col overflow-y-auto bg-sidebar text-sidebar-foreground"
    >
      <div className="border-b border-white/20 px-4 py-4">
        <div className="flex items-center gap-2">
          <Zap size={16} strokeWidth={2.2} />
          <span className="text-[13px] font-medium tracking-wide">EMS</span>
        </div>
        <p className="mt-1 text-[10px] leading-tight text-white/75">{tenantName}</p>
      </div>

      <nav className="py-2">
        {MAIN_LINKS.map((l) => (
          <NavLink key={l.href} {...l} />
        ))}

        <p className="px-4 pb-1 pt-3 text-[9.5px] tracking-wider text-white/50">Admin</p>
        {ADMIN_LINKS.map((l) => (
          <NavLink key={l.href} {...l} />
        ))}
      </nav>
    </aside>
  );
}
