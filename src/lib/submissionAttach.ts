/**
 * What an officer's report does to the activity it's on — the job, patrol
 * visit or shift — once it's saved with that link: the work is completed,
 * billed and its officer paid, as approving a report used to do. Shared by
 * the report form's POST (api/submissions) and the pass that attaches
 * reports still on their own to scheduled work found later
 * (submissionRelink.ts), so a report linked a little later counts the same.
 */
import { prisma } from "@/lib/db";
import { logActivity } from "@/lib/audit";
import { notifyAlarmCustomerAck, notifyVisitCompleted } from "@/lib/notifications";
import {
  applyBillingToVisit,
  applyPayToVisit,
  billForSite,
  durationMinutes,
  jobTypeToRateService,
  payForOfficer,
  snapshotJobFinanceIfNeeded,
  snapshotVisitFinanceIfNeeded,
} from "@/lib/billing";
import type { SubmissionLink } from "@/lib/submissionLink";

export type ReportOnActivity = {
  submissionId: string;
  /** SubmissionForm — prices a visit the report was sent from (prefilled). */
  form: string;
  jobId: string | null;
  patrolVisitId: string | null;
  shiftId: string | null;
  /** Set when the activity was matched (not chosen on the form). */
  link: SubmissionLink | null;
  arrivedAt: Date | null;
  departedAt: Date | null;
  /** When the report was sent: stands in for a departure not typed. */
  sentAt: Date;
  /** Where the phone was, when the report carries it. */
  loc: { lat: number; lng: number; locatedAt: Date } | null;
  /** The signed-in user who sent it (any role) — pays a visit sent from
   *  itself when the visit has no officer, as before. */
  submitterId: string | null;
  /** The signed-in officer (role OFFICER only) who sent it — goes on
   *  matched work that has nobody on it. */
  officerId: string | null;
  officerNameRaw: string;
  /** Customer texts / emails ("attended", "visit done"): off for a report
   *  linked long after it came in. */
  notify: boolean;
  /** Who the history line is by (the sender, or nobody for the pass). */
  byUserId: string | null;
  /** "Linked later" on the history line, for the pass. */
  later?: boolean;
};

export async function applyReportToActivity(r: ReportOnActivity): Promise<void> {
  const { link, jobId, patrolVisitId, shiftId, loc } = r;
  // Joining work that already has a report: link only — it's already done,
  // billed and paid, so nothing on it changes.
  const joinOnly = link != null && link.kind !== "shift" && link.join;
  // The signed-in officer who did it goes on matched work that has nobody
  // on it, so their pay is worked out (never office staff).
  const linkOfficerId = link && !joinOnly ? r.officerId : null;

  if (jobId && link?.kind === "job" && linkOfficerId) {
    const j = await prisma.job.findUnique({
      where: { id: jobId },
      select: { assignedToUserId: true, handledByPartnerId: true, responderType: true },
    });
    if (j && !j.assignedToUserId && !j.handledByPartnerId) {
      await prisma.job.update({
        where: { id: jobId },
        data: {
          assignedToUserId: linkOfficerId,
          ...(j.responderType == null ? { responderType: "INTERNAL_OFFICER" as const } : {}),
        },
      });
    }
  }

  // The job is done: straight to APPROVED (completed), with the officer's
  // on-site / off-site times from the form (arrivedAt → startedAt only when
  // typed, so a cron-set value isn't wiped).
  if (jobId && !joinOnly) {
    await prisma.job.updateMany({
      where: { id: jobId, status: { in: ["OPEN", "ASSIGNED", "IN_PROGRESS"] } },
      data: {
        status: "APPROVED",
        completedAt: r.departedAt ?? r.sentAt,
        ...(r.arrivedAt ? { startedAt: r.arrivedAt } : {}),
        ...(loc ?? {}),
      },
    });
    // Completed — officer pay and billing now, so it shows in payroll and Finance.
    await snapshotJobFinanceIfNeeded(jobId).catch((e) => console.error("snapshotJobFinanceIfNeeded failed", e));
    // The alarm-response "attended" text for customers who opted in. Deduped per job.
    if (r.notify) {
      const done = await prisma.job.findUnique({
        where: { id: jobId },
        select: { type: true, customer: { select: { smsAlertsOn: true, contactPhone: true } } },
      });
      if (done?.type === "ALARM_RESPONSE" && done.customer?.smsAlertsOn && done.customer.contactPhone) {
        await notifyAlarmCustomerAck(jobId).catch((e) => console.error("notifyAlarmCustomerAck failed", e));
      }
    }
  }

  // The visit is done. arrivedAt only from the form when the visit has none
  // (keeps the real on-site tap). A matched visit already completed keeps
  // its own departure too.
  if (patrolVisitId && !joinOnly) {
    const visit = await prisma.patrolVisit.findUnique({
      where: { id: patrolVisitId },
      select: {
        arrivedAt: true,
        departedAt: true,
        status: true,
        siteId: true,
        officerId: true,
        scheduleDate: true,
        scheduledAt: true,
      },
    });
    const matched = link?.kind === "visit";
    const departed =
      matched && visit?.status === "COMPLETED" && visit.departedAt ? visit.departedAt : r.departedAt ?? r.sentAt;
    const arrived = visit?.arrivedAt ?? r.arrivedAt ?? r.sentAt;
    await prisma.patrolVisit.update({
      where: { id: patrolVisitId },
      data: {
        status: "COMPLETED",
        departedAt: departed,
        arrivedAt: arrived,
        ...(loc ?? {}),
        ...(matched && !visit?.officerId && linkOfficerId ? { officerId: linkOfficerId } : {}),
      },
    });
    if (visit?.status !== "COMPLETED" && r.notify) {
      notifyVisitCompleted(patrolVisitId).catch((e) => console.error("notifyVisitCompleted failed", e));
    }
    if (matched) {
      // A matched visit is billed and paid by its own kind (a VPI
      // schedule's as a VPI), as any completed visit is.
      await snapshotVisitFinanceIfNeeded(patrolVisitId).catch((e) =>
        console.error("snapshotVisitFinanceIfNeeded failed", e),
      );
    } else if (visit?.siteId) {
      // Sent from the visit itself: priced from the form's type. Accounting
      // date = the scheduled night, so overnight patrols count in the month
      // they were scheduled for. A missing rate leaves it unbilled.
      const at = visit.scheduleDate ?? visit.scheduledAt;
      const rateService = jobTypeToRateService(r.form);
      const duration = durationMinutes(arrived, departed);
      if (rateService) {
        const billResult = await billForSite(visit.siteId, rateService, duration);
        await applyBillingToVisit(patrolVisitId, billResult, at);
        const attendingOfficerId = visit.officerId ?? r.submitterId;
        if (attendingOfficerId) {
          const payResult = await payForOfficer(attendingOfficerId, rateService, duration);
          await applyPayToVisit(patrolVisitId, payResult, at);
        }
      }
    }
  }

  // A shift check-in / round: where the officer was (last one wins).
  if (shiftId && loc) {
    await prisma.shift.update({ where: { id: shiftId }, data: loc }).catch(() => {});
  }

  // Say on the activity's history why the report went on it.
  if (link) {
    await logActivity({
      entity: link.kind === "job" ? "Job" : link.kind === "visit" ? "PatrolVisit" : "Shift",
      entityId: link.id,
      action: "report_linked",
      userId: r.byUserId,
      diff: {
        submissionId: r.submissionId,
        officer: r.officerNameRaw,
        note: r.later ? `${link.note} (Linked after the report came in.)` : link.note,
        ...(linkOfficerId ? { officerSet: linkOfficerId } : {}),
      },
    }).catch((e) => console.error("logActivity (report_linked) failed", e));
  }
}
