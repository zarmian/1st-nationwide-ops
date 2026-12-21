import { Image, Link, StyleSheet, Text, View } from "@react-pdf/renderer";
import { MAP_CREDIT, PT_PER_PX, REPORT_MAP, googleMapsUrl, mapKey } from "@/lib/mapPicture";
import type { AnswerRow } from "./fastfieldAnswerRows";

const s = StyleSheet.create({
  box: { flex: 1 },
  map: {
    width: REPORT_MAP.width * PT_PER_PX,
    height: REPORT_MAP.height * PT_PER_PX,
    borderRadius: 2,
    borderWidth: 0.5,
    borderColor: "#E2E8F0",
  },
  address: { fontSize: 9.5, lineHeight: 1.35, marginTop: 3 },
  credit: { fontSize: 6.5, color: "#94A3B8", marginTop: 2 },
  link: { fontSize: 9, color: "#1D4ED8", textDecoration: "underline" },
});

/**
 * A location answer in a report PDF: the map picture (loadMapsForPrint, by
 * mapKey) — clicking it opens the place on Google Maps — with the address
 * under it. When the map couldn't be drawn: the address and an "Open the map"
 * link. Never the coordinates (owner, Dec 2026).
 */
export function MapAnswer({
  row,
  images,
}: {
  row: Extract<AnswerRow, { kind: "map" }>;
  images: Map<string, string>;
}) {
  const src = images.get(mapKey(row.point));
  const href = googleMapsUrl(row.point);
  return (
    <View style={s.box}>
      {src ? (
        <Link src={href}>
          {/* eslint-disable-next-line jsx-a11y/alt-text -- a PDF image (@react-pdf), not an HTML <img>; it takes no alt */}
          <Image src={src} style={s.map} />
        </Link>
      ) : null}
      {row.address ? <Text style={s.address}>{row.address}</Text> : null}
      {src ? (
        <Text style={s.credit}>{MAP_CREDIT}</Text>
      ) : (
        <Link src={href} style={s.link}>
          Open the map
        </Link>
      )}
    </View>
  );
}
