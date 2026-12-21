import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { loadActivityReport, reportMapPoints, reportPictureUrls } from "@/lib/reports/activityReport";
import { renderActivityReportPdf } from "@/lib/reports/ActivityReportPdf";
import { loadPhotosForPrint } from "@/lib/reports/pdfPhotos";
import { loadMapsForPrint } from "@/lib/staticMap";

/**
 * One job's or patrol visit's report as a PDF download, for the client
 * ("1st Nationwide Mobile Patrol" attends — never an officer's name). Staff
 * only. GET /api/reports/activity/job/<id> · /api/reports/activity/visit/<id>
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(_req: Request, { params }: { params: { kind: string; id: string } }) {
  const session = await getServerSession(authOptions);
  const role = (session?.user as { role?: string } | undefined)?.role;
  if (role !== "ADMIN" && role !== "DISPATCHER") {
    return NextResponse.json({ error: "Unauthorised" }, { status: 403 });
  }
  const kind = params.kind === "job" || params.kind === "visit" ? params.kind : null;
  if (!kind || !UUID_RE.test(params.id)) {
    return NextResponse.json({ error: "Activity not found" }, { status: 404 });
  }
  const data = await loadActivityReport(kind, params.id);
  if (!data) return NextResponse.json({ error: "Activity not found" }, { status: 404 });

  // Only photos on our own store: the report form's and FastField's. Map
  // pictures of where each report was sent are drawn alongside.
  const startedAt = Date.now();
  const [{ images, missing }, maps] = await Promise.all([
    loadPhotosForPrint(reportPictureUrls(data), {
      maxPx: 900,
      quality: 70,
      folders: ["uploads/photos/", "uploads/signatures/", "uploads/fastfield/"],
      deadline: startedAt + 35_000,
    }),
    loadMapsForPrint(reportMapPoints(data), { deadline: startedAt + 15_000 }),
  ]);
  for (const [key, map] of maps) images.set(key, map);
  const pdf = await renderActivityReportPdf({ data, images, missingPhotos: missing });
  const site = data.siteName.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "site";
  return new NextResponse(new Uint8Array(pdf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="report-${site}-${data.reportRef}.pdf"`,
      "Cache-Control": "no-store",
    },
  });
}
