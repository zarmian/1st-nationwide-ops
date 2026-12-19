import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireStaffPage } from "@/lib/authz";
import { approveReview, rejectReview } from "../_actions";
import { ApproveForm, RejectForm } from "./_components/ReviewActions";
import { formatDateTime, formatUkDateTimeLocal } from "@/lib/dates";
import { PageHeader } from "@/components/PageHeader";
import { FastFieldAnswers } from "@/components/FastFieldAnswers";

export const dynamic = "force-dynamic";

function toDateTimeLocal(d: Date | null): string {
  // YYYY-MM-DDTHH:MM in UK wall-clock for <input type="datetime-local">.
  return formatUkDateTimeLocal(d);
}

function fmt(d: Date | null): string {
  // UK wall-clock, not raw UTC — this used to print the stored UTC string.
  return formatDateTime(d);
}

export default async function ReviewDetailPage({
  params,
}: {
  params: { id: string };
}) {
  const viewer = await requireStaffPage();
  const review = await prisma.reportReview.findUnique({
    where: { id: params.id },
    include: {
      reviewer: { select: { name: true, email: true } },
      submission: {
        include: {
          submittedBy: { select: { name: true, email: true } },
          // Include the site's customer/partner so cron-created site-only
          // jobs (no job.customerId/partnerId) still resolve the account
          // for display + the email contact field.
          site: {
            include: {
              customer: {
                select: { id: true, name: true, contactEmail: true },
              },
              partner: { select: { id: true, name: true } },
            },
          },
          job: {
            include: {
              customer: { select: { id: true, name: true, contactEmail: true } },
              partner: { select: { id: true, name: true } },
            },
          },
          patrolVisit: {
            select: {
              id: true,
              billedAmount: true,
              billedCurrency: true,
              payRateUnit: true,
            },
          },
          fastfieldReport: {
            select: {
              id: true,
              answers: true,
              photoUrls: true,
              submittedAt: true,
              form: { select: { name: true } },
            },
          },
        },
      },
      clientReports: {
        orderBy: { createdAt: "desc" },
      },
    },
  });

  if (!review) notFound();

  const sub = review.submission;
  const job = sub.job;
  // Reportable when there's a customer email to send to. Falls back to
  // the site's customer if the job itself is site-scoped only.
  const reportCustomer = job?.customer ?? sub.site?.customer ?? null;
  const reportable = Boolean(
    job &&
      !job.reportedViaPartnerApp &&
      reportCustomer?.contactEmail,
  );

  const approve = approveReview.bind(null, review.id);
  const reject = rejectReview.bind(null, review.id);

  const isClosed =
    review.status === "APPROVED" ||
    review.status === "EDITED_AND_APPROVED" ||
    review.status === "REJECTED";

  const payload =
    sub.payload && typeof sub.payload === "object" && !Array.isArray(sub.payload)
      ? (sub.payload as Record<string, unknown>)
      : null;

  // Dispatchers use this queue too, but Admin → FastField is admin-only.
  const isAdmin = viewer.role === "ADMIN";

  return (
    <div className="space-y-4 max-w-4xl">
      <PageHeader
        title={`${sub.form.replace(/_/g, " ")} — ${sub.site?.name ?? "Unknown site"}`}
        backHref="/admin/reports"
        backLabel="Back to review queue"
        subtitle={
          <>
            Submitted {fmt(sub.submittedAt)} by{" "}
            {sub.submittedBy?.name ?? sub.officerNameRaw}
            {(() => {
              // The activity this report is for, if any.
              const a = sub.jobId
                ? { href: `/dispatch/${sub.jobId}`, label: "Open the job" }
                : sub.patrolVisitId
                  ? { href: `/patrols/visits/${sub.patrolVisitId}`, label: "Open the patrol visit" }
                  : sub.shiftId
                    ? { href: `/shifts/${sub.shiftId}`, label: "Open the shift" }
                    : null;
              return a ? (
                <>
                  {" · "}
                  <Link
                    href={a.href}
                    className="rounded text-brand-blue-dark hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                  >
                    {a.label} →
                  </Link>
                </>
              ) : null;
            })()}
          </>
        }
        actions={
          <>
            {/* The activity's report for the client (lib/reports/activityReport.ts). */}
            {(sub.jobId || sub.patrolVisitId) && (
              <a
                href={
                  sub.jobId
                    ? `/api/reports/activity/job/${sub.jobId}`
                    : `/api/reports/activity/visit/${sub.patrolVisitId}`
                }
                target="_blank"
                rel="noreferrer"
                className="btn-secondary text-sm"
              >
                Download report (PDF)
              </a>
            )}
            <StatusChip status={review.status} />
          </>
        }
      />

      <div className="grid md:grid-cols-4 gap-4">
        <div className="card p-4">
          <div className="text-xs uppercase tracking-wider text-slate-500 mb-1">
            Site
          </div>
          <div className="font-medium text-brand-navy">
            {sub.site ? (
              <Link href={`/sites/${sub.site.id}`} className="hover:text-brand-blue-dark hover:underline">
                {sub.site.name}
              </Link>
            ) : (
              "—"
            )}
          </div>
          <div className="text-xs text-slate-500">
            {sub.site?.postcodeFormatted}
          </div>
        </div>
        <div className="card p-4">
          {(() => {
            // Cron-created jobs only carry siteId — fall back to the
            // site's customer/partner relations so the card isn't blank.
            const customer = job?.customer ?? sub.site?.customer ?? null;
            const partner = job?.partner ?? sub.site?.partner ?? null;
            const isPartner = !customer && !!partner;
            const display = customer?.name ?? partner?.name ?? "—";
            const email = customer?.contactEmail ?? null;
            return (
              <>
                <div className="text-xs uppercase tracking-wider text-slate-500 mb-1">
                  {isPartner ? "Operated for partner" : "Customer"}
                </div>
                <div className="font-medium text-brand-navy">{display}</div>
                {email && (
                  <div className="text-xs text-slate-500">{email}</div>
                )}
              </>
            );
          })()}
        </div>
        <div className="card p-4">
          <div className="text-xs uppercase tracking-wider text-slate-500 mb-1">
            Times
          </div>
          <div className="text-sm text-slate-700">
            <div>Arrived: {fmt(sub.arrivedAt)}</div>
            <div>Departed: {fmt(sub.departedAt)}</div>
          </div>
        </div>
        <div className="card p-4">
          <div className="text-xs uppercase tracking-wider text-slate-500 mb-1">
            Billed
          </div>
          {sub.patrolVisit?.billedAmount != null ? (
            <>
              <div className="font-medium text-brand-navy">
                {new Intl.NumberFormat("en-GB", {
                  style: "currency",
                  currency: sub.patrolVisit.billedCurrency ?? "GBP",
                  minimumFractionDigits: 2,
                }).format(Number(sub.patrolVisit.billedAmount))}
              </div>
              <div className="text-xs text-slate-500">
                {sub.patrolVisit.payRateUnit?.toLowerCase().replace("_", " ") ?? "—"}
              </div>
            </>
          ) : job?.billedAmount != null ? (
            <>
              <div className="font-medium text-brand-navy">
                {new Intl.NumberFormat("en-GB", {
                  style: "currency",
                  currency: job.billedCurrency ?? "GBP",
                  minimumFractionDigits: 2,
                }).format(Number(job.billedAmount))}
              </div>
              <div className="text-xs text-slate-500">
                {job.payRateUnit?.toLowerCase().replace("_", " ") ?? "—"}
              </div>
            </>
          ) : (
            <div className="text-sm text-slate-400">No rate matched</div>
          )}
        </div>
      </div>

      {sub.fastfieldReport ? (
        <div className="card p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
            <h2 className="font-semibold text-brand-navy">
              FastField report — {sub.fastfieldReport.form.name}
            </h2>
            {isAdmin && (
              <Link
                href={`/admin/fastfield/${sub.fastfieldReport.id}`}
                className="text-sm text-brand-blue-dark hover:underline"
              >
                How it was matched →
              </Link>
            )}
          </div>
          <FastFieldAnswers
            answers={sub.fastfieldReport.answers}
            photoUrls={sub.fastfieldReport.photoUrls}
            sentAt={sub.fastfieldReport.submittedAt}
          />
        </div>
      ) : (
      <div className="card p-5">
        <h2 className="font-semibold text-brand-navy mb-3">Officer payload</h2>
        {payload && Object.keys(payload).length > 0 ? (
          <dl className="grid sm:grid-cols-[160px_1fr] gap-y-2 gap-x-4 text-sm">
            {Object.entries(payload).map(([k, v]) => (
              <FragmentRow key={k} label={k} value={v} />
            ))}
          </dl>
        ) : (
          <p className="text-sm text-slate-500">No payload data submitted.</p>
        )}
      </div>
      )}

      {isClosed ? (
        <ClosedState review={review} />
      ) : (
        <>
          <div className="card p-5">
            <h2 className="font-semibold text-brand-navy mb-1">
              Approve & queue client report
            </h2>
            <p className="text-sm text-slate-500 mb-4">
              Edit anything that's wrong before approving. Edits are recorded
              against the review.
            </p>
            <ApproveForm
              action={approve}
              initialOfficer={sub.officerNameRaw}
              initialArrivedAt={toDateTimeLocal(sub.arrivedAt)}
              initialDepartedAt={toDateTimeLocal(sub.departedAt)}
              reportable={reportable}
              toAddress={
                job?.customer?.contactEmail ??
                sub.site?.customer?.contactEmail ??
                null
              }
            />
          </div>

          <div className="card p-5">
            <h2 className="font-semibold text-brand-navy mb-1">
              Send back for fixing
            </h2>
            <p className="text-sm text-slate-500 mb-4">
              Reject the submission and tell the officer what to fix.
            </p>
            <RejectForm action={reject} />
          </div>
        </>
      )}
    </div>
  );
}

function FragmentRow({ label, value }: { label: string; value: unknown }) {
  const labelEl = (
    <dt className="text-slate-500">{label.replace(/_/g, " ")}</dt>
  );

  if (value === null || value === undefined || value === "") {
    return (
      <>
        {labelEl}
        <dd className="text-slate-400">—</dd>
      </>
    );
  }

  // Tri-state — encoded as 0/1/2 (No/Yes/N/A)
  if (typeof value === "number" && (value === 0 || value === 1 || value === 2)) {
    const triLabels: Record<number, string> = {
      0: "No",
      1: "Yes",
      2: "N/A",
    };
    return (
      <>
        {labelEl}
        <dd className="text-slate-800">{triLabels[value]}</dd>
      </>
    );
  }

  // Signature — single blob URL
  if (typeof value === "string" && /^https:\/\/.+\.(png|jpe?g|webp)/i.test(value)) {
    return (
      <>
        {labelEl}
        <dd>
          <img
            src={value}
            alt="Signature"
            className="max-h-24 border border-slate-200 rounded bg-white p-1"
          />
        </dd>
      </>
    );
  }

  // Multiphoto — array of {url, name?}
  if (Array.isArray(value) && value.every((p) => p && typeof p === "object" && typeof (p as any).url === "string")) {
    const photos = value as { url: string; name?: string | null }[];
    return (
      <>
        {labelEl}
        <dd>
          <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 max-w-md">
            {photos.map((p, i) => (
              <a
                key={p.url}
                href={p.url}
                target="_blank"
                rel="noreferrer"
                className="block aspect-square"
              >
                <img
                  src={p.url}
                  alt={p.name ?? `Photo ${i + 1}`}
                  className="w-full h-full object-cover rounded border border-slate-200"
                />
              </a>
            ))}
          </div>
        </dd>
      </>
    );
  }

  // Location — {lat, lng, accuracy?, capturedAt?}
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as any).lat === "number" &&
    typeof (value as any).lng === "number"
  ) {
    const loc = value as { lat: number; lng: number; accuracy?: number | null };
    const mapsUrl = `https://www.google.com/maps?q=${loc.lat},${loc.lng}`;
    return (
      <>
        {labelEl}
        <dd className="text-slate-800">
          <a
            href={mapsUrl}
            target="_blank"
            rel="noreferrer"
            className="text-brand-blue-dark hover:underline font-mono text-xs"
          >
            {loc.lat.toFixed(6)}, {loc.lng.toFixed(6)}
          </a>
          {loc.accuracy != null && (
            <span className="text-xs text-slate-500 ml-2">
              ±{Math.round(loc.accuracy)}m
            </span>
          )}
        </dd>
      </>
    );
  }

  let display: string;
  if (typeof value === "object") display = JSON.stringify(value);
  else display = String(value);
  return (
    <>
      {labelEl}
      <dd className="text-slate-800 break-words">{display}</dd>
    </>
  );
}

function StatusChip({ status }: { status: string }) {
  if (status === "APPROVED" || status === "EDITED_AND_APPROVED") {
    return <span className="chip-mint">Approved</span>;
  }
  if (status === "REJECTED") return <span className="chip-red">Rejected</span>;
  return <span className="chip-amber">Pending</span>;
}

function ClosedState({
  review,
}: {
  review: {
    status: string;
    reviewedAt: Date | null;
    reviewer: { name: string | null; email: string } | null;
    reviewerNotes: string | null;
    edits: unknown;
    clientReports: { id: string; toAddress: string; status: string; sentAt: Date | null }[];
  };
}) {
  const editsObj =
    review.edits && typeof review.edits === "object" && !Array.isArray(review.edits)
      ? (review.edits as Record<string, { from: unknown; to: unknown }>)
      : null;

  return (
    <div className="card p-5 space-y-3">
      <div className="text-sm text-slate-700">
        {review.status === "REJECTED" ? "Rejected" : "Approved"} by{" "}
        {review.reviewer?.name ?? review.reviewer?.email ?? "system"} on{" "}
        {fmt(review.reviewedAt)}.
      </div>
      {review.reviewerNotes && (
        <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 text-sm text-slate-700">
          <div className="text-xs text-slate-500 mb-0.5">Internal note</div>
          {review.reviewerNotes}
        </div>
      )}
      {editsObj && Object.keys(editsObj).length > 0 && (
        <div>
          <div className="text-xs text-slate-500 mb-1">Edits made</div>
          <ul className="text-sm space-y-1">
            {Object.entries(editsObj).map(([k, v]) => (
              <li key={k}>
                <span className="font-medium">{k}:</span>{" "}
                <span className="text-slate-500">{String(v.from ?? "—")}</span>{" "}
                → <span className="text-slate-800">{String(v.to ?? "—")}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {review.clientReports.length > 0 && (
        <div>
          <div className="text-xs text-slate-500 mb-1">Client reports</div>
          <ul className="text-sm space-y-1">
            {review.clientReports.map((cr) => (
              <li key={cr.id}>
                <span className="chip-slate">{cr.status}</span> {cr.toAddress}
                {cr.sentAt ? ` (sent ${fmt(cr.sentAt)})` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
