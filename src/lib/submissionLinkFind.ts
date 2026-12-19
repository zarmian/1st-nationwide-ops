/**
 * Loads the work near a report from the officer's form and picks the
 * scheduled activity it's for (rules: submissionLink.ts — by place and time,
 * never by the kind of work). Never a partner's
 * work (their officers report in their own app), a cancelled one, or a job
 * that stands for a shift (billed through the shift); missed visits and
 * shifts are kept — the report is the evidence the work was done.
 */
import { prisma } from "@/lib/db";
import {
  MATCH_WINDOW_MIN,
  SHIFT_GRACE_MIN,
  type ActivityCandidate,
  type ShiftCandidate,
} from "@/lib/fastfield";
import { planSubmissionLink, submissionSpan, type SubmissionLink } from "@/lib/submissionLink";

/** Jobs that stand for a shift: billed through the shift, never matched. */
const SHIFT_JOB_TYPES = ["STATIC_GUARDING_SHIFT", "DOG_HANDLER_SHIFT"] as const;
/** How far back a shift the report fits can have started — shifts can be long. */
const SHIFT_REACH_MS = 36 * 3_600_000;

async function activitiesNear(siteId: string, when: Date, windowMin: number): Promise<ActivityCandidate[]> {
  const lo = new Date(when.getTime() - windowMin * 60_000);
  const hi = new Date(when.getTime() + windowMin * 60_000);
  const inWindow = { gte: lo, lte: hi };
  const [jobs, visits] = await Promise.all([
    prisma.job.findMany({
      where: {
        siteId,
        status: { not: "CANCELLED" },
        handledByPartnerId: null,
        // A job made for a patrol visit: the visit itself is the candidate.
        patrolVisitId: null,
        type: { notIn: [...SHIFT_JOB_TYPES] },
        OR: [
          { scheduledFor: inWindow },
          { startedAt: inWindow },
          { completedAt: inWindow },
          { scheduledFor: null, startedAt: null, completedAt: null, createdAt: inWindow },
        ],
      },
      select: {
        id: true,
        type: true,
        scheduledFor: true,
        startedAt: true,
        completedAt: true,
        createdAt: true,
        _count: { select: { formSubmissions: true, fastfieldReports: true } },
      },
      orderBy: { id: "asc" },
      take: 100,
    }),
    prisma.patrolVisit.findMany({
      where: {
        siteId,
        status: { not: "CANCELLED" },
        handledByPartnerId: null,
        OR: [{ scheduledAt: inWindow }, { arrivedAt: inWindow }],
      },
      select: {
        id: true,
        scheduledAt: true,
        arrivedAt: true,
        departedAt: true,
        patrolSchedule: { select: { kind: true } },
        _count: { select: { formSubmissions: true, fastfieldReports: true } },
      },
      orderBy: { id: "asc" },
      take: 100,
    }),
  ]);
  const present = (ds: (Date | null)[]) => ds.filter((d): d is Date => d != null);
  return [
    ...jobs.map((j) => {
      const times = present([j.scheduledFor, j.startedAt, j.completedAt]);
      return {
        kind: "job" as const,
        id: j.id,
        type: j.type,
        times: times.length ? times : [j.createdAt],
        taken: j._count.formSubmissions + j._count.fastfieldReports > 0,
      };
    }),
    ...visits.map((v) => ({
      kind: "visit" as const,
      id: v.id,
      type: v.patrolSchedule?.kind === "VPI" ? "VPI" : "PATROL",
      times: present([v.scheduledAt, v.arrivedAt, v.departedAt]),
      taken: v._count.formSubmissions + v._count.fastfieldReports > 0,
    })),
  ];
}

/** Our static / dog-handler shifts at the site that a report starting at
 *  `from` could fit, with their full window (scheduled or actual). */
async function shiftsNear(siteId: string, from: Date): Promise<ShiftCandidate[]> {
  const range = {
    gte: new Date(from.getTime() - SHIFT_REACH_MS),
    lte: new Date(from.getTime() + SHIFT_GRACE_MIN * 60_000),
  };
  const rows = await prisma.shift.findMany({
    where: {
      siteId,
      handledByPartnerId: null,
      OR: [{ scheduledStartsAt: range }, { actualStartedAt: range }],
    },
    select: {
      id: true,
      officerId: true,
      scheduledStartsAt: true,
      scheduledEndsAt: true,
      actualStartedAt: true,
      actualEndedAt: true,
    },
    orderBy: [{ scheduledStartsAt: "desc" }, { id: "asc" }],
    take: 50,
  });
  return rows.map((s) => ({
    id: s.id,
    officerId: s.officerId,
    start: new Date(Math.min(s.scheduledStartsAt.getTime(), (s.actualStartedAt ?? s.scheduledStartsAt).getTime())),
    end: new Date(Math.max(s.scheduledEndsAt.getTime(), (s.actualEndedAt ?? s.scheduledEndsAt).getTime())),
    scheduled: { start: s.scheduledStartsAt, end: s.scheduledEndsAt },
  }));
}

/** The scheduled activity a report without one is for, or null. The form's
 *  type only rules out shift check-ins (they always come with their shift). */
export async function findSubmissionLink(input: {
  siteId: string;
  formType: string;
  arrivedAt: Date | null;
  departedAt: Date | null;
  officerId: string | null;
  /** When the report was sent — stands in for times not typed (default now). */
  sentAt?: Date;
}): Promise<SubmissionLink | null> {
  if (input.formType === "SHIFT_CHECK") return null;
  const { span, when } = submissionSpan(input.arrivedAt, input.departedAt, input.sentAt ?? new Date());
  const [shifts, near] = await Promise.all([
    shiftsNear(input.siteId, span.from),
    activitiesNear(input.siteId, when, MATCH_WINDOW_MIN),
  ]);
  return planSubmissionLink({ span, when, officerId: input.officerId, shifts, near });
}
