import { describe, expect, it } from "vitest";
import { countPending, isPendingFile, pendingSlots, withSent, type PendingFile } from "./pendingFiles";

const file = (id: string, name = `${id}.jpg`): PendingFile => ({
  pendingId: id,
  blob: new Blob(["x"], { type: "image/jpeg" }),
  name,
});

describe("isPendingFile", () => {
  it("knows a waiting file from a sent photo, a URL or nothing", () => {
    expect(isPendingFile(file("a"))).toBe(true);
    expect(isPendingFile({ url: "https://x/a.jpg", name: "a.jpg" })).toBe(false);
    expect(isPendingFile("https://x/sig.png")).toBe(false);
    expect(isPendingFile(null)).toBe(false);
    expect(isPendingFile({ pendingId: "a", blob: "not a blob" })).toBe(false);
  });
});

describe("pendingSlots / countPending", () => {
  it("lists waiting photos and signatures, skipping sent ones and other answers", () => {
    const answers = {
      notes: "All quiet",
      photos: [{ url: "https://x/1.jpg", name: "1.jpg" }, file("p2"), file("p3")],
      sig: file("s1", "signature.png"),
      sentSig: "https://x/sig.png",
      ok: 1,
    };
    expect(pendingSlots(answers).map((s) => `${s.key}:${s.kind}:${s.file.pendingId}`)).toEqual([
      "photos:photo:p2",
      "photos:photo:p3",
      "sig:signature:s1",
    ]);
    expect(countPending(answers)).toBe(3);
    expect(countPending({ notes: "x", photos: [] })).toBe(0);
    // One photo on two questions (carried over to another form) counts once.
    const shared = file("p9");
    expect(countPending({ patrol_photos: [shared], lock_photos: [shared] })).toBe(1);
  });
});

describe("withSent", () => {
  it("swaps a sent photo for its URL and name, leaving the others waiting", () => {
    const answers = { photos: [file("p1"), file("p2", "door.jpg")] };
    const next = withSent(answers, "photos", "p2", "https://x/door-abc.jpg");
    expect((next.photos as unknown[])[1]).toEqual({ url: "https://x/door-abc.jpg", name: "door.jpg" });
    expect(isPendingFile((next.photos as unknown[])[0])).toBe(true);
    expect(isPendingFile((answers.photos as unknown[])[1])).toBe(true); // not changed in place
  });

  it("swaps a sent signature for its URL", () => {
    expect(withSent({ sig: file("s1") }, "sig", "s1", "https://x/sig.png")).toEqual({ sig: "https://x/sig.png" });
  });

  it("leaves the answers alone when the file has gone meanwhile", () => {
    const answers = { photos: [file("p1")], sig: file("s2") };
    expect(withSent(answers, "photos", "gone", "https://x/a.jpg")).toBe(answers);
    expect(withSent(answers, "sig", "s1", "https://x/b.png")).toBe(answers);
    expect(withSent(answers, "missing", "p1", "https://x/c.jpg")).toBe(answers);
  });
});
