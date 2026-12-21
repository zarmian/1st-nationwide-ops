import sharp, { type OverlayOptions } from "sharp";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db";
import { MAP_ZOOM, REPORT_MAP, mapKey, type MapPoint, type MapSize } from "@/lib/mapPicture";

/**
 * Draws the map pictures reports show instead of coordinates (mapPicture.ts):
 * a street map around the place with a pin on it, as a JPEG. The map is
 * OpenStreetMap's — the same maps the app's own map pages use — so there's
 * nothing to sign up for or pay.
 *
 * OpenStreetMap's tile rules (operations.osmfoundation.org/policies/tiles)
 * are kept: every picture is credited (MAP_CREDIT, under it), the app names
 * itself in the User-Agent, at most 2 tiles download at once, and tiles are
 * kept rather than downloaded again — in MapTile, fetched again after 30 days
 * (the rules ask at least 7). A report needs a handful of 256-px tiles per
 * place, and a site's tiles are reused by every report after the first.
 *
 * Nothing here ever breaks a report: a map that can't be drawn (OpenStreetMap
 * unreachable or slow) is left out, and the report shows the address and an
 * "Open the map" link instead. Logs never carry places.
 */

export const TILE_PX = 256;
const MAX_LAT = 85.05112878;
export const KEEP_DAYS = 30;
const DROP_DAYS = 120;
const DAY_MS = 86_400_000;
/** OpenStreetMap's limit on downloads at once. */
const AT_ONCE = 2;
const DOWNLOAD_TIMEOUT_MS = 8_000;
const MAX_TILE_BYTES = 512 * 1024;
/** Downloads one report may start: a handful of places' worth. Past it,
 *  maps fall back to the link rather than lean on OpenStreetMap. */
const MAX_DOWNLOADS = 60;
/** Names the app to OpenStreetMap, as its rules ask — a plain name, no
 *  contact details. */
const USER_AGENT = "ops-report-maps/1.0";
const TILE_HOST = "https://tile.openstreetmap.org";
/** OpenStreetMap's land colour, under any tile edge. */
const BACKGROUND = "#f2efe9";

export type TileRef = { z: number; x: number; y: number };
export const tileId = (t: TileRef): string => `${t.z}/${t.x}/${t.y}`;

/** Where a place falls on the whole world map at a zoom, in pixels (Web
 *  Mercator, 256-px tiles — what OpenStreetMap's tiles use). */
export function worldPx(p: MapPoint, zoom: number): { x: number; y: number } {
  const scale = TILE_PX * 2 ** zoom;
  // Web maps end at ±85.05°: the poles themselves are infinitely far away.
  const lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, p.lat));
  const sin = Math.sin((lat * Math.PI) / 180);
  return {
    x: ((p.lng + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
}

export type MapPlan = {
  /** The tiles, and where each goes on the mosaic. */
  tiles: Array<TileRef & { left: number; top: number }>;
  /** The tiles laid side by side … */
  mosaic: MapSize;
  /** … and the picture cut from it, centred on the place. */
  crop: { left: number; top: number };
  /** The place on the picture — the pin's tip. */
  pin: { x: number; y: number };
};

/** Which tiles a picture of this size centred on the place needs. */
export function planMap(p: MapPoint, zoom: number = MAP_ZOOM, size: MapSize = REPORT_MAP): MapPlan {
  const n = 2 ** zoom;
  const world = worldPx(p, zoom);
  // The picture's top-left corner, on the world map.
  const left = Math.round(world.x - size.width / 2);
  const top = Math.round(world.y - size.height / 2);
  const tx0 = Math.floor(left / TILE_PX);
  const tx1 = Math.floor((left + size.width - 1) / TILE_PX);
  const ty0 = Math.floor(top / TILE_PX);
  const ty1 = Math.floor((top + size.height - 1) / TILE_PX);
  const tiles: MapPlan["tiles"] = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    if (ty < 0 || ty >= n) continue; // past the top or bottom of the world: background
    for (let tx = tx0; tx <= tx1; tx++) {
      // Across the date line the world repeats.
      tiles.push({ z: zoom, x: ((tx % n) + n) % n, y: ty, left: (tx - tx0) * TILE_PX, top: (ty - ty0) * TILE_PX });
    }
  }
  return {
    tiles,
    mosaic: { width: (tx1 - tx0 + 1) * TILE_PX, height: (ty1 - ty0 + 1) * TILE_PX },
    crop: { left: left - tx0 * TILE_PX, top: top - ty0 * TILE_PX },
    pin: { x: world.x - left, y: world.y - top },
  };
}

// A map pin, its tip on the place: red with a white edge, so it stands out on
// any street colour.
const PIN_W = 26;
const PIN_H = 38;
const PIN_TIP = { x: 13, y: 37 };
const PIN_SVG = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${PIN_W}" height="${PIN_H}" viewBox="0 0 ${PIN_W} ${PIN_H}">` +
    `<path d="M13 37C13 37 2 23.5 2 13.5A11 11 0 0 1 24 13.5C24 23.5 13 37 13 37Z" fill="#D93025" stroke="#FFFFFF" stroke-width="2" stroke-linejoin="round"/>` +
    `<circle cx="13" cy="13.5" r="4.2" fill="#FFFFFF"/>` +
    `</svg>`,
);

/** The picture as a JPEG, from tiles already to hand (by tileId) — null when
 *  any tile it needs is missing (a map with holes is worse than none). */
export async function drawMap(
  p: MapPoint,
  tiles: Map<string, Buffer>,
  size: MapSize = REPORT_MAP,
  zoom: number = MAP_ZOOM,
): Promise<Buffer | null> {
  const plan = planMap(p, zoom, size);
  const layers: OverlayOptions[] = [];
  for (const t of plan.tiles) {
    const png = tiles.get(tileId(t));
    if (!png) return null;
    layers.push({ input: png, left: t.left, top: t.top });
  }
  const mosaic = await sharp({
    create: { width: plan.mosaic.width, height: plan.mosaic.height, channels: 3, background: BACKGROUND },
  })
    .composite(layers)
    .raw()
    .toBuffer({ resolveWithObject: true });
  // sharp cuts (extract) before it lays anything on top (composite), so the
  // pin goes on the cut picture.
  return sharp(mosaic.data, {
    raw: { width: mosaic.info.width, height: mosaic.info.height, channels: mosaic.info.channels },
  })
    .extract({ left: plan.crop.left, top: plan.crop.top, width: size.width, height: size.height })
    .composite([
      {
        input: PIN_SVG,
        left: Math.min(Math.max(Math.round(plan.pin.x - PIN_TIP.x), 0), size.width - PIN_W),
        top: Math.min(Math.max(Math.round(plan.pin.y - PIN_TIP.y), 0), size.height - PIN_H),
      },
    ])
    .jpeg({ quality: 82 })
    .toBuffer();
}

/** Gets tiles: from MapTile, downloading what's missing or older than
 *  KEEP_DAYS. Returns the ones it has, by tileId. */
export type TileSource = (refs: TileRef[], opts?: { deadline?: number }) => Promise<Map<string, Buffer>>;

type TileStore = Pick<PrismaClient, "mapTile">;

/**
 * Tiles from our MapTile store, downloading from OpenStreetMap only what's
 * missing or stale (at most AT_ONCE at a time, MAX_DOWNLOADS in all, none
 * started after `deadline`). Make one per report: it remembers what it
 * already has, so a week of reports from one site gets its tiles once.
 * A tile that can't be downloaded again falls back to the stored copy.
 */
export function osmTileSource(
  opts: { db?: TileStore; fetchImpl?: typeof fetch; now?: () => number } = {},
): TileSource {
  const db = opts.db ?? prisma;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const known = new Map<string, Promise<Buffer | null>>();
  let downloads = 0;

  async function download(t: TileRef, deadline: number | undefined): Promise<Buffer | null> {
    if (downloads >= MAX_DOWNLOADS || (deadline != null && now() >= deadline)) return null;
    downloads++;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      // No cache-busting headers: OpenStreetMap asks that tiles be cacheable.
      const res = await fetchImpl(`${TILE_HOST}/${t.z}/${t.x}/${t.y}.png`, {
        headers: { "User-Agent": USER_AGENT, Accept: "image/png" },
        signal: ctrl.signal,
      });
      if (!res.ok) return null;
      const png = Buffer.from(await res.arrayBuffer());
      // A PNG, and a tile-sized one — nothing else is kept.
      if (png.length < 8 || png.length > MAX_TILE_BYTES) return null;
      if (png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) return null;
      return png;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function load(refs: TileRef[], deadline: number | undefined): Promise<Map<string, Buffer | null>> {
    const out = new Map<string, Buffer | null>();
    const startedAt = now();
    const stored = new Map<string, { png: Uint8Array; fetchedAt: Date }>();
    try {
      for (let i = 0; i < refs.length; i += 200) {
        const rows = await db.mapTile.findMany({
          where: { OR: refs.slice(i, i + 200).map((t) => ({ z: t.z, x: t.x, y: t.y })) },
          select: { z: true, x: true, y: true, png: true, fetchedAt: true },
        });
        for (const r of rows) stored.set(tileId(r), r);
      }
    } catch {
      // The store can't be read: download what's needed, within the limits.
    }
    const wanted: TileRef[] = [];
    for (const t of refs) {
      const s = stored.get(tileId(t));
      if (s && startedAt - s.fetchedAt.getTime() < KEEP_DAYS * DAY_MS) out.set(tileId(t), Buffer.from(s.png));
      else wanted.push(t);
    }
    let next = 0;
    const worker = async () => {
      while (next < wanted.length) {
        const t = wanted[next++]!;
        const png = await download(t, deadline);
        if (png) {
          out.set(tileId(t), png);
          const fetchedAt = new Date(now());
          await db.mapTile
            .upsert({
              where: { z_x_y: { z: t.z, x: t.x, y: t.y } },
              create: { z: t.z, x: t.x, y: t.y, png, fetchedAt },
              update: { png, fetchedAt },
            })
            .catch(() => {});
        } else {
          // An older copy beats no map.
          const s = stored.get(tileId(t));
          out.set(tileId(t), s ? Buffer.from(s.png) : null);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, wanted.length) }, worker));
    if (wanted.length) {
      // Tiles no report has needed for a long while (ones in use are fetched
      // again every KEEP_DAYS, so they never get this old) go.
      await db.mapTile
        .deleteMany({ where: { fetchedAt: { lt: new Date(startedAt - DROP_DAYS * DAY_MS) } } })
        .catch(() => {});
    }
    return out;
  }

  return async (refs, o = {}) => {
    const ids = new Set<string>();
    const fresh: TileRef[] = [];
    for (const t of refs) {
      const id = tileId(t);
      if (ids.has(id)) continue;
      ids.add(id);
      if (!known.has(id)) fresh.push({ z: t.z, x: t.x, y: t.y });
    }
    if (fresh.length) {
      const batch = load(fresh, o.deadline);
      for (const t of fresh) {
        known.set(
          tileId(t),
          batch.then(
            (m) => m.get(tileId(t)) ?? null,
            () => null,
          ),
        );
      }
    }
    const out = new Map<string, Buffer>();
    for (const id of ids) {
      const png = await known.get(id)!;
      if (png) out.set(id, png);
    }
    return out;
  };
}

/** One map picture as a JPEG, or null when it can't be drawn. */
export async function renderMap(
  p: MapPoint,
  opts: { size?: MapSize; zoom?: number; deadline?: number; source?: TileSource } = {},
): Promise<Buffer | null> {
  const size = opts.size ?? REPORT_MAP;
  const zoom = opts.zoom ?? MAP_ZOOM;
  try {
    const source = opts.source ?? osmTileSource();
    const tiles = await source(planMap(p, zoom, size).tiles, { deadline: opts.deadline });
    return await drawMap(p, tiles, size, zoom);
  } catch {
    return null;
  }
}

/**
 * Map pictures for a PDF: mapKey → JPEG data URI, for the places given (each
 * drawn once). All their tiles are fetched together first. Places whose map
 * can't be drawn by `deadline` are simply missing — the PDF shows the address
 * and a link for those.
 */
export async function loadMapsForPrint(
  points: MapPoint[],
  opts: { size?: MapSize; zoom?: number; deadline?: number; source?: TileSource } = {},
): Promise<Map<string, string>> {
  const size = opts.size ?? REPORT_MAP;
  const zoom = opts.zoom ?? MAP_ZOOM;
  const out = new Map<string, string>();
  const places = new Map<string, MapPoint>();
  for (const p of points) places.set(mapKey(p, size, zoom), p);
  if (!places.size) return out;
  let tiles: Map<string, Buffer>;
  try {
    const source = opts.source ?? osmTileSource();
    tiles = await source(
      [...places.values()].flatMap((p) => planMap(p, zoom, size).tiles),
      { deadline: opts.deadline },
    );
  } catch {
    return out;
  }
  for (const [key, p] of places) {
    if (opts.deadline != null && Date.now() >= opts.deadline) break;
    try {
      const jpg = await drawMap(p, tiles, size, zoom);
      if (jpg) out.set(key, `data:image/jpeg;base64,${jpg.toString("base64")}`);
    } catch {
      // Left out: the PDF shows the address and a link instead.
    }
  }
  return out;
}
