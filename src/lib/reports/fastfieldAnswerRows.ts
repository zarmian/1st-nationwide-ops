import {
  answerCoords,
  answerKind,
  answerText,
  parseFastFieldTime,
  type FastFieldAnswer,
} from "@/lib/fastfield";
import { formatDateTime } from "@/lib/dates";
import { safeLinkUrl } from "@/lib/fastfieldIntake";
import { mapPoint, type MapPoint } from "@/lib/mapPicture";

/**
 * A FastField report's answers for print, in form order — read the same way
 * as on screen (components/FastFieldAnswers.tsx): a date as typed (settled by
 * when it was sent when it reads both ways), Yes / No / N/A, a location as a
 * map picture with its address (never the coordinates — owner, Dec 2026),
 * photos and the signature as pictures. Answers left
 * blank are left out, and so is a photo field with no photos. Photos the
 * answers don't already hold (photoUrls) come last as "Other photos"; the
 * signature, when no answer holds it, as "Signature".
 */

export type PrintPhoto = { url: string; comment: string | null };

export type AnswerRow =
  | { kind: "text"; label: string; text: string }
  | { kind: "photos"; label: string; photos: PrintPhoto[] }
  | { kind: "signature"; label: string; url: string }
  /** A map picture of `point` (lib/staticMap.ts loadMapsForPrint, by mapKey). */
  | { kind: "map"; label: string; point: MapPoint; address: string | null };

/** Long answers are cut here, so one report can't run to pages of text. */
export const MAX_ANSWER_CHARS = 4000;

const TRI: Record<number, string> = { 0: "No", 1: "Yes", 2: "N/A" };

function photosOf(value: unknown): PrintPhoto[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((p) => {
    if (!p || typeof p !== "object") return [];
    const o = p as { url?: unknown; comment?: unknown };
    const url = safeLinkUrl(o.url);
    if (!url) return [];
    const comment = typeof o.comment === "string" && o.comment.trim() ? o.comment.trim() : null;
    return [{ url, comment }];
  });
}

const cut = (s: string) => (s.length > MAX_ANSWER_CHARS ? `${s.slice(0, MAX_ANSWER_CHARS)}…` : s);

/** The address FastField looked up for a location answer, if any. */
function addressOf(a: FastFieldAnswer): string | null {
  const v = a.value && typeof a.value === "object" ? (a.value as Record<string, unknown>) : null;
  const address = v ? answerText(v.formatted_address) : null;
  return address && address !== "N/A" ? cut(address) : null;
}

function textOf(a: FastFieldAnswer, sentAt: Date | null): string | null {
  const kind = answerKind(a.type);
  if (kind === "date") {
    const t = parseFastFieldTime(a.value, sentAt);
    return t ? formatDateTime(t) : answerText(a.value);
  }
  if (kind === "tri") {
    const n = typeof a.value === "string" ? Number(a.value) : a.value;
    if (typeof n === "number" && n in TRI) return TRI[n];
  }
  return (
    answerText(a.value) ??
    (a.value && typeof a.value === "object" ? JSON.stringify(a.value).slice(0, 500) : null)
  );
}

export function answerRows(
  answers: unknown,
  photoUrls: string[],
  sentAt: Date | null,
  signatureUrl: string | null = null,
): AnswerRow[] {
  const list = (Array.isArray(answers) ? answers : []) as FastFieldAnswer[];
  const rows: AnswerRow[] = [];
  const shown = new Set<string>();
  for (const a of list) {
    if (!a || typeof a !== "object") continue;
    const label = typeof a.label === "string" && a.label.trim() ? a.label.trim() : "—";
    const kind = answerKind(typeof a.type === "string" ? a.type : "");
    if (kind === "photo") {
      const photos = photosOf(a.value);
      photos.forEach((p) => shown.add(p.url));
      if (photos.length) rows.push({ kind: "photos", label, photos });
      continue;
    }
    if (kind === "signature") {
      const url = safeLinkUrl(a.value);
      if (url?.startsWith("https://")) {
        shown.add(url);
        rows.push({ kind: "signature", label, url });
      }
      continue;
    }
    if (kind === "location") {
      const c = answerCoords(a);
      const point = c ? mapPoint(c.lat, c.lng) : null;
      const address = addressOf(a);
      if (point) rows.push({ kind: "map", label, point, address });
      else if (address) rows.push({ kind: "text", label, text: address });
      continue;
    }
    const text = textOf(a, sentAt);
    if (text) rows.push({ kind: "text", label, text: cut(text) });
  }
  const extra = photoUrls
    .map(safeLinkUrl)
    .filter((u): u is string => u !== null && !shown.has(u));
  if (extra.length) {
    extra.forEach((u) => shown.add(u));
    rows.push({ kind: "photos", label: "Other photos", photos: extra.map((url) => ({ url, comment: null })) });
  }
  const sig = safeLinkUrl(signatureUrl);
  if (sig?.startsWith("https://") && !shown.has(sig)) {
    rows.push({ kind: "signature", label: "Signature", url: sig });
  }
  return rows;
}

/** The places the rows show maps of (loadMapsForPrint). */
export function mapPoints(rows: ReadonlyArray<{ kind: string; point?: MapPoint }>): MapPoint[] {
  return rows.flatMap((r) => (r.kind === "map" && r.point ? [r.point] : []));
}

/** Every picture the rows show, in order, once each — what to fetch. */
export function pictureUrls(rows: AnswerRow[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const urls = r.kind === "photos" ? r.photos.map((p) => p.url) : r.kind === "signature" ? [r.url] : [];
    for (const u of urls) {
      if (!seen.has(u)) {
        seen.add(u);
        out.push(u);
      }
    }
  }
  return out;
}
