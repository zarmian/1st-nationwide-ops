import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/authz";
import { isUuid } from "@/lib/clientPreview";
import { errorCode } from "@/lib/fastfieldIntake";
import type { MapPoint } from "@/lib/mapPicture";
import { answerRows, mapPoints, pictureUrls, type AnswerRow } from "@/lib/reports/fastfieldAnswerRows";
import { loadPhotosForPrint } from "@/lib/reports/pdfPhotos";
import { loadWeeklySiteReport, periodFromParams, ymd } from "@/lib/reports/weeklySiteReport";
import { renderWeeklySiteReportStream } from "@/lib/reports/WeeklySiteReportPdf";
import { loadMapsForPrint } from "@/lib/staticMap";

/**
 * Weekly site report as one PDF: every FastField report for the site over
 * the period, day by day. Staff only.
 * GET /api/reports/weekly?site=<site id>&date=YYYY-MM-DD — the week (Monday
 * to Sunday) of that day; with &period=from, that day and the next 8 (27 Nov
 * → 5 Dec). `week=` (older links) works like `date=`; no date = this week, UK.
 *
 * Streamed: a week with many photos can be bigger than the 4.5 MB a
 * function can send in one go. Photos are shrunk for print and given at most
 * ~75 s to load, so a big week still finishes inside maxDuration; the PDF says
 * how many couldn't be included. Map pictures (where each report was sent)
 * are drawn alongside, within their own ~25 s. Logs carry error codes only —
 * never report contents, places or site names.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const PHOTO_BUDGET_MS = 75_000;
const MAP_BUDGET_MS = 25_000;

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "site"
  );
}

function generatedText(now: Date): string {
  return now.toLocaleString("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user || (user.role !== "ADMIN" && user.role !== "DISPATCHER")) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 403 });
  }

  const url = new URL(req.url);
  const siteId = url.searchParams.get("site") ?? "";
  if (!isUuid(siteId)) {
    return NextResponse.json({ error: "Pick a site." }, { status: 400 });
  }
  const now = new Date();
  const period = periodFromParams(
    {
      period: url.searchParams.get("period"),
      date: url.searchParams.get("date"),
      week: url.searchParams.get("week"),
    },
    now,
  );

  try {
    const report = await loadWeeklySiteReport(siteId, period);
    if (!report) return NextResponse.json({ error: "There's no such site." }, { status: 404 });

    const rowsById = new Map<string, AnswerRow[]>();
    const urls: string[] = [];
    const places: MapPoint[] = [];
    for (const d of report.days) {
      for (const it of d.items) {
        const rows = answerRows(it.answers, it.photoUrls, it.submittedAt, it.signatureUrl);
        rowsById.set(it.id, rows);
        urls.push(...pictureUrls(rows));
        places.push(...mapPoints(rows));
      }
    }
    const startedAt = Date.now();
    const [{ images, missing }, maps] = await Promise.all([
      loadPhotosForPrint(urls, { deadline: startedAt + PHOTO_BUDGET_MS }),
      loadMapsForPrint(places, { deadline: startedAt + MAP_BUDGET_MS }),
    ]);
    for (const [key, map] of maps) images.set(key, map);
    const stream = await renderWeeklySiteReportStream({
      report,
      rowsById,
      images,
      missingPhotos: missing,
      generatedAt: generatedText(now),
    });

    const last = report.week.days[report.week.days.length - 1]!;
    const file =
      report.week.kind === "custom"
        ? `site-report-${slug(report.site.name)}-${ymd(report.week.first)}-to-${ymd(last)}.pdf`
        : `weekly-report-${slug(report.site.name)}-${ymd(report.week.first)}.pdf`;
    return new Response(Readable.toWeb(stream as Readable) as unknown as ReadableStream<Uint8Array>, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${file}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    console.error("weekly site report failed", errorCode(e));
    return NextResponse.json(
      { error: "The weekly report couldn't be made just now. Try again in a minute." },
      { status: 500 },
    );
  }
}
