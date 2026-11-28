import Link from "next/link";
import { requireStaffPage } from "@/lib/authz";
import { isUuid } from "@/lib/clientPreview";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState } from "@/components/EmptyState";
import {
  addDays,
  loadWeeklySiteReport,
  parseYmd,
  ukDayOf,
  weekLabel,
  weekOf,
  weeklyReportSites,
  ymd,
  type WeeklyItem,
} from "@/lib/reports/weeklySiteReport";

export const dynamic = "force-dynamic";

/**
 * Weekly site report: every FastField report for one site, Monday to Sunday,
 * day by day — and the whole week as one PDF (/api/reports/weekly). Which
 * reports count, and which day each goes on: lib/reports/weeklySiteReport.ts.
 */

const STATUS_TAG: Partial<Record<WeeklyItem["status"], string>> = {
  UNMATCHED: "Waiting to be linked",
  IGNORED: "Set aside",
};

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export default async function WeeklySiteReportPage({
  searchParams,
}: {
  searchParams: { site?: string; week?: string };
}) {
  const viewer = await requireStaffPage();
  const isAdmin = viewer.role === "ADMIN";
  const now = new Date();
  const day = parseYmd(searchParams.week) ?? ukDayOf(now);
  const week = weekOf(day);
  const siteId = searchParams.site && isUuid(searchParams.site) ? searchParams.site : null;

  const [sites, report] = await Promise.all([
    weeklyReportSites(now),
    siteId ? loadWeeklySiteReport(siteId, day) : Promise.resolve(null),
  ]);

  const thisWeek = weekOf(ukDayOf(now));
  const isThisWeek = ymd(week.monday) === ymd(thisWeek.monday);
  const weekHref = (monday: string) =>
    `/reports/weekly?${siteId ? `site=${siteId}&` : ""}week=${monday}`;
  const pdfHref = report ? `/api/reports/weekly?site=${report.site.id}&week=${ymd(week.monday)}` : null;
  const siteTitle = report
    ? report.site.code
      ? `${report.site.name} (${report.site.code})`
      : report.site.name
    : null;

  return (
    <div className="section">
      <PageHeader
        title="Weekly site report"
        subtitle={
          siteTitle ? (
            <>
              {siteTitle} · {weekLabel(week)}
            </>
          ) : (
            "Every FastField report for one site, Monday to Sunday, in one file."
          )
        }
        actions={
          pdfHref ? (
            <a href={pdfHref} className="btn-primary text-sm">
              Download PDF
            </a>
          ) : undefined
        }
      />

      <form method="get" className="card p-4 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm min-w-0 flex-1 basis-64">
          <span className="font-medium text-slate-700">Site</span>
          <select name="site" defaultValue={siteId ?? ""} required className="input w-full">
            <option value="" disabled>
              Choose a site…
            </option>
            {sites.recent.length > 0 && (
              <optgroup label="With FastField reports in the last 90 days">
                {sites.recent.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} — {plural(s.count, "report")}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label={sites.recent.length > 0 ? "All other sites" : "Sites"}>
              {sites.others.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-slate-700">Any day in the week</span>
          <input type="date" name="week" defaultValue={ymd(week.monday)} className="input" />
        </label>
        <button type="submit" className="btn-secondary text-sm min-h-[2.75rem]">
          Show week
        </button>
      </form>

      <nav aria-label="Week" className="flex flex-wrap items-center gap-2">
        <Link href={weekHref(ymd(addDays(week.monday, -7)))} className="btn-secondary text-sm">
          ← Previous week
        </Link>
        {!isThisWeek && (
          <Link href={weekHref(ymd(thisWeek.monday))} className="btn-secondary text-sm">
            This week
          </Link>
        )}
        <Link href={weekHref(ymd(addDays(week.monday, 7)))} className="btn-secondary text-sm">
          Next week →
        </Link>
        <span className="text-sm text-slate-500">
          {weekLabel(week)}
          {isThisWeek ? " (this week)" : ""}
        </span>
      </nav>

      {!siteId && (
        <EmptyState
          title="Choose a site"
          blurb="Pick the site and the week, then download all its FastField reports, day by day, in one PDF."
        />
      )}

      {siteId && !report && (
        <div className="card p-4 text-sm text-amber-800 bg-amber-50">
          There&apos;s no such site. Choose one from the list.
        </div>
      )}

      {report && (
        <>
          <p className="text-sm text-slate-600">
            <span className="font-medium text-brand-navy">{plural(report.total, "report")}</span> this
            week. Each report is on the day and at the time the officer typed on it. The PDF has every
            report in full, with its photos; a busy week can take up to a minute to download.
          </p>

          {report.undated.length > 0 && (
            <div className="card p-4 text-sm bg-amber-50 text-amber-900" role="note">
              <p className="font-medium">
                {plural(report.undated.length, "report")} for this site came in this week with no date typed
                on the form, so {report.undated.length === 1 ? "it isn't" : "they aren't"} in the PDF:
              </p>
              <ul className="mt-2 space-y-1">
                {report.undated.map((u) => (
                  <li key={u.id}>
                    {isAdmin ? (
                      <Link href={`/admin/fastfield/${u.id}`} className="underline underline-offset-2">
                        {u.formName} · Ref {u.ref}
                      </Link>
                    ) : (
                      <span>
                        {u.formName} · Ref {u.ref}
                      </span>
                    )}{" "}
                    <span className="text-amber-800">— received {u.receivedText}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {report.total === 0 && report.undated.length === 0 ? (
            <EmptyState
              title="No FastField reports for this site this week"
              blurb={
                isAdmin ? (
                  <>
                    If you expected some, check{" "}
                    <Link href="/admin/fastfield" className="underline underline-offset-2">
                      Admin → FastField
                    </Link>
                    : the form they&apos;re filed on may be switched off, or they may be under another site.
                  </>
                ) : (
                  "If you expected some, ask an admin to check Admin → FastField."
                )
              }
            />
          ) : (
            <div className="space-y-4">
              {report.days.map((d) => (
                <section key={d.ymd} className="card overflow-hidden" aria-labelledby={`day-${d.ymd}`}>
                  <div className="px-4 py-3 border-b border-slate-100 flex items-baseline justify-between gap-3">
                    <h2 id={`day-${d.ymd}`} className="font-semibold text-brand-navy">
                      {d.label}
                    </h2>
                    <span className="text-xs text-slate-500 tabular-nums">
                      {d.items.length ? plural(d.items.length, "report") : "No reports"}
                    </span>
                  </div>
                  {d.items.length > 0 && (
                    <ul className="divide-y divide-slate-100">
                      {d.items.map((it) => {
                        const tag = STATUS_TAG[it.status];
                        const body = (
                          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                            <time
                              dateTime={it.span.from.toISOString()}
                              className="font-medium text-brand-navy tabular-nums whitespace-nowrap"
                            >
                              {it.timeText}
                            </time>
                            <span className="text-slate-700">{it.formName}</span>
                            {it.officer && <span className="text-slate-500">{it.officer}</span>}
                            {it.photoUrls.length > 0 && (
                              <span className="text-xs text-slate-500">{plural(it.photoUrls.length, "photo")}</span>
                            )}
                            {tag && (
                              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{tag}</span>
                            )}
                            {it.summary && (
                              <span className="basis-full min-w-0 truncate text-sm text-slate-500">{it.summary}</span>
                            )}
                          </div>
                        );
                        return (
                          <li key={it.id} className="px-4 py-2.5 text-sm">
                            {isAdmin ? (
                              <Link
                                href={`/admin/fastfield/${it.id}`}
                                className="block rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue hover:bg-slate-50 -mx-2 px-2 py-0.5"
                              >
                                {body}
                              </Link>
                            ) : (
                              body
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
