import { describe, expect, it } from "vitest";
import { bareSiteName, siteNamePrefix, siteNameVariants, withSiteNamePrefix } from "./siteNames";

describe("siteNamePrefix", () => {
  it("knows Shurgard, in any case", () => {
    expect(siteNamePrefix("Shurgard")).toBe("Shurgard");
    expect(siteNamePrefix("  shurgard ")).toBe("Shurgard");
  });
  it("has none for other customers or no customer", () => {
    expect(siteNamePrefix("Aegis")).toBeNull();
    expect(siteNamePrefix("Shurgard UK Holdings")).toBeNull();
    expect(siteNamePrefix(null)).toBeNull();
    expect(siteNamePrefix("")).toBeNull();
  });
});

describe("withSiteNamePrefix", () => {
  it("puts Shurgard in front of a Shurgard site's name", () => {
    expect(withSiteNamePrefix("Harrow", "Shurgard")).toBe("Shurgard Harrow");
    expect(withSiteNamePrefix("Barking - Beckton", "Shurgard")).toBe("Shurgard Barking - Beckton");
    expect(withSiteNamePrefix("  Reading   A33 Relief Road ", "Shurgard")).toBe("Shurgard Reading A33 Relief Road");
  });

  it("leaves a name that already starts with it, tidying the word's case", () => {
    expect(withSiteNamePrefix("Shurgard Altrincham", "Shurgard")).toBe("Shurgard Altrincham");
    expect(withSiteNamePrefix("shurgard harrow", "Shurgard")).toBe("Shurgard harrow");
    expect(withSiteNamePrefix("SHURGARD - Romford", "Shurgard")).toBe("Shurgard - Romford");
    expect(withSiteNamePrefix("Shurgard", "Shurgard")).toBe("Shurgard");
  });

  it("moves the client's name to the front when it's further along", () => {
    expect(withSiteNamePrefix("Harrow (Shurgard)", "Shurgard")).toBe("Shurgard Harrow");
    expect(withSiteNamePrefix("Harrow - Shurgard", "Shurgard")).toBe("Shurgard Harrow");
    expect(withSiteNamePrefix("Harrow Shurgard Self Storage", "Shurgard")).toBe("Shurgard Harrow Self Storage");
    expect(withSiteNamePrefix("(Shurgard)", "Shurgard")).toBe("Shurgard");
  });

  it("doesn't take a longer word for the client's name", () => {
    expect(withSiteNamePrefix("Shurgardian Way", "Shurgard")).toBe("Shurgard Shurgardian Way");
  });

  it("only tidies names for customers without a prefix", () => {
    expect(withSiteNamePrefix("Harrow", "Aegis")).toBe("Harrow");
    expect(withSiteNamePrefix(" Harrow  Road ", null)).toBe("Harrow Road");
    expect(withSiteNamePrefix("", "Shurgard")).toBe("");
  });
});

describe("bareSiteName", () => {
  it("drops the client's name from the front", () => {
    expect(bareSiteName("Shurgard Harrow")).toBe("Harrow");
    expect(bareSiteName("shurgard - Barking - Beckton")).toBe("Barking - Beckton");
  });
  it("is null without a prefix, or with nothing after it", () => {
    expect(bareSiteName("Harrow")).toBeNull();
    expect(bareSiteName("Shurgardian Way")).toBeNull();
    expect(bareSiteName("Shurgard")).toBeNull();
    expect(bareSiteName("Access Self Storage Harrow")).toBeNull();
  });
});

describe("siteNameVariants", () => {
  it("covers the name as given and with Shurgard in front", () => {
    expect(siteNameVariants("Harrow")).toEqual(["Harrow", "Shurgard Harrow"]);
    expect(siteNameVariants("Shurgard Harrow")).toEqual(["Shurgard Harrow"]);
  });
});
