import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { officerByName } from "./officers";

// Fictional officers.
const officers = [
  { id: "1", name: "Sam Example" },
  { id: "2", name: "Ria Sample" },
  { id: "3", name: "Wes Test" },
  { id: "4", name: "Wesley Other" },
  { id: "5", name: "1st Nationwide Security" },
];

describe("officerByName", () => {
  it("takes the whole name, any case", () => {
    expect(officerByName("ria sample", officers).id).toBe("2");
  });

  it("prefers whole words over part of a word", () => {
    // "Sam" is in "Ria Sample" too, but only Sam Example has the word.
    expect(officerByName("Sam", officers).id).toBe("1");
    expect(officerByName("wes", officers).id).toBe("3");
  });

  it("takes the start of a word when nothing has the whole word", () => {
    expect(officerByName("Exam", officers).id).toBe("1");
    expect(officerByName("nation", officers).id).toBe("5");
  });

  it("says which officers fit when several do", () => {
    expect(() => officerByName("We", officers)).toThrow(/several officers \(Wes Test, Wesley Other\)/);
  });

  it("lists the officers when nobody fits", () => {
    expect(() => officerByName("Zed", officers)).toThrow(/No active officer is called "Zed"\. Officers: Sam Example/);
  });
});
