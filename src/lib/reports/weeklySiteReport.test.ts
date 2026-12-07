import { describe, expect, it, vi } from "vitest";

// The loader's database is not used by these pure helpers.
vi.mock("@/lib/db", () => ({ prisma: {} }));

import {
  addDays,
  dayLabel,
  dayTimeText,
  groupWeek,
  mondayOf,
  parseYmd,
  periodFrom,
  periodFromParams,
  periodQuery,
  shiftPeriod,
  storedSiteOf,
  ukDayOf,
  weekLabel,
  weekOf,
  ymd,
  type WeeklyItem,
} from "./weeklySiteReport";

const day = (s: string) => parseYmd(s)!;
const at = (iso: string) => new Date(iso);

function item(id: string, from: string, to = from): WeeklyItem {
  return {
    id,
    ref: id.slice(0, 8).toUpperCase(),
    formName: "Site Patrol Form",
    span: { from: at(from), to: at(to) },
    timeText: "",
    officer: null,
    summary: null,
    status: "LINKED",
    submittedAt: at(to),
    answers: [],
    photoUrls: [],
    signatureUrl: null,
  };
}

describe("dates", () => {
  it("reads only real calendar dates", () => {
    expect(parseYmd("2026-11-23")).toEqual({ year: 2026, month: 11, day: 23 });
    expect(parseYmd("2026-02-30")).toBeNull();
    expect(parseYmd("23/11/2026")).toBeNull();
    expect(parseYmd(undefined)).toBeNull();
  });

  it("adds days across months and years", () => {
    expect(ymd(addDays(day("2026-11-30"), 1))).toBe("2026-12-01");
    expect(ymd(addDays(day("2026-12-28"), 7))).toBe("2027-01-04");
    expect(ymd(addDays(day("2026-03-01"), -1))).toBe("2026-02-28");
  });

  it("finds the Monday of any day's week (weeks run Monday to Sunday)", () => {
    expect(ymd(mondayOf(day("2026-11-23")))).toBe("2026-11-23"); // Monday
    expect(ymd(mondayOf(day("2026-11-25")))).toBe("2026-11-23"); // Wednesday
    expect(ymd(mondayOf(day("2026-11-29")))).toBe("2026-11-23"); // Sunday
    expect(ymd(mondayOf(day("2026-11-30")))).toBe("2026-11-30"); // next Monday
    expect(ymd(mondayOf(day("2027-01-01")))).toBe("2026-12-28"); // across the year
  });

  it("takes the UK day of a moment, not the UTC day", () => {
    // 23:30 UK in summer is 22:30 UTC — still the same UK day.
    expect(ymd(ukDayOf(at("2026-07-06T22:30:00Z")))).toBe("2026-07-06");
    expect(ymd(ukDayOf(at("2026-07-06T23:30:00Z")))).toBe("2026-07-07");
  });
});

describe("weekOf", () => {
  it("runs from Monday 00:00 UK to the next Monday 00:00 UK", () => {
    const w = weekOf(day("2026-11-26"));
    expect(w.days.map(ymd)).toEqual([
      "2026-11-23",
      "2026-11-24",
      "2026-11-25",
      "2026-11-26",
      "2026-11-27",
      "2026-11-28",
      "2026-11-29",
    ]);
    expect(w.start.toISOString()).toBe("2026-11-23T00:00:00.000Z"); // GMT
    expect(w.end.toISOString()).toBe("2026-11-30T00:00:00.000Z");
  });

  it("keeps whole UK days in the weeks the clocks change", () => {
    // Clocks go back on Sunday 25 October 2026: that week is an hour longer.
    const autumn = weekOf(day("2026-10-21"));
    expect(autumn.start.toISOString()).toBe("2026-10-18T23:00:00.000Z"); // Mon 00:00 BST
    expect(autumn.end.toISOString()).toBe("2026-10-26T00:00:00.000Z"); // Mon 00:00 GMT
    expect((autumn.end.getTime() - autumn.start.getTime()) / 3_600_000).toBe(169);
    // Clocks go forward on Sunday 29 March 2026: an hour shorter.
    const spring = weekOf(day("2026-03-25"));
    expect(spring.start.toISOString()).toBe("2026-03-23T00:00:00.000Z");
    expect(spring.end.toISOString()).toBe("2026-03-29T23:00:00.000Z");
    expect((spring.end.getTime() - spring.start.getTime()) / 3_600_000).toBe(167);
  });

  it("labels days and weeks the UK way", () => {
    expect(dayLabel(day("2026-11-23"))).toBe("Monday 23 November 2026");
    expect(weekLabel(weekOf(day("2026-11-23")))).toBe("Monday 23 – Sunday 29 November 2026");
    expect(weekLabel(weekOf(day("2026-12-01")))).toBe("Monday 30 November – Sunday 6 December 2026");
    expect(weekLabel(weekOf(day("2026-12-30")))).toBe("Monday 28 December 2026 – Sunday 3 January 2027");
  });
});

describe("a start date and the next 8 days", () => {
  it("covers 27 November to 5 December", () => {
    const p = periodFrom(day("2026-11-27"));
    expect(p.kind).toBe("custom");
    expect(p.days.map(ymd)).toEqual([
      "2026-11-27",
      "2026-11-28",
      "2026-11-29",
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
    ]);
    expect(p.start.toISOString()).toBe("2026-11-27T00:00:00.000Z");
    expect(p.end.toISOString()).toBe("2026-12-06T00:00:00.000Z");
    expect(weekLabel(p)).toBe("Friday 27 November – Saturday 5 December 2026");
  });

  it("reads the period from the page's address", () => {
    const now = at("2026-12-07T12:00:00Z");
    const custom = periodFromParams({ period: "from", date: "2026-11-27" }, now);
    expect([custom.kind, ymd(custom.first), custom.days.length]).toEqual(["custom", "2026-11-27", 9]);
    expect(ymd(periodFromParams({ date: "2026-11-27" }, now).first)).toBe("2026-11-23"); // its week
    expect(ymd(periodFromParams({ week: "2026-11-27" }, now).first)).toBe("2026-11-23"); // older links
    expect(ymd(periodFromParams({}, now).first)).toBe("2026-12-07"); // this week
    expect(ymd(periodFromParams({ period: "from", date: "not a date" }, now).first)).toBe("2026-12-07");
  });

  it("links and steps to the periods next to it", () => {
    const p = periodFrom(day("2026-11-27"));
    expect(periodQuery(p)).toBe("period=from&date=2026-11-27");
    expect(periodQuery(weekOf(day("2026-11-27")))).toBe("date=2026-11-23");
    expect(ymd(shiftPeriod(p, 1).first)).toBe("2026-12-06");
    expect(ymd(shiftPeriod(p, -1).first)).toBe("2026-11-18");
    expect(ymd(shiftPeriod(weekOf(day("2026-11-27")), -1).first)).toBe("2026-11-16");
  });
});

describe("dayTimeText", () => {
  it("shows the typed time, or from–to", () => {
    expect(dayTimeText({ from: at("2026-11-23T21:05:00Z"), to: at("2026-11-23T21:05:00Z") })).toBe("21:05");
    expect(dayTimeText({ from: at("2026-11-23T21:05:00Z"), to: at("2026-11-23T21:20:00Z") })).toBe(
      "21:05–21:20",
    );
  });

  it("says when a report runs past midnight", () => {
    expect(dayTimeText({ from: at("2026-11-23T23:50:00Z"), to: at("2026-11-24T00:10:00Z") })).toBe(
      "23:50–00:10 (next day)",
    );
  });

  it("uses UK time in summer", () => {
    expect(dayTimeText({ from: at("2026-07-06T20:00:00Z"), to: at("2026-07-06T20:15:00Z") })).toBe(
      "21:00–21:15",
    );
  });
});

describe("storedSiteOf", () => {
  it("is the activity's site when the report is on one", () => {
    expect(storedSiteOf({ siteId: "matched", attached: true, activitySiteId: "activity" })).toBe("activity");
  });

  it("falls back to the robot's match when the activity has no site", () => {
    expect(storedSiteOf({ siteId: "matched", attached: true, activitySiteId: null })).toBe("matched");
    expect(storedSiteOf({ siteId: null, attached: true, activitySiteId: null })).toBeNull();
  });

  it("is the robot's match when the report is on nothing", () => {
    expect(storedSiteOf({ siteId: "matched", attached: false, activitySiteId: null })).toBe("matched");
  });

  it("leaves it to the typed name when there's no site at all", () => {
    expect(storedSiteOf({ siteId: null, attached: false, activitySiteId: null })).toBe("unknown");
  });
});

describe("groupWeek", () => {
  const week = weekOf(day("2026-11-23"));

  it("puts every report on its typed day, Monday to Sunday, in time order", () => {
    const days = groupWeek(
      [
        item("c", "2026-11-25T22:00:00Z"),
        item("a", "2026-11-23T09:00:00Z"),
        item("b", "2026-11-23T08:00:00Z"),
        item("d", "2026-11-29T23:59:00Z"),
      ],
      week,
    );
    expect(days).toHaveLength(7);
    expect(days.map((d) => d.label)[0]).toBe("Monday 23 November 2026");
    expect(days[0].items.map((i) => i.id)).toEqual(["b", "a"]);
    expect(days[1].items).toEqual([]);
    expect(days[2].items.map((i) => i.id)).toEqual(["c"]);
    expect(days[6].items.map((i) => i.id)).toEqual(["d"]);
  });

  it("keeps a round that runs past midnight on the day it started", () => {
    const days = groupWeek([item("x", "2026-11-24T23:50:00Z", "2026-11-25T00:10:00Z")], week);
    expect(days[1].items.map((i) => i.id)).toEqual(["x"]);
    expect(days[2].items).toEqual([]);
  });

  it("leaves out reports from other weeks", () => {
    const days = groupWeek(
      [item("before", "2026-11-22T23:59:00Z"), item("after", "2026-11-30T00:00:00Z")],
      week,
    );
    expect(days.every((d) => d.items.length === 0)).toBe(true);
  });

  it("orders reports at the same moment by their end, then their id", () => {
    const days = groupWeek(
      [
        item("z", "2026-11-23T10:00:00Z", "2026-11-23T10:30:00Z"),
        item("y", "2026-11-23T10:00:00Z", "2026-11-23T10:10:00Z"),
        item("x", "2026-11-23T10:00:00Z", "2026-11-23T10:30:00Z"),
      ],
      week,
    );
    expect(days[0].items.map((i) => i.id)).toEqual(["y", "x", "z"]);
  });
});
