import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { answerMatches, conditionProblem, conditionText, visibleKeys } from "./formConditions";
import { FieldsArraySchema, validatePayload, type FieldDef } from "./formTemplates";

// A made-up alarm-response form: police called? → if Yes, the reference and
// time; if No, why not. Damage? → a section of follow-ups.
const form = [
  { key: "police_called", label: "Police called?", type: "tri", required: true },
  { key: "police_ref", label: "Police reference", type: "text", required: true, showIf: { key: "police_called", is: "yes" } },
  { key: "police_time", label: "Time police arrived", type: "time", required: false, showIf: { key: "police_called", is: "yes" } },
  { key: "why_not", label: "Why not?", type: "textarea", required: false, showIf: { key: "police_called", is: "no" } },
  { key: "keys_used", label: "Keys used", type: "checkbox", required: false },
  { key: "key_number", label: "Key number", type: "text", required: false, showIf: { key: "keys_used", is: "ticked" } },
  { key: "outcome", label: "Outcome", type: "select", required: true, options: ["All clear", "Damage found"] },
  { key: "section_1_a", label: "Damage", type: "section", required: false, showIf: { key: "outcome", is: "Damage found" } },
  { key: "damage_where", label: "Where is the damage?", type: "text", required: true },
  { key: "boarded", label: "Boarded up?", type: "tri", required: false },
  { key: "board_firm", label: "Boarding company", type: "text", required: false, showIf: { key: "boarded", is: "yes" } },
  { key: "section_2_b", label: "Sign-off", type: "section", required: false },
  { key: "notes", label: "Notes", type: "textarea", required: false },
] as FieldDef[];

const shown = (values: Record<string, unknown>) => Array.from(visibleKeys(form, values));

describe("which questions show", () => {
  it("nothing answered: only the unconditional questions (an unticked box counts as not ticked)", () => {
    expect(shown({})).toEqual(["police_called", "keys_used", "outcome", "section_2_b", "notes"]);
  });

  it("Yes shows the Yes questions, No the No ones, N/A neither", () => {
    expect(shown({ police_called: 1 })).toEqual(expect.arrayContaining(["police_ref", "police_time"]));
    expect(shown({ police_called: 1 })).not.toContain("why_not");
    expect(shown({ police_called: 0 })).toContain("why_not");
    expect(shown({ police_called: 0 })).not.toContain("police_ref");
    const na = shown({ police_called: 2 });
    expect(na.includes("police_ref") || na.includes("why_not")).toBe(false);
  });

  it("a tick box and a drop-down work the same way", () => {
    expect(shown({ keys_used: true })).toContain("key_number");
    expect(shown({ keys_used: false })).not.toContain("key_number");
    expect(shown({ outcome: "All clear" })).not.toContain("damage_where");
  });

  it("a section's condition shows or hides every question under it, to the next section", () => {
    const s = shown({ outcome: "Damage found" });
    expect(s).toEqual(expect.arrayContaining(["section_1_a", "damage_where", "boarded"]));
    expect(s).toContain("notes"); // the next section isn't affected
    expect(shown({ outcome: "Damage found", boarded: 1 })).toContain("board_firm");
  });

  it("a question depending on a hidden one stays hidden, whatever its answer", () => {
    // "Boarded up?" answered Yes, then the outcome changed to All clear.
    expect(shown({ outcome: "All clear", boarded: 1 })).not.toContain("board_firm");
  });

  it("reads answers the way the form sends them", () => {
    expect(answerMatches("tri", "1", "yes")).toBe(true);
    expect(answerMatches("tri", null, "no")).toBe(false); // unanswered isn't No
    expect(answerMatches("checkbox", undefined, "not_ticked")).toBe(true);
    expect(answerMatches("select", "Damage found", "Damage found")).toBe(true);
  });

  it("describes a condition for the builder", () => {
    expect(conditionText(form, form[1]!.showIf)).toBe("Shown when “Police called?” is Yes");
    expect(conditionText(form, form[5]!.showIf)).toBe("Shown when “Keys used” is Ticked");
  });
});

describe("checking a form's conditions when it's saved", () => {
  it("accepts conditions on earlier Yes/No, tick-box and drop-down questions", () => {
    expect(FieldsArraySchema.safeParse(form).success).toBe(true);
  });

  it("refuses a condition on a later question, a text question, a missing question or an answer it can't have", () => {
    const later = [{ ...form[1]!, showIf: { key: "police_called", is: "yes" } }, form[0]!];
    expect(conditionProblem(later, 0)).toMatch(/only depend on a question above it/);
    const onText = [form[8]!, { ...form[9]!, showIf: { key: "damage_where", is: "yes" } }];
    expect(conditionProblem(onText, 1)).toMatch(/Yes \/ No \/ N\/A, tick-box or drop-down/);
    expect(conditionProblem([form[0]!, { ...form[1]!, showIf: { key: "gone", is: "yes" } }], 1)).toMatch(/isn't on the form any more/);
    expect(conditionProblem([form[0]!, { ...form[1]!, showIf: { key: "police_called", is: "maybe" } }], 1)).toMatch(/Pick one of that question's answers/);
    const res = FieldsArraySchema.safeParse(later);
    expect(res.success).toBe(false);
    expect(!res.success && res.error.issues[0]?.message).toMatch(/“Police reference” — It can only depend on a question above it/);
  });
});

describe("checking an officer's answers", () => {
  it("a required question that's hidden isn't required", () => {
    const res = validatePayload(form, { police_called: 0, outcome: "All clear" });
    expect(res.ok).toBe(true);
  });

  it("a required question that's showing still is", () => {
    const res = validatePayload(form, { police_called: 1, outcome: "Damage found" });
    expect(res.ok).toBe(false);
    expect(!res.ok && Object.keys(res.errors)).toEqual(["police_ref", "damage_where"]);
  });

  it("answers to hidden questions aren't kept (a Yes follow-up after switching to No)", () => {
    const res = validatePayload(form, {
      police_called: 0,
      police_ref: "CAD 1234", // typed before switching to No
      why_not: "Site secure, nothing found",
      outcome: "All clear",
      damage_where: "Rear door", // from before switching to All clear
    });
    expect(res.ok).toBe(true);
    const p = res.ok ? res.payload : {};
    expect(p).toMatchObject({ police_called: 0, why_not: "Site secure, nothing found", outcome: "All clear" });
    expect("police_ref" in p || "damage_where" in p || "police_time" in p).toBe(false);
  });
});
