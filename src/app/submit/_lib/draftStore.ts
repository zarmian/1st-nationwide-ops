/**
 * The report form's unsent report, kept in the phone's browser storage
 * (IndexedDB) so it survives the page being closed or reloaded: the camera
 * pushing the browser out of memory, or the officer driving off to find
 * signal before pressing Submit again. One draft per job / patrol visit /
 * shift (and one for a report not started from any); deleted once the
 * report is sent; dropped after a week.
 *
 * Photos are stored once each (store "files", keyed "<draft>|<pendingId>"),
 * the rest of the report as a small record (store "drafts") — so saving
 * after every pause in typing never rewrites megabytes of photos.
 *
 * Every call is best effort: where the browser won't store anything (some
 * private modes), saves report false and loads return null.
 */
import { isPendingFile, type PendingFile } from "./pendingFiles";

const DB_NAME = "onw-report-drafts";
const DRAFTS = "drafts";
const FILES = "files";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type ReportDraft = {
  savedAt: number;
  siteId: string;
  formType: string;
  name: string;
  arrivedAt: string;
  departedAt: string;
  /** The answers, waiting photos and signatures included. */
  values: Record<string, unknown>;
  /** Where the phone was while the report was filled in, for proof of presence. */
  fix: { lat: number; lng: number; at: number } | null;
  /** The report's own reference, so sending it twice never saves two. */
  clientRef?: string;
};

/** The draft's key: the job, visit or shift the report is for, else "general". */
export function draftKey(ids: { jobId?: string | null; visitId?: string | null; shiftId?: string | null }): string {
  if (ids.jobId) return `job:${ids.jobId}`;
  if (ids.visitId) return `visit:${ids.visitId}`;
  if (ids.shiftId) return `shift:${ids.shiftId}`;
  return "general";
}

/** A waiting file as it sits in the stored record: its photo is in FILES. */
type FileRef = { __file: string; name: string };

function isFileRef(v: unknown): v is FileRef {
  return !!v && typeof v === "object" && typeof (v as Record<string, unknown>).__file === "string";
}

const fileKey = (draft: string, id: string) => `${draft}|${id}`;
const draftFiles = (draft: string) => IDBKeyRange.bound(`${draft}|`, `${draft}|\uffff`);

/** Photos already in FILES, per draft — a save only writes new ones. */
const written = new Map<string, Set<string>>();

/** The answers with each waiting file swapped for a reference, and the files. */
export function splitFiles(values: Record<string, unknown>): {
  values: Record<string, unknown>;
  files: Map<string, PendingFile>;
} {
  const files = new Map<string, PendingFile>();
  const ref = (f: PendingFile): FileRef => {
    files.set(f.pendingId, f);
    return { __file: f.pendingId, name: f.name };
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) {
    if (isPendingFile(v)) out[k] = ref(v);
    else if (Array.isArray(v)) out[k] = v.map((item) => (isPendingFile(item) ? ref(item) : item));
    else out[k] = v;
  }
  return { values: out, files };
}

/** The stored answers with their photos put back (any photo lost is left out). */
export function joinFiles(values: Record<string, unknown>, blobs: Map<string, Blob>): Record<string, unknown> {
  const back = (r: FileRef): PendingFile | null => {
    const blob = blobs.get(r.__file);
    return blob ? { pendingId: r.__file, blob, name: r.name } : null;
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) {
    if (isFileRef(v)) out[k] = back(v);
    else if (Array.isArray(v)) out[k] = v.map((item) => (isFileRef(item) ? back(item) : item)).filter((item) => item !== null);
    else out[k] = v;
  }
  return out;
}

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DRAFTS)) db.createObjectStore(DRAFTS);
        if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadDraft(key: string): Promise<ReportDraft | null> {
  const db = await openDb();
  if (!db) return null;
  const found = await new Promise<{ draft: ReportDraft | undefined; blobs: Map<string, Blob> } | null>((resolve) => {
    try {
      const tx = db.transaction([DRAFTS, FILES], "readonly");
      const draftReq = tx.objectStore(DRAFTS).get(key);
      const blobs = new Map<string, Blob>();
      const cursorReq = tx.objectStore(FILES).openCursor(draftFiles(key));
      cursorReq.onsuccess = () => {
        const c = cursorReq.result;
        if (!c) return;
        if (c.value instanceof Blob) blobs.set(String(c.key).slice(key.length + 1), c.value);
        c.continue();
      };
      tx.oncomplete = () => resolve({ draft: draftReq.result as ReportDraft | undefined, blobs });
      tx.onerror = tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  db.close();
  if (!found?.draft || typeof found.draft.savedAt !== "number") return null;
  if (Date.now() - found.draft.savedAt > MAX_AGE_MS) {
    await deleteDraft(key);
    return null;
  }
  written.set(key, new Set(found.blobs.keys()));
  return { ...found.draft, values: joinFiles(found.draft.values ?? {}, found.blobs) };
}

/** False when the browser wouldn't keep it. */
export async function saveDraft(key: string, draft: ReportDraft): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  const { values, files } = splitFiles(draft.values);
  const already = written.get(key) ?? new Set<string>();
  const ok = await new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction([DRAFTS, FILES], "readwrite");
      const fileStore = tx.objectStore(FILES);
      for (const [id, f] of files) if (!already.has(id)) fileStore.put(f.blob, fileKey(key, id));
      tx.objectStore(DRAFTS).put({ ...draft, values }, key);
      // Photos since removed from the report, or sent, go.
      const keysReq = fileStore.getAllKeys(draftFiles(key));
      keysReq.onsuccess = () => {
        for (const k of keysReq.result) {
          if (!files.has(String(k).slice(key.length + 1))) fileStore.delete(k);
        }
      };
      tx.oncomplete = () => resolve(true);
      tx.onerror = tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
  db.close();
  if (ok) written.set(key, new Set(files.keys()));
  return ok;
}

export async function deleteDraft(key: string): Promise<void> {
  written.delete(key);
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([DRAFTS, FILES], "readwrite");
      tx.objectStore(DRAFTS).delete(key);
      tx.objectStore(FILES).delete(draftFiles(key));
      tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}
