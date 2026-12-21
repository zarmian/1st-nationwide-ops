-- OpenStreetMap tiles kept for the map pictures in reports (lib/staticMap.ts):
-- reports show a map of where a report was sent instead of its coordinates.
CREATE TABLE "MapTile" (
    "z" INTEGER NOT NULL,
    "x" INTEGER NOT NULL,
    "y" INTEGER NOT NULL,
    "png" BYTEA NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MapTile_pkey" PRIMARY KEY ("z","x","y")
);

CREATE INDEX "MapTile_fetchedAt_idx" ON "MapTile"("fetchedAt");
