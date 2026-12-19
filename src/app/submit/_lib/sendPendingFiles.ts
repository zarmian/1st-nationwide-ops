import { upload } from "@vercel/blob/client";
import { pendingSlots, withSent, type PendingFile } from "./pendingFiles";

/** Tries per file — the upload library also retries inside each try. */
const TRIES = 2;
/** A try that makes no progress for this long is given up (the library
 *  would otherwise keep retrying for minutes on a dead signal). A slow
 *  upload that's still moving carries on however long it takes. */
const STALL_MS = 20_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;

async function sendOne(
  file: PendingFile,
  folder: "photos" | "signatures",
  siteId: string,
  onPercent: (pct: number) => void,
): Promise<string> {
  const body =
    typeof File !== "undefined" && file.blob instanceof File
      ? file.blob
      : new File([file.blob], file.name, { type: file.blob.type || "image/jpeg" });
  let lastError: unknown = null;
  for (let attempt = 0; attempt < TRIES; attempt++) {
    if (attempt > 0) await sleep(1500);
    if (offline()) break;
    const abort = new AbortController();
    let moved = Date.now();
    const watchdog = setInterval(() => {
      if (Date.now() - moved > STALL_MS) abort.abort();
    }, 1000);
    // Signal gone: stop now rather than wait out the retries.
    const onOffline = () => abort.abort();
    window.addEventListener("offline", onOffline);
    // The library can report progress once more after it has finished.
    let finished = false;
    try {
      const sent = await upload(`uploads/${folder}/${file.name}`, body, {
        access: "public",
        handleUploadUrl: "/api/blob/upload-token",
        clientPayload: JSON.stringify({ siteId }),
        abortSignal: abort.signal,
        onUploadProgress: ({ percentage }) => {
          moved = Date.now();
          if (!finished) onPercent(Math.round(percentage));
        },
      });
      finished = true;
      return sent.url;
    } catch (err) {
      lastError = err;
    } finally {
      finished = true;
      clearInterval(watchdog);
      window.removeEventListener("offline", onOffline);
    }
  }
  throw lastError ?? new Error("No signal");
}

/**
 * Send every photo and signature still waiting in the answers, one at a
 * time. After each, `onSent` gets the field, the file's pendingId and its
 * URL, so the form keeps what's gone — a signal that drops part-way only
 * leaves the rest for the next press of Submit. Returns the answers with
 * everything sent; throws when a file can't be sent.
 */
export async function sendPendingFiles(
  answers: Record<string, unknown>,
  siteId: string,
  handlers: {
    /** Which file of how many is going, and how far it's got (0–100). */
    onProgress?: (n: number, total: number, percent: number) => void;
    onSent?: (key: string, pendingId: string, url: string) => void;
  } = {},
): Promise<Record<string, unknown>> {
  const slots = pendingSlots(answers);
  let current = answers;
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    handlers.onProgress?.(i + 1, slots.length, 0);
    const url = await sendOne(slot.file, slot.kind === "signature" ? "signatures" : "photos", siteId, (pct) =>
      handlers.onProgress?.(i + 1, slots.length, pct),
    );
    current = withSent(current, slot.key, slot.file.pendingId, url);
    handlers.onSent?.(slot.key, slot.file.pendingId, url);
  }
  return current;
}
