import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import {
  fitAround,
  guardNames,
  isNineUk,
  isRound,
  onSite,
  proposeShift,
  uncoveredNights,
  usualSlot,
  usualSlots,
  type Round,
} from "./staticShiftCheck";

const at = (iso: string) => new Date(iso);
/** Rounds at these UTC times (GMT in December, so UK = UTC). Made-up guard. */
const rounds = (...isos: string[]): Round[] => isos.map((i) => ({ at: at(i), name: "Wes Brown" }));
/** A past shift starting at UTC `start` lasting `hours`. */
const shift = (start: string, hours: number) => ({ start: at(start), end: new Date(at(start).getTime() + hours * 3_600_000) });
const iso = (d: Date) => d.toISOString().slice(0, 16);

describe("uncoveredNights", () => {
  it("leaves out rounds a shift covers (30 minutes either side) and splits nights 5+ hours apart", () => {
    const r = rounds(
      "2026-12-05T18:20:00Z", // covered by the 5 Dec shift (starts 18:00)
      "2026-12-06T09:20:00Z", // 20 min after it ends: still covered
      "2026-12-07T18:10:00Z",
      "2026-12-07T21:40:00Z",
      "2026-12-08T02:30:00Z", // 4 h 50 min later: same night
      "2026-12-08T19:00:00Z", // next night
    );
    const nights = uncoveredNights(r, [shift("2026-12-05T18:00:00Z", 15)]);
    expect(nights.map((n) => n.length)).toEqual([3, 1]);
    expect(iso(nights[0]![0]!.at)).toBe("2026-12-07T18:10");
  });
});

describe("usualSlot", () => {
  it("takes the most common start and length on the weekday, the latest on a tie", () => {
    const s = [
      shift("2026-11-02T18:00:00Z", 15), // Mon
      shift("2026-11-09T18:00:00Z", 15), // Mon
      shift("2026-11-16T17:30:00Z", 15.5), // Mon
      shift("2026-11-07T16:00:00Z", 18), // Sat
    ];
    expect(usualSlot(s, 0)).toEqual({ hhmm: "18:00", minutes: 900 });
    expect(usualSlot(s, 5)).toEqual({ hhmm: "16:00", minutes: 1080 });
    expect(usualSlot(s, 2)).toBeNull();
    expect(usualSlot([shift("2026-11-02T18:00:00Z", 15), shift("2026-11-09T19:00:00Z", 12)], 0)).toEqual({
      hhmm: "19:00",
      minutes: 720,
    });
  });

  it("reads the UK clock across the clock change", () => {
    // 18:00 UK is 17:00 UTC in October (BST).
    expect(usualSlot([shift("2026-10-12T17:00:00Z", 15)], 0)).toEqual({ hhmm: "18:00", minutes: 900 });
  });
});

describe("proposeShift", () => {
  // A London-style site: weekdays 18:00–09:00, Saturdays 16:00–10:00.
  const site = [
    shift("2026-11-23T18:00:00Z", 15), // Mon
    shift("2026-11-30T18:00:00Z", 15), // Mon
    shift("2026-11-28T16:00:00Z", 18), // Sat
  ];

  it("uses the site's usual times for that weekday when they cover the rounds", () => {
    const night = rounds("2026-12-07T18:15:00Z", "2026-12-07T23:40:00Z", "2026-12-08T04:10:00Z", "2026-12-08T08:35:00Z");
    const p = proposeShift(night, { site, client: [] });
    expect([iso(p.start), iso(p.end), p.timesFrom]).toEqual(["2026-12-07T18:00", "2026-12-08T09:00", "site"]);
  });

  it("starts the evening before when the night's first round is after midnight", () => {
    const night = rounds("2026-12-08T00:20:00Z", "2026-12-08T02:30:00Z", "2026-12-08T04:45:00Z");
    const p = proposeShift(night, { site, client: [] });
    expect([iso(p.start), iso(p.end)]).toEqual(["2026-12-07T18:00", "2026-12-08T09:00"]);
  });

  it("falls back to the client's times for that weekday, then the site's on any day", () => {
    const client = [shift("2026-11-21T16:00:00Z", 18), shift("2026-11-14T16:00:00Z", 18)]; // Saturdays
    const sat = rounds("2026-12-05T16:30:00Z", "2026-12-05T22:00:00Z", "2026-12-06T09:30:00Z");
    const mondaysOnly = [shift("2026-11-23T18:00:00Z", 15), shift("2026-11-30T18:00:00Z", 15)];
    const viaClient = proposeShift(sat, { site: mondaysOnly, client });
    expect([iso(viaClient.start), iso(viaClient.end), viaClient.timesFrom]).toEqual(["2026-12-05T16:00", "2026-12-06T10:00", "client"]);
    const anyDay = proposeShift(rounds("2026-12-09T18:30:00Z", "2026-12-10T03:00:00Z"), { site: mondaysOnly, client: [] });
    expect([iso(anyDay.start), iso(anyDay.end), anyDay.timesFrom]).toEqual(["2026-12-09T18:00", "2026-12-10T09:00", "site-any-day"]);
  });

  it("stretches the usual times to cover a round outside them", () => {
    const night = rounds("2026-12-07T16:50:00Z", "2026-12-07T20:00:00Z", "2026-12-08T01:00:00Z", "2026-12-08T06:00:00Z");
    const p = proposeShift(night, { site, client: [] });
    expect([iso(p.start), iso(p.end), p.timesFrom]).toEqual(["2026-12-07T16:00", "2026-12-08T09:00", "site"]);
  });

  it("takes the rounds' own times when no usual shift covers half of them", () => {
    const day = rounds("2026-12-07T09:10:00Z", "2026-12-07T11:40:00Z", "2026-12-07T14:05:00Z");
    const p = proposeShift(day, { site, client: [] });
    expect([iso(p.start), iso(p.end), p.timesFrom]).toEqual(["2026-12-07T08:30", "2026-12-07T15:00", "rounds"]);
  });
});

describe("a site with a day and a night shift", () => {
  // Sundays 07:00–20:00 and 20:00–09:00; the day shift is recorded, the night isn't.
  const site = [
    shift("2026-11-22T07:00:00Z", 13),
    shift("2026-11-22T20:00:00Z", 13),
    shift("2026-11-29T07:00:00Z", 13),
    shift("2026-11-29T20:00:00Z", 13),
    shift("2026-12-06T07:00:00Z", 13),
  ];
  const night = rounds("2026-12-06T20:20:00Z", "2026-12-06T22:40:00Z", "2026-12-07T01:10:00Z", "2026-12-07T04:30:00Z", "2026-12-07T07:50:00Z");

  it("knows both of Sunday's usual shifts", () => {
    expect(usualSlots(site, 6).map((s) => `${s.hhmm}/${s.minutes}`)).toEqual(["07:00/780", "20:00/780"]);
  });

  it("proposes the night shift, which covers the rounds, and it fits after the day shift", () => {
    const p = proposeShift(night, { site, client: [] });
    expect([iso(p.start), iso(p.end), p.timesFrom]).toEqual(["2026-12-06T20:00", "2026-12-07T09:00", "site"]);
    const fitted = fitAround(p, night[0]!.at, night[night.length - 1]!.at, [shift("2026-12-06T07:00:00Z", 13)]);
    expect(fitted && [iso(fitted.start), iso(fitted.end)]).toEqual(["2026-12-06T20:00", "2026-12-07T09:00"]);
  });
});

describe("fitAround", () => {
  const night = rounds("2026-12-07T19:00:00Z", "2026-12-08T02:00:00Z", "2026-12-08T06:00:00Z");
  const p = shift("2026-12-07T18:00:00Z", 15);
  it("starts after a shift that ended before the rounds, and ends before one starting after them", () => {
    const f = fitAround(p, night[0]!.at, night[2]!.at, [shift("2026-12-07T08:00:00Z", 10.25), shift("2026-12-08T07:00:00Z", 10)]);
    expect(f && [iso(f.start), iso(f.end)]).toEqual(["2026-12-07T18:15", "2026-12-08T07:00"]);
  });
  it("gives up when a shift sits among the rounds", () => {
    expect(fitAround(p, night[0]!.at, night[2]!.at, [shift("2026-12-07T21:00:00Z", 3)])).toBeNull();
  });
});

describe("isRound", () => {
  const patrolForm = { jobType: "PATROL", name: "Site Patrol Form" };
  it("counts patrol-form reports, and forms set to report static shifts", () => {
    expect(isRound(null, patrolForm)).toBe(true);
    expect(isRound(null, { jobType: "STATIC_GUARDING_SHIFT", name: "Guard log" })).toBe(true);
    expect(isRound(null, { jobType: "ALARM_RESPONSE", name: "Site Patrol Form" })).toBe(true);
  });
  it("not a report that says it's another visit, nor an alarm form", () => {
    expect(isRound("LOCK", patrolForm)).toBe(false);
    expect(isRound(null, { jobType: "ALARM_RESPONSE", name: "Alarm Response" })).toBe(false);
  });
});

describe("onSite", () => {
  const site = { lat: 51.5, lng: -0.1, geofenceRadiusM: null };
  it("counts a round whose map location is at the site (within 500 m)", () => {
    expect(onSite({ lat: 51.5027, lng: -0.1 }, site)).toBe(true); // ~300 m
  });
  it("not one filed well away from the site", () => {
    expect(onSite({ lat: 51.52, lng: -0.1 }, site)).toBe(false); // ~2.2 km
  });
  it("uses the site's geofence when it's larger", () => {
    expect(onSite({ lat: 51.507, lng: -0.1 }, { ...site, geofenceRadiusM: 1000 })).toBe(true); // ~780 m
  });
  it("goes by the site name when there's no GPS or no site location", () => {
    expect(onSite({ lat: null, lng: null }, site)).toBe(true);
    expect(onSite({ lat: 51.52, lng: -0.1 }, { lat: null, lng: null, geofenceRadiusM: null })).toBe(true);
  });
});

describe("guardNames", () => {
  it("lists the names typed most, ignoring case and spacing", () => {
    const r: Round[] = [
      { at: at("2026-12-07T18:00:00Z"), name: "Wes  Brown" },
      { at: at("2026-12-07T19:00:00Z"), name: "wes brown" },
      { at: at("2026-12-07T20:00:00Z"), name: "Sam Hart" },
      { at: at("2026-12-07T21:00:00Z"), name: null },
    ];
    expect(guardNames(r)).toEqual(["Wes Brown", "Sam Hart"]);
  });
});

describe("isNineUk", () => {
  it("is true in the 9 o'clock hour in London, summer and winter", () => {
    expect(isNineUk(at("2026-12-09T09:00:30Z"))).toBe(true); // GMT
    expect(isNineUk(at("2026-12-09T08:00:30Z"))).toBe(false);
    expect(isNineUk(at("2026-07-09T08:00:30Z"))).toBe(true); // BST
    expect(isNineUk(at("2026-07-09T09:00:30Z"))).toBe(false);
  });
});
