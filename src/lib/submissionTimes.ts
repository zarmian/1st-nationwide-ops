/** How far ahead of us a phone's clock may run before its times are pulled back. */
const CLOCK_SLACK_MS = 5 * 60_000;

/**
 * A report's arrival (when the officer opened the form) and departure (when
 * Submit was pressed) — set by the form itself, never typed (owner, Dec
 * 2026). Neither may be in the future beyond a phone clock's slack (it's
 * pulled back to now), and the departure is never before the arrival.
 * Unreadable times are left out.
 */
export function reportTimes(
  arrivedIso: string | null | undefined,
  departedIso: string | null | undefined,
  now: Date,
): { arrivedAt: Date | null; departedAt: Date | null } {
  const at = (iso: string | null | undefined): Date | null => {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    return d.getTime() > now.getTime() + CLOCK_SLACK_MS ? now : d;
  };
  const arrivedAt = at(arrivedIso);
  let departedAt = at(departedIso);
  if (arrivedAt && departedAt && departedAt.getTime() < arrivedAt.getTime()) departedAt = arrivedAt;
  return { arrivedAt, departedAt };
}
