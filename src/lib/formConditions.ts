/**
 * Conditional questions in the app's own forms (the owner's request, Dec
 * 2026): a question — or a whole section — can be set to show only when an
 * earlier Yes/No, tick-box or drop-down question has a given answer ("If Yes,
 * ask for the police reference; if No, nothing"). No server code here: the
 * officer's form (/submit), the form builder and the server's check all use it.
 *
 *  - A field's `showIf` names an earlier question (`key`) and the answer that
 *    shows it (`is`): "yes" / "no" / "na" for Yes/No/N/A, "ticked" /
 *    "not_ticked" for a tick box, or one of a drop-down's options.
 *  - On a section heading it shows or hides the heading and every question
 *    under it, down to the next section.
 *  - A question depending on one that's hidden is hidden too.
 *  - Hidden questions aren't required, and their answers aren't kept.
 */

export type ShowIf = { key: string; is: string };

/** Question types another question can depend on. */
export const CONTROL_TYPES = ["tri", "checkbox", "select"] as const;

export function isControlType(type: string): boolean {
  return (CONTROL_TYPES as readonly string[]).includes(type);
}

type CondField = { key: string; type: string; label?: string; options?: string[]; showIf?: ShowIf | null };

/** The answers a condition can wait for on a question, for people. */
export function conditionAnswers(field: { type: string; options?: string[] }): { is: string; label: string }[] {
  if (field.type === "tri") {
    return [
      { is: "yes", label: "Yes" },
      { is: "no", label: "No" },
      { is: "na", label: "N/A" },
    ];
  }
  if (field.type === "checkbox") {
    return [
      { is: "ticked", label: "Ticked" },
      { is: "not_ticked", label: "Not ticked" },
    ];
  }
  if (field.type === "select") return (field.options ?? []).map((o) => ({ is: o, label: o }));
  return [];
}

/** Whether an answer is the one a condition waits for. An unanswered
 *  Yes/No/N/A or drop-down matches nothing; an unticked box is "not ticked". */
export function answerMatches(type: string, value: unknown, is: string): boolean {
  if (type === "checkbox") return is === "ticked" ? value === true || value === "true" : !(value === true || value === "true");
  if (value === undefined || value === null || value === "") return false;
  if (type === "tri") {
    const n = Number(value);
    return (is === "yes" && n === 1) || (is === "no" && n === 0) || (is === "na" && n === 2);
  }
  if (type === "select") return String(value) === is;
  return false;
}

/**
 * The keys of the questions (and section headings) showing, given the answers
 * so far. One pass in order: a question shows when its section shows and,
 * with a condition, the question it depends on shows and has that answer.
 */
export function visibleKeys(fields: CondField[], values: Record<string, unknown>): Set<string> {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const shown = new Set<string>();
  let sectionShown = true;
  for (const f of fields) {
    const c = f.showIf;
    const control = c ? byKey.get(c.key) : undefined;
    const own = !c || (!!control && shown.has(control.key) && answerMatches(control.type, values[control.key], c.is));
    if (f.type === "section") {
      sectionShown = own;
      if (own) shown.add(f.key);
      continue;
    }
    if (sectionShown && own) shown.add(f.key);
  }
  return shown;
}

/** "Shown when “Police called?” is Yes" — for the form builder. */
export function conditionText(fields: CondField[], showIf: ShowIf | null | undefined): string | null {
  if (!showIf) return null;
  const control = fields.find((f) => f.key === showIf.key);
  if (!control) return null;
  const answer = conditionAnswers(control).find((a) => a.is === showIf.is)?.label ?? showIf.is;
  return `Shown when “${control.label || control.key}” is ${answer}`;
}

/**
 * What's wrong with a field's condition, or null: it must depend on an
 * earlier Yes/No, tick-box or drop-down question, with one of its answers.
 */
export function conditionProblem(fields: CondField[], index: number): string | null {
  const c = fields[index]?.showIf;
  if (!c) return null;
  const at = fields.findIndex((f) => f.key === c.key && f.type !== "section");
  if (at < 0) return "It depends on a question that isn't on the form any more — pick another.";
  if (at >= index) return "It can only depend on a question above it — move it below that question.";
  const control = fields[at]!;
  if (!isControlType(control.type)) return "It can only depend on a Yes / No / N/A, tick-box or drop-down question.";
  if (!conditionAnswers(control).some((a) => a.is === c.is)) return "Pick one of that question's answers.";
  return null;
}
