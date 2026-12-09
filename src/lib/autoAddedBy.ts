/**
 * Who added a shift or callout automatically (Job / Shift `autoAddedBy`) —
 * no server code here, so pages and client components can use it.
 */
export const AUTO_ADDED_BY_CLAUDE = "claude";
export const AUTO_ADDED_BY_CHECK = "shift-check";
export type AutoAddedBy = typeof AUTO_ADDED_BY_CLAUDE | typeof AUTO_ADDED_BY_CHECK;

/** Who added it, for people: "Claude", "the 9am check". */
export function autoAddedByText(by: string): string {
  return by === AUTO_ADDED_BY_CLAUDE ? "Claude" : by === AUTO_ADDED_BY_CHECK ? "the 9am check" : by;
}
