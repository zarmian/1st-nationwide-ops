import { AUTO_ADDED_BY_CHECK, AUTO_ADDED_BY_CLAUDE, autoAddedByText } from "@/lib/autoAddedBy";

/**
 * "Auto-added — check it" — on a shift or callout added automatically, by the
 * 9am static-shift check or the Claude connector (lib/autoAdd.ts). Amber until
 * someone checks it ("Looks right", or records the shift by hand), then a
 * plain "Auto-added" note.
 */
export function AutoAddedBadge({
  by,
  checkedAt,
  className = "",
}: {
  by: string | null | undefined;
  checkedAt?: Date | null;
  className?: string;
}) {
  if (!by) return null;
  const who = autoAddedByText(by);
  const how =
    by === AUTO_ADDED_BY_CHECK
      ? "by the 9am check, from FastField rounds with no shift recorded"
      : by === AUTO_ADDED_BY_CLAUDE
        ? "by Claude, on an admin's say-so"
        : `by ${who}`;
  return checkedAt ? (
    <span className={`chip-slate ${className}`} title={`Added automatically ${how}, and checked since.`}>
      Auto-added
    </span>
  ) : (
    <span
      className={`chip-amber ${className}`}
      title={`Added automatically ${how}. Check it's right, then press "Looks right" on its page.`}
    >
      Auto-added — check it
    </span>
  );
}
