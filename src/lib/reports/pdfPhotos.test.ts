import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { loadPhotosForPrint, shrinkForPrint } from "./pdfPhotos";

const OURS = (n: number) => `https://store1.public.blob.vercel-storage.com/uploads/fastfield/s1/photo-${n}.jpg`;

async function photo(width: number, height: number, format: "jpeg" | "png" | "webp" = "jpeg") {
  const img = sharp({ create: { width, height, channels: 3, background: { r: 30, g: 120, b: 90 } } });
  return new Uint8Array(await img[format]().toBuffer());
}

async function sizeOf(dataUri: string) {
  const meta = await sharp(Buffer.from(dataUri.split(",")[1], "base64")).metadata();
  return { width: meta.width, height: meta.height, format: meta.format };
}

function fakeFetch(files: Record<string, Uint8Array>, seen: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    seen.push(url);
    const body = files[url];
    return body ? new Response(new Uint8Array(body), { status: 200 }) : new Response("missing", { status: 404 });
  }) as typeof fetch;
}

describe("shrinkForPrint", () => {
  it("makes a big photo a small JPEG, keeping its shape", async () => {
    const uri = await shrinkForPrint(await photo(1600, 1200), 640);
    expect(uri?.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(await sizeOf(uri!)).toEqual({ width: 640, height: 480, format: "jpeg" });
  });

  it("turns WebP and PNG into JPEG, and never enlarges", async () => {
    expect(await sizeOf((await shrinkForPrint(await photo(300, 200, "webp")))!)).toEqual({
      width: 300,
      height: 200,
      format: "jpeg",
    });
    expect((await sizeOf((await shrinkForPrint(await photo(800, 1000, "png"), 640))!)).height).toBe(640);
  });

  it("refuses anything that isn't an image", async () => {
    expect(await shrinkForPrint(new TextEncoder().encode("<html>not found</html>"))).toBeNull();
  });
});

describe("loadPhotosForPrint", () => {
  it("fetches our stored photos only, once each, and counts the ones that fail", async () => {
    const seen: string[] = [];
    const files = { [OURS(1)]: await photo(1200, 900), [OURS(2)]: await photo(400, 400) };
    const res = await loadPhotosForPrint(
      [OURS(1), OURS(2), OURS(1), OURS(3), "https://example.com/uploads/fastfield/x.jpg"],
      { fetchImpl: fakeFetch(files, seen) },
    );
    expect([...res.images.keys()].sort()).toEqual([OURS(1), OURS(2)]);
    expect(res.missing).toBe(2); // OURS(3) isn't there; example.com is never fetched
    expect(seen.sort()).toEqual([OURS(1), OURS(2), OURS(3)]);
  });

  it("stops starting new fetches after the deadline", async () => {
    const seen: string[] = [];
    const res = await loadPhotosForPrint([OURS(1), OURS(2)], {
      fetchImpl: fakeFetch({}, seen),
      deadline: Date.now() - 1,
    });
    expect(res.images.size).toBe(0);
    expect(res.missing).toBe(2);
    expect(seen).toEqual([]);
  });
});
