/**
 * One job's or patrol visit's report, for the client (owner, Dec 2026):
 * the site and who it's for, the kind of work, when it was scheduled, on
 * site and finished, whether the phone's location confirmed it was done at
 * the site, and every report on it — the officer's answers in form order,
 * photos and signature (the report form's, and FastField's).
 *
 * Who attended is never an officer's name: it reads "1st Nationwide Mobile
 * Patrol" (owner, Dec 2026), and answers that give an officer's name or
 * licence are left out. Nothing internal either: no pay, rates, billing,
 * raw GPS or distances, notes or job instructions.
 */
import { prisma } from "@/lib/db";
import { durationMinutes } from "@/lib/billing";
import { proofVerdict } from "@/lib/proofOfPresence";
import { parseFields, type FieldDef } from "@/lib/formTemplates";
import { visibleKeys } from "@/lib/formConditions";
import { namesTheOfficer } from "@/lib/fastfield";
import { KIND_LABEL, statusLabel } from "./activitiesReport";
import { answerRows, MAX_ANSWER_CHARS, type AnswerRow } from "./fastfieldAnswerRows";

/** Who attended, on every activity report. */
export const ATTENDED_BY = "1st Nationwide Mobile Patrol";

export type ReportRow = AnswerRow | { kind: "heading"; label: string };

export type ReportSection = {
  /** "Report, 21:10" */
  title: string;
  /** The form it was filled in on. */
  formName: string | null;
  rows: ReportRow[];
};

export type ActivityReportData = {
  reportRef: string;
  kindLabel: string;
  siteName: string;
  siteCode: string | null;
  siteAddress: string;
  /** The customer or partner it's for. */
  forName: string | null;
  attendedBy: string;
  scheduled: string | null;
  onSite: string | null;
  completed: string | null;
  timeOnSite: string | null;
  statusLabel: string;
  /** The phone's location put it at the site. (Not said otherwise.) */
  locationConfirmed: boolean;
  sections: ReportSection[];
  generatedAt: string;
};

const TZ = "Europe/London";

export function ukDateTime(d: Date): string {
  return d.toLocaleString("en-GB", {
    timeZone: TZ,
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function ukTime(d: Date): string {
  return d.toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });
}

function hoursMinutes(mins: number | null): string | null {
  if (mins == null || mins <= 0) return null;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

const cut = (t: string) => (t.length > MAX_ANSWER_CHARS ? `${t.slice(0, MAX_ANSWER_CHARS)}…` : t);

/**
 * A report form submission's answers for print, in form order: only the
 * questions that were showing, blanks left out, Yes / No / N/A for those
 * questions, photos and the signature; section headings kept only over
 * answers. Never an answer giving an officer's name or licence. Pure.
 */
export function submissionRows(fields: FieldDef[], payload: Record<string, unknown>): ReportRow[] {
  const shown = visibleKeys(fields, payload);
  const rows: ReportRow[] = [];
  for (const f of fields) {
    if (!shown.has(f.key)) continue;
    if (f.type === "section") {
      rows.push({ kind: "heading", label: f.label });
      continue;
    }
    if (namesTheOfficer(f.label)) continue;
    const v = payload[f.key];
    if (v == null || v === "") continue;
    if (f.type === "multiphoto") {
      const photos = (Array.isArray(v) ? v : [])
        .map((p) => (p && typeof p === "object" ? (p as { url?: unknown }).url : null))
        .filter((u): u is string => typeof u === "string" && u.startsWith("https://"))
        .map((url) => ({ url, comment: null }));
      if (photos.length) rows.push({ kind: "photos", label: f.label, photos });
      continue;
    }
    if (f.type === "signature") {
      if (typeof v === "string" && v.startsWith("https://")) rows.push({ kind: "signature", label: f.label, url: v });
      continue;
    }
    let text: string | null = null;
    if (f.type === "tri") text = v === 1 || v === "1" ? "Yes" : v === 0 || v === "0" ? "No" : v === 2 || v === "2" ? "N/A" : null;
    else if (f.type === "checkbox") text = v === true || v === "true" ? "Yes" : v === false || v === "false" ? "No" : null;
    else if (f.type === "location") {
      const o = v as { lat?: unknown; lng?: unknown };
      text = typeof o?.lat === "number" && typeof o?.lng === "number" ? `${o.lat.toFixed(5)}, ${o.lng.toFixed(5)}` : null;
    } else if (typeof v === "string" || typeof v === "number") text = String(v).trim();
    if (text) rows.push({ kind: "text", label: f.label, text: cut(text) });
  }
  // A heading with nothing under it goes.
  return rows.filter((r, i) => r.kind !== "heading" || (rows[i + 1] != null && rows[i + 1].kind !== "heading"));
}

/** A FastField report's answers for print, without the officer's name / licence. */
function fastFieldRows(r: {
  answers: unknown;
  photoUrls: string[];
  signatureUrl: string | null;
  submittedAt: Date;
}): ReportRow[] {
  return answerRows(r.answers, r.photoUrls, r.submittedAt, r.signatureUrl).filter(
    (row) => !(row.kind === "text" && namesTheOfficer(row.label)),
  );
}

type SiteBits = {
  name: string;
  code: string | null;
  addressLine: string;
  postcodeFormatted: string;
  lat: number | null;
  lng: number | null;
  geofenceRadiusM: number | null;
  customer: { name: string } | null;
  partner: { name: string } | null;
};

const siteSelect = {
  name: true,
  code: true,
  addressLine: true,
  postcodeFormatted: true,
  lat: true,
  lng: true,
  geofenceRadiusM: true,
  customer: { select: { name: true } },
  partner: { select: { name: true } },
} as const;

const submissionSelect = {
  orderBy: { submittedAt: "asc" as const },
  select: {
    submittedAt: true,
    departedAt: true,
    payload: true,
    formTemplate: { select: { name: true, fields: true } },
  },
};

const fastfieldSelect = {
  orderBy: { submittedAt: "asc" as const },
  select: {
    submittedAt: true,
    answers: true,
    photoUrls: true,
    signatureUrl: true,
    form: { select: { name: true } },
  },
};

function sections(
  subs: { submittedAt: Date; departedAt: Date | null; payload: unknown; formTemplate: { name: string; fields: unknown } | null }[],
  ffs: { submittedAt: Date; answers: unknown; photoUrls: string[]; signatureUrl: string | null; form: { name: string } | null }[],
  extraPhotos: string[],
): ReportSection[] {
  const out: (ReportSection & { at: number })[] = [];
  for (const s of subs) {
    const fields = s.formTemplate ? parseFields(s.formTemplate.fields) : [];
    const rows = submissionRows(fields, (s.payload ?? {}) as Record<string, unknown>);
    const at = s.departedAt ?? s.submittedAt;
    out.push({ at: at.getTime(), title: `Report, ${ukTime(at)}`, formName: s.formTemplate?.name ?? null, rows });
  }
  for (const r of ffs) {
    out.push({
      at: r.submittedAt.getTime(),
      title: `Report, ${ukTime(r.submittedAt)}`,
      formName: r.form?.name ?? null,
      rows: fastFieldRows(r),
    });
  }
  out.sort((a, b) => a.at - b.at);
  const shown = new Set(out.flatMap((x) => x.rows.flatMap((r) => (r.kind === "photos" ? r.photos.map((p) => p.url) : []))));
  const extra = extraPhotos.filter((u) => u.startsWith("https://") && !shown.has(u));
  if (extra.length) {
    out.push({
      at: Number.MAX_SAFE_INTEGER,
      title: "Photos",
      formName: null,
      rows: [{ kind: "photos", label: "Photos", photos: extra.map((url) => ({ url, comment: null })) }],
    });
  }
  return out.map(({ at: _at, ...rest }) => rest);
}

function located(site: SiteBits, lat: number | null, lng: number | null, at: Date | null): boolean {
  const v = proofVerdict({
    gpsLat: lat,
    gpsLng: lng,
    locatedAt: at,
    siteLat: site.lat,
    siteLng: site.lng,
    radiusM: site.geofenceRadiusM,
  });
  return v.status === "within";
}

const address = (s: SiteBits) => [s.addressLine, s.postcodeFormatted].filter(Boolean).join(", ");
const ref = (prefix: string, id: string) => `${prefix}-${id.slice(0, 8).toUpperCase()}`;

/** One job's or patrol visit's report data, or null when it doesn't exist. */
export async function loadActivityReport(
  kind: "job" | "visit",
  id: string,
  now: Date = new Date(),
): Promise<ActivityReportData | null> {
  if (kind === "job") {
    const job = await prisma.job.findUnique({
      where: { id },
      select: {
        id: true,
        type: true,
        typeLabel: true,
        status: true,
        scheduledFor: true,
        startedAt: true,
        completedAt: true,
        lat: true,
        lng: true,
        locatedAt: true,
        site: { select: siteSelect },
        customer: { select: { name: true } },
        partner: { select: { name: true } },
        formSubmissions: submissionSelect,
        fastfieldReports: fastfieldSelect,
      },
    });
    if (!job || !job.site) return null;
    return {
      reportRef: ref("JOB", job.id),
      kindLabel: job.typeLabel || KIND_LABEL[job.type] || job.type,
      siteName: job.site.name,
      siteCode: job.site.code,
      siteAddress: address(job.site),
      forName: job.customer?.name ?? job.partner?.name ?? job.site.customer?.name ?? job.site.partner?.name ?? null,
      attendedBy: ATTENDED_BY,
      scheduled: job.scheduledFor ? ukDateTime(job.scheduledFor) : null,
      onSite: job.startedAt ? ukDateTime(job.startedAt) : null,
      completed: job.completedAt ? ukDateTime(job.completedAt) : null,
      timeOnSite: hoursMinutes(durationMinutes(job.startedAt, job.completedAt)),
      statusLabel: statusLabel(job.status),
      locationConfirmed: located(job.site, job.lat, job.lng, job.locatedAt),
      sections: sections(job.formSubmissions, job.fastfieldReports, []),
      generatedAt: ukDateTime(now),
    };
  }
  const visit = await prisma.patrolVisit.findUnique({
    where: { id },
    select: {
      id: true,
      status: true,
      scheduledAt: true,
      arrivedAt: true,
      departedAt: true,
      gpsLat: true,
      gpsLng: true,
      lat: true,
      lng: true,
      locatedAt: true,
      photoUrls: true,
      patrolSchedule: { select: { kind: true } },
      site: { select: siteSelect },
      formSubmissions: submissionSelect,
      fastfieldReports: fastfieldSelect,
    },
  });
  if (!visit || !visit.site) return null;
  const isVpi = visit.patrolSchedule?.kind === "VPI";
  return {
    reportRef: ref(isVpi ? "VPI" : "PATROL", visit.id),
    kindLabel: isVpi ? "Void property inspection" : "Patrol visit",
    siteName: visit.site.name,
    siteCode: visit.site.code,
    siteAddress: address(visit.site),
    forName: visit.site.customer?.name ?? visit.site.partner?.name ?? null,
    attendedBy: ATTENDED_BY,
    scheduled: ukDateTime(visit.scheduledAt),
    onSite: visit.arrivedAt ? ukDateTime(visit.arrivedAt) : null,
    completed: visit.departedAt ? ukDateTime(visit.departedAt) : null,
    timeOnSite: hoursMinutes(durationMinutes(visit.arrivedAt, visit.departedAt)),
    statusLabel: statusLabel(visit.status),
    locationConfirmed: located(visit.site, visit.gpsLat ?? visit.lat, visit.gpsLng ?? visit.lng, visit.locatedAt ?? visit.arrivedAt),
    sections: sections(visit.formSubmissions, visit.fastfieldReports, visit.photoUrls),
    generatedAt: ukDateTime(now),
  };
}

/** Every picture the report shows, once each — what to fetch for the PDF. */
export function reportPictureUrls(data: ActivityReportData): string[] {
  const seen = new Set<string>();
  for (const s of data.sections) {
    for (const r of s.rows) {
      if (r.kind === "photos") r.photos.forEach((p) => seen.add(p.url));
      if (r.kind === "signature") seen.add(r.url);
    }
  }
  return [...seen];
}
