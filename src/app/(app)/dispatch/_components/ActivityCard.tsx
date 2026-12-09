import { AutoAddedBadge } from "@/components/AutoAddedBadge";
import Link from "next/link";
import type { ReactNode } from "react";
import { StatusDot } from "@/components/StatusDot";
import { ActivityStatus } from "@/components/ActivityStatus";
import { ClickableRow } from "@/components/ClickableRow";

/**
 * Compact activity row used inside the dispatch workspace columns
 * (UPCOMING / COMPLETED). Tighter than the DataTable cell — designed
 * for a 240–320px wide column — but still surfaces the data dispatch
 * scans for: type, site, when, who, status, plus inline actions when
 * the activity is still live.
 *
 * Layout (per card):
 *   ┌─ Type chip · Priority chip ───────── Status chip ┐
 *   │ Site name (link to the activity)                 │
 *   │ When · Officer                                   │
 *   └─ [edit] [close] [cancel] (live work only) ──────┘
 *
 * A click anywhere on the card opens the activity, as on every activity
 * list.
 */
export type ActivityCardProps = {
  href: string;
  typeLabel: string;
  /** "Today 14:30" / "Yesterday 22:00" / "Mon 16 Jun 09:00" */
  whenLabel: string | null;
  siteId: string | null;
  siteName: string | null;
  officerName: string | null;
  /** Raw status enum — when set, renders the colour-coded ActivityStatus
   *  chip (preferred). Falls back to the statusLabel/dot props below. */
  status?: string;
  /** Status chip text (e.g. "in progress", "completed"). */
  statusLabel?: string;
  /** StatusDot tone driving the dot color + pulse. */
  statusTone?: "muted" | "live" | "warn" | "active" | "danger";
  statusPulse?: boolean;
  priority?: "HIGH" | "MEDIUM" | "LOW" | null;
  /** Whether the row is overdue (drives a red "When" treatment). */
  overdue?: boolean;
  /** Live alarm-SLA chip (e.g. "Responding · 8m to target"), alarms only. */
  sla?: { chip: string; label: string } | null;
  /** Optional inline actions (Edit / Close / Cancel links). */
  actions?: ReactNode;
  /** Added automatically (by Claude): highlighted until someone checks it. */
  autoAddedBy?: string | null;
  autoAddedCheckedAt?: Date | null;
};

export function ActivityCard({
  href,
  typeLabel,
  whenLabel,
  siteName,
  officerName,
  status,
  statusLabel,
  statusTone = "muted",
  statusPulse = false,
  priority,
  overdue = false,
  sla,
  actions,
  autoAddedBy,
  autoAddedCheckedAt,
}: ActivityCardProps) {
  return (
    <ClickableRow as="li" href={href} className="px-3 py-2.5 hover:bg-brand-blue-50/40 transition-colors">
      <div className="flex items-start justify-between gap-2 mb-1">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          <span className="chip-slate text-[10px] uppercase tracking-wider truncate max-w-[150px]">
            {typeLabel}
          </span>
          {priority === "HIGH" && (
            <span className="chip-red text-[10px]">HIGH</span>
          )}
          {sla && (
            <span className={sla.chip + " text-[10px]"}>{sla.label}</span>
          )}
          <AutoAddedBadge by={autoAddedBy} checkedAt={autoAddedCheckedAt} className="text-[10px]" />
        </div>
        {status ? (
          <span className="shrink-0">
            <ActivityStatus status={status} />
          </span>
        ) : (
          statusLabel && (
            <span className="inline-flex items-center gap-1 shrink-0">
              <StatusDot tone={statusTone} pulse={statusPulse} />
              <span className="text-[10px] text-slate-600 whitespace-nowrap">
                {statusLabel}
              </span>
            </span>
          )
        )}
      </div>

      <Link
        href={href}
        data-row-link
        className="block min-w-0 truncate rounded text-sm font-medium text-brand-navy hover:text-brand-blue-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
      >
        {siteName ?? "—"}
      </Link>

      <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-1 flex-wrap">
        {whenLabel && (
          <span
            className={
              "tabular-nums " +
              (overdue ? "text-red-600 font-medium" : "")
            }
          >
            {whenLabel}
          </span>
        )}
        {whenLabel && officerName && <span className="text-slate-300">·</span>}
        {officerName && <span className="truncate">{officerName}</span>}
      </div>

      {actions && (
        <div className="mt-1.5 flex items-center gap-2 text-xs">{actions}</div>
      )}
    </ClickableRow>
  );
}
