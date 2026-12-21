import {
  Document,
  Image,
  Page,
  StyleSheet,
  Text,
  View,
  renderToStream,
} from "@react-pdf/renderer";
import type { AnswerRow } from "./fastfieldAnswerRows";
import { MapAnswer } from "./PdfMapAnswer";
import type { WeeklySiteReport } from "./weeklySiteReport";

/**
 * Weekly site report PDF: one file with every FastField report for the site
 * over the period (a week, or a start date and the next 8 days). Page one:
 * the site, the period and how many reports each day has. Then day by day,
 * each day with reports on a new page, its reports in
 * the order of the times typed in them — each in full: its answers in form
 * order, a location as a map picture, photos, signature. Days without reports
 * show only in the summary.
 */

export type WeeklyPdfInput = {
  report: WeeklySiteReport;
  /** Each report's answers for print (answerRows), by report id. */
  rowsById: Map<string, AnswerRow[]>;
  /** Photo url → JPEG data URI (loadPhotosForPrint), and mapKey → map
   *  picture (loadMapsForPrint). */
  images: Map<string, string>;
  /** Photos that couldn't be included. */
  missingPhotos: number;
  generatedAt: string;
};

const NAVY = "#0F1929";
const MINT = "#2FCB80";
const SLATE = "#475569";
const LIGHT = "#94A3B8";
const LINE = "#E2E8F0";
const PANEL = "#F8FAFC";

const s = StyleSheet.create({
  page: {
    paddingTop: 36,
    paddingBottom: 52,
    paddingHorizontal: 40,
    fontSize: 10,
    color: NAVY,
    fontFamily: "Helvetica",
  },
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
  accent: { height: 3, width: 48, backgroundColor: MINT, marginTop: 10, marginBottom: 18 },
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
  },
  sumRow: {
    flexDirection: "row",
    paddingVertical: 5,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  sumDay: { flex: 1 },
  sumCount: { width: 120, textAlign: "right", color: SLATE },
  sumTotal: { flexDirection: "row", paddingVertical: 6 },
  sumTotalText: { flex: 1, fontFamily: "Helvetica-Bold" },
  sumTotalCount: { width: 120, textAlign: "right", fontFamily: "Helvetica-Bold" },
  note: { fontSize: 8, color: SLATE, marginTop: 10, lineHeight: 1.4 },
  dayTitle: { fontSize: 15, fontFamily: "Helvetica-Bold", color: NAVY },
  dayMeta: { fontSize: 9, color: SLATE, marginTop: 2, marginBottom: 12 },
  report: {
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 4,
    marginBottom: 12,
  },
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
  reportTime: { fontSize: 11, fontFamily: "Helvetica-Bold", color: NAVY },
  reportForm: { fontSize: 9, color: SLATE, marginTop: 1 },
  reportRef: { fontSize: 7, color: LIGHT },
  reportBody: { paddingHorizontal: 8, paddingTop: 4, paddingBottom: 6 },
  row: {
    flexDirection: "row",
    paddingVertical: 3,
    borderBottomWidth: 0.5,
    borderBottomColor: LINE,
  },
  label: { width: 140, paddingRight: 8, color: SLATE, fontSize: 9 },
  value: { flex: 1, fontSize: 9.5, lineHeight: 1.35 },
  photos: { flex: 1, flexDirection: "row", flexWrap: "wrap" },
  photoBox: { width: 112, marginRight: 6, marginBottom: 6 },
  photo: { width: 112, borderRadius: 2, borderWidth: 0.5, borderColor: LINE },
  photoComment: { fontSize: 7, color: SLATE, marginTop: 2 },
  photoMissing: { fontSize: 8, color: LIGHT, fontStyle: "italic" },
  signature: { width: 140, borderWidth: 0.5, borderColor: LINE, borderRadius: 2 },
  empty: { fontSize: 10, color: SLATE, fontStyle: "italic" },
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

/** Words wrap whole ("activity", never "activ- ity"); only a very long
 *  unbroken string (a reference, a web address) may break, in pieces. */
const wholeWords = (word: string): string[] =>
  word.length <= 24 ? [word] : (word.match(/.{1,16}/g) ?? [word]);

function Photos({ row, images }: { row: Extract<AnswerRow, { kind: "photos" }>; images: Map<string, string> }) {
  const shown = row.photos.filter((p) => images.has(p.url));
  if (!shown.length) {
    return <Text style={s.photoMissing}>Photos couldn&apos;t be included.</Text>;
  }
  return (
    <View style={s.photos}>
      {shown.map((p, i) => (
        <View key={`${p.url}-${i}`} style={s.photoBox} wrap={false}>
          {/* eslint-disable-next-line jsx-a11y/alt-text -- a PDF image (@react-pdf), not an HTML <img>; it takes no alt */}
          <Image src={images.get(p.url)!} style={s.photo} />
          {p.comment ? (
            <Text style={s.photoComment} hyphenationCallback={wholeWords}>
              {p.comment}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

function AnswerLine({ row, images }: { row: AnswerRow; images: Map<string, string> }) {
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
        <Photos row={row} images={images} />
      ) : row.kind === "map" ? (
        <MapAnswer row={row} images={images} />
      ) : images.has(row.url) ? (
        // eslint-disable-next-line jsx-a11y/alt-text -- a PDF image (@react-pdf), not an HTML <img>; it takes no alt
        <Image src={images.get(row.url)!} style={s.signature} />
      ) : (
        <Text style={s.photoMissing}>Signature couldn&apos;t be included.</Text>
      )}
    </View>
  );
}

function WeeklyDocument({ input }: { input: WeeklyPdfInput }) {
  const { report, rowsById, images, missingPhotos, generatedAt } = input;
  const { site } = report;
  const siteTitle = site.code ? `${site.name} (${site.code})` : site.name;
  const daysWithReports = report.days.filter((d) => d.items.length > 0);
  return (
    <Document
      title={`${site.name} — weekly report — ${report.weekLabel}`}
      author="1st Nationwide Security Services Ltd"
    >
      <Page size="A4" style={s.page}>
        <View style={s.header} fixed>
          <View>
            <Text style={s.brand}>1st Nationwide</Text>
            <Text style={s.brandSub}>Security Services Ltd</Text>
          </View>
          <View style={s.headRight}>
            <Text style={s.headTitle}>Weekly report — {siteTitle}</Text>
            <Text style={s.headMeta}>{report.weekLabel}</Text>
          </View>
        </View>

        <View>
          <Text style={s.title}>{siteTitle}</Text>
          <Text style={s.subtitle}>Weekly report · {report.weekLabel}</Text>
          {site.address ? <Text style={s.meta}>{site.address}</Text> : null}
          {site.forName ? <Text style={s.meta}>Prepared for {site.forName}</Text> : null}
          <View style={s.accent} />
        </View>

        <View>
          <Text style={s.sectionTitle}>Reports by day</Text>
          {report.days.map((d) => (
            <View key={d.ymd} style={s.sumRow}>
              <Text style={s.sumDay}>{d.label}</Text>
              <Text style={s.sumCount}>
                {d.items.length === 0
                  ? "No reports"
                  : `${d.items.length} report${d.items.length === 1 ? "" : "s"}`}
              </Text>
            </View>
          ))}
          <View style={s.sumTotal}>
            <Text style={s.sumTotalText}>
              {report.week.kind === "custom" ? `All ${report.week.days.length} days` : "Whole week"}
            </Text>
            <Text style={s.sumTotalCount}>
              {report.total} report{report.total === 1 ? "" : "s"}
            </Text>
          </View>
          <Text style={s.note}>
            Each report is shown in full, in the order of the times the officer entered on it (UK
            time).
            {missingPhotos > 0
              ? ` ${missingPhotos} photo${missingPhotos === 1 ? "" : "s"} couldn't be included in this file.`
              : ""}
          </Text>
        </View>

        {daysWithReports.map((d) => (
          <View key={d.ymd} break>
            <Text style={s.dayTitle}>{d.label}</Text>
            <Text style={s.dayMeta}>
              {d.items.length} report{d.items.length === 1 ? "" : "s"}
            </Text>
            {d.items.map((it) => {
              const rows = rowsById.get(it.id) ?? [];
              return (
                <View key={it.id} style={s.report} minPresenceAhead={60}>
                  <View style={s.reportHead} wrap={false}>
                    <View>
                      <Text style={s.reportTime}>{it.timeText}</Text>
                      <Text style={s.reportForm}>{it.formName}</Text>
                    </View>
                    <Text style={s.reportRef}>Ref {it.ref}</Text>
                  </View>
                  <View style={s.reportBody}>
                    {rows.length ? (
                      rows.map((r, i) => <AnswerLine key={i} row={r} images={images} />)
                    ) : (
                      <Text style={s.empty}>No answers in this report.</Text>
                    )}
                  </View>
                </View>
              );
            })}
          </View>
        ))}

        <View style={s.footer} fixed>
          <Text>1st Nationwide Security Services Ltd · Generated {generatedAt}</Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}

/** The PDF as a stream — a week with many photos can be bigger than a
 *  function's 4.5 MB reply allows unless it's streamed. */
export async function renderWeeklySiteReportStream(input: WeeklyPdfInput): Promise<NodeJS.ReadableStream> {
  return renderToStream(<WeeklyDocument input={input} />);
}
