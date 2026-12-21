import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { ActivityReportData, ReportRow } from "./activityReport";
import { MapAnswer } from "./PdfMapAnswer";

/**
 * One job's or patrol visit's report as a PDF for the client: the site, the
 * work, when it was on site and completed (not when it was scheduled, nor
 * how long — owner, Dec 2026), who attended ("1st Nationwide Mobile Patrol" — never an
 * officer's name), and each report in full: answers in form order, a
 * location as a map picture, photos, signature. Same look as the weekly site
 * report.
 */

export type ActivityPdfInput = {
  data: ActivityReportData;
  /** Photo url → JPEG data URI (loadPhotosForPrint), and mapKey → map
   *  picture (loadMapsForPrint). */
  images: Map<string, string>;
  /** Photos that couldn't be included. */
  missingPhotos: number;
};

const NAVY = "#0F1929";
const MINT = "#2FCB80";
const SLATE = "#475569";
const LIGHT = "#94A3B8";
const LINE = "#E2E8F0";
const PANEL = "#F8FAFC";

const s = StyleSheet.create({
  page: { paddingTop: 36, paddingBottom: 52, paddingHorizontal: 40, fontSize: 10, color: NAVY, fontFamily: "Helvetica" },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-end",
    borderBottomWidth: 2,
    borderBottomColor: NAVY,
    paddingBottom: 8,
    marginBottom: 16,
  },
  brand: { fontSize: 13, fontFamily: "Helvetica-Bold", color: NAVY },
  brandSub: { fontSize: 8, color: SLATE, marginTop: 2 },
  headRight: { alignItems: "flex-end", maxWidth: 300 },
  headTitle: { fontSize: 11, fontFamily: "Helvetica-Bold", color: NAVY, textAlign: "right" },
  headMeta: { fontSize: 8, color: SLATE, marginTop: 2, textAlign: "right" },
  title: { fontSize: 20, fontFamily: "Helvetica-Bold", color: NAVY },
  subtitle: { fontSize: 11, color: SLATE, marginTop: 4 },
  meta: { fontSize: 9, color: SLATE, marginTop: 2 },
  accent: { height: 3, width: 48, backgroundColor: MINT, marginTop: 10, marginBottom: 16 },
  sectionTitle: {
    fontSize: 9,
    fontFamily: "Helvetica-Bold",
    color: SLATE,
    textTransform: "uppercase",
    letterSpacing: 1,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    paddingBottom: 4,
    marginBottom: 6,
    marginTop: 4,
  },
  facts: { marginBottom: 14 },
  fact: { flexDirection: "row", paddingVertical: 4, borderBottomWidth: 0.5, borderBottomColor: LINE },
  factLabel: { width: 140, color: SLATE, fontSize: 9 },
  factValue: { flex: 1, fontSize: 10 },
  report: { borderWidth: 1, borderColor: LINE, borderRadius: 4, marginBottom: 12 },
  reportHead: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: PANEL,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    paddingVertical: 6,
    paddingHorizontal: 8,
  },
  reportTitle: { fontSize: 11, fontFamily: "Helvetica-Bold", color: NAVY },
  reportForm: { fontSize: 9, color: SLATE },
  reportBody: { paddingHorizontal: 8, paddingTop: 4, paddingBottom: 6 },
  heading: { fontSize: 8, fontFamily: "Helvetica-Bold", color: SLATE, textTransform: "uppercase", letterSpacing: 0.8, marginTop: 6, marginBottom: 2 },
  row: { flexDirection: "row", paddingVertical: 3, borderBottomWidth: 0.5, borderBottomColor: LINE },
  label: { width: 140, paddingRight: 8, color: SLATE, fontSize: 9 },
  value: { flex: 1, fontSize: 9.5, lineHeight: 1.35 },
  photos: { flex: 1, flexDirection: "row", flexWrap: "wrap" },
  photoBox: { width: 150, marginRight: 6, marginBottom: 6 },
  photo: { width: 150, borderRadius: 2, borderWidth: 0.5, borderColor: LINE },
  photoComment: { fontSize: 7, color: SLATE, marginTop: 2 },
  photoMissing: { fontSize: 8, color: LIGHT, fontStyle: "italic" },
  signature: { width: 160, borderWidth: 0.5, borderColor: LINE, borderRadius: 2 },
  empty: { fontSize: 10, color: SLATE, fontStyle: "italic" },
  note: { fontSize: 8, color: SLATE, marginTop: 6 },
  footer: {
    position: "absolute",
    bottom: 22,
    left: 40,
    right: 40,
    borderTopWidth: 1,
    borderTopColor: LINE,
    paddingTop: 6,
    flexDirection: "row",
    justifyContent: "space-between",
    fontSize: 7,
    color: SLATE,
  },
});

/** Words wrap whole; only a very long unbroken string may break, in pieces. */
const wholeWords = (word: string): string[] => (word.length <= 24 ? [word] : (word.match(/.{1,16}/g) ?? [word]));

function Fact({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <View style={s.fact} wrap={false}>
      <Text style={s.factLabel}>{label}</Text>
      <Text style={s.factValue}>{value}</Text>
    </View>
  );
}

function Row({ row, images }: { row: ReportRow; images: Map<string, string> }) {
  if (row.kind === "heading") {
    return (
      <Text style={s.heading} minPresenceAhead={20}>
        {row.label}
      </Text>
    );
  }
  return (
    <View style={s.row} wrap={row.kind === "text"}>
      <Text style={s.label} hyphenationCallback={wholeWords}>
        {row.label}
      </Text>
      {row.kind === "text" ? (
        <Text style={s.value} hyphenationCallback={wholeWords}>
          {row.text}
        </Text>
      ) : row.kind === "photos" ? (
        row.photos.some((p) => images.has(p.url)) ? (
          <View style={s.photos}>
            {row.photos
              .filter((p) => images.has(p.url))
              .map((p, i) => (
                <View key={`${p.url}-${i}`} style={s.photoBox} wrap={false}>
                  {/* eslint-disable-next-line jsx-a11y/alt-text -- a PDF image (@react-pdf), not an HTML <img> */}
                  <Image src={images.get(p.url)!} style={s.photo} />
                  {p.comment ? <Text style={s.photoComment}>{p.comment}</Text> : null}
                </View>
              ))}
          </View>
        ) : (
          <Text style={s.photoMissing}>Photos couldn&apos;t be included.</Text>
        )
      ) : row.kind === "map" ? (
        <MapAnswer row={row} images={images} />
      ) : images.has(row.url) ? (
        // eslint-disable-next-line jsx-a11y/alt-text -- a PDF image (@react-pdf), not an HTML <img>
        <Image src={images.get(row.url)!} style={s.signature} />
      ) : (
        <Text style={s.photoMissing}>Signature couldn&apos;t be included.</Text>
      )}
    </View>
  );
}

function ActivityDocument({ input }: { input: ActivityPdfInput }) {
  const { data, images, missingPhotos } = input;
  return (
    <Document title={`${data.kindLabel} — ${data.siteName}`} author="1st Nationwide Security Services">
      <Page size="A4" style={s.page}>
        <View style={s.header} fixed>
          <View>
            <Text style={s.brand}>1st Nationwide Security Services</Text>
            <Text style={s.brandSub}>Activity report</Text>
          </View>
          <View style={s.headRight}>
            <Text style={s.headTitle}>{data.siteName}</Text>
            <Text style={s.headMeta}>{data.reportRef}</Text>
          </View>
        </View>

        <Text style={s.title}>{data.kindLabel}</Text>
        <Text style={s.subtitle}>
          {data.siteName}
          {data.siteCode ? ` (${data.siteCode})` : ""}
        </Text>
        {data.siteAddress ? <Text style={s.meta}>{data.siteAddress}</Text> : null}
        {data.forName ? <Text style={s.meta}>Prepared for {data.forName}</Text> : null}
        <View style={s.accent} />

        <View style={s.facts}>
          <Text style={s.sectionTitle}>The visit</Text>
          <Fact label="Attended by" value={data.attendedBy} />
          <Fact label="Status" value={data.statusLabel} />
          <Fact label="On site" value={data.onSite} />
          <Fact label="Completed" value={data.completed} />
          {data.locationConfirmed ? <Fact label="Location" value="Confirmed at the site (phone GPS)" /> : null}
        </View>

        <Text style={s.sectionTitle}>{data.sections.length === 1 ? "Report" : "Reports"}</Text>
        {data.sections.length === 0 ? (
          <Text style={s.empty}>No report was filed for this activity.</Text>
        ) : (
          data.sections.map((sec, i) => (
            <View key={i} style={s.report}>
              <View style={s.reportHead} wrap={false}>
                <Text style={s.reportTitle}>{sec.title}</Text>
                {sec.formName ? <Text style={s.reportForm}>{sec.formName}</Text> : null}
              </View>
              <View style={s.reportBody}>
                {sec.rows.length === 0 ? (
                  <Text style={s.empty}>No answers recorded.</Text>
                ) : (
                  sec.rows.map((r, j) => <Row key={j} row={r} images={images} />)
                )}
              </View>
            </View>
          ))
        )}
        {missingPhotos > 0 ? (
          <Text style={s.note}>
            {missingPhotos} photo{missingPhotos === 1 ? "" : "s"} couldn&apos;t be included in this file.
          </Text>
        ) : null}

        <View style={s.footer} fixed>
          <Text>
            1st Nationwide Security Services · {data.reportRef} · made {data.generatedAt}
          </Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}

export async function renderActivityReportPdf(input: ActivityPdfInput): Promise<Buffer> {
  return renderToBuffer(<ActivityDocument input={input} />);
}
