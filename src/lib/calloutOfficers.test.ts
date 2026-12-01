import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import {
  checkJobs,
  expectedOfficer,
  isCompanyAccount,
  jobForCheck,
  judge,
  learnPatterns,
  onShiftAt,
  postcodeArea,
  rotaSpan,
  rotaWindow,
  usualFor,
  verdictWhy,
  type OfficerCheckContext,
  type Usual,
} from "./calloutOfficers";

// Fictional officers: West (Wes) usually does the west sites; Sam and Ria
// share the south sites, on the rota by turns.
const WES = "wes-id";
const SAM = "sam-id";
const RIA = "ria-id";
// The company's own account: reports from the shared login land on it.
const COMPANY = "company-id";
const names: Record<string, string> = {
  [WES]: "Wes Test",
  [SAM]: "Sam Example",
  [RIA]: "Ria Sample",
  [COMPANY]: "1st Nationwide Security",
};
const name = (id: string) => names[id] ?? "?";

const at = (iso: string) => new Date(iso);

const history = [
  { siteId: "west-1", area: "RG", officerId: WES, count: 9 },
  { siteId: "west-1", area: "RG", officerId: SAM, count: 1 },
  { siteId: "south-1", area: "BR", officerId: SAM, count: 6 },
  { siteId: "south-1", area: "BR", officerId: RIA, count: 5 },
  { siteId: "south-2", area: "BR", officerId: RIA, count: 1 }, // too few on its own
  { siteId: "south-3", area: "BR", officerId: SAM, count: 2 },
];
const patterns = learnPatterns(history);

describe("postcodeArea", () => {
  it("takes the leading letters", () => {
    expect(postcodeArea("BR6 0JB")).toBe("BR");
    expect(postcodeArea("e4 9jg")).toBe("E");
    expect(postcodeArea("SE28 0FA")).toBe("SE");
    expect(postcodeArea("")).toBeNull();
    expect(postcodeArea(null)).toBeNull();
    expect(postcodeArea("not a postcode")).toBeNull();
  });
});

describe("learnPatterns / usualFor", () => {
  it("uses a site's own record when it has enough jobs", () => {
    const u = usualFor(patterns, "west-1", "RG");
    expect(u.basis).toBe("site");
    expect(u.total).toBe(10);
    expect(u.shares[0]).toMatchObject({ officerId: WES, count: 9 });
    expect(u.shares[0].share).toBeCloseTo(0.9);
  });

  it("falls back to the postcode area for a site with few jobs", () => {
    const u = usualFor(patterns, "south-2", "BR");
    expect(u.basis).toBe("area");
    expect(u.total).toBe(14);
    expect(u.shares.map((s) => s.officerId)).toEqual([SAM, RIA]);
  });

  it("knows nothing about a new site in a new area", () => {
    expect(usualFor(patterns, "new-site", "ZZ")).toEqual({ basis: null, total: 0, shares: [] });
  });
});

describe("rota hours", () => {
  it("knows the shift hours in winter (GMT)", () => {
    expect(rotaWindow("2026-11-24", "DAY")).toEqual({ start: at("2026-11-24T09:00:00Z"), end: at("2026-11-24T18:00:00Z") });
    expect(rotaWindow("2026-11-24", "NIGHT")).toEqual({ start: at("2026-11-24T18:00:00Z"), end: at("2026-11-25T09:00:00Z") });
    expect(rotaWindow("2026-11-24", "FULL_DAY")).toEqual({ start: at("2026-11-24T09:00:00Z"), end: at("2026-11-25T09:00:00Z") });
  });

  it("and in summer (BST)", () => {
    expect(rotaWindow("2026-07-01", "DAY")).toEqual({ start: at("2026-07-01T08:00:00Z"), end: at("2026-07-01T17:00:00Z") });
  });

  it("lists who is on the rota at a moment", () => {
    const windows = [
      { officerId: WES, ...rotaWindow("2026-11-24", "FULL_DAY") },
      { officerId: SAM, ...rotaWindow("2026-11-24", "DAY") },
      { officerId: RIA, ...rotaWindow("2026-11-24", "NIGHT") },
    ];
    expect(onShiftAt(windows, at("2026-11-24T12:00:00Z")).sort()).toEqual([SAM, WES].sort());
    expect(onShiftAt(windows, at("2026-11-25T03:00:00Z")).sort()).toEqual([RIA, WES].sort());
    expect(onShiftAt(windows, at("2026-11-24T18:00:00Z")).sort()).toEqual([RIA, WES].sort()); // Sam's day ended
    expect(onShiftAt(windows, at("2026-11-25T09:00:00Z"))).toEqual([]);
  });
});

describe("expectedOfficer", () => {
  const south: Usual = usualFor(patterns, "south-1", "BR");

  it("goes by the officer's own report first", () => {
    expect(expectedOfficer({ reportOfficerId: WES, usual: south, onShift: [RIA] })).toEqual({ officerId: WES, how: "report" });
  });

  it("picks the usual officer who was on the rota", () => {
    expect(expectedOfficer({ reportOfficerId: null, usual: south, onShift: [WES, RIA] })).toEqual({ officerId: RIA, how: "rota" });
    expect(expectedOfficer({ reportOfficerId: null, usual: south, onShift: [SAM, WES] })).toEqual({ officerId: SAM, how: "rota" });
  });

  it("falls back to the one who does most of it, when nobody usual was on", () => {
    const west = usualFor(patterns, "west-1", "RG");
    expect(expectedOfficer({ reportOfficerId: null, usual: west, onShift: [] })).toEqual({ officerId: WES, how: "usual" });
    // A site shared about evenly, nobody on: no guess.
    expect(expectedOfficer({ reportOfficerId: null, usual: south, onShift: [] })).toBeNull();
  });

  it("has no guess for a site nobody has done", () => {
    expect(expectedOfficer({ reportOfficerId: null, usual: { basis: null, total: 0, shares: [] }, onShift: [WES] })).toBeNull();
  });
});

describe("judge", () => {
  const south = usualFor(patterns, "south-1", "BR");
  const west = usualFor(patterns, "west-1", "RG");

  it("fills in a missing officer — surely when the report or rota says", () => {
    expect(judge(null, { officerId: RIA, how: "rota" }, south)).toEqual({ kind: "fill", officerId: RIA, how: "rota", sure: true });
    expect(judge(null, { officerId: WES, how: "report" }, west)).toEqual({ kind: "fill", officerId: WES, how: "report", sure: true });
    expect(judge(null, { officerId: WES, how: "usual" }, west)).toEqual({ kind: "fill", officerId: WES, how: "usual", sure: false });
  });

  it("is happy when the officer fits", () => {
    expect(judge(RIA, { officerId: RIA, how: "rota" }, south)).toEqual({ kind: "ok" });
    expect(judge(SAM, null, south)).toEqual({ kind: "ok" });
    // Only "usually": someone with a fair share of the site's work fits too.
    expect(judge(SAM, { officerId: SAM, how: "usual" }, south)).toEqual({ kind: "ok" });
  });

  it("flags the usual team's other officer when the rota says it was this one", () => {
    expect(judge(SAM, { officerId: RIA, how: "rota" }, south)).toEqual({ kind: "check", officerId: RIA, how: "rota" });
  });

  it("flags someone from another patch", () => {
    expect(judge(WES, { officerId: SAM, how: "usual" }, usualFor(patterns, "south-3", "BR"))).toEqual({
      kind: "check",
      officerId: SAM,
      how: "usual",
    });
    expect(judge(SAM, { officerId: WES, how: "report" }, west)).toEqual({ kind: "check", officerId: WES, how: "report" });
  });

  it("has nothing to say without a guess or an officer", () => {
    expect(judge(null, null, south)).toEqual({ kind: "unknown" });
  });

  it("explains itself in plain words", () => {
    expect(verdictWhy({ kind: "fill", officerId: RIA, how: "rota", sure: true }, name, [RIA, WES])).toBe(
      "Ria Sample usually does this site and was on the rota then.",
    );
    expect(verdictWhy({ kind: "check", officerId: WES, how: "report" }, name, [])).toBe("Wes Test's report is on it.");
    expect(verdictWhy({ kind: "fill", officerId: WES, how: "usual", sure: false }, name, [])).toBe(
      "Wes Test usually does this site (nobody on the rota then).",
    );
    expect(verdictWhy({ kind: "ok" }, name, [])).toBe("");
  });
});

describe("checkJobs", () => {
  const ctx: OfficerCheckContext = {
    patterns,
    windows: [
      { officerId: WES, ...rotaWindow("2026-11-24", "FULL_DAY") },
      { officerId: RIA, ...rotaWindow("2026-11-24", "NIGHT") },
    ],
    officers: [
      { id: WES, name: "Wes Test", siaNumber: null },
      { id: SAM, name: "Sam Example", siaNumber: null },
      { id: RIA, name: "Ria Sample", siaNumber: "1234567812345678" },
    ],
    companyIds: new Set([COMPANY]),
    name,
  };
  const base = {
    siteId: "south-1",
    postcode: "BR6 0JB",
    at: at("2026-11-24T22:00:00Z"),
    timeSure: true,
    submitterIds: [],
    fastfield: [],
  };

  it("expects the south officer on the night rota for a south site", () => {
    const [row] = checkJobs([{ ...base, id: "j1", assignedToUserId: null }], ctx);
    expect(row.verdict).toEqual({ kind: "fill", officerId: RIA, how: "rota", sure: true });
    expect(row.onShift.sort()).toEqual([RIA, WES].sort());
  });

  it("goes by the officer named in the FastField report", () => {
    const [row] = checkJobs(
      [
        {
          ...base,
          id: "j2",
          assignedToUserId: RIA,
          fastfield: [
            {
              submittedAt: at("2026-11-24T22:30:00Z"),
              answers: [{ key: "o", label: "Officer name", type: "TextBox", value: "Sam Example" }],
            },
          ],
        },
      ],
      ctx,
    );
    expect(row.verdict).toEqual({ kind: "check", officerId: SAM, how: "report" });
  });

  it("goes by who sent the report through the app", () => {
    const [row] = checkJobs([{ ...base, id: "j3", assignedToUserId: null, submitterIds: [WES] }], ctx);
    expect(row.verdict).toEqual({ kind: "fill", officerId: WES, how: "report", sure: true });
  });

  it("ignores a submitter who isn't one of our officers", () => {
    const [row] = checkJobs([{ ...base, id: "j4", assignedToUserId: null, submitterIds: ["office-person"] }], ctx);
    expect(row.verdict).toMatchObject({ kind: "fill", officerId: RIA, how: "rota" });
  });

  it("treats a job on the company account as having no officer yet", () => {
    const [row] = checkJobs([{ ...base, id: "j5", assignedToUserId: COMPANY }], ctx);
    expect(row.onCompanyAccount).toBe(true);
    expect(row.assignedId).toBe(COMPANY);
    expect(row.verdict).toEqual({ kind: "fill", officerId: RIA, how: "rota", sure: true });
  });

  it("never reads the company account from a report", () => {
    const [row] = checkJobs(
      [
        {
          ...base,
          id: "j6",
          assignedToUserId: COMPANY,
          fastfield: [
            {
              submittedAt: at("2026-11-24T22:30:00Z"),
              answers: [{ key: "o", label: "Officer name", type: "TextBox", value: "1st Nationwide Security" }],
            },
          ],
        },
      ],
      ctx,
    );
    expect(row.verdict).toMatchObject({ kind: "fill", officerId: RIA, how: "rota" });
  });

  it("doesn't use the rota when it isn't clear when the job was done", () => {
    const [row] = checkJobs([{ ...base, id: "j8", assignedToUserId: null, timeSure: false }], ctx);
    // South One is shared (no one does 60%), so without the rota there's no guess.
    expect(row.onShift).toEqual([]);
    expect(row.verdict).toEqual({ kind: "unknown" });
    const [west] = checkJobs(
      [{ ...base, id: "j9", siteId: "west-1", postcode: "RG1 1AA", assignedToUserId: null, timeSure: false }],
      ctx,
    );
    expect(west.verdict).toEqual({ kind: "fill", officerId: WES, how: "usual", sure: false });
    expect(west.why).toBe("Wes Test usually does this site (when it was done isn't clear, so the rota wasn't used).");
  });

  it("leaves a job on a person alone when they fit", () => {
    const [row] = checkJobs([{ ...base, id: "j7", assignedToUserId: RIA }], ctx);
    expect(row.onCompanyAccount).toBe(false);
    expect(row.verdict).toEqual({ kind: "ok" });
  });
});

describe("isCompanyAccount", () => {
  it("knows the company's own account, and only that", () => {
    expect(isCompanyAccount("1st Nationwide Security")).toBe(true);
    expect(isCompanyAccount("1ST NATIONWIDE SECURITY SERVICES LTD")).toBe(true);
    expect(isCompanyAccount("Wes Test")).toBe(false);
    expect(isCompanyAccount("Nationwider Sam")).toBe(false);
  });
});

describe("jobForCheck", () => {
  const job = {
    id: "j",
    siteId: "south-1",
    scheduledFor: new Date("2026-11-24T22:00:00Z"),
    startedAt: null,
    completedAt: null,
    assignedToUserId: null,
    site: { postcode: "BR6 0JB" },
    formSubmissions: [],
    fastfieldReports: [],
  };

  it("skips work still waiting to be done", () => {
    expect(jobForCheck({ ...job, status: "OPEN" })).toBeNull();
    expect(jobForCheck({ ...job, status: "ASSIGNED" })).toBeNull();
  });

  it("takes work under way or done, at the time it was done", () => {
    expect(jobForCheck({ ...job, status: "APPROVED" })?.at).toEqual(job.scheduledFor);
    const started = new Date("2026-11-24T22:10:00Z");
    expect(jobForCheck({ ...job, status: "ASSIGNED", startedAt: started })).toMatchObject({ at: started, timeSure: true });
  });

  it("goes by the schedule when the done time is far from it (recorded later)", () => {
    const late = new Date("2026-11-27T15:00:00Z");
    expect(jobForCheck({ ...job, status: "APPROVED", startedAt: late, completedAt: late })).toMatchObject({
      at: job.scheduledFor,
      timeSure: false,
    });
    // Done early but within 12 hours: that's when it was done.
    const early = new Date("2026-11-24T12:30:00Z");
    expect(jobForCheck({ ...job, status: "APPROVED", startedAt: early })).toMatchObject({ at: early, timeSure: true });
  });
});

describe("rotaSpan", () => {
  it("covers the jobs' own times, else the period", () => {
    const from = new Date("2026-11-24T00:00:00Z");
    const until = new Date("2026-11-25T00:00:00Z");
    expect(rotaSpan([], from, until)).toEqual({ from, until });
    const a = new Date("2026-11-20T05:00:00Z");
    const b = new Date("2026-11-24T22:00:00Z");
    expect(rotaSpan([{ at: b }, { at: a }], from, until)).toEqual({ from: a, until: b });
  });
});
