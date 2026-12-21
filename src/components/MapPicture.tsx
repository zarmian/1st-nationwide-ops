"use client";

import { useState } from "react";
import { MAP_CREDIT, REPORT_MAP, googleMapsUrl, mapImageSrc, type MapPoint } from "@/lib/mapPicture";

/**
 * Where a report was sent, on a page: a map picture with a pin (it opens the
 * place on Google Maps), the address when there is one — never the
 * coordinates (owner, Dec 2026). When the map can't be drawn, the link
 * stays.
 */
export function MapPicture({
  point,
  address,
  note,
}: {
  point: MapPoint;
  address?: string | null;
  /** A short extra, e.g. "±12 m". */
  note?: string | null;
}) {
  const [failed, setFailed] = useState(false);
  const href = googleMapsUrl(point);
  return (
    <div className="max-w-md">
      {failed ? null : (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="block overflow-hidden rounded-lg border border-slate-200 bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2"
        >
          <img
            src={mapImageSrc(point)}
            width={REPORT_MAP.width}
            height={REPORT_MAP.height}
            alt={address ? `Map of ${address}, opens Google Maps` : "Map of where the report was sent, opens Google Maps"}
            loading="lazy"
            decoding="async"
            onError={() => setFailed(true)}
            className="block h-auto w-full"
          />
        </a>
      )}
      {address ? <p className="mt-1 text-xs text-slate-600">{address}</p> : null}
      <p className="mt-0.5 text-[11px] text-slate-500">
        {note ? <span>{note} · </span> : null}
        {failed ? null : <span>{MAP_CREDIT} · </span>}
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="rounded text-brand-blue-dark underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
        >
          {failed ? "The map couldn't be shown — open it in Google Maps" : "Open in Google Maps"}
        </a>
      </p>
    </div>
  );
}
