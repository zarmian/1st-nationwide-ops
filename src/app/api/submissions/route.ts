import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { parseFields, validatePayload } from "@/lib/formTemplates";
import { notifyAlarmCustomerAck, notifyVisitCompleted } from "@/lib/notifications";
import {
  checkLimit,
  clientKey,
  submissionLimiter,
} from "@/lib/ratelimit";
import {
  applyBillingToVisit,
  applyPayToVisit,
  billForSite,
  durationMinutes,
  jobTypeToRateService,
  payForOfficer,
  snapshotJobFinanceIfNeeded,
} from "@/lib/billing";

const Body = z.object({
  siteId: z.string().min(1),
  jobId: z.string().nullable().optional(),
  patrolVisitId: z.string().uuid().nullable().optional(),
  shiftId: z.string().uuid().nullable().optional(),
  form: z.enum([
    "ALARM_RESPONSE",
    "PATROL",
    "LOCK",
    "UNLOCK",
    "KEY_COLLECTION",
    "KEY_DROPOFF",
    "VPI",
    "ADHOC",
    "SHIFT_CHECK",
  ]),
  formTemplateId: z.string().uuid().nullable().optional(),
  officerNameRaw: z.string().min(1).max(120),
  arrivedAt: z.string().datetime().nullable().optional(),
  departedAt: z.string().datetime().nullable().optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  payload: z.record(z.any()).optional(),
});

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);

  // /submit is intentionally public — gate abuse here.
  if (!session) {
    const limit = await checkLimit(submissionLimiter, clientKey(req));
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Too many submissions — try again in ${limit.retryAfterSeconds}s` },
        {
          status: 429,
          headers: { "Retry-After": String(limit.retryAfterSeconds) },
        },
      );
    }
  }

  const body = await req.json().catch(() => null);
  const parsed = Body.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid form data", issues: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const data = parsed.data;

  // Officer location at submission (browser geolocation). Optional — stamped
  // onto whichever activity this submission completes so it's consistent with
  // the Telegram capture.
  const loc =
    data.lat != null && data.lng != null
      ? { lat: data.lat, lng: data.lng, locatedAt: new Date() }
      : null;

  const site = await prisma.site.findFirst({
    where: { id: data.siteId, active: true },
    select: { id: true },
  });
  if (!site) {
    return NextResponse.json({ error: "Unknown site" }, { status: 400 });
  }

  let payload: Record<string, unknown> = data.payload ?? {};
  let formTemplateId: string | null = data.formTemplateId ?? null;

  if (formTemplateId) {
    const template = await prisma.formTemplate.findUnique({
      where: { id: formTemplateId },
      select: { active: true, jobType: true, fields: true },
    });
    if (!template || !template.active) {
      return NextResponse.json(
        { error: "Form template not found or inactive" },
        { status: 400 },
      );
    }
    if (template.jobType !== null && template.jobType !== data.form) {
      return NextResponse.json(
        { error: "Form template does not match job type" },
        { status: 400 },
      );
    }
    const fields = parseFields(template.fields);
    const result = validatePayload(fields, payload);
    if (!result.ok) {
      return NextResponse.json(
        { error: "Please fix the errors below.", fieldErrors: result.errors },
        { status: 400 },
      );
    }
    payload = result.payload;
  }

  const submitted = await prisma.formSubmission.create({
    data: {
      form: data.form as any,
      formTemplateId,
      siteId: data.siteId,
      jobId: data.jobId ?? null,
      patrolVisitId: data.patrolVisitId ?? null,
      shiftId: data.shiftId ?? null,
      submittedByUserId: session ? (session.user.id) : null,
      officerNameRaw: data.officerNameRaw,
      arrivedAt: data.arrivedAt ? new Date(data.arrivedAt) : null,
      departedAt: data.departedAt ? new Date(data.departedAt) : null,
      payload: payload as any,
    },
    select: { id: true },
  });

  // Every report completes as soon as it's submitted — the owner removed the
  // review step (Dec 2026); patrols, VPIs, lock-ups and unlocks already did.
  // Nothing waits in "Awaiting review": the report is approved, its job
  // completed, billed and its officer paid, and an alarm-response client who
  // opted in gets the "attended" text — all that approving used to do (the
  // never-sent ClientReport stub aside). Reports can still be opened on
  // Admin → Reports.
  await prisma.reportReview.create({
    data: {
      submissionId: submitted.id,
      status: "APPROVED",
      reviewedAt: new Date(),
    },
  });

  // The officer has finished the report — move the Job out of the "live"
  // dispatch view, straight to APPROVED (completed).
  //
  // Map the form's arrivedAt → job.startedAt and departedAt →
  // job.completedAt. The /submit form captures both as the officer's
  // on-site / off-site times; persisting them on the Job means the
  // dispatch detail "Start" + "Completed" fields render the real
  // window the officer worked, not the bare "approved at" timestamp.
  if (data.jobId) {
    const startedAt = data.arrivedAt ? new Date(data.arrivedAt) : null;
    const completedAt =
      data.departedAt ? new Date(data.departedAt) : new Date();
    await prisma.job.updateMany({
      where: {
        id: data.jobId,
        status: { in: ["OPEN", "ASSIGNED", "IN_PROGRESS"] },
      },
      data: {
        status: "APPROVED",
        completedAt,
        // Only overwrite startedAt if the officer actually entered
        // one — preserves a cron-set value if the form left it blank.
        ...(startedAt ? { startedAt } : {}),
        ...(loc ?? {}),
      },
    });

    // Completed — snapshot the officer pay (+ billing) now so the job shows
    // in payroll and Finance.
    await snapshotJobFinanceIfNeeded(data.jobId).catch((e) =>
      console.error("snapshotJobFinanceIfNeeded failed", e),
    );

    // The alarm-response "attended" text for customers who opted in — sent
    // when the report is in, as approving it used to. Deduped per job.
    const done = await prisma.job.findUnique({
      where: { id: data.jobId },
      select: { type: true, customer: { select: { smsAlertsOn: true, contactPhone: true } } },
    });
    if (done?.type === "ALARM_RESPONSE" && done.customer?.smsAlertsOn && done.customer.contactPhone) {
      await notifyAlarmCustomerAck(data.jobId).catch((e) =>
        console.error("notifyAlarmCustomerAck failed", e),
      );
    }
  }

  // If this submission completes a patrol visit, mark it COMPLETED with the
  // departure time (or now). arrivedAt is only set from the form when the
  // visit doesn't already have one — preserves the real "on-site" tap time.
  if (data.patrolVisitId) {
    const visit = await prisma.patrolVisit.findUnique({
      where: { id: data.patrolVisitId },
      select: {
        arrivedAt: true,
        status: true,
        siteId: true,
        officerId: true,
        scheduleDate: true,
        scheduledAt: true,
      },
    });
    const departed = data.departedAt ? new Date(data.departedAt) : new Date();
    const arrived =
      visit?.arrivedAt ??
      (data.arrivedAt ? new Date(data.arrivedAt) : new Date());
    await prisma.patrolVisit.update({
      where: { id: data.patrolVisitId },
      data: {
        status: "COMPLETED",
        departedAt: departed,
        arrivedAt: arrived,
        ...(loc ?? {}),
      },
    });
    if (visit?.status !== "COMPLETED") {
      notifyVisitCompleted(data.patrolVisitId).catch((e) =>
        console.error("notifyVisitCompleted failed", e),
      );
    }
    // Snapshot billing onto the visit. We map the SubmissionForm value back
    // to a RateService — same lookup as for jobs, just from a different
    // source. Best-effort: a missing rate leaves the visit unbilled rather
    // than failing the submission.
    if (visit?.siteId) {
      // Accounting date = the scheduled night, so overnight patrols count in
      // the month they were scheduled for, not the calendar day of check-out.
      const at = visit.scheduleDate ?? visit.scheduledAt;
      const rateService = jobTypeToRateService(data.form);
      const duration = durationMinutes(arrived, departed);
      if (rateService) {
        const billResult = await billForSite(
          visit.siteId,
          rateService,
          duration,
        );
        await applyBillingToVisit(data.patrolVisitId, billResult, at);

        // Officer pay snapshot — only meaningful when we know who attended.
        const attendingOfficerId =
          visit.officerId ??
          (session ? session.user.id : null);
        if (attendingOfficerId) {
          const payResult = await payForOfficer(
            attendingOfficerId,
            rateService,
            duration,
          );
          await applyPayToVisit(data.patrolVisitId, payResult, at);
        }
      }
    }
  }

  // SHIFT_CHECK (and any shift-linked) submission → record where the officer
  // was for this check-in. Last one wins, which is fine for "where they are".
  if (data.shiftId && loc) {
    await prisma.shift
      .update({ where: { id: data.shiftId }, data: loc })
      .catch(() => {});
  }

  return NextResponse.json({ ok: true, id: submitted.id });
}
