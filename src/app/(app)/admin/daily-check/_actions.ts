"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/authz";
import { fail, ok, okVoid, type ActionResult } from "@/lib/actionResult";
import { getDailyCheckSettings, recipientsFrom, runDailyCheck } from "@/lib/dailyCheck";
import { emailSender, isEmailConfigured, sendEmail } from "@/lib/email";
import { isUuid } from "@/lib/clientPreview";
import { setActivityOfficer } from "@/lib/officerAssignment";
import { runStaticShiftCheck } from "@/lib/staticShiftCheck";

/**
 * "Change to …" / "Undo" on a callout the daily check listed: put the officer
 * on the job (or take them off) — only while its officer is still the one
 * the page showed. Pay and history follow (setActivityOfficer).
 */
export async function setCalloutOfficer(input: {
  jobId: string;
  officerId: string | null;
  expectCurrent: string | null;
}): Promise<ActionResult<{ message: string }>> {
  const me = await requireAdmin();
  const { jobId, officerId, expectCurrent } = input;
  if (!isUuid(jobId) || (officerId && !isUuid(officerId)) || (expectCurrent && !isUuid(expectCurrent))) {
    return fail("That doesn't look right — refresh the page and try again.");
  }
  const res = await setActivityOfficer({
    kind: "job",
    id: jobId,
    officerId,
    byUserId: me.id,
    source: "office",
    reason: "From the daily check",
    expectCurrent,
  });
  if (!res.ok) return fail(res.error);
  revalidatePath("/admin/daily-check");
  return ok({
    message: !res.changed
      ? "Nothing to change — it's already like that."
      : res.to
        ? `Now on ${res.to.name}${res.payRecalculated ? "; their pay for it is worked out" : ""}.`
        : `${res.from?.name ?? "The officer"} taken off it.`,
  });
}

const Settings = z.object({
  enabled: z.boolean(),
  recipients: z.string().trim().max(500),
});

/** Whether the morning check is emailed, and to whom. */
export async function saveDailyCheckSettings(input: {
  enabled: boolean;
  recipients: string;
}): Promise<ActionResult> {
  await requireAdmin();
  const parsed = Settings.safeParse(input);
  if (!parsed.success) return fail("Those settings don't look right.");
  const { enabled, recipients } = parsed.data;
  const typed = recipients.split(/[,;\s]+/).filter(Boolean);
  if (typed.length && recipientsFrom(recipients).length !== typed.length) {
    return fail("One of the email addresses doesn't look right.");
  }
  await prisma.dailyCheckSettings.upsert({
    where: { id: 1 },
    create: { id: 1, enabled, recipients: recipients || null },
    update: { enabled, recipients: recipients || null },
  });
  revalidatePath("/admin/daily-check");
  return okVoid();
}

/** Run the check now (no email; the morning run's span isn't moved). */
export async function runDailyCheckNow(): Promise<ActionResult<{ id: string; total: number }>> {
  await requireAdmin();
  try {
    const res = await runDailyCheck({ trigger: "manual", email: false });
    revalidatePath("/admin/daily-check");
    return ok({ id: res.id, total: res.counts.total });
  } catch (e: any) {
    console.error("Daily check (run now) failed:", e?.code ?? e?.name ?? "error");
    return fail("The check didn't finish — try again in a minute.");
  }
}

/** The 9am static-shift check on or off. */
export async function saveStaticShiftsOn(on: boolean): Promise<ActionResult> {
  await requireAdmin();
  if (typeof on !== "boolean") return fail("That setting doesn't look right.");
  await prisma.dailyCheckSettings.upsert({
    where: { id: 1 },
    create: { id: 1, staticShiftsOn: on },
    update: { staticShiftsOn: on },
  });
  revalidatePath("/admin/daily-check");
  return okVoid();
}

/** Run the static-shift check now: it adds the shifts it's sure of, as at 9am. */
export async function runStaticShiftsNow(): Promise<ActionResult<{ added: number; notAdded: number }>> {
  const me = await requireAdmin();
  try {
    const run = await runStaticShiftCheck({ trigger: "manual", byUserId: me.id });
    revalidatePath("/admin/daily-check");
    revalidatePath("/shifts");
    revalidatePath("/activities");
    return ok({ added: run.added.length, notAdded: run.notAdded.length });
  } catch (e: any) {
    console.error("Static-shift check (run now) failed:", e?.code ?? e?.name ?? "error");
    return fail("The check didn't finish — try again in a minute.");
  }
}

/** "Send a test email": a short email to the daily check's recipients (else
 *  the admin email), to see email working end to end. */
export async function sendTestEmail(): Promise<ActionResult<{ to: string }>> {
  await requireAdmin();
  if (!isEmailConfigured()) return fail("Email isn't set up yet — add the mailbox settings in Vercel, then redeploy.");
  const settings = await getDailyCheckSettings();
  const to = recipientsFrom(settings.recipients);
  if (!to.length) return fail("There's nobody to send it to — add an address under “Send it to”.");
  const from = emailSender();
  const res = await sendEmail({
    to,
    subject: "Test email from 1st Nationwide Ops",
    html: `<p>This is a test email from the 1st Nationwide Ops app.</p><p>If you're reading it, email is working: daily reports, invoices, payslips and the morning check can be sent${from ? ` from ${from.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]!)}` : ""}.</p>`,
    text: `This is a test email from the 1st Nationwide Ops app. If you're reading it, email is working${from ? ` (sent from ${from})` : ""}.`,
  });
  if (!res.ok) return fail(`It didn't send: ${res.error}`);
  return ok({ to: to.join(", ") });
}
