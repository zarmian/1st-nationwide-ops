import { describe, expect, it } from "vitest";
import { reportTimes } from "./submissionTimes";

const now = new Date("2026-12-19T21:00:00Z");
const iso = (hhmm: string) => `2026-12-19T${hhmm}:00.000Z`;

describe("reportTimes", () => {
  it("keeps the form's own arrival and departure", () => {
    expect(reportTimes(iso("20:40"), iso("20:55"), now)).toEqual({
      arrivedAt: new Date(iso("20:40")),
      departedAt: new Date(iso("20:55")),
    });
  });
  it("pulls a time from a clock running ahead back to now, within 5 minutes' slack", () => {
    expect(reportTimes(iso("20:40"), iso("21:04"), now).departedAt).toEqual(new Date(iso("21:04")));
    expect(reportTimes(iso("20:40"), iso("21:30"), now).departedAt).toEqual(now);
    expect(reportTimes(iso("22:00"), null, now).arrivedAt).toEqual(now);
  });
  it("never has the departure before the arrival", () => {
    expect(reportTimes(iso("20:40"), iso("20:30"), now).departedAt).toEqual(new Date(iso("20:40")));
  });
  it("leaves out missing or unreadable times", () => {
    expect(reportTimes(null, undefined, now)).toEqual({ arrivedAt: null, departedAt: null });
    expect(reportTimes("not a time", iso("20:55"), now).arrivedAt).toBeNull();
  });
});
