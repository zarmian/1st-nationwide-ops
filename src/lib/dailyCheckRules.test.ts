import { describe, it, expect } from "vitest";
import {
  findDuplicatePairs,
  isIncidentQuestion,
  keywordIncidents,
  questionText,
  reportIssues,
  reportText,
  samePlaceIds,
  yesNoAnswer,
  type CheckActivity,
  type ReportCheckInput,
} from "./dailyCheckRules";
import type { FastFieldAnswer } from "./fastfield";

const t = (hhmm: string, day = "17") => new Date(`2026-10-${day}T${hhmm}:00.000Z`);

function act(over: Partial<CheckActivity> & { id: string }): CheckActivity {
  return {
    kind: "job",
    siteId: "swail",
    type: "PATROL",
    source: "Nexus",
    main: t("22:00"),
    times: [],
    status: "APPROVED",
    ...over,
  };
}

describe("findDuplicatePairs", () => {
  it("pairs our scheduled patrol with the Nexus activity for the same night (Swail House)", () => {
    const nexus = act({ id: "nexus", main: t("22:05"), times: [t("19:00"), t("22:05"), t("22:20")] });
    const ours = act({ id: "visit", kind: "visit", source: "Our schedule", main: t("22:00"), times: [t("22:00")], status: "PENDING" });
    const pairs = findDuplicatePairs([nexus, ours]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].map((a) => a.id).sort()).toEqual(["nexus", "visit"]);
  });

  it("pairs each of two weekend patrols with its own Nexus activity", () => {
    const n1 = act({ id: "n1", main: t("22:05"), times: [t("19:00"), t("22:05"), t("22:20")] });
    const n2 = act({ id: "n2", main: t("02:05", "18"), times: [t("23:00"), t("02:05", "18"), t("02:20", "18")] });
    const v1 = act({ id: "v1", kind: "visit", source: "Our schedule", main: t("22:00"), times: [t("22:00")] });
    const v2 = act({ id: "v2", kind: "visit", source: "Our schedule", main: t("02:00", "18"), times: [t("02:00", "18")] });
    const pairs = findDuplicatePairs([n1, n2, v1, v2]).map((p) => p.map((a) => a.id).sort().join("+"));
    expect(pairs.sort()).toEqual(["n1+v1", "n2+v2"]);
  });

  it("doesn't pair two of our own patrols hours apart, or different kinds of work", () => {
    const v1 = act({ id: "v1", kind: "visit", source: "Our schedule", main: t("22:00"), times: [t("22:00")] });
    const v2 = act({ id: "v2", kind: "visit", source: "Our schedule", main: t("23:15"), times: [t("23:15")] });
    const lock = act({ id: "lock", type: "LOCK", source: "Our schedule", main: t("22:00"), times: [t("22:00")] });
    expect(findDuplicatePairs([v1, v2, lock])).toHaveLength(0);
  });

  it("ignores a job that stands for its own patrol visit", () => {
    const visit = act({ id: "v", kind: "visit", source: "Our schedule", main: t("22:00"), times: [t("22:00")] });
    const job = act({ id: "j", source: "Keyholding", visitId: "v", main: t("22:00"), times: [t("22:00")] });
    expect(findDuplicatePairs([visit, job])).toHaveLength(0);
  });

  it("catches a callout logged twice", () => {
    const office = act({ id: "o", type: "ALARM_RESPONSE", source: "Recorded by the office", main: t("21:10"), times: [t("21:00"), t("21:40")] });
    const ff = act({ id: "f", type: "ALARM_RESPONSE", source: "FastField report", main: t("21:15"), times: [t("21:15"), t("21:45")] });
    expect(findDuplicatePairs([office, ff])).toHaveLength(1);
  });

  it("treats our own patrol and VPI at one time as two services, but Nexus's VPI as our patrol", () => {
    const patrol = act({ id: "p", kind: "visit", source: "Our schedule", main: t("22:00"), times: [t("22:00")] });
    const vpi = act({ id: "v", kind: "visit", type: "VPI", source: "Our schedule", main: t("22:00"), times: [t("22:00")] });
    expect(findDuplicatePairs([patrol, vpi])).toHaveLength(0);
    const nexusVpi = act({ id: "n", type: "VPI", main: t("22:10"), times: [t("19:00"), t("22:10")] });
    expect(findDuplicatePairs([patrol, nexusVpi])).toHaveLength(1);
  });

  it("doesn't pair records at different sites", () => {
    const a = act({ id: "a", main: t("22:00"), times: [t("22:00")] });
    const b = act({ id: "b", siteId: "other", source: "Our schedule", main: t("22:00"), times: [t("22:00")] });
    expect(findDuplicatePairs([a, b])).toHaveLength(0);
  });

  it("pairs the same patrol on two records of one place", () => {
    const nexus = act({ id: "n", siteId: "swail-nexus", placeId: "swail", main: t("22:05"), times: [t("19:00"), t("22:05")] });
    const ours = act({ id: "v", kind: "visit", siteId: "swail-ours", placeId: "swail", source: "Our schedule", main: t("22:00"), times: [t("22:00")] });
    expect(findDuplicatePairs([nexus, ours])).toHaveLength(1);
  });
});

describe("samePlaceIds", () => {
  it("groups a site set up by hand with a partner import's copy of it", () => {
    const places = samePlaceIds([
      { id: "a", name: "Swail House", postcode: "KT18 5AZ" },
      { id: "b", name: "Swail House, Ashley Road, Epsom, KT18 5AZ", postcode: "KT185AZ" },
      { id: "c", name: "Swail House", postcode: "SW1A 1AA" },
    ]);
    expect(places.get("a")).toBe(places.get("b"));
    expect(places.get("c")).toBe("c");
  });

  it("keeps different businesses at one postcode apart", () => {
    const places = samePlaceIds([
      { id: "a", name: "Specac Science and Innovation Center (KH-02)", postcode: "BR5 3FQ" },
      { id: "b", name: "JLL Ref: gho01441 Halo Business Park Cray Avenue Orpington", postcode: "BR5 3FQ" },
    ]);
    expect(places.get("a")).toBe("a");
    expect(places.get("b")).toBe("b");
  });
});

describe("reportIssues", () => {
  const site = {
    id: "stockwell",
    name: "Shurgard Stockwell",
    postcode: "SW9 6AE",
    lat: 51.4721,
    lng: -0.1146,
    geofenceRadiusM: null,
  };
  const base: ReportCheckInput = {
    siteText: "Stockwell",
    lat: 51.4722,
    lng: -0.1147,
    site,
    nameFits: { ids: ["stockwell"], firstName: "Shurgard Stockwell" },
    reportKind: "PATROL",
    linkedKind: "SHIFT",
    officerText: "Aisha Khan",
    officerKnown: true,
  };

  it("finds nothing wrong with a report that fits", () => {
    expect(reportIssues(base)).toEqual([]);
  });

  it("flags GPS far from the site", () => {
    const issues = reportIssues({ ...base, lat: 51.55, lng: -0.25 });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/km from Shurgard Stockwell/);
  });

  it("flags a site name that reads like another site", () => {
    const issues = reportIssues({
      ...base,
      siteText: "Camden",
      nameFits: { ids: ["camden"], firstName: "Shurgard Camden" },
    });
    expect(issues[0]).toMatch(/names the site “Camden” \(which reads like Shurgard Camden\), but it was attached to Shurgard Stockwell/);
  });

  it("accepts the site's postcode as its name, and flags a different postcode", () => {
    expect(reportIssues({ ...base, siteText: "SW9 6AE", nameFits: { ids: [], firstName: null } })).toEqual([]);
    expect(reportIssues({ ...base, siteText: "NW1 0DD" })[0]).toMatch(/postcode NW10DD, but Shurgard Stockwell is SW9 6AE/);
  });

  it("flags the wrong form for the job", () => {
    expect(reportIssues({ ...base, reportKind: "PATROL", linkedKind: "ALARM_RESPONSE" })[0]).toMatch(
      /form is for a patrol, but it was attached to a callout/,
    );
    expect(reportIssues({ ...base, reportKind: "ALARM_RESPONSE", linkedKind: "SHIFT" })[0]).toMatch(
      /form is for a callout, but it was attached to a static shift/,
    );
    expect(reportIssues({ ...base, reportKind: "UNLOCK", linkedKind: "LOCK" })[0]).toMatch(/an unlock, but .* a lock-up/);
  });

  it("flags an officer who isn't on the staff list", () => {
    expect(reportIssues({ ...base, officerKnown: false })[0]).toMatch(/isn't on the staff list/);
  });
});

describe("keywordIncidents", () => {
  const text = (label: string, value: unknown): FastFieldAnswer => ({ key: label, label, type: "MultiLineEntry", value });
  const tri = (label: string, value: number): FastFieldAnswer => ({ key: label, label, type: "ThreeState", value });

  it("spots incidents in the notes", () => {
    const found = keywordIncidents([
      text("Issue/Observation/Incident Report", "Rear shutter found open, police called and attended."),
    ]);
    expect(found.map((f) => f.category)).toEqual(["Emergency services", "Insecure site"]);
  });

  it("ignores routine all-clear reports and negated words", () => {
    expect(keywordIncidents([text("Notes", "All secure")])).toEqual([]);
    expect(keywordIncidents([text("Notes", "No sign of damage or forced entry")])).toEqual([]);
  });

  it("counts a Yes to an incident question", () => {
    expect(keywordIncidents([tri("Fire Services/Police Called? Yes/No", 1)])[0].category).toBe(
      "Emergency services",
    );
    expect(keywordIncidents([tri("Fire Services/Police Called? Yes/No", 0)])).toEqual([]);
    expect(keywordIncidents([tri("Fire Services/Police Called? Yes/No", 2)])).toEqual([]);
  });

  it("reads a written or switched answer to an incident question as the answer", () => {
    const q = "Fire Services/Police Called? Yes/No";
    expect(keywordIncidents([text(q, "No")])).toEqual([]);
    expect(keywordIncidents([text(q, "No police called.")])).toEqual([]);
    expect(keywordIncidents([text(q, "None")])).toEqual([]);
    expect(keywordIncidents([{ key: "s", label: q, type: "Switch", value: false }])).toEqual([]);
    expect(keywordIncidents([{ key: "s", label: q, type: "Switch", value: "0" }])).toEqual([]);
    expect(keywordIncidents([{ key: "s", label: q, type: "Switch", value: true }])[0]?.summary).toBe(
      "Answered Yes to “Fire Services/Police Called?”.",
    );
    expect(keywordIncidents([text(q, "Yes - police attended for an intruder")]).map((f) => f.category)).toEqual([
      "Intruder / suspicious",
      "Emergency services",
    ]);
    expect(keywordIncidents([text(q, "No, but the fire brigade came for a smoke alarm")]).length).toBeGreaterThan(0);
  });

  it("a routine check answered Yes is never an incident, fire doors included; answered No it is", () => {
    const q = "All Floors/Fire Doors/Windows Checked ? Yes/No";
    expect(keywordIncidents([tri(q, 1)])).toEqual([]);
    expect(keywordIncidents([text(q, "Yes")])).toEqual([]);
    expect(keywordIncidents([tri(q, 0)])).toEqual([{ category: "Check not done", summary: "Answered No to “All Floors/Fire Doors/Windows Checked ?”." }]);
    expect(keywordIncidents([tri("Site secure on leaving? Yes/No", 0)])[0]?.category).toBe("Insecure site");
    expect(keywordIncidents([tri("Fire alarm tested? Yes/No", 1)])).toEqual([]);
  });

  it("doesn't take fire doors, exits or extinguishers in notes for a fire", () => {
    expect(keywordIncidents([text("Notes", "Fire doors and fire exits checked, extinguishers in place")])).toEqual([]);
    expect(keywordIncidents([text("Notes", "Small fire in the bin store, put out")]).map((f) => f.category)).toEqual(["Fire / water"]);
  });

  it("still finds a written problem that isn't an answer to a question", () => {
    expect(keywordIncidents([text("Notes", "Not secure - side door")]).map((f) => f.category)).toEqual(["Insecure site"]);
  });
});

describe("reading a question with its answer", () => {
  it("takes the answer options off a question", () => {
    expect(questionText("Fire Services/Police Called? Yes/No")).toBe("Fire Services/Police Called?");
    expect(questionText("Any damage (Y/N)")).toBe("Any damage");
    expect(questionText("Police called? - Yes / No / N/A")).toBe("Police called?");
    expect(questionText("Notes")).toBe("Notes");
  });

  it("knows which questions ask whether something bad happened", () => {
    expect(isIncidentQuestion("Fire Services/Police Called? Yes/No")).toBe(true);
    expect(isIncidentQuestion("Any damage? Yes/No")).toBe(true);
    expect(isIncidentQuestion("Site secure on leaving? Yes/No")).toBe(false);
    expect(isIncidentQuestion("All Floors/Fire Doors/Windows Checked ? Yes/No")).toBe(false);
    expect(isIncidentQuestion("Any damage done? Yes/No")).toBe(true);
  });

  it("reads Yes / No / N/A from the form's controls, switches and typed answers", () => {
    const a = (type: string, value: unknown, label = "Police called?"): Parameters<typeof yesNoAnswer>[0] => ({ key: "k", label, type, value });
    expect(yesNoAnswer(a("ThreeState", 1))).toBe("yes");
    expect(yesNoAnswer(a("ThreeState", "0"))).toBe("no");
    expect(yesNoAnswer(a("ThreeState", 2))).toBe("na");
    expect(yesNoAnswer(a("Switch", "1"))).toBe("yes");
    expect(yesNoAnswer(a("Switch", false))).toBe("no");
    expect(yesNoAnswer(a("MultiLineEntry", "N/A"))).toBe("na");
    expect(yesNoAnswer(a("MultiLineEntry", "no police called"))).toBe("no");
    expect(yesNoAnswer(a("MultiLineEntry", "No, but an ambulance came"))).toBeNull();
    expect(yesNoAnswer(a("MultiLineEntry", "No police called", "Notes"))).toBeNull();
    expect(yesNoAnswer(a("MultiLineEntry", "Gate damaged"))).toBeNull();
  });
});

describe("reportText", () => {
  it("keeps the written answers and leaves out photos, GPS and times", () => {
    const out = reportText([
      { key: "a", label: "Site Name", type: "SingleLineEntryAlpha", value: "Stockwell" },
      { key: "b", label: "Photos", type: "MultiPhotoPicker", value: [{ url: "https://x/y.jpg" }] },
      { key: "c", label: "Arrive", type: "DatePicker", value: "2026-10-17T22:00:00Z" },
      { key: "d", label: "Police called?", type: "ThreeState", value: 0 },
      { key: "e", label: "Notes", type: "MultiLineEntry", value: "Gate damaged" },
    ]);
    expect(out).toBe("Q: Site Name A: Stockwell\nQ: Notes A: Gate damaged");
  });

  it("leaves out incident questions answered No or N/A, and keeps the rest as question and answer", () => {
    const out = reportText([
      { key: "a", label: "Fire Services/Police Called? Yes/No", type: "ThreeState", value: 0 },
      { key: "b", label: "Any damage? Yes/No", type: "ThreeState", value: 2 },
      { key: "c", label: "Site secure on leaving? Yes/No", type: "ThreeState", value: 0 },
      { key: "d", label: "Intruders seen? Yes/No", type: "Switch", value: true },
      { key: "e", label: "All Floors/Fire Doors/Windows Checked ? Yes/No", type: "ThreeState", value: 1 },
      { key: "f", label: "Alarm set? Yes/No", type: "ThreeState", value: 1 },
    ]);
    expect(out).toBe("Q: Site secure on leaving? A: No\nQ: Intruders seen? A: Yes");
  });
});
