/**
 * Map pictures in reports (owner, Dec 2026: "instead of coordinates, a
 * screenshot of the map"): where a report says a phone was, reports show a
 * small street map with a pin, never the numbers. These are the parts any
 * page or PDF can use; the drawing itself is server-side, in lib/staticMap.ts.
 */

export type MapPoint = { lat: number; lng: number };
export type MapSize = { width: number; height: number };

/** OpenStreetMap's maps are free to use on condition that they're credited. */
export const MAP_CREDIT = "Map © OpenStreetMap contributors";

/** Street level: in London a REPORT_MAP picture covers about 340 × 150 m. */
export const MAP_ZOOM = 17;

/** The picture's size in pixels. */
export const REPORT_MAP: MapSize = { width: 456, height: 200 };

/** PDFs show a map pixel at 0.75 pt (a screen pixel's size in print), so the
 *  street names read as they do on screen: REPORT_MAP is 342 × 150 pt. */
export const PT_PER_PX = 0.75;

/** A position a map can be drawn for, or null: numbers (or numeric text) in
 *  range, and not 0,0 (what a phone sends when it had no position). */
export function mapPoint(lat: unknown, lng: unknown): MapPoint | null {
  const la = typeof lat === "string" && lat.trim() !== "" ? Number(lat) : lat;
  const ln = typeof lng === "string" && lng.trim() !== "" ? Number(lng) : lng;
  if (typeof la !== "number" || typeof ln !== "number") return null;
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return null;
  if (la === 0 && ln === 0) return null;
  // Web maps stop at ±85° — far from anywhere a report comes from.
  if (Math.abs(la) > 85 || Math.abs(ln) > 180) return null;
  return { lat: la, lng: ln };
}

/** One map picture: the place (to about 10 cm), size and zoom. */
export function mapKey(p: MapPoint, size: MapSize = REPORT_MAP, zoom: number = MAP_ZOOM): string {
  return `map:${zoom}/${size.width}x${size.height}/${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
}

/** The same place on Google Maps — where a map picture (or, when it can't be
 *  drawn, the "Open the map" link) takes you. */
export function googleMapsUrl(p: MapPoint): string {
  return `https://www.google.com/maps?q=${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
}

/** The map picture as an image for a page (signed-in only: /api/maps/static). */
export function mapImageSrc(p: MapPoint): string {
  return `/api/maps/static?lat=${p.lat.toFixed(6)}&lng=${p.lng.toFixed(6)}`;
}
