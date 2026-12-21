import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));
import type { FieldDef } from "@/lib/formTemplates";
import { ATTENDED_BY, reportMapPoints, submissionRows, type ActivityReportData } from "./activityReport";

const f = (key: string, label: string, type: FieldDef["type"], extra: Partial<FieldDef> = {}): FieldDef =>
  ({ key, label, type, required: false, ...extra }) as FieldDef;

const FIELDS: FieldDef[] = [
  f("section_1", "Arrival", "section"),
  f("officer", "Officer name", "text"),
  f("sia", "SIA licence number", "text"),
  f("secure", "Site secure?", "tri"),
  f("police", "Police called?", "tri"),
  f("police_ref", "Police reference", "text", { showIf: { key: "police", is: "1" } }),
  f("section_2", "Nothing here", "section"),
  f("section_3", "Evidence", "section"),
  f("photos", "Photos", "multiphoto"),
  f("ok", "Lights off", "checkbox"),
  f("notes", "Officer notes", "textarea"),
  f("sig", "Signature", "signature"),
];

describe("submissionRows", () => {
  const rows = submissionRows(FIELDS, {
    officer: "Wes Test",
    sia: "1234 5678 9012 3456",
    secure: 1,
    police: 0,
    police_ref: "CAD 123 (hidden: police not called)",
    photos: [{ url: "https://x.public.blob.vercel-storage.com/uploads/photos/a.jpg", name: "a.jpg" }],
    ok: true,
    notes: "All quiet.",
    sig: "https://x.public.blob.vercel-storage.com/uploads/signatures/s.png",
  });

  it("never gives the officer's name or licence", () => {
    expect(rows.some((r) => r.kind !== "heading" && /officer name|sia/i.test(r.label))).toBe(false);
    expect(JSON.stringify(rows)).not.toContain("Wes Test");
    expect(ATTENDED_BY).toBe("1st Nationwide Mobile Patrol");
  });

  it("keeps the officer's notes, answers in words, photos and signature, in form order", () => {
    expect(rows).toEqual([
      { kind: "heading", label: "Arrival" },
      { kind: "text", label: "Site secure?", text: "Yes" },
      { kind: "text", label: "Police called?", text: "No" },
      { kind: "heading", label: "Evidence" },
      {
        kind: "photos",
        label: "Photos",
        photos: [{ url: "https://x.public.blob.vercel-storage.com/uploads/photos/a.jpg", comment: null }],
      },
      { kind: "text", label: "Lights off", text: "Yes" },
      { kind: "text", label: "Officer notes", text: "All quiet." },
      { kind: "signature", label: "Signature", url: "https://x.public.blob.vercel-storage.com/uploads/signatures/s.png" },
    ]);
  });

  it("shows a location as a map, never its coordinates", () => {
    const fields = [f("where", "Your location", "location"), f("notes", "Notes", "textarea")];
    const map = submissionRows(fields, { where: { lat: 51.50809, lng: -0.12804, accuracy: 12 }, notes: "Ok" });
    expect(map[0]).toEqual({ kind: "map", label: "Your location", point: { lat: 51.50809, lng: -0.12804 }, address: null });
    expect(map.some((r) => r.kind === "text" && /51\.5/.test(r.text))).toBe(false);
    // A phone with no position sends 0,0: nothing to show.
    expect(submissionRows(fields, { where: { lat: 0, lng: 0 } })).toEqual([]);
    const data = { sections: [{ title: "Report", formName: null, rows: map }] } as unknown as ActivityReportData;
    expect(reportMapPoints(data)).toEqual([{ lat: 51.50809, lng: -0.12804 }]);
  });

  it("leaves out questions that weren't showing, blanks and empty headings", () => {
    expect(JSON.stringify(rows)).not.toContain("CAD 123");
    expect(rows.some((r) => r.kind === "heading" && r.label === "Nothing here")).toBe(false);
    expect(submissionRows(FIELDS, { notes: "" })).toEqual([]);
  });
});
