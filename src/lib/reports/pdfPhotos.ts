import sharp from "sharp";
import { blobStoreHost, imageTypeOf, isOurPhotoUrl } from "@/lib/fastfieldIntake";

/**
 * Officers' FastField photos, made ready for a PDF. They're stored at up to
 * 1600 px; a week's report can hold a hundred or more, so each is shrunk to a
 * print-sized JPEG (sharp) — which also turns WebP, which the PDF can't hold,
 * into JPEG, and turns photos the right way up. Only our own stored photos are
 * fetched (uploads/fastfield/ on our Blob store), never any other address.
 * A photo that fails — missing, too big, not an image, too slow — is left
 * out and counted; the report never breaks on one.
 */

export type PhotoOptions = {
  /** Longest side, in pixels. */
  maxPx?: number;
  quality?: number;
  /** Fetched at once. */
  concurrency?: number;
  /** Stop starting new fetches after this moment (ms since epoch), so a big
   *  week still finishes inside the function's time. */
  deadline?: number;
  /** Test seam. */
  fetchImpl?: typeof fetch;
  /** Folders of our Blob store photos may come from (default FastField's
   *  only; the activity report adds the report form's photos and signatures). */
  folders?: string[];
};

/** An address on our Blob store (`host`; any store's when null), under one of
 *  `folders` ("uploads/photos/"). */
function isOwnStoreUrl(url: string, host: string | null, folders: string[]): boolean {
  if (url.length > 1000) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  if (host ? u.hostname !== host : !/^[a-z0-9-]+\.public\.blob\.vercel-storage\.com$/.test(u.hostname)) return false;
  return folders.some((f) => u.pathname.startsWith(`/${f}`));
}

export type LoadedPhotos = {
  /** url → data URI of a JPEG. */
  images: Map<string, string>;
  /** How many couldn't be included. */
  missing: number;
};

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 8 * 1024 * 1024;

// Each photo is shrunk once: keeping libvips' cache only holds memory a big
// week needs for the PDF itself.
sharp.cache(false);

async function fetchBytes(url: string, fetchImpl: typeof fetch): Promise<Uint8Array | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { signal: ctrl.signal, redirect: "error" });
    if (!res.ok) return null;
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > MAX_BYTES) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength > 0 && buf.byteLength <= MAX_BYTES ? buf : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** A stored image as a small JPEG data URI, or null. */
export async function shrinkForPrint(
  bytes: Uint8Array,
  maxPx = 640,
  quality = 60,
): Promise<string | null> {
  if (!imageTypeOf(bytes)) return null;
  try {
    const out = await sharp(bytes, { failOn: "error", limitInputPixels: 50_000_000 })
      .rotate()
      .resize({ width: maxPx, height: maxPx, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
    return `data:image/jpeg;base64,${out.toString("base64")}`;
  } catch {
    return null;
  }
}

export async function loadPhotosForPrint(urls: string[], opts: PhotoOptions = {}): Promise<LoadedPhotos> {
  const { maxPx = 640, quality = 60, concurrency = 6, deadline, fetchImpl = fetch, folders } = opts;
  const host = blobStoreHost(process.env.BLOB_READ_WRITE_TOKEN);
  const wanted = Array.from(new Set(urls));
  const images = new Map<string, string>();
  let missing = 0;
  let next = 0;

  async function worker() {
    while (next < wanted.length) {
      const url = wanted[next++];
      const allowed = folders ? isOwnStoreUrl(url, host, folders) : isOurPhotoUrl(url, host);
      if ((deadline != null && Date.now() > deadline) || !allowed) {
        missing++;
        continue;
      }
      const bytes = await fetchBytes(url, fetchImpl);
      const uri = bytes ? await shrinkForPrint(bytes, maxPx, quality) : null;
      if (uri) images.set(url, uri);
      else missing++;
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, wanted.length)) }, worker));
  return { images, missing };
}
