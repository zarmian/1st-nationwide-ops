/**
 * Adding static shifts and callouts, for the Claude connector (scope
 * `activity:add`, ticked by an admin on the consent screen — the owner's
 * choice, Dec 2026). The work is done by lib/autoAdd.ts, as the office does it
 * in the app; what's added is marked "Auto-added — check it" until someone checks
 * it, nobody is notified, and the history records the admin and the reason
 * ("… (via Claude)").
 *
 * review_static_shifts (read) shows each static site's usual pattern and the
 * shifts it's missing — the check to make before add_static_shift.
 */
import { prisma } from "@/lib/db";
import { parseUkDateTimeLocal } from "@/lib/dates";
import { addCallout, addStaticShift, type CalloutType } from "@/lib/autoAdd";
import { findOfficer } from "./officers";
import { ToolInputError, matchSites, siteLabel, ukIso, type ToolContext } from "./common";

export { reviewStaticShiftsTool } from "./staticShifts";

/** One site for a write: the only (live) match, or an exact name among several. */
async function oneSite(text: string): Promise<{ id: string; label: string }> {
  const m = await matchSites(text, 20);
  if (m.ids.length === 1) return { id: m.ids[0]!, label: m.names[0]! };
  const rows = await prisma.site.findMany({
    where: { id: { in: m.ids } },
    select: { id: true, name: true, code: true, active: true },
  });
  const live = rows.filter((r) => r.active);
  const exact = live.filter((r) => r.name.toLowerCase() === text.trim().toLowerCase());
  const pick = exact.length === 1 ? exact[0] : live.length === 1 ? live[0] : null;
  if (pick) return { id: pick.id, label: siteLabel(pick) };
  throw new ToolInputError(
    `"${text.trim()}" matches several sites (${m.names.slice(0, 8).join("; ")}${m.names.length > 8 ? "; …" : ""}) — give its code or full name.`,
  );
}

function ukTime(text: string, what: string): Date {
  const d = parseUkDateTimeLocal(text.trim());
  if (!d) throw new ToolInputError(`${what}: use YYYY-MM-DDTHH:MM, UK time.`);
  return d;
}

const cleanReason = (r: string) => {
  const reason = r.replace(/\s+/g, " ").trim().slice(0, 280);
  if (!reason) throw new ToolInputError("Say briefly why — it goes in the history.");
  return `${reason} (via Claude)`;
};

export async function addStaticShiftTool(
  ctx: ToolContext,
  input: {
    site: string;
    start: string;
    end: string;
    officer: string;
    type?: "static_guarding" | "dog_handling";
    reason: string;
    alongsideExisting?: boolean;
  },
) {
  const reason = cleanReason(input.reason);
  const site = await oneSite(input.site);
  const officer = await findOfficer(input.officer);
  const res = await addStaticShift({
    siteId: site.id,
    type: input.type === "dog_handling" ? "DOG_HANDLER" : "STATIC_GUARDING",
    start: ukTime(input.start, "start"),
    end: ukTime(input.end, "end"),
    officerId: officer?.id ?? null,
    byUserId: ctx.principal.userId,
    reason,
    alongsideExisting: input.alongsideExisting,
    now: ctx.now,
  });
  if (!res.ok) return { added: false, message: res.error };
  return {
    added: true,
    shiftId: res.id,
    site: site.label,
    from: ukIso(res.start),
    to: ukIso(res.end),
    officer: res.officerName,
    recordedAs: "done (a completed shift), as 'Record a completed shift'",
    billed: res.billed,
    officerPaid: res.paid,
    note: "Marked 'Auto-added — check it' in the app until someone checks it. FastField rounds waiting at the site in that time link to it within about 5 minutes.",
  };
}

const CALLOUT_TYPE: Record<string, CalloutType> = {
  alarm_response: "ALARM_RESPONSE",
  lock: "LOCK",
  unlock: "UNLOCK",
  patrol: "PATROL",
  vpi: "VPI",
  ad_hoc: "ADHOC",
};

export async function addCalloutTool(
  ctx: ToolContext,
  input: {
    site: string;
    type: keyof typeof CALLOUT_TYPE;
    label?: string;
    when: string;
    finished?: string;
    done?: boolean;
    officer: string;
    notes?: string;
    reason: string;
    evenIfSimilar?: boolean;
  },
) {
  const reason = cleanReason(input.reason);
  const site = await oneSite(input.site);
  const officer = await findOfficer(input.officer);
  const done = input.done ?? true;
  const res = await addCallout({
    siteId: site.id,
    type: CALLOUT_TYPE[input.type]!,
    typeLabel: input.label ?? null,
    startedAt: ukTime(input.when, "when"),
    completedAt: input.finished ? ukTime(input.finished, "finished") : null,
    done,
    officerId: officer?.id ?? null,
    notes: input.notes ?? null,
    byUserId: ctx.principal.userId,
    reason,
    evenIfSimilar: input.evenIfSimilar,
    now: ctx.now,
  });
  if (!res.ok) return { added: false, message: res.error, ...(res.similar ? { alreadyThere: res.similar } : {}) };
  return {
    added: true,
    jobId: res.id,
    site: site.label,
    officer: res.officerName,
    status: done ? "done" : res.status === "ASSIGNED" ? "assigned" : "open",
    billed: res.billed,
    officerPaid: res.paid,
    note: "Marked 'Auto-added — check it' in the app until someone checks it. Nobody was notified.",
  };
}
