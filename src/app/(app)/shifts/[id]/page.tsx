import { AutoAddedBadge } from "@/components/AutoAddedBadge";
import { AutoAddedCheck } from "@/app/(app)/_components/AutoAddedCheck";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { DeleteShiftButton } from "../_components/DeleteShiftButton";
import { ShiftLinkCard } from "../_components/ShiftLinkCard";
import { PageHeader } from "@/components/PageHeader";
import { dutyUrl } from "@/lib/dutyLink";
import { getSessionUser, requireStaffPage } from "@/lib/authz";
import { SHIFT_GRACE_MIN, reportTimeText, spanText } from "@/lib/fastfield";
import { checkReportOnShift } from "@/lib/fastfieldImport";
import { UnlinkButton } from "../../admin/fastfield/_components/ReportActions";

export const dynamic = "force-dynamic";

const STATUS_TONE: Record<string, string> = {
  PENDING: "chip-slate",
  IN_PROGRESS: "chip-mint",
  COMPLETED: "chip-mint",
  MISSED: "chip-red",
  ABANDONED: "chip-amber",
};

const TYPE_LABEL: Record<string, string> = {
  STATIC_GUARDING: "Static guarding",
  DOG_HANDLER: "Dog handler",
};

const ACTION_LABEL: Record<string, string> = {
  created: "Shift created",
  edited: "Edited",
  edited_after_completion: "Edited after completion",
  started_on_duty: "Started on site",
  ended_on_duty: "Ended on site",
  link_sent: "Link sent by SMS",
  fastfield_linked: "FastField report linked",
  fastfield_unlinked: "FastField report unlinked",
  fastfield_moved_off: "FastField report moved to another shift it fits",
  fastfield_moved_on: "FastField report moved here from another shift",
  fastfield_put_back: "FastField report put back on this shift",
  fastfield_released: "FastField report taken off: its shift was deleted",
  added_by_check: "Added by the 9am check, from FastField rounds with no shift",
  added_by_claude: "Added by Claude",
  auto_added_checked: "Checked: looks right",
  auto_added_replaced: "Recorded by hand: replaced the auto-added shift",
  officer_changed: "Officer changed",
};

/** A history line's label; FastField links and unlinks say who did them. */
function actionLabel(action: string, diff: Record<string, unknown> | null): string {
  if (action === "fastfield_linked" && typeof diff?.byHand === "boolean") {
    return diff.byHand ? "FastField report linked by hand" : "FastField report linked by the robot";
  }
  if (action === "fastfield_unlinked" && diff?.by === "robot") {
    return "FastField report taken off by the robot: it didn't fit the shift's time";
  }
  return ACTION_LABEL[action] ?? action;
}

function fmt(d: Date | null): string {
  if (!d) return "—";
  return d.toLocaleString("en-GB", {
    timeZone: "Europe/London",
    weekday: "short",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZoneName: "short",
  });
}

function fmtMinutes(min: number | null | undefined): string {
  if (min == null) return "—";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function money(amount: unknown, currency: string | null): string {
  if (amount == null) return "—";
  const n = typeof amount === "object" ? Number(amount) : Number(amount);
  if (!Number.isFinite(n)) return "—";
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: currency ?? "GBP",
  }).format(n);
}

function GeoBadge({
  within,
  distanceM,
}: {
  within: boolean | null;
  distanceM: number | null;
}) {
  if (within == null) {
    return (
      <span className="chip-slate text-[10px]">
        {distanceM != null ? `${distanceM} m` : "no geo check"}
      </span>
    );
  }
  return within ? (
    <span className="chip-mint text-[10px]">
      in range{distanceM != null ? ` · ${distanceM} m` : ""}
    </span>
  ) : (
    <span className="chip-red text-[10px]">
      outside{distanceM != null ? ` · ${distanceM} m` : ""}
    </span>
  );
}

function mapsLink(lat: number | null, lng: number | null) {
  if (lat == null || lng == null) return null;
  return `https://maps.google.com/?q=${lat},${lng}`;
}

function renderDiffValue(v: unknown): string {
  if (v == null) return "—";
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("from" in o || "to" in o) {
      return `${String(o.from ?? "—")} → ${String(o.to ?? "—")}`;
    }
    return JSON.stringify(v);
  }
  return String(v);
}

export default async function ShiftDetailPage({
  params,
}: {
  params: { id: string };
}) {
  await requireStaffPage();
  const [shift, history] = await Promise.all([
    prisma.shift.findUnique({
      where: { id: params.id },
      include: {
        site: { select: { id: true, name: true, code: true, lat: true, lng: true } },
        officer: { select: { id: true, name: true } },
        handledByPartner: { select: { name: true } },
        handledByPartnerOfficer: { select: { name: true } },
        formSubmissions: {
          where: { form: "SHIFT_CHECK" },
          orderBy: { submittedAt: "asc" },
          select: { id: true, submittedAt: true, payload: true, officerNameRaw: true },
        },
        fastfieldReports: {
          orderBy: { submittedAt: "asc" },
          select: {
            id: true,
            status: true,
            linkedByHand: true,
            submittedAt: true,
            startedAt: true,
            finishedAt: true,
            answers: true,
            photoUrls: true,
            formSubmission: { select: { review: { select: { id: true } } } },
          },
        },
      },
    }),
    prisma.activityLog.findMany({
      where: { entity: "Shift", entityId: params.id },
      orderBy: { createdAt: "desc" },
      include: { user: { select: { name: true } } },
    }),
  ]);
  if (!shift) notFound();
  const viewer = await getSessionUser();
  const isAdmin = viewer?.role === "ADMIN";
  // Each FastField report's own time, and whether it fits the shift (with
  // the allowance).
  const ffReports = shift.fastfieldReports.map((r) => ({ ...r, check: checkReportOnShift(r, shift) }));
  const ffOutside = ffReports.filter((r) => r.check.outside).length;

  const officerLabel =
    shift.officer?.name ??
    (shift.handledByPartnerOfficer?.name
      ? `${shift.handledByPartnerOfficer.name} (partner)`
      : null) ??
    (shift.officerNameRaw ? `${shift.officerNameRaw} (entered on link)` : null) ??
    "unassigned";

  const isOpen = shift.status !== "COMPLETED" && shift.status !== "ABANDONED";
  const url = shift.publicToken ? dutyUrl(shift.publicToken) : null;

  return (
    <div className="space-y-5 max-w-4xl">
      <PageHeader
        title={`${shift.site.code ? `${shift.site.code} · ` : ""}${shift.site.name}`}
        backHref="/shifts"
        backLabel="Shifts"
        subtitle={
          <span className="flex items-center gap-2 flex-wrap">
            <span className={STATUS_TONE[shift.status] ?? "chip-slate"}>
              {shift.status.toLowerCase().replace("_", " ")}
            </span>
            <span>
              {TYPE_LABEL[shift.type] ?? shift.type} · {officerLabel} · every{" "}
              {shift.checkIntervalMin} min (+{shift.graceMinutes} buffer)
            </span>
            <AutoAddedBadge by={shift.autoAddedBy} checkedAt={shift.autoAddedCheckedAt} />
            <Link
              href={`/sites/${shift.site.id}`}
              className="rounded text-brand-blue-dark hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
            >
              Open site →
            </Link>
          </span>
        }
        actions={
          <>
            {shift.autoAddedBy && !shift.autoAddedCheckedAt && <AutoAddedCheck kind="shift" id={shift.id} />}
            <a
              href={`/api/shifts/${shift.id}/report`}
              target="_blank"
              rel="noreferrer"
              className="btn-secondary"
            >
              Download report (PDF)
            </a>
            <Link href={`/shifts/${shift.id}/edit`} className="btn-secondary">
              Edit
            </Link>
            <DeleteShiftButton shiftId={shift.id} />
          </>
        }
      />

      {/* Officer link (copy + send SMS) */}
      {url && (
        <ShiftLinkCard
          shiftId={shift.id}
          url={url}
          linkPhone={shift.linkPhone}
        />
      )}
      {!url && (
        <div className="card p-4 text-sm text-slate-600">
          No officer link on this shift. New shifts get one automatically;
          shifts recorded after the fact don&apos;t need one.
        </div>
      )}

      {/* Start / end report */}
      <div className="grid sm:grid-cols-2 gap-3">
        <div className="card p-4 space-y-1">
          <div className="text-xs uppercase tracking-wider text-slate-500">
            Start
          </div>
          <div className="text-base font-medium text-brand-navy">
            {fmt(shift.actualStartedAt)}
          </div>
          <div className="text-xs text-slate-500">
            Scheduled {fmt(shift.scheduledStartsAt)}
          </div>
          {(shift.startLat != null || shift.startWithinGeofence != null) && (
            <div className="flex items-center gap-2 pt-1">
              <GeoBadge
                within={shift.startWithinGeofence}
                distanceM={shift.startDistanceM}
              />
              {mapsLink(shift.startLat, shift.startLng) && (
                <a
                  href={mapsLink(shift.startLat, shift.startLng)!}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-brand-blue-dark underline"
                >
                  map
                </a>
              )}
            </div>
          )}
        </div>

        <div className="card p-4 space-y-1">
          <div className="text-xs uppercase tracking-wider text-slate-500">
            End
          </div>
          <div className="text-base font-medium text-brand-navy">
            {fmt(shift.actualEndedAt)}
          </div>
          <div className="text-xs text-slate-500">
            Scheduled {fmt(shift.scheduledEndsAt)}
          </div>
          {(shift.endLat != null || shift.endWithinGeofence != null) && (
            <div className="flex items-center gap-2 pt-1">
              <GeoBadge
                within={shift.endWithinGeofence}
                distanceM={shift.endDistanceM}
              />
              {mapsLink(shift.endLat, shift.endLng) && (
                <a
                  href={mapsLink(shift.endLat, shift.endLng)!}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-brand-blue-dark underline"
                >
                  map
                </a>
              )}
            </div>
          )}
          {shift.endedLate && (
            <div className="pt-1">
              <span className="chip-amber text-[10px]">ended late</span>
              {shift.lateReason && (
                <p className="text-xs text-slate-600 mt-1">
                  Reason: {shift.lateReason}
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Pay breakdown */}
      <div className="grid sm:grid-cols-3 gap-3">
        <div className="card p-4">
          <div className="text-xs uppercase tracking-wider text-slate-500">
            Worked
          </div>
          <div className="text-lg font-semibold text-brand-navy mt-1">
            {shift.actualStartedAt && shift.actualEndedAt
              ? fmtMinutes(
                  Math.round(
                    (shift.actualEndedAt.getTime() -
                      shift.actualStartedAt.getTime()) /
                      60000,
                  ),
                )
              : "—"}
          </div>
        </div>
        <div className="card p-4">
          <div className="text-xs uppercase tracking-wider text-slate-500">
            Payable (30-min)
          </div>
          <div className="text-lg font-semibold text-brand-navy mt-1">
            {fmtMinutes(shift.payableMinutes)}
          </div>
          <div className="text-xs text-slate-500">rounded up</div>
        </div>
        <div className="card p-4">
          <div className="text-xs uppercase tracking-wider text-slate-500">
            Officer pay
          </div>
          <div className="text-lg font-semibold text-brand-navy mt-1">
            {money(shift.paidAmount, shift.paidCurrency)}
          </div>
          <div className="text-xs text-slate-500">
            bill {money(shift.billedAmount, shift.billedCurrency)}
          </div>
        </div>
      </div>

      {/* Check-ins with GPS + photos */}
      <div className="card overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100">
          <h2 className="font-semibold text-brand-navy">Check-ins</h2>
          <p className="text-xs text-slate-500">
            Each hourly check: time, location vs site, and the on-site photo.
          </p>
        </div>
        <div className="table-scroll">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th className="text-left px-4 py-2 font-medium uppercase tracking-wider text-xs">
                #
              </th>
              <th className="text-left px-4 py-2 font-medium uppercase tracking-wider text-xs">
                Time
              </th>
              <th className="text-left px-4 py-2 font-medium uppercase tracking-wider text-xs">
                Location
              </th>
              <th className="text-left px-4 py-2 font-medium uppercase tracking-wider text-xs">
                Photo
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {shift.formSubmissions.map((s, i) => {
              const p = (s.payload ?? {}) as Record<string, any>;
              const gps = p.gps as
                | { lat?: number; lng?: number }
                | undefined;
              const photoUrl = p.photoUrl as string | undefined;
              const gpsMap =
                gps?.lat != null && gps?.lng != null
                  ? `https://maps.google.com/?q=${gps.lat},${gps.lng}`
                  : null;
              return (
                <tr key={s.id}>
                  <td className="px-4 py-2 text-slate-500">{i + 1}</td>
                  <td className="px-4 py-2 text-slate-700 whitespace-nowrap">
                    {fmt(s.submittedAt)}
                  </td>
                  <td className="px-4 py-2">
                    <div className="flex items-center gap-2">
                      <GeoBadge
                        within={
                          typeof p.withinGeofence === "boolean"
                            ? p.withinGeofence
                            : null
                        }
                        distanceM={
                          typeof p.distanceM === "number" ? p.distanceM : null
                        }
                      />
                      {gpsMap && (
                        <a
                          href={gpsMap}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs text-brand-blue-dark underline"
                        >
                          map
                        </a>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-2">
                    {photoUrl ? (
                      <a href={photoUrl} target="_blank" rel="noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={photoUrl}
                          alt={`Check-in ${i + 1}`}
                          className="h-12 w-12 object-cover rounded border border-slate-200"
                        />
                      </a>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {shift.formSubmissions.length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-6 text-center text-slate-500 text-sm">
                  No check-ins yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
      </div>

      {ffReports.length > 0 && (
        <div className="card overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100">
            <h2 className="font-semibold text-brand-navy">
              FastField patrol reports ({ffReports.length})
            </h2>
            <p className="text-xs text-slate-500">
              FastField patrol rounds on this shift, at the times typed in each report (or when it was
              sent, if none were typed). The robot only puts a round here if it fits the shift, give or
              take {SHIFT_GRACE_MIN} minutes: it can&rsquo;t start more than {SHIFT_GRACE_MIN} minutes
              before the shift starts or finish more than {SHIFT_GRACE_MIN} minutes after it ends. A
              person can link any report here; those are marked &ldquo;Linked by hand&rdquo;, and the
              robot leaves them where they are.
              {isAdmin && " Unlink one that doesn't belong here; it goes back to Admin → FastField to link again."}
            </p>
            {ffOutside > 0 && (
              <p className="mt-1 text-xs font-medium text-amber-800" role="status">
                {ffOutside} report{ffOutside === 1 ? " is" : "s are"} outside the shift&rsquo;s time.
              </p>
            )}
          </div>
          <ul className="divide-y divide-slate-100 text-sm">
            {ffReports.map((r, i) => {
              const reviewId = r.formSubmission?.review?.id;
              const which = `Round ${i + 1}, ${reportTimeText(r.check.span)}`;
              return (
                <li
                  key={r.id}
                  className={
                    "px-4 py-2 flex flex-wrap items-center gap-x-3 gap-y-1 " +
                    (r.check.outside ? "bg-amber-50" : "")
                  }
                >
                  <span className="text-slate-500">{i + 1}</span>
                  <span className="text-slate-700">{reportTimeText(r.check.span)}</span>
                  {r.linkedByHand && <span className="chip-info text-[10px]">Linked by hand</span>}
                  {r.photoUrls.length > 0 && (
                    <span className="text-xs text-slate-500">
                      {r.photoUrls.length} photo{r.photoUrls.length === 1 ? "" : "s"}
                    </span>
                  )}
                  {r.check.outside && (
                    <span className="text-xs font-medium text-amber-800">
                      Outside the shift: {r.check.outside}
                    </span>
                  )}
                  {/* Named so each round's Unlink says which round it is. */}
                  <span role="group" aria-label={which} className="ml-auto flex items-center gap-3">
                    {/* Without a review there's only Admin → FastField, which is admin-only. */}
                    {(reviewId || isAdmin) && (
                      <Link
                        href={reviewId ? `/admin/reports/${reviewId}` : `/admin/fastfield/${r.id}`}
                        className="inline-flex min-h-[2.75rem] items-center text-xs text-brand-blue-dark hover:underline md:min-h-[1.5rem]"
                        aria-label={`Open report: ${which}`}
                      >
                        Open report →
                      </Link>
                    )}
                    {isAdmin && r.status === "LINKED" && (
                      <UnlinkButton reportId={r.id} className="btn btn-ghost text-xs" />
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {shift.notes && (
        <div className="card p-4">
          <h3 className="text-xs uppercase tracking-wider text-slate-500 mb-2">
            Notes
          </h3>
          <p className="text-sm text-slate-700 whitespace-pre-wrap">
            {shift.notes}
          </p>
        </div>
      )}

      {/* Edit / activity history */}
      <div className="card overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100">
          <h2 className="font-semibold text-brand-navy">History</h2>
          <p className="text-xs text-slate-500">
            Every action and edit on this shift, with who and when.
          </p>
        </div>
        <ul className="divide-y divide-slate-100">
          {history.map((h) => {
            const diff = (h.diff ?? null) as Record<string, unknown> | null;
            return (
              <li key={h.id} className="px-4 py-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-sm font-medium text-brand-navy">
                    {actionLabel(h.action, diff)}
                  </span>
                  <span className="text-xs text-slate-500">
                    {h.user?.name ??
                      (h.action.startsWith("fastfield_")
                        ? "FastField robot"
                        : h.action === "added_by_check"
                          ? "9am check"
                          : "Officer (link)")}{" "}
                    · {fmt(h.createdAt)}
                  </span>
                </div>
                {diff && Object.keys(diff).length > 0 && (
                  <ul className="mt-1 text-xs text-slate-600 space-y-0.5">
                    {Object.entries(diff).map(([k, v]) => (
                      <li key={k}>
                        <span className="text-slate-400">{k}:</span>{" "}
                        {renderDiffValue(v)}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
          {history.length === 0 && (
            <li className="px-4 py-6 text-center text-slate-500 text-sm">
              No history yet.
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
