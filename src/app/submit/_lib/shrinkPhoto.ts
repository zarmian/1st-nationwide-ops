/** The longest side a photo is sent at — plenty to read on screen and in reports. */
export const MAX_SIDE_PX = 1600;
const QUALITY = 0.8;

/**
 * A camera photo shrunk for sending (owner, Dec 2026: sending got slow once
 * photos went up at Submit): its longest side at most 1600 px, as a JPEG —
 * usually a tenth of what the camera saved, and much quicker on a weak
 * signal. The photo keeps the way up it was taken (the browser applies the
 * camera's rotation when it draws it). When the phone can't redraw it (a
 * format the browser can't open), or the original is already smaller, the
 * original is kept — always as a copy in memory, since a camera photo's file
 * can stop being readable later on some phones, long before Submit.
 */
export async function shrinkPhoto(file: File): Promise<{ blob: Blob; name: string }> {
  const original = async () => ({
    blob: new Blob([await file.arrayBuffer()], { type: file.type || "image/jpeg" }),
    name: file.name || "photo.jpg",
  });
  if (typeof document === "undefined") return original();
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("unreadable"));
      i.src = url;
    });
    const w0 = img.naturalWidth;
    const h0 = img.naturalHeight;
    if (!w0 || !h0) return original();
    const scale = Math.min(1, MAX_SIDE_PX / Math.max(w0, h0));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w0 * scale));
    canvas.height = Math.max(1, Math.round(h0 * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return original();
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", QUALITY));
    if (!blob || blob.size >= file.size) return original();
    const base = (file.name || "photo").replace(/\.[^.]+$/, "");
    return { blob, name: `${base}.jpg` };
  } catch {
    return original();
  } finally {
    URL.revokeObjectURL(url);
  }
}
