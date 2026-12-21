import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/authz";
import { mapPoint } from "@/lib/mapPicture";
import { renderMap } from "@/lib/staticMap";

/**
 * A map picture for a page (lib/mapPicture.ts mapImageSrc): a street map
 * around ?lat=&lng= with a pin, as a JPEG — what report pages show instead of
 * coordinates. Signed-in people only (staff and the client portal), so it
 * can't be used to pull OpenStreetMap's tiles through us. Browsers keep a
 * picture for a week. Logs never carry places.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  const url = new URL(req.url);
  const point = mapPoint(url.searchParams.get("lat"), url.searchParams.get("lng"));
  if (!point) return NextResponse.json({ error: "There's no such place." }, { status: 400 });
  const jpg = await renderMap(point, { deadline: Date.now() + 15_000 });
  if (!jpg) {
    return NextResponse.json(
      { error: "The map couldn't be drawn just now." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  return new NextResponse(new Uint8Array(jpg), {
    status: 200,
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=604800" },
  });
}
