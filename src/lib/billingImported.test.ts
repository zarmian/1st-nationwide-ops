import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { BILLED_ELSEWHERE_JOB_TYPES, fillImportedFinance } from "./billing";

/** A fake database: the first job lookup is fillImportedFinance's own check;
 *  any later one is fillJobFinance's (returns nothing → nothing to fill). */
function fakeDb(job: Record<string, unknown> | null) {
  const findUnique = vi.fn().mockResolvedValueOnce(job).mockResolvedValue(null);
  return { db: { job: { findUnique } } as never, findUnique };
}

const done = { status: "APPROVED", possibleDuplicate: false, type: "ALARM_RESPONSE", patrolVisitId: null };

describe("fillImportedFinance", () => {
  it("goes on to bill a finished partner job", async () => {
    const { db, findUnique } = fakeDb(done);
    expect(await fillImportedFinance("job", "j1", db)).toEqual({ billed: false, paid: false });
    expect(findUnique).toHaveBeenCalledTimes(2); // its check, then fillJobFinance
  });

  const cases: [string, Record<string, unknown> | null][] = [
    ["a possible duplicate (its twin may be billed)", { ...done, possibleDuplicate: true }],
    ["a cancelled job", { ...done, status: "CANCELLED" }],
    ["a job tied to a patrol visit (the visit is billed)", { ...done, patrolVisitId: "v1" }],
    ...BILLED_ELSEWHERE_JOB_TYPES.map(
      (type): [string, Record<string, unknown>] => [`a ${type} job (the shift is billed)`, { ...done, type }],
    ),
    ["a job that isn't there", null],
  ];
  it.each(cases)("never bills %s", async (_what, job) => {
    const { db, findUnique } = fakeDb(job);
    expect(await fillImportedFinance("job", "j1", db)).toEqual({ billed: false, paid: false });
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it("never throws — a database error is logged by code only", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = { job: { findUnique: vi.fn().mockRejectedValue(Object.assign(new Error("boom"), { code: "P1001" })) } } as never;
    expect(await fillImportedFinance("job", "j1", db)).toEqual({ billed: false, paid: false });
    expect(err).toHaveBeenCalledWith("Partner import billing failed:", "P1001");
    err.mockRestore();
  });
});
