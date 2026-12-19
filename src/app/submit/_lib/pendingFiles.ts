/**
 * Photos and signatures on the report form wait on the phone until the
 * officer presses Submit — many sites have no signal — and are sent then
 * (sendPendingFiles.ts). A waiting one is a PendingFile in the form's
 * answers; once sent it becomes what the server expects: { url, name } for
 * a photo, the URL for a signature.
 *
 * Pure: no network, no React.
 */

export type PendingFile = {
  /** Tells waiting files apart, so the right one is swapped once it's sent. */
  pendingId: string;
  /** The photo itself, held in memory (and in the saved draft). */
  blob: Blob;
  name: string;
};

/** A photo already sent, as the server stores it. */
export type SentPhoto = { url: string; name: string | null };
export type PhotoValue = SentPhoto | PendingFile;
/** A signature: sent (its URL), waiting, or not given. */
export type SignatureValue = string | PendingFile | null;

export function isPendingFile(v: unknown): v is PendingFile {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return typeof o.pendingId === "string" && typeof Blob !== "undefined" && o.blob instanceof Blob;
}

export function newPendingId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** A waiting file and where it sits in the answers. */
export type PendingSlot = {
  key: string;
  /** "photo" in a photo list, "signature" for a signature answer. */
  kind: "photo" | "signature";
  file: PendingFile;
};

/** Every waiting file in the answers, in the order they'll be sent. */
export function pendingSlots(answers: Record<string, unknown>): PendingSlot[] {
  const out: PendingSlot[] = [];
  for (const [key, v] of Object.entries(answers)) {
    if (isPendingFile(v)) out.push({ key, kind: "signature", file: v });
    else if (Array.isArray(v)) {
      for (const item of v) if (isPendingFile(item)) out.push({ key, kind: "photo", file: item });
    }
  }
  return out;
}

/** How many photos / signatures are waiting — each once, though one can sit
 *  on two questions (carried over when the type of job changed). */
export function countPending(answers: Record<string, unknown>): number {
  return new Set(pendingSlots(answers).map((x) => x.file.pendingId)).size;
}

/**
 * The answers with one waiting file swapped for what was sent — found by its
 * pendingId, so answers changed meanwhile (a photo removed) still line up:
 * a photo becomes { url, name }, a signature its URL. Unchanged when the
 * file is no longer there.
 */
export function withSent(
  answers: Record<string, unknown>,
  key: string,
  pendingId: string,
  url: string,
): Record<string, unknown> {
  const v = answers[key];
  if (isPendingFile(v)) {
    return v.pendingId === pendingId ? { ...answers, [key]: url } : answers;
  }
  if (Array.isArray(v)) {
    const i = v.findIndex((item) => isPendingFile(item) && item.pendingId === pendingId);
    if (i < 0) return answers;
    const next = [...v];
    const file = v[i] as PendingFile;
    next[i] = { url, name: file.name } satisfies SentPhoto;
    return { ...answers, [key]: next };
  }
  return answers;
}
