import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";

vi.mock("@/lib/db", () => ({ prisma: {} }));
import { REPORT_MAP, googleMapsUrl, mapImageSrc, mapKey, mapPoint } from "@/lib/mapPicture";
import {
  KEEP_DAYS,
  TILE_PX,
  drawMap,
  loadMapsForPrint,
  osmTileSource,
  planMap,
  tileId,
  worldPx,
  type TileRef,
  type TileSource,
} from "./staticMap";

// A public landmark (Trafalgar Square), not a client site.
const PLACE = { lat: 51.50809, lng: -0.12804 };
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-21T10:00:00Z");

async function solidTile(colour = "#cccccc"): Promise<Buffer> {
  return sharp({ create: { width: TILE_PX, height: TILE_PX, channels: 3, background: colour } }).png().toBuffer();
}

/** An in-memory MapTile table. */
function memoryStore(seed: Array<TileRef & { png: Buffer; fetchedAt: Date }> = []) {
  const rows = new Map(seed.map((r) => [tileId(r), r]));
  const calls = { upserts: 0, deletes: 0 };
  const db = {
    mapTile: {
      findMany: async ({ where }: { where: { OR: TileRef[] } }) =>
        where.OR.map((k) => rows.get(tileId(k))).filter(Boolean),
      upsert: async ({ create }: { create: TileRef & { png: Buffer; fetchedAt: Date } }) => {
        calls.upserts++;
        rows.set(tileId(create), create);
        return create;
      },
      deleteMany: async () => {
        calls.deletes++;
        return { count: 0 };
      },
    },
  };
  return { db: db as never, rows, calls };
}

function pngResponse(png: Buffer): Response {
  return new Response(new Uint8Array(png), { status: 200, headers: { "Content-Type": "image/png" } });
}

describe("mapPicture helpers", () => {
  it("accepts real positions only", () => {
    expect(mapPoint(51.5, -0.1)).toEqual({ lat: 51.5, lng: -0.1 });
    expect(mapPoint("51.5", "-0.1")).toEqual({ lat: 51.5, lng: -0.1 });
    expect(mapPoint(0, 0)).toBeNull(); // a phone with no position
    expect(mapPoint(null, -0.1)).toBeNull();
    expect(mapPoint("", "")).toBeNull();
    expect(mapPoint(Number.NaN, 1)).toBeNull();
    expect(mapPoint(89, 1)).toBeNull();
    expect(mapPoint(51, 181)).toBeNull();
  });

  it("names a picture by place, size and zoom, and links to Google Maps", () => {
    expect(mapKey(PLACE)).toBe("map:17/456x200/51.508090,-0.128040");
    expect(googleMapsUrl(PLACE)).toBe("https://www.google.com/maps?q=51.508090,-0.128040");
    expect(mapImageSrc(PLACE)).toBe("/api/maps/static?lat=51.508090&lng=-0.128040");
  });
});

describe("planMap", () => {
  it("puts the world's middle at the middle", () => {
    expect(worldPx({ lat: 0, lng: 0 }, 0)).toEqual({ x: 128, y: 128 });
    expect(worldPx({ lat: 0, lng: -180 }, 1).x).toBe(0);
  });

  it("centres the picture on the place and covers it with whole tiles", () => {
    const plan = planMap(PLACE);
    expect(Math.abs(plan.pin.x - REPORT_MAP.width / 2)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(plan.pin.y - REPORT_MAP.height / 2)).toBeLessThanOrEqual(0.5);
    expect(plan.crop.left).toBeGreaterThanOrEqual(0);
    expect(plan.crop.top).toBeGreaterThanOrEqual(0);
    expect(plan.crop.left + REPORT_MAP.width).toBeLessThanOrEqual(plan.mosaic.width);
    expect(plan.crop.top + REPORT_MAP.height).toBeLessThanOrEqual(plan.mosaic.height);
    expect(plan.tiles.length).toBe((plan.mosaic.width / TILE_PX) * (plan.mosaic.height / TILE_PX));
    expect(plan.tiles.every((t) => t.z === 17 && t.left % TILE_PX === 0 && t.top % TILE_PX === 0)).toBe(true);
    // A 456 × 200 picture never needs more than 3 × 2 tiles.
    expect(plan.tiles.length).toBeLessThanOrEqual(6);
  });

  it("wraps round the date line", () => {
    const plan = planMap({ lat: 10, lng: 179.9999 });
    const xs = new Set(plan.tiles.map((t) => t.x));
    expect(xs.has(0)).toBe(true);
    expect(xs.has(2 ** 17 - 1)).toBe(true);
  });
});

describe("drawMap", () => {
  it("draws the picture with the pin's tip on the place", async () => {
    const grey = await solidTile();
    const tiles = new Map(planMap(PLACE).tiles.map((t) => [tileId(t), grey]));
    const jpg = await drawMap(PLACE, tiles);
    expect(jpg).not.toBeNull();
    const img = sharp(jpg!);
    expect(await img.metadata()).toMatchObject({ format: "jpeg", width: 456, height: 200 });
    const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => {
      const i = (y * info.width + x) * info.channels;
      return [data[i], data[i + 1], data[i + 2]];
    };
    const [r, g, b] = px(228, 84); // the pin's red body, ~16 px above its tip
    expect(r).toBeGreaterThan(170);
    expect(g).toBeLessThan(110);
    expect(b).toBeLessThan(110);
    const [wr, wg, wb] = px(228, 77); // its white centre
    expect(Math.min(wr, wg, wb)).toBeGreaterThan(200);
    const [cr, cg, cb] = px(20, 20); // the map itself
    expect(Math.abs(cr - 204) + Math.abs(cg - 204) + Math.abs(cb - 204)).toBeLessThan(20);
  });

  it("draws nothing when a tile is missing — no map with holes", async () => {
    const grey = await solidTile();
    const tiles = new Map(planMap(PLACE).tiles.slice(1).map((t) => [tileId(t), grey]));
    expect(await drawMap(PLACE, tiles)).toBeNull();
  });
});

describe("osmTileSource", () => {
  it("uses a stored tile younger than 30 days without downloading it", async () => {
    const png = await solidTile();
    const t = { z: 17, x: 1, y: 2 };
    const { db } = memoryStore([{ ...t, png, fetchedAt: new Date(NOW - (KEEP_DAYS - 1) * DAY) }]);
    const fetchImpl = vi.fn();
    const got = await osmTileSource({ db, fetchImpl, now: () => NOW })([t]);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(got.get("17/1/2")?.equals(png)).toBe(true);
  });

  it("downloads what's missing, naming the app and asking for nothing uncached, and keeps it", async () => {
    const png = await solidTile("#abcdef");
    const { db, rows } = memoryStore();
    const fetchImpl = vi.fn(async () => pngResponse(png));
    const got = await osmTileSource({ db, fetchImpl: fetchImpl as never, now: () => NOW })([{ z: 17, x: 5, y: 6 }]);
    expect(got.get("17/5/6")?.equals(png)).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://tile.openstreetmap.org/17/5/6.png");
    const headers = init.headers as Record<string, string>;
    expect(headers["User-Agent"]).toBe("ops-report-maps/1.0");
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain("cache-control");
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain("pragma");
    expect(init.cache).toBeUndefined();
    expect(rows.get("17/5/6")?.fetchedAt.getTime()).toBe(NOW);
  });

  it("downloads a stale tile again, and keeps the old copy when that fails", async () => {
    const old = await solidTile("#111111");
    const t = { z: 17, x: 7, y: 8 };
    const { db } = memoryStore([{ ...t, png: old, fetchedAt: new Date(NOW - (KEEP_DAYS + 1) * DAY) }]);
    const fetchImpl = vi.fn(async () => new Response("busy", { status: 503 }));
    const got = await osmTileSource({ db, fetchImpl: fetchImpl as never, now: () => NOW })([t]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(got.get("17/7/8")?.equals(old)).toBe(true);
  });

  it("keeps nothing that isn't a PNG", async () => {
    const { db, rows } = memoryStore();
    const fetchImpl = vi.fn(async () => new Response("<html>blocked</html>", { status: 200 }));
    const got = await osmTileSource({ db, fetchImpl: fetchImpl as never, now: () => NOW })([{ z: 17, x: 1, y: 1 }]);
    expect(got.size).toBe(0);
    expect(rows.size).toBe(0);
  });

  it("downloads at most 2 at once, and each tile once per report", async () => {
    const png = await solidTile();
    const { db } = memoryStore();
    let inFlight = 0;
    let most = 0;
    const fetchImpl = vi.fn(async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return pngResponse(png);
    });
    const source = osmTileSource({ db, fetchImpl: fetchImpl as never, now: () => NOW });
    const refs = Array.from({ length: 7 }, (_, i) => ({ z: 17, x: i, y: 0 }));
    const got = await source([...refs, ...refs]);
    expect(got.size).toBe(7);
    expect(most).toBe(2);
    await source(refs);
    expect(fetchImpl).toHaveBeenCalledTimes(7);
  });

  it("starts no download after the deadline, and at most 60 for one report", async () => {
    const png = await solidTile();
    const late = vi.fn(async () => pngResponse(png));
    const none = await osmTileSource({ db: memoryStore().db, fetchImpl: late as never, now: () => NOW })(
      [{ z: 17, x: 1, y: 1 }],
      { deadline: NOW - 1 },
    );
    expect(none.size).toBe(0);
    expect(late).not.toHaveBeenCalled();

    const many = vi.fn(async () => pngResponse(png));
    const refs = Array.from({ length: 70 }, (_, i) => ({ z: 17, x: i, y: 3 }));
    const got = await osmTileSource({ db: memoryStore().db, fetchImpl: many as never, now: () => NOW })(refs);
    expect(many).toHaveBeenCalledTimes(60);
    expect(got.size).toBe(60);
  });

  it("still downloads when the store can't be read", async () => {
    const png = await solidTile();
    const db = {
      mapTile: {
        findMany: async () => {
          throw new Error("down");
        },
        upsert: async () => {
          throw new Error("down");
        },
        deleteMany: async () => {
          throw new Error("down");
        },
      },
    };
    const fetchImpl = vi.fn(async () => pngResponse(png));
    const got = await osmTileSource({ db: db as never, fetchImpl: fetchImpl as never, now: () => NOW })([
      { z: 17, x: 2, y: 2 },
    ]);
    expect(got.size).toBe(1);
  });
});

describe("loadMapsForPrint", () => {
  it("draws each place once, as JPEG data URIs by mapKey", async () => {
    const grey = await solidTile();
    const asked: number[] = [];
    const source: TileSource = async (refs) => {
      asked.push(refs.length);
      return new Map(refs.map((t) => [tileId(t), grey]));
    };
    const other = { lat: 51.5033, lng: -0.1196 };
    const maps = await loadMapsForPrint([PLACE, other, PLACE], { source });
    expect([...maps.keys()].sort()).toEqual([mapKey(PLACE), mapKey(other)].sort());
    expect(maps.get(mapKey(PLACE))).toMatch(/^data:image\/jpeg;base64,/);
    expect(asked.length).toBe(1); // all the tiles asked for together
  });

  it("leaves out places it can't draw", async () => {
    const source: TileSource = async () => new Map();
    expect((await loadMapsForPrint([PLACE], { source })).size).toBe(0);
    const broken: TileSource = async () => {
      throw new Error("no network");
    };
    expect((await loadMapsForPrint([PLACE], { source: broken })).size).toBe(0);
    expect((await loadMapsForPrint([], { source })).size).toBe(0);
  });
});
