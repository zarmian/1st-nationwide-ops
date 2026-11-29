"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarRange, FileText, type LucideIcon } from "lucide-react";

/**
 * Reports sub-navigation: the daily client report and the weekly site
 * report. Same look as the finance tabs (components/FinanceNav.tsx).
 */
const ITEMS: { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/reports", label: "Daily report", icon: FileText },
  { href: "/reports/weekly", label: "Weekly site report", icon: CalendarRange },
];

export function ReportsNav() {
  const pathname = usePathname() ?? "";
  return (
    <nav aria-label="Reports" className="-mx-1 overflow-x-auto">
      <ul className="flex w-max items-center gap-1 px-1 pb-1">
        {ITEMS.map((item) => {
          const active =
            item.href === "/reports"
              ? pathname === "/reports"
              : pathname === item.href || pathname.startsWith(item.href + "/");
          const Icon = item.icon;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={
                  "group inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium whitespace-nowrap " +
                  "min-h-[2.75rem] transition-[color,background-color,box-shadow] duration-150 ease-out " +
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue/40 focus-visible:ring-offset-2 focus-visible:ring-offset-white " +
                  (active
                    ? "bg-brand-blue-50 text-brand-blue-700 shadow-inner-highlight ring-1 ring-inset ring-brand-blue-200"
                    : "text-slate-600 hover:bg-white hover:text-brand-navy hover:shadow-card")
                }
              >
                <Icon
                  size={16}
                  strokeWidth={active ? 2.4 : 2}
                  className={active ? "text-brand-blue" : "text-slate-400 group-hover:text-brand-blue"}
                  aria-hidden="true"
                />
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
