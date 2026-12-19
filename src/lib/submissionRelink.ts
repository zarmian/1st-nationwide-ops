/**
 * Reports from the officer's form still on their own — sent before reports
 * were matched to scheduled work (Dec 2026), or before their job was added
 * (a callout put in after the report) — are tried again by the same rules
 * (submissionLink.ts), so the report and its activity become one (owner,
 * Dec 2026). Run every 15 minutes (api/cron/link-reports) over the last two
 * weeks; a report that still fits nothing stays on its own and is tried
 * again next time. FastField's reports are left to its own robot.
 */
import { prisma } from "@/lib/db";
import { findSubmissionLink } from "@/lib/submissionLinkFind";
import { applyReportToActivity } from "@/lib/submissionAttach";

/** How far back reports on their own are tried. */
export const RELINK_DAYS = 14;
/** Most reports tried per run. */
const RELINK_BATCH = 100;
/** A report linked this long after it came in sends no customer texts. */
const NOTIFY_WITHIN_MS = 2 * 3_600_000;

export type RelinkSummary = { looked: number; linked: number; joined: number; shifts: number };

export async function attachWaitingReports(opts: { now?: Date } = {}): Promise<RelinkSummary> {
  const now = opts.now ?? new Date();
  const out: RelinkSummary = { looked: 0, linked: 0, joined: 0, shifts: 0 };
  const rows = await prisma.formSubmission.findMany({
    where: {
      jobId: null,
      patrolVisitId: null,
      shiftId: null,
      siteId: { not: null },
      form: { not: "SHIFT_CHECK" },
      submittedAt: { gte: new Date(now.getTime() - RELINK_DAYS * 86_400_000) },
      fastfieldReport: { is: null },
    },
    select: {
      id: true,
      siteId: true,
      form: true,
      arrivedAt: true,
      departedAt: true,
      submittedAt: true,
      officerNameRaw: true,
      submittedBy: { select: { id: true, role: true } },
    },
    orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
    take: RELINK_BATCH,
  });

  for (const r of rows) {
    out.looked++;
    try {
      const officerId = r.submittedBy?.role === "OFFICER" ? r.submittedBy.id : null;
      const link = await findSubmissionLink({
        siteId: r.siteId!,
        formType: r.form,
        arrivedAt: r.arrivedAt,
        departedAt: r.departedAt,
        officerId,
        sentAt: r.submittedAt,
      });
      if (!link) continue;
      // Claim it: only a report still on its own is linked (never twice).
      const fk =
        link.kind === "job" ? { jobId: link.id } : link.kind === "visit" ? { patrolVisitId: link.id } : { shiftId: link.id };
      const claimed = await prisma.formSubmission.updateMany({
        where: { id: r.id, jobId: null, patrolVisitId: null, shiftId: null },
        data: fk,
      });
      if (claimed.count !== 1) continue;
      await applyReportToActivity({
        submissionId: r.id,
        form: r.form,
        jobId: link.kind === "job" ? link.id : null,
        patrolVisitId: link.kind === "visit" ? link.id : null,
        shiftId: link.kind === "shift" ? link.id : null,
        link,
        arrivedAt: r.arrivedAt,
        departedAt: r.departedAt,
        sentAt: r.submittedAt,
        // Where the phone was isn't kept on the report itself.
        loc: null,
        submitterId: r.submittedBy?.id ?? null,
        officerId,
        officerNameRaw: r.officerNameRaw,
        notify: now.getTime() - r.submittedAt.getTime() <= NOTIFY_WITHIN_MS,
        byUserId: null,
        later: true,
      });
      if (link.kind === "shift") out.shifts++;
      else if (link.join) out.joined++;
      else out.linked++;
    } catch (e) {
      // One report failing never stops the rest; no report contents logged.
      console.error("attachWaitingReports: report failed", (e as { code?: string })?.code ?? (e as Error)?.name);
    }
  }
  return out;
}
