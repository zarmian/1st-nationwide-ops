import { describe, expect, it } from "vitest";
import {
  calloutCancelData,
  calloutConfirmData,
  decodeCalloutAction,
  decodeJobAction,
  jobActionData,
  matchPerson,
  matchSite,
  resolveCallout,
  resolveScope,
  type ResolveContext,
} from "./telegramCallout";

const CUSTOMERS = [
  { id: "c1", name: "Shurgard" },
  { id: "c2", name: "Aegis" },
];

const SITES = [
  {
    id: "s1",
    name: "Shurgard Neasden",
    code: "SHU-NEAS",
    postcode: "NW10 1AB",
    address: "Great Central Way, London",
  },
  {
    id: "s2",
    name: "Shurgard Norbury",
    code: "SHU-NORB",
    postcode: "SW16 4AB",
    address: "London Road, Norbury",
  },
  {
    id: "s3",
    name: "Access Storage Croydon",
    code: "ACC-CROY",
    postcode: "CR0 2AB",
    address: "Purley Way, Croydon",
  },
  {
    id: "s4",
    name: "Tesco Extra",
    code: "TES-DOWN",
    postcode: "BR1 3AB",
    address: "Downham Way, Bromley",
  },
  {
    id: "s5",
    name: "Tesco Superstore",
    code: "TES-BROM",
    postcode: "BR2 9XY",
    address: "High Street, Bromley",
  },
];

const OFFICERS = [
  { id: "o1", name: "John Smith" },
  { id: "o2", name: "Jane Doe" },
  { id: "o3", name: "John Baker" },
];

const PARTNERS = [
  { id: "p1", name: "Nexus Security" },
  { id: "p2", name: "Keyholding Company" },
];

const CTX: ResolveContext = {
  sites: SITES,
  officers: OFFICERS,
  partners: PARTNERS,
};

describe("matchSite", () => {
  it("matches a unique substring of the name", () => {
    const m = matchSite("Neasden", SITES);
    expect(m.kind).toBe("one");
    if (m.kind === "one") expect(m.site.id).toBe("s1");
  });

  it("matches an exact code", () => {
    const m = matchSite("SHU-NORB", SITES);
    expect(m.kind).toBe("one");
    if (m.kind === "one") expect(m.site.id).toBe("s2");
  });

  it("matches by postcode", () => {
    const m = matchSite("NW10", SITES);
    expect(m.kind).toBe("one");
    if (m.kind === "one") expect(m.site.id).toBe("s1");
  });

  it("returns many when a query hits several sites", () => {
    const m = matchSite("Shurgard", SITES);
    expect(m.kind).toBe("many");
    if (m.kind === "many") expect(m.sites).toHaveLength(2);
  });

  it("takes the town alone as a client site's exact name (Shurgard Harrow)", () => {
    const sites = [
      { id: "h1", name: "Shurgard Harrow", code: "SH-53", postcode: "HA3 6NY" },
      { id: "h2", name: "Harrow Weald Depot", code: null, postcode: "HA3 5AA" },
      { id: "b1", name: "Shurgard Bow", code: "SH-35", postcode: "E3 3PA" },
      { id: "b2", name: "Rainbow Works", code: null, postcode: "E3 1AA" },
    ];
    expect(matchSite("Harrow", sites)).toMatchObject({ kind: "one", site: { id: "h1" } });
    expect(matchSite("bow", sites)).toMatchObject({ kind: "one", site: { id: "b1" } });
    expect(matchSite("shurgar harrow", sites)).toMatchObject({ kind: "one", site: { id: "h1" } });
  });

  it("returns none for an unknown site", () => {
    expect(matchSite("Wembley", SITES).kind).toBe("none");
  });

  it("returns none for an empty query", () => {
    expect(matchSite("   ", SITES).kind).toBe("none");
  });

  it("matches name + area across fields (tesco downham)", () => {
    const m = matchSite("tesco downham", SITES);
    expect(m.kind).toBe("one");
    if (m.kind === "one") expect(m.site.id).toBe("s4");
  });

  it("matches name + postcode across fields (tesco br1)", () => {
    const m = matchSite("tesco br1", SITES);
    expect(m.kind).toBe("one");
    if (m.kind === "one") expect(m.site.id).toBe("s4");
  });

  it("lists both when the query is just the shared name (tesco)", () => {
    const m = matchSite("tesco", SITES);
    expect(m.kind).toBe("many");
    if (m.kind === "many") expect(m.sites.map((s) => s.id).sort()).toEqual([
      "s4",
      "s5",
    ]);
  });

  it("matches on the address alone (downham)", () => {
    const m = matchSite("downham", SITES);
    expect(m.kind).toBe("one");
    if (m.kind === "one") expect(m.site.id).toBe("s4");
  });

  it("doesn't pick a site on a number or the word 'site' alone", () => {
    const sites = [
      ...SITES,
      { id: "a1", name: "Adhoc - SUP00202", code: null, postcode: "DA1 1AA", address: "Site office, Unit 1" },
      { id: "d1", name: "Dartford Site 1", code: null, postcode: "DA2 6QQ", address: "Crossways" },
      { id: "d2", name: "Dartford Site 12", code: null, postcode: "DA2 6QR", address: "Crossways" },
    ];
    // A typo leaves only "site" and "1" — they mustn't find the ad-hoc site.
    expect(matchSite("Dratford site 1", sites).kind).toBe("none");
    expect(matchSite("site 1", sites).kind).toBe("none");
    // Spelt right, the number settles which Dartford site: whole words only.
    const m = matchSite("Dartford site 1", sites);
    expect(m.kind).toBe("one");
    if (m.kind === "one") expect(m.site.id).toBe("d1");
    const m12 = matchSite("Dartford site 12", sites);
    expect(m12.kind).toBe("one");
    if (m12.kind === "one") expect(m12.site.id).toBe("d2");
  });

  it("doesn't pick a site on 'end' alone (two places that both end in End)", () => {
    const sites = [
      ...SITES,
      { id: "fe", name: "Fern End", code: null, postcode: "SO99 1AA", address: "Mill Road, Fern End" },
    ];
    // Another "… End" that isn't in the list: "end" mustn't find Fern End.
    expect(matchSite("Ashby End", sites).kind).toBe("none");
    expect(matchSite("end", sites).kind).toBe("none");
    // Its own name still finds it, whole or in part.
    for (const q of ["Fern End", "fern"]) {
      const m = matchSite(q, sites);
      expect(m.kind).toBe("one");
      if (m.kind === "one") expect(m.site.id).toBe("fe");
    }
  });

  it("still matches a short postcode area with a name (tesco br1)", () => {
    const m = matchSite("Tesco BR1", SITES);
    expect(m.kind).toBe("one");
    if (m.kind === "one") expect(m.site.id).toBe("s4");
  });

  it("ignores words that don't appear rather than failing (extra words)", () => {
    // 'alarm' isn't a site field — the site words still win.
    const m = matchSite("shurgard neasden alarm", SITES);
    expect(m.kind).toBe("one");
    if (m.kind === "one") expect(m.site.id).toBe("s1");
  });
});

describe("resolveScope", () => {
  const ctx = { sites: SITES, customers: CUSTOMERS, partners: PARTNERS };

  it("resolves a specific site (Shurgard Neasden → site)", () => {
    const r = resolveScope("Shurgard Neasden", ctx);
    expect(r.kind).toBe("site");
    if (r.kind === "site") expect(r.id).toBe("s1");
  });

  it("resolves an account-level name to the customer (Shurgard → customer)", () => {
    const r = resolveScope("Shurgard", ctx);
    expect(r.kind).toBe("customer");
    if (r.kind === "customer") expect(r.id).toBe("c1");
  });

  it("resolves a site by its own name (Neasden → site)", () => {
    const r = resolveScope("Neasden", ctx);
    expect(r.kind).toBe("site");
    if (r.kind === "site") expect(r.id).toBe("s1");
  });

  it("falls to a partner when it's not a site or customer (Nexus)", () => {
    const r = resolveScope("Nexus", ctx);
    expect(r.kind).toBe("partner");
    if (r.kind === "partner") expect(r.id).toBe("p1");
  });

  it("returns none for a stray word / person's name (Zaryab)", () => {
    expect(resolveScope("Zaryab", ctx).kind).toBe("none");
    expect(resolveScope("", ctx).kind).toBe("none");
  });
});

describe("matchPerson", () => {
  it("matches a unique first name", () => {
    const m = matchPerson("Jane", OFFICERS);
    expect(m.kind).toBe("one");
    if (m.kind === "one") expect(m.person.id).toBe("o2");
  });

  it("is ambiguous when a first name matches several", () => {
    const m = matchPerson("John", OFFICERS);
    expect(m.kind).toBe("many");
    if (m.kind === "many") expect(m.people).toHaveLength(2);
  });

  it("resolves the ambiguity with a surname", () => {
    const m = matchPerson("John Baker", OFFICERS);
    expect(m.kind).toBe("one");
    if (m.kind === "one") expect(m.person.id).toBe("o3");
  });

  it("returns none when nobody matches", () => {
    expect(matchPerson("Nobody", OFFICERS).kind).toBe("none");
  });
});

describe("resolveCallout", () => {
  it("resolves a full officer callout and defaults the source from the type", () => {
    const r = resolveCallout(
      {
        siteQuery: "Neasden",
        type: "ALARM_RESPONSE",
        handlerKind: "officer",
        officerName: "Jane",
      },
      CTX,
    );
    expect(r.ok).toBe(true);
    expect(r.data).toBeDefined();
    expect(r.data?.siteId).toBe("s1");
    expect(r.data?.assignedToUserId).toBe("o2");
    expect(r.data?.type).toBe("ALARM_RESPONSE");
    expect(r.data?.source).toBe("ALARM"); // defaulted from type
    expect(r.data?.priority).toBe("MEDIUM");
    expect(r.data?.scheduledFor).toBeNull();
    expect(r.summary).toContain("Shurgard Neasden");
    expect(r.summary).toContain("Jane Doe");
  });

  it("resolves a partner hand-off and defaults a non-alarm source", () => {
    const r = resolveCallout(
      {
        siteQuery: "Norbury",
        type: "LOCK",
        handlerKind: "partner",
        partnerName: "Nexus",
      },
      CTX,
    );
    expect(r.ok).toBe(true);
    expect(r.data?.handlerKind).toBe("partner");
    expect(r.data?.handlerPartnerId).toBe("p1");
    expect(r.data?.source).toBe("CUSTOMER_REQUEST");
    expect(r.data?.assignedToUserId).toBeNull();
  });

  it("flags an unknown site", () => {
    const r = resolveCallout(
      {
        siteQuery: "Wembley",
        type: "ADHOC",
        handlerKind: "officer",
        officerName: "Jane",
      },
      CTX,
    );
    expect(r.ok).toBe(false);
    expect(r.data).toBeUndefined();
    expect(r.problems.some((p) => p.includes("Wembley"))).toBe(true);
  });

  it("flags an ambiguous officer", () => {
    const r = resolveCallout(
      {
        siteQuery: "Neasden",
        type: "ALARM_RESPONSE",
        handlerKind: "officer",
        officerName: "John",
      },
      CTX,
    );
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.toLowerCase().includes("several"))).toBe(
      true,
    );
  });

  it("asks who should attend when no officer is named", () => {
    const r = resolveCallout(
      { siteQuery: "Neasden", type: "ALARM_RESPONSE", handlerKind: "officer" },
      CTX,
    );
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.toLowerCase().includes("who"))).toBe(true);
  });

  it("parses a UK wall-clock scheduledFor into a Date", () => {
    const r = resolveCallout(
      {
        siteQuery: "Neasden",
        type: "ALARM_RESPONSE",
        handlerKind: "officer",
        officerName: "Jane",
        scheduledFor: "2026-07-25T21:00",
      },
      CTX,
    );
    expect(r.ok).toBe(true);
    expect(r.data?.scheduledFor).toBeInstanceOf(Date);
    expect(Number.isNaN(r.data!.scheduledFor!.getTime())).toBe(false);
  });

  it("flags an unreadable time", () => {
    const r = resolveCallout(
      {
        siteQuery: "Neasden",
        type: "ALARM_RESPONSE",
        handlerKind: "officer",
        officerName: "Jane",
        scheduledFor: "tonight-ish",
      },
      CTX,
    );
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.toLowerCase().includes("time"))).toBe(true);
  });

  it("coerces an unknown type to ADHOC", () => {
    const r = resolveCallout(
      {
        siteQuery: "Neasden",
        type: "SOMETHING_ELSE",
        handlerKind: "officer",
        officerName: "Jane",
      },
      CTX,
    );
    expect(r.ok).toBe(true);
    expect(r.data?.type).toBe("ADHOC");
  });
});

describe("callout callback_data", () => {
  it("round-trips a confirm action", () => {
    const data = calloutConfirmData("abc123");
    expect(data).toBe("coc:abc123");
    expect(decodeCalloutAction(data)).toEqual({
      action: "confirm",
      draftId: "abc123",
    });
  });

  it("round-trips a cancel action", () => {
    const data = calloutCancelData("xyz789");
    expect(data).toBe("cox:xyz789");
    expect(decodeCalloutAction(data)).toEqual({
      action: "cancel",
      draftId: "xyz789",
    });
  });

  it("preserves a UUID draft id with hyphens", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(decodeCalloutAction(calloutConfirmData(id))?.draftId).toBe(id);
  });

  it("returns null for unrelated data", () => {
    expect(decodeCalloutAction("garbage")).toBeNull();
    expect(decodeCalloutAction("")).toBeNull();
  });

  it("stays within Telegram's 64-byte callback_data limit", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(calloutConfirmData(id).length).toBeLessThanOrEqual(64);
  });
});

describe("job action callback_data", () => {
  const id = "00000000-0000-4000-8000-000000000009";

  it("round-trips on-site and complete", () => {
    expect(decodeJobAction(jobActionData("onsite", id))).toEqual({
      action: "onsite",
      jobId: id,
    });
    expect(decodeJobAction(jobActionData("complete", id))).toEqual({
      action: "complete",
      jobId: id,
    });
  });

  it("does not collide with callout actions", () => {
    expect(decodeJobAction(calloutConfirmData(id))).toBeNull();
    expect(decodeCalloutAction(jobActionData("onsite", id))).toBeNull();
  });

  it("returns null for unrelated data and stays within 64 bytes", () => {
    expect(decodeJobAction("nope")).toBeNull();
    expect(jobActionData("complete", id).length).toBeLessThanOrEqual(64);
  });
});
