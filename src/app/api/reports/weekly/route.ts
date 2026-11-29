import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/authz";
import { isUuid } from "@/lib/clientPreview";
import { errorCode } from "@/lib/fastfieldIntake";
import { answerRows, pictureUrls, type AnswerRow } from "@/lib/reports/fastfieldAnswerRows";
import { loadPhotosForPrint } from "@/lib/reports/pdfPhotos";
import { loadWeeklySiteReport, parseYmd, ukDayOf, ymd } from "@/lib/reports/weeklySiteReport";
import { renderWeeklySiteReportStream } from "@/lib/reports/WeeklySiteReportPdf";

/**
 * Weekly site report as one PDF: every FastField report for the site that
 * week, Monday to Sunday. Staff only.
 * GET /api/reports/weekly?site=<site id>&week=YYYY-MM-DD (any day of the
 * week; defaults to this week, UK).
 *
 * Streamed: a week with many photos can be bigger than the 4.5 MB a
 * function can send in one go. Photos are shrunk for print and given at most
 * ~75 s to load, so a big week still finishes inside maxDuration; the PDF says
 * how many couldn't be included. Logs carry error codes only — never report
 * contents or site names.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const PHOTO_BUDGET_MS = 75_000;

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
  const day = parseYmd(url.searchParams.get("week")) ?? ukDayOf(now);

  try {
    const report = await loadWeeklySiteReport(siteId, day);
    if (!report) return NextResponse.json({ error: "There's no such site." }, { status: 404 });

    const rowsById = new Map<string, AnswerRow[]>();
    const urls: string[] = [];
    for (const d of report.days) {
      for (const it of d.items) {
        const rows = answerRows(it.answers, it.photoUrls, it.submittedAt, it.signatureUrl);
        rowsById.set(it.id, rows);
        urls.push(...pictureUrls(rows));
      }
    }
    const { images, missing } = await loadPhotosForPrint(urls, {
      deadline: Date.now() + PHOTO_BUDGET_MS,
    });
    const stream = await renderWeeklySiteReportStream({
      report,
      rowsById,
      images,
      missingPhotos: missing,
      generatedAt: generatedText(now),
    });

    const file = `weekly-report-${slug(report.site.name)}-${ymd(report.week.monday)}.pdf`;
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
