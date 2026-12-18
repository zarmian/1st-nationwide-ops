import { describe, expect, it } from "vitest";
import { draftKey, joinFiles, splitFiles } from "./draftStore";
import { isPendingFile, type PendingFile } from "./pendingFiles";

const file = (id: string): PendingFile => ({ pendingId: id, blob: new Blob([id], { type: "image/jpeg" }), name: `${id}.jpg` });

describe("draftKey", () => {
  it("keys a draft by its job, visit or shift, else general", () => {
    expect(draftKey({ jobId: "j1", visitId: "v1" })).toBe("job:j1");
    expect(draftKey({ visitId: "v1" })).toBe("visit:v1");
    expect(draftKey({ shiftId: "s1" })).toBe("shift:s1");
    expect(draftKey({})).toBe("general");
  });
});

describe("splitFiles / joinFiles", () => {
  it("stores waiting photos once, apart from the answers, and puts them back", () => {
    const values = {
      notes: "ok",
      photos: [{ url: "https://x/1.jpg", name: "1.jpg" }, file("p2")],
      sig: file("s1"),
    };
    const { values: stored, files } = splitFiles(values);
    expect([...files.keys()]).toEqual(["p2", "s1"]);
    expect(JSON.parse(JSON.stringify(stored))).toEqual({
      notes: "ok",
      photos: [{ url: "https://x/1.jpg", name: "1.jpg" }, { __file: "p2", name: "p2.jpg" }],
      sig: { __file: "s1", name: "s1.jpg" },
    });
    const back = joinFiles(stored, new Map([...files].map(([id, f]) => [id, f.blob])));
    expect((back.photos as unknown[])[0]).toEqual({ url: "https://x/1.jpg", name: "1.jpg" });
    expect(isPendingFile((back.photos as unknown[])[1])).toBe(true);
    expect(isPendingFile(back.sig)).toBe(true);
  });

  it("leaves out a photo whose file was lost, and a lost signature", () => {
    const { values: stored } = splitFiles({ photos: [file("a"), file("b")], sig: file("s") });
    const back = joinFiles(stored, new Map([["b", new Blob(["b"])]]));
    expect((back.photos as PendingFile[]).map((p) => p.pendingId)).toEqual(["b"]);
    expect(back.sig).toBeNull();
  });
});
