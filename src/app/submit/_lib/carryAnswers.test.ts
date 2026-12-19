import { describe, expect, it } from "vitest";
import type { FieldDef } from "@/lib/formTemplates";
import { carryAnswers } from "./carryAnswers";
import type { PendingFile } from "./pendingFiles";

const f = (key: string, type: FieldDef["type"], meta?: FieldDef["meta"]): FieldDef =>
  ({ key, label: key, type, required: false, ...(meta ? { meta } : {}) }) as FieldDef;
const photo = (id: string): PendingFile => ({ pendingId: id, blob: new Blob([id], { type: "image/jpeg" }), name: `${id}.jpg` });

const PATROL = [f("notes", "textarea"), f("patrol_photos", "multiphoto", { maxCount: 5 }), f("sig", "signature")];
const LOCK = [f("notes", "textarea"), f("lock_photos", "multiphoto", { maxCount: 2 }), f("extra_photos", "multiphoto"), f("lock_sig", "signature")];

describe("carryAnswers", () => {
  it("moves photos onto the new form's empty photo questions, each up to its limit", () => {
    const values = { patrol_photos: [photo("a"), photo("b"), photo("c")] };
    const out = carryAnswers(values, PATROL, LOCK);
    expect((out.lock_photos as PendingFile[]).map((p) => p.pendingId)).toEqual(["a", "b"]);
    expect((out.extra_photos as PendingFile[]).map((p) => p.pendingId)).toEqual(["c"]);
  });

  it("keeps every answer, so switching back brings it back", () => {
    const values = { notes: "Gate checked", patrol_photos: [photo("a")] };
    const there = carryAnswers(values, PATROL, LOCK);
    expect(there.notes).toBe("Gate checked");
    expect(there.patrol_photos).toEqual(values.patrol_photos);
    const back = carryAnswers(there, LOCK, PATROL);
    expect(back.patrol_photos).toEqual(values.patrol_photos);
  });

  it("never overwrites photos the new form already has", () => {
    const values = { patrol_photos: [photo("a")], lock_photos: [photo("z")] };
    const out = carryAnswers(values, PATROL, LOCK);
    expect((out.lock_photos as PendingFile[]).map((p) => p.pendingId)).toEqual(["z"]);
    expect((out.extra_photos as PendingFile[]).map((p) => p.pendingId)).toEqual(["a"]);
  });

  it("moves the signature onto an empty signature question", () => {
    expect(carryAnswers({ sig: "https://x/sig.png" }, PATROL, LOCK).lock_sig).toBe("https://x/sig.png");
    expect(carryAnswers({ sig: "https://x/sig.png", lock_sig: "https://x/mine.png" }, PATROL, LOCK).lock_sig).toBe(
      "https://x/mine.png",
    );
  });

  it("counts a photo once even when it sits on two questions", () => {
    const a = photo("a");
    const out = carryAnswers({ patrol_photos: [a], other: [a] }, [...PATROL, f("other", "multiphoto")], LOCK);
    expect((out.lock_photos as PendingFile[]).length).toBe(1);
    expect(out.extra_photos).toBeUndefined();
  });
});
