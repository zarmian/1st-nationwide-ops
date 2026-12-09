import { describe, expect, it } from "vitest";
import { describePattern, expectedShifts, learnPattern, missingShifts, type PastShift } from "./staticShiftPattern";

// Made-up officers.
const WES = "wes-id";
const SAM = "sam-id";

/** A shift starting at UK 19:00 on `day` (GMT in winter) lasting `hours`. */
function night(day: string, officerId: string | null = WES, hours = 12, startUtc = "19:00"): PastShift {
  const start = new Date(`${day}T${startUtc}:00Z`);
  return { start, end: new Date(start.getTime() + hours * 3_600_000), officerId };
}
const days = (from: string, n: number) =>
  Array.from({ length: n }, (_, i) => new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));

describe("learnPattern", () => {
  it("learns a site guarded every night, 19:00–07:00, mostly by one officer", () => {
    const shifts = days("2026-11-02", 35).map((d, i) => night(d, i % 5 === 0 ? SAM : WES));
    const p = learnPattern(shifts, new Date("2026-12-07T00:00:00Z"));
    expect(p).toHaveLength(7);
    expect(p.every((d) => d.startHHMM === "19:00" && d.hours === 12)).toBe(true);
    expect(p[0]).toMatchObject({ weekdayName: "Monday", seen: 5, of: 5, officerId: WES });
    expect(describePattern(p)).toBe("every day 19:00–07:00 (12 h)");
  });

  it("learns weekends only, and leaves out a one-off weekday", () => {
    const weekend = days("2026-11-02", 35).filter((d) => [0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()));
    const shifts = [...weekend.map((d) => night(d, WES, 10, "20:00")), night("2026-11-11")]; // one Wednesday
    const p = learnPattern(shifts, new Date("2026-12-07T00:00:00Z"));
    expect(p.map((d) => d.weekdayName)).toEqual(["Saturday", "Sunday"]);
    expect(describePattern(p)).toBe("Sat, Sun 20:00–06:00 (10 h)");
  });

  it("reads start times on the UK clock across the clock change", () => {
    // 19:00 UK is 18:00 UTC in October (BST) and 19:00 UTC in November (GMT).
    const bst = days("2026-10-05", 14).map((d) => night(d, WES, 12, "18:00"));
    const gmt = days("2026-11-02", 14).map((d) => night(d, WES, 12, "19:00"));
    const p = learnPattern([...bst, ...gmt], new Date("2026-11-16T00:00:00Z"));
    expect(p.every((d) => d.startHHMM === "19:00")).toBe(true);
  });

  it("knows nothing without shifts", () => {
    expect(learnPattern([], new Date("2026-12-07T00:00:00Z"))).toEqual([]);
    expect(describePattern([])).toBe("no regular pattern yet");
  });
});

describe("missing shifts", () => {
  const p = learnPattern(days("2026-11-02", 35).map((d) => night(d)), new Date("2026-12-07T00:00:00Z"));

  it("expects each patterned day's shift on the UK clock", () => {
    const [e] = expectedShifts(p, ["2026-12-08"]);
    expect(e!.start.toISOString()).toBe("2026-12-08T19:00:00.000Z");
    expect(e!.end.toISOString()).toBe("2026-12-09T07:00:00.000Z");
  });

  it("finds the nights nothing on the system covers", () => {
    const expected = expectedShifts(p, ["2026-12-07", "2026-12-08", "2026-12-09"]);
    const existing = [night("2026-12-07"), { start: new Date("2026-12-09T22:00:00Z"), end: new Date("2026-12-10T06:00:00Z") }];
    expect(missingShifts(expected, existing).map((m) => m.day)).toEqual(["2026-12-08"]);
  });
});
