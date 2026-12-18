import { describe, expect, it } from "vitest";
import { searchWords, siteMatchesSearch, type SearchableSite } from "./siteSearch";

const HARROW: SearchableSite = {
  name: "Shurgard Harrow",
  code: "SH-53",
  postcode: "HA3 6NY",
  address: "Kenton Road, Harrow",
  customerName: "Shurgard",
};
const ACCESS_HARROW: SearchableSite = {
  name: "Access Self Storage Harrow",
  code: null,
  postcode: "HA1 2AB",
  customerName: "Access",
};
const NEXUS_HARROW: SearchableSite = {
  name: "Harrow Leisure Centre",
  postcode: "HA3 5BD",
  partnerName: "Nexus Security",
};
const ROMFORD: SearchableSite = { name: "Shurgard Romford", code: "SH-65", postcode: "RM70PT", customerName: "Shurgard" };
const SITES = [HARROW, ACCESS_HARROW, NEXUS_HARROW, ROMFORD];

const find = (q: string) => SITES.filter((s) => siteMatchesSearch(s, q)).map((s) => s.name);

describe("searchWords", () => {
  it("splits on spaces, lower-cases and trims punctuation from the ends", () => {
    expect(searchWords("  Shurgard,  Harrow! ")).toEqual(["shurgard", "harrow"]);
    expect(searchWords("SH-53")).toEqual(["sh-53"]);
    expect(searchWords(" - & ")).toEqual([]);
    expect(searchWords(null)).toEqual([]);
  });
  it("keeps at most ten words", () => {
    expect(searchWords("a b c d e f g h i j k l")).toHaveLength(10);
  });
});

describe("siteMatchesSearch", () => {
  it("finds only Shurgard's site for client + town, in any order", () => {
    expect(find("Shurgard Harrow")).toEqual(["Shurgard Harrow"]);
    expect(find("harrow shurgard")).toEqual(["Shurgard Harrow"]);
  });

  it("finds it when the client's name is cut short", () => {
    expect(find("Shurgar Romford")).toEqual(["Shurgard Romford"]);
  });

  it("finds every client's site for the town alone", () => {
    expect(find("Harrow")).toEqual(["Shurgard Harrow", "Access Self Storage Harrow", "Harrow Leisure Centre"]);
  });

  it("matches by the client's or partner's name even when the site name lacks it", () => {
    expect(find("Access Harrow")).toEqual(["Access Self Storage Harrow"]);
    expect(find("Nexus Harrow")).toEqual(["Harrow Leisure Centre"]);
  });

  it("matches postcodes spaced or not, and codes", () => {
    expect(find("HA3 6NY")).toEqual(["Shurgard Harrow"]);
    expect(find("ha36ny")).toEqual(["Shurgard Harrow"]);
    expect(find("RM7 0PT")).toEqual(["Shurgard Romford"]);
    expect(find("SH-65")).toEqual(["Shurgard Romford"]);
  });

  it("needs every word to match", () => {
    expect(find("Shurgard Wembley")).toEqual([]);
  });

  it("matches everything for an empty search", () => {
    expect(find("   ")).toHaveLength(SITES.length);
  });
});
