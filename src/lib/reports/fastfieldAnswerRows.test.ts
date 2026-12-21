import { describe, expect, it } from "vitest";
import { MAX_ANSWER_CHARS, answerRows, mapPoints, pictureUrls } from "./fastfieldAnswerRows";

const PHOTO = "https://store1.public.blob.vercel-storage.com/uploads/fastfield/s1/photo-1.jpg";
const PHOTO2 = "https://store1.public.blob.vercel-storage.com/uploads/fastfield/s1/photo-2.jpg";
const SIG = "https://store1.public.blob.vercel-storage.com/uploads/fastfield/s1/signature.png";
const SENT = new Date("2026-11-23T21:30:00Z");

describe("answerRows", () => {
  it("keeps form order and reads each kind of answer", () => {
    const rows = answerRows(
      [
        { key: "t1", label: "Site name", type: "TextBox", value: "Riverside Storage" },
        { key: "d1", label: "Arrival", type: "DatePicker", value: "2026-11-23T21:05:00Z" },
        { key: "q1", label: "All doors secure?", type: "ThreeState", value: 1 },
        { key: "q2", label: "Lights on?", type: "ThreeState", value: "0" },
        { key: "g1", label: "Location", type: "Location", value: { latitude: 51.5, longitude: -0.1, formatted_address: "1 Test Road" } },
        { key: "p1", label: "Photos", type: "MultiPhotoPicker", value: [{ url: PHOTO, comment: " Gate shut " }] },
        { key: "s1", label: "Officer signature", type: "SignatureCapture", value: SIG },
      ],
      [PHOTO],
      SENT,
    );
    expect(rows).toEqual([
      { kind: "text", label: "Site name", text: "Riverside Storage" },
      { kind: "text", label: "Arrival", text: "23 Nov, 21:05" },
      { kind: "text", label: "All doors secure?", text: "Yes" },
      { kind: "text", label: "Lights on?", text: "No" },
      { kind: "map", label: "Location", point: { lat: 51.5, lng: -0.1 }, address: "1 Test Road" },
      { kind: "photos", label: "Photos", photos: [{ url: PHOTO, comment: "Gate shut" }] },
      { kind: "signature", label: "Officer signature", url: SIG },
    ]);
  });

  it("shows a location as a map with its address, never the coordinates", () => {
    const rows = answerRows(
      [
        { key: "g1", label: "Location", type: "Location", value: { latitude: "51.50809", longitude: "-0.12804", formatted_address: "N/A" } },
        { key: "g2", label: "Where", type: "Location", value: { latitude: 0, longitude: 0, formatted_address: "2 Test Street" } },
        { key: "g3", label: "Nowhere", type: "Location", value: { latitude: 0, longitude: 0 } },
      ],
      [],
      SENT,
    );
    expect(rows).toEqual([
      { kind: "map", label: "Location", point: { lat: 51.50809, lng: -0.12804 }, address: null },
      // No position from the phone (0,0): the address alone, as words.
      { kind: "text", label: "Where", text: "2 Test Street" },
    ]);
    expect(JSON.stringify(rows.filter((r) => r.kind === "text"))).not.toMatch(/51\.5|0\.128/);
    expect(mapPoints(rows)).toEqual([{ lat: 51.50809, lng: -0.12804 }]);
    expect(pictureUrls(rows)).toEqual([]);
  });

  it("leaves out blank answers and photo fields with no photos", () => {
    const rows = answerRows(
      [
        { key: "t1", label: "Notes", type: "TextArea", value: "  " },
        { key: "t2", label: "Name", type: "TextBox", value: null },
        { key: "p1", label: "Photos", type: "MultiPhotoPicker", value: [] },
        { key: "t3", label: "Incident", type: "TextBox", value: "None" },
      ],
      [],
      SENT,
    );
    expect(rows).toEqual([{ kind: "text", label: "Incident", text: "None" }]);
  });

  it("adds photos the answers don't hold, then the signature, at the end", () => {
    const rows = answerRows(
      [{ key: "p1", label: "Photos", type: "MultiPhotoPicker", value: [{ url: PHOTO }] }],
      [PHOTO, PHOTO2],
      SENT,
      SIG,
    );
    expect(rows.slice(1)).toEqual([
      { kind: "photos", label: "Other photos", photos: [{ url: PHOTO2, comment: null }] },
      { kind: "signature", label: "Signature", url: SIG },
    ]);
  });

  it("never takes a picture from a non-web address", () => {
    const rows = answerRows(
      [{ key: "p1", label: "Photos", type: "MultiPhotoPicker", value: [{ url: "javascript:alert(1)" }, { url: PHOTO }] }],
      ["file:///etc/passwd"],
      SENT,
      "data:image/png;base64,AAAA",
    );
    expect(rows).toEqual([{ kind: "photos", label: "Photos", photos: [{ url: PHOTO, comment: null }] }]);
  });

  it("cuts very long answers", () => {
    const rows = answerRows(
      [{ key: "t1", label: "Notes", type: "TextArea", value: "x".repeat(MAX_ANSWER_CHARS + 50) }],
      [],
      SENT,
    );
    expect(rows[0]).toMatchObject({ kind: "text" });
    expect((rows[0] as { text: string }).text).toHaveLength(MAX_ANSWER_CHARS + 1);
  });

  it("copes with answers that aren't a list", () => {
    expect(answerRows(null, [], SENT)).toEqual([]);
    expect(answerRows({ not: "a list" }, [PHOTO], SENT)).toEqual([
      { kind: "photos", label: "Other photos", photos: [{ url: PHOTO, comment: null }] },
    ]);
  });
});

describe("pictureUrls", () => {
  it("lists each picture once, in order", () => {
    const rows = answerRows(
      [
        { key: "p1", label: "Photos", type: "MultiPhotoPicker", value: [{ url: PHOTO }, { url: PHOTO2 }] },
        { key: "p2", label: "More photos", type: "MultiPhotoPicker", value: [{ url: PHOTO }] },
      ],
      [],
      SENT,
      SIG,
    );
    expect(pictureUrls(rows)).toEqual([PHOTO, PHOTO2, SIG]);
  });
});
