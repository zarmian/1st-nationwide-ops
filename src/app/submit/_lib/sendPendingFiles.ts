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

/** Photos sent at once — quicker than one by one, light enough for a weak signal. */
const AT_ONCE = 3;

/**
 * Send every photo and signature still waiting in the answers, three at a
 * time. After each, `onSent` gets the field, the file's pendingId and its
 * URL, so the form keeps what's gone — a signal that drops part-way only
 * leaves the rest for the next press of Submit. `onProgress` gets how many
 * are sent and how far the whole lot has got (0–100, by size). Returns the
 * answers with everything sent; throws when a file can't be sent (the others
 * under way finish first).
 */
export async function sendPendingFiles(
  answers: Record<string, unknown>,
  siteId: string,
  handlers: {
    onProgress?: (sent: number, total: number, percent: number) => void;
    onSent?: (key: string, pendingId: string, url: string) => void;
  } = {},
): Promise<Record<string, unknown>> {
  // Each file once, though one can sit on two questions.
  const seen = new Set<string>();
  const slots = pendingSlots(answers).filter((x) => !seen.has(x.file.pendingId) && seen.add(x.file.pendingId));
  const sizes = slots.map((x) => Math.max(1, x.file.blob.size));
  const totalSize = sizes.reduce((a, b) => a + b, 0);
  const loaded = sizes.map(() => 0);
  let sent = 0;
  const report = () =>
    handlers.onProgress?.(
      sent,
      slots.length,
      Math.min(100, Math.round((loaded.reduce((a, b) => a + b, 0) / totalSize) * 100)),
    );
  report();

  let current = answers;
  let failure: unknown = null;
  let next = 0;
  const worker = async () => {
    while (failure == null && next < slots.length) {
      const i = next++;
      const slot = slots[i];
      try {
        const url = await sendOne(slot.file, slot.kind === "signature" ? "signatures" : "photos", siteId, (pct) => {
          loaded[i] = (sizes[i] * pct) / 100;
          report();
        });
        loaded[i] = sizes[i];
        sent++;
        // The same file wherever it sits (it can be on two questions).
        for (const s of pendingSlots(current)) {
          if (s.file.pendingId === slot.file.pendingId) current = withSent(current, s.key, s.file.pendingId, url);
        }
        handlers.onSent?.(slot.key, slot.file.pendingId, url);
        report();
      } catch (err) {
        failure = err ?? new Error("No signal");
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, slots.length) }, worker));
  if (failure != null) throw failure;
  return current;
}
