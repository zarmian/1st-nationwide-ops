import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { parseFields, validatePayload } from "@/lib/formTemplates";
import { findSubmissionLink } from "@/lib/submissionLinkFind";
import type { SubmissionLink } from "@/lib/submissionLink";
import { applyReportToActivity } from "@/lib/submissionAttach";
import {
  checkLimit,
  clientKey,
  submissionLimiter,
} from "@/lib/ratelimit";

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
  /** When the phone took that fix — while the report was filled in, which
   *  may be well before it's sent (no signal on site). */
  locatedAt: z.string().datetime().nullable().optional(),
  /** The report form's reference for this report, the same on every try. */
  clientRef: z
    .string()
    .min(8)
    .max(64)
    .regex(/^[A-Za-z0-9-]+$/)
    .nullable()
    .optional(),
  payload: z.record(z.any()).optional(),
});

/** When the phone's fix was taken, if believable — not ahead of now, not
 *  over a week old — else now. */
function fixTime(iso: string | null | undefined, now: Date): Date {
  if (!iso) return now;
  const age = now.getTime() - new Date(iso).getTime();
  if (!Number.isFinite(age) || age < 0 || age > 7 * 24 * 3600_000) return now;
  return new Date(iso);
}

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
      ? { lat: data.lat, lng: data.lng, locatedAt: fixTime(data.locatedAt, new Date()) }
      : null;

  // Sent before, and only the reply was lost (the signal dropped): it's in.
  if (data.clientRef) {
    const before = await prisma.formSubmission.findUnique({
      where: { clientRef: data.clientRef },
      select: { id: true },
    });
    if (before) return NextResponse.json({ ok: true, id: before.id, already: true });
  }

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

  // A report sent without its job, visit or shift goes on the one already
  // scheduled for it, so the two become one activity (owner's request, Dec
  // 2026; rules in lib/submissionLink.ts). Best effort: if the lookup fails
  // the report is still saved, on its own.
  let link: SubmissionLink | null = null;
  if (!data.jobId && !data.patrolVisitId && !data.shiftId) {
    link = await findSubmissionLink({
      siteId: data.siteId,
      formType: data.form,
      arrivedAt: data.arrivedAt ? new Date(data.arrivedAt) : null,
      departedAt: data.departedAt ? new Date(data.departedAt) : null,
      officerId: session?.user.role === "OFFICER" ? session.user.id : null,
    }).catch((e) => {
      console.error("findSubmissionLink failed", e);
      return null;
    });
  }
  const jobId = data.jobId ?? (link?.kind === "job" ? link.id : null);
  const patrolVisitId = data.patrolVisitId ?? (link?.kind === "visit" ? link.id : null);
  const shiftId = data.shiftId ?? (link?.kind === "shift" ? link.id : null);

  let submitted: { id: string };
  try {
    submitted = await prisma.formSubmission.create({
      data: {
        clientRef: data.clientRef ?? null,
        form: data.form as any,
        formTemplateId,
        siteId: data.siteId,
        jobId,
        patrolVisitId,
        shiftId,
        submittedByUserId: session ? (session.user.id) : null,
        officerNameRaw: data.officerNameRaw,
        arrivedAt: data.arrivedAt ? new Date(data.arrivedAt) : null,
        departedAt: data.departedAt ? new Date(data.departedAt) : null,
        payload: payload as any,
      },
      select: { id: true },
    });
  } catch (err) {
    // The same report arriving twice at once: the first one is in.
    if (data.clientRef && err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const first = await prisma.formSubmission.findUnique({
        where: { clientRef: data.clientRef },
        select: { id: true },
      });
      if (first) return NextResponse.json({ ok: true, id: first.id, already: true });
    }
    throw err;
  }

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

  // The job, visit or shift it's on: completed, billed and paid; a matched
  // one also gets a history line saying why (lib/submissionAttach.ts).
  await applyReportToActivity({
    submissionId: submitted.id,
    form: data.form,
    jobId,
    patrolVisitId,
    shiftId,
    link,
    arrivedAt: data.arrivedAt ? new Date(data.arrivedAt) : null,
    departedAt: data.departedAt ? new Date(data.departedAt) : null,
    sentAt: new Date(),
    loc,
    submitterId: session?.user.id ?? null,
    officerId: session?.user.role === "OFFICER" ? session.user.id : null,
    officerNameRaw: data.officerNameRaw,
    notify: true,
    byUserId: session?.user.id ?? null,
  });

  return NextResponse.json({
    ok: true,
    id: submitted.id,
    linked: link ? { kind: link.kind, label: link.label } : null,
  });
}
