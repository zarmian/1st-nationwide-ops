import { AutoAddedBadge } from "@/components/AutoAddedBadge";
import { AutoAddedCheck } from "@/app/(app)/_components/AutoAddedCheck";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireStaffPage } from "@/lib/authz";
import { ActivityHistory } from "@/components/ActivityHistory";
import { loadActivityHistory } from "@/lib/activityHistory";
import { reassignJob } from "../../patrols/_actions";
import { QuickReassignJob } from "../../patrols/_components/QuickReassign";
import { CancelActivityButton } from "../_components/CancelActivityButton";
import { RestoreActivityButton } from "../_components/RestoreActivityButton";
import { CloseActivityButton } from "../_components/CloseActivityButton";
import { PageHeader } from "@/components/PageHeader";
import { ProofOfPresenceCard } from "@/components/ProofOfPresence";
import { proofVerdict } from "@/lib/proofOfPresence";

export const dynamic = "force-dynamic";

function relativeTime(date: Date | null | undefined): string {
  if (!date) return "—";
  return date.toLocaleString("en-GB", {
    timeZone: "Europe/London",
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function moneyOrNull(
  amount: { toString: () => string } | null | undefined,
  currency: string | null | undefined,
): string | null {
  if (amount == null) return null;
  const n = Number(amount.toString());
  if (!Number.isFinite(n)) return null;
  const sym = currency === "GBP" ? "£" : (currency ?? "");
  return `${sym}${n.toFixed(2)}`;
}

function STATUS_TONE(status: string): string {
  switch (status) {
    case "CLOSED":
    case "SENT_TO_CLIENT":
      return "chip-mint";
    case "CANCELLED":
      return "chip-red";
    case "REVIEW_PENDING":
    case "SUBMITTED":
      return "chip-amber";
    default:
      return "chip-slate";
  }
}

export default async function JobDetailPage({
  params,
}: {
  params: { id: string };
}) {
  const me = await requireStaffPage();

  const job = await prisma.job.findUnique({
    where: { id: params.id },
    include: {
      site: {
        select: {
          id: true,
          name: true,
          postcodeFormatted: true,
          addressLine: true,
          city: true,
          lat: true,
          lng: true,
          geofenceRadiusM: true,
          // Pull the site's customer/partner so the "Who it's for"
          // card falls back to them when the job itself doesn't have
          // a direct customer/partner set — common for cron-created
          // jobs that only carry siteId.
          customer: { select: { id: true, name: true } },
          partner: { select: { id: true, name: true } },
        },
      },
      customer: { select: { id: true, name: true } },
      partner: { select: { id: true, name: true } },
      assignedTo: { select: { id: true, name: true } },
      handledByPartner: { select: { id: true, name: true } },
      cancelledBy: { select: { name: true } },
      alarmEvent: {
        select: { id: true, source: true, zone: true, priority: true },
      },
      patrolVisit: {
        select: {
          id: true,
          scheduledAt: true,
          arrivedAt: true,
          departedAt: true,
          status: true,
        },
      },
      shift: { select: { id: true, type: true } },
      onboardingPipeline: { select: { id: true } },
      formSubmissions: {
        select: {
          id: true,
          form: true,
          submittedAt: true,
          review: { select: { id: true, status: true } },
          fastfieldReport: { select: { id: true } },
        },
        orderBy: { submittedAt: "desc" },
      },
    },
  });
  if (!job) notFound();

  const assignableOfficers = await prisma.user.findMany({
    // Officers only — jobs are never reassigned to dispatchers.
    where: { active: true, role: "OFFICER" },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });

  const isPreStart = job.status === "OPEN" || job.status === "ASSIGNED";
  const isClosed =
    job.status === "CLOSED" ||
    job.status === "SENT_TO_CLIENT" ||
    job.status === "CANCELLED";
  // "Close" exposes the dispatch-side complete-on-behalf-of-officer
  // shortcut. Hidden once the job already has a terminal status or is
  // post-review (APPROVED+).
  const canClose =
    !isClosed && job.status !== "APPROVED";

  const billed = moneyOrNull(job.billedAmount, job.billedCurrency);
  const paid = moneyOrNull(job.paidAmount, job.paidCurrency);

  // Proof of presence — the officer's captured GPS fix vs the site geofence.
  // Only shown once a fix exists (i.e. the job has been attended / submitted).
  const proof =
    job.lat != null && job.lng != null
      ? proofVerdict({
          gpsLat: job.lat,
          gpsLng: job.lng,
          locatedAt: job.locatedAt,
          siteLat: job.site?.lat,
          siteLng: job.site?.lng,
          radiusM: job.site?.geofenceRadiusM,
        })
      : null;

  const history = await loadActivityHistory("Job", params.id);

  return (
    <div className="space-y-4 max-w-4xl">
      <PageHeader
        title={`${(job.typeLabel ?? job.type.replace(/_/g, " "))}${job.site ? ` @ ${job.site.name}` : ""}`}
        backHref="/dispatch"
        backLabel="Dispatch"
        subtitle={
          <span className="flex items-center gap-2 flex-wrap">
            <span className={STATUS_TONE(job.status)}>
              {job.status.replace(/_/g, " ")}
            </span>
            <span
              className={job.priority === "HIGH" ? "chip-red" : "chip-slate"}
            >
              {job.priority}
            </span>
            <span className="chip-slate">
              {job.source.replace(/_/g, " ")}
            </span>
            {job.reportedViaPartnerApp && (
              <span className="chip-amber">VIA PARTNER APP</span>
            )}
            <AutoAddedBadge by={job.autoAddedBy} checkedAt={job.autoAddedCheckedAt} />
          </span>
        }
        actions={
          <>
            {job.autoAddedBy && !job.autoAddedCheckedAt && <AutoAddedCheck kind="job" id={job.id} />}
            {me.role === "ADMIN" && job.status === "CANCELLED" && (
              <RestoreActivityButton
                kind="job"
                id={job.id}
                label={`${(job.typeLabel ?? job.type.replace(/_/g, " "))} @ ${job.site?.name ?? "site"}`}
              />
            )}
            {/* The client's copy: the visit and every report on it, as
                "1st Nationwide Mobile Patrol" (lib/reports/activityReport.ts). */}
            {(me.role === "ADMIN" || me.role === "DISPATCHER") && job.site && (
              <a
                href={`/api/reports/activity/job/${job.id}`}
                target="_blank"
                rel="noreferrer"
                className="btn-secondary text-sm"
              >
                Download report (PDF)
              </a>
            )}
            {/* Edit allowed for dispatcher + admin — the form doesn't
                touch billed/paid; finance stays admin-only.
                Restore stays admin-only above. */}
            {(me.role === "ADMIN" || me.role === "DISPATCHER") &&
              job.status !== "CANCELLED" && (
                <Link
                  href={`/dispatch/${job.id}/edit`}
                  className="btn-secondary text-sm"
                >
                  Edit
                </Link>
              )}
            {canClose && (
              <CloseActivityButton
                kind="job"
                id={job.id}
                label={`${(job.typeLabel ?? job.type.replace(/_/g, " "))} @ ${job.site?.name ?? "site"}`}
                size="default"
              />
            )}
            {!isClosed && (
              <CancelActivityButton
                kind="job"
                id={job.id}
                label={`${(job.typeLabel ?? job.type.replace(/_/g, " "))} @ ${job.site?.name ?? "site"}`}
              />
            )}
          </>
        }
      />

      <div className="grid md:grid-cols-2 gap-4">
        <div className="card p-4 space-y-2">
          <h2 className="font-semibold text-brand-navy text-sm uppercase tracking-wider">
            Site
          </h2>
          {job.site ? (
            <div className="space-y-1">
              <Link
                href={`/sites/${job.site.id}`}
                className="font-medium text-brand-navy hover:text-brand-blue-dark text-base"
              >
                {job.site.name} →
              </Link>
              <div className="text-sm text-slate-600">
                {job.site.addressLine}
                {job.site.city ? `, ${job.site.city}` : ""}
              </div>
              <div className="text-sm font-mono text-slate-500">
                {job.site.postcodeFormatted}
              </div>
            </div>
          ) : (
            <span className="text-slate-400 italic">No site linked</span>
          )}
        </div>

        <div className="card p-4 space-y-2">
          <h2 className="font-semibold text-brand-navy text-sm uppercase tracking-wider">
            Who it's for
          </h2>
          <dl className="text-sm space-y-1">
            <Row label="Customer">
              {(() => {
                // Direct job.customer wins; fall back to the site's
                // customer for cron-created site-scoped jobs. The customer
                // page is admin-only, so dispatchers get the name alone.
                const c = job.customer ?? job.site?.customer ?? null;
                if (!c) return <span className="text-slate-400">—</span>;
                return me.role === "ADMIN" ? (
                  <Link
                    href={`/admin/customers/${c.id}/edit`}
                    className="text-brand-navy hover:text-brand-blue-dark"
                  >
                    {c.name}
                  </Link>
                ) : (
                  <span className="text-brand-navy">{c.name}</span>
                );
              })()}
            </Row>
            <Row label="Partner">
              {(() => {
                const p = job.partner ?? job.site?.partner ?? null;
                if (!p) return <span className="text-slate-400">—</span>;
                return me.role === "ADMIN" ? (
                  <Link
                    href={`/admin/partners/${p.id}/edit`}
                    className="text-brand-navy hover:text-brand-blue-dark"
                  >
                    {p.name}
                  </Link>
                ) : (
                  <span className="text-brand-navy">{p.name}</span>
                );
              })()}
            </Row>
          </dl>
        </div>

        <div className="card p-4 space-y-2">
          <h2 className="font-semibold text-brand-navy text-sm uppercase tracking-wider">
            {job.handledByPartner ? "Handed to partner" : "Assigned officer"}
          </h2>
          {job.handledByPartner ? (
            <div className="text-sm">
              <div className="font-medium text-brand-navy">
                {job.handledByPartner.name}
              </div>
              {job.handedOffAt && (
                <div className="text-xs text-slate-500 mt-1">
                  Given to them: {relativeTime(job.handedOffAt)}
                </div>
              )}
              {job.externalResponder && (
                <div className="text-xs text-slate-500 mt-0.5">
                  Their officer: {job.externalResponder}
                </div>
              )}
              {job.partnerReportRef && (
                <div className="text-xs text-slate-500 mt-0.5">
                  Their report ref: {job.partnerReportRef}
                </div>
              )}
            </div>
          ) : isPreStart ? (
            <QuickReassignJob
              jobId={job.id}
              currentOfficerId={job.assignedTo?.id ?? null}
              officers={assignableOfficers}
              reassign={reassignJob}
            />
          ) : (
            <div className="text-sm">
              {job.assignedTo ? (
                <Link
                  href={`/officers/${job.assignedTo.id}/edit`}
                  className="font-medium text-brand-navy hover:text-brand-blue-dark"
                >
                  {job.assignedTo.name}
                </Link>
              ) : (
                <span className="text-slate-400 italic">Unassigned</span>
              )}
              {job.externalResponder && (
                <div className="text-xs text-slate-500 mt-1">
                  External: {job.externalResponder}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="card p-4 space-y-2">
          <h2 className="font-semibold text-brand-navy text-sm uppercase tracking-wider">
            Timeline
          </h2>
          <dl className="text-sm space-y-1">
            <Row label="Created">{relativeTime(job.createdAt)}</Row>
            <Row label="Scheduled">{relativeTime(job.scheduledFor)}</Row>
            <Row label="Started">{relativeTime(job.startedAt)}</Row>
            <Row label="Completed">{relativeTime(job.completedAt)}</Row>
            {job.cancelledAt && (
              <Row label="Cancelled">
                {relativeTime(job.cancelledAt)}
                {job.cancelledBy ? ` by ${job.cancelledBy.name}` : ""}
              </Row>
            )}
          </dl>
        </div>
      </div>

      {proof && <ProofOfPresenceCard verdict={proof} />}

      {(job.alarmEvent ||
        job.patrolVisit ||
        job.shift ||
        job.onboardingPipeline ||
        job.formSubmissions.length > 0 ||
        job.partnerReportRef) && (
        <div className="card p-4 space-y-3">
          <h2 className="font-semibold text-brand-navy text-sm uppercase tracking-wider">
            Linked records
          </h2>
          <ul className="text-sm space-y-1.5">
            {job.alarmEvent && (
              <li>
                <span className="text-slate-500">Alarm event:</span>{" "}
                <span className="font-mono text-xs">
                  {job.alarmEvent.source}
                </span>
                {job.alarmEvent.zone ? ` · zone ${job.alarmEvent.zone}` : ""}{" "}
                ·{" "}
                <span className="chip-slate">{job.alarmEvent.priority}</span>
              </li>
            )}
            {job.patrolVisit && (
              <li>
                <span className="text-slate-500">Patrol visit:</span>{" "}
                <span className="chip-slate text-[10px] mr-1">
                  {job.patrolVisit.status}
                </span>
                scheduled {relativeTime(job.patrolVisit.scheduledAt)}
                {job.patrolVisit.arrivedAt
                  ? ` · arrived ${relativeTime(job.patrolVisit.arrivedAt)}`
                  : ""}
                {job.patrolVisit.departedAt
                  ? ` · departed ${relativeTime(job.patrolVisit.departedAt)}`
                  : ""}
              </li>
            )}
            {job.shift && (
              <li>
                <span className="text-slate-500">Shift:</span>{" "}
                {job.shift.type.replace(/_/g, " ")}
              </li>
            )}
            {job.onboardingPipeline && (
              <li>
                <span className="text-slate-500">Onboarding:</span>{" "}
                <Link
                  href={`/onboarding/${job.onboardingPipeline.id}`}
                  className="text-brand-blue-dark hover:underline"
                >
                  open pipeline →
                </Link>
              </li>
            )}
            {job.formSubmissions.map((fs) => (
              <li key={fs.id}>
                <span className="text-slate-500">
                  {fs.fastfieldReport ? "FastField report:" : "Submission:"}
                </span>{" "}
                {fs.review ? (
                  <Link
                    href={`/admin/reports/${fs.review.id}`}
                    className="text-brand-blue-dark hover:underline"
                  >
                    {fs.form.replace(/_/g, " ")} ·{" "}
                    {relativeTime(fs.submittedAt)} →
                  </Link>
                ) : (
                  <span className="text-slate-700">
                    {fs.form.replace(/_/g, " ")} ·{" "}
                    {relativeTime(fs.submittedAt)}
                    <span className="ml-2 text-xs text-slate-500">
                      (no review queue entry)
                    </span>
                  </span>
                )}
              </li>
            ))}
            {job.partnerReportRef && (
              <li>
                <span className="text-slate-500">Partner report ref:</span>{" "}
                <span className="font-mono text-xs">
                  {job.partnerReportRef}
                </span>
              </li>
            )}
          </ul>
        </div>
      )}

      {me.role === "ADMIN" && (billed || paid) && (
        <div className="card p-4 space-y-2">
          <h2 className="font-semibold text-brand-navy text-sm uppercase tracking-wider">
            Finance
          </h2>
          <dl className="text-sm space-y-1">
            {billed && (
              <Row label="Billed">
                {billed}
                {job.billedAt ? ` · ${relativeTime(job.billedAt)}` : ""}
              </Row>
            )}
            {paid && (
              <Row label="Officer pay">
                {paid}
                {job.payRateUnit ? ` · ${job.payRateUnit}` : ""}
                {job.paidAt ? ` · ${relativeTime(job.paidAt)}` : ""}
              </Row>
            )}
          </dl>
        </div>
      )}

      <div className="card p-4 space-y-2">
        <h2 className="font-semibold text-brand-navy text-sm uppercase tracking-wider">
          Notes
        </h2>
        {job.notes ? (
          <p className="text-sm whitespace-pre-wrap text-slate-700">
            {job.notes}
          </p>
        ) : (
          <p className="text-sm text-slate-400 italic">No notes.</p>
        )}
      </div>

      <ActivityHistory events={history} />
    </div>
  );
}

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex gap-2">
      <dt className="text-slate-500 w-28 shrink-0">{label}</dt>
      <dd className="text-slate-800">{children}</dd>
    </div>
  );
}
