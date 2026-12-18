import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSessionUser } from "@/lib/authz";
import { siteSearchWhere } from "@/lib/siteFilters";
import { searchWords } from "@/lib/siteSearch";

/**
 * GET /api/search?q=foo
 *
 * Cross-entity quick-search for the command palette. Returns up to a
 * handful of hits per entity type. Role-aware: officers only see
 * themselves + their sites; admins / dispatchers see everything.
 *
 * Stays intentionally narrow on what we query — three text searches at
 * most. Keeps the latency under ~150ms even on a cold function.
 */

const MAX_PER_KIND = 5;

export async function GET(req: Request) {
  const me = await getSessionUser();
  if (!me) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim();
  if (q.length < 2) {
    return NextResponse.json({ sites: [], officers: [], jobs: [], shifts: [] });
  }

  const isStaff = me.role === "ADMIN" || me.role === "DISPATCHER";
  // Staff only. Officers can't open site, job or shift pages (the command
  // palette shows them navigation only), and partner and client seats must
  // never see other accounts' sites — they'd get every site's name, postcode
  // and client here.
  if (!isStaff) {
    return NextResponse.json({ sites: [], officers: [], jobs: [], shifts: [] });
  }

  // Word by word, like the Sites page (lib/siteSearch.ts): "Shurgard
  // Harrow" or "Shurgar Romford" finds only Shurgard's site.
  const words = searchWords(q);
  if (words.length === 0) {
    return NextResponse.json({ sites: [], officers: [], jobs: [], shifts: [] });
  }

  // Sites — most useful single hit.
  const sites = await prisma.site.findMany({
    where: {
      active: true,
      OR: [
        { AND: siteSearchWhere(q) },
        { partnerReference: { contains: q, mode: "insensitive" } },
      ],
    },
    orderBy: { name: "asc" },
    take: MAX_PER_KIND,
    select: {
      id: true,
      name: true,
      code: true,
      postcodeFormatted: true,
      customer: { select: { name: true } },
      partner: { select: { name: true } },
    },
  });

  // Officers — staff only; officers don't need to find each other in this app.
  const officers = isStaff
    ? await prisma.user.findMany({
        where: {
          active: true,
          role: { in: ["OFFICER", "DISPATCHER"] },
          OR: [
            { name: { contains: q, mode: "insensitive" } },
            { email: { contains: q, mode: "insensitive" } },
            { siaNumber: { contains: q, mode: "insensitive" } },
          ],
        },
        orderBy: { name: "asc" },
        take: MAX_PER_KIND,
        select: { id: true, name: true, email: true, role: true },
      })
    : [];

  // Live jobs / open shifts — staff only.
  const jobs = isStaff
    ? await prisma.job.findMany({
        where: {
          status: {
            in: ["OPEN", "ASSIGNED", "IN_PROGRESS", "SUBMITTED", "REVIEW_PENDING"],
          },
          AND: words.map((w) => ({
            OR: [
              { site: { name: { contains: w, mode: "insensitive" as const } } },
              { customer: { name: { contains: w, mode: "insensitive" as const } } },
              { partner: { name: { contains: w, mode: "insensitive" as const } } },
              { notes: { contains: w, mode: "insensitive" as const } },
            ],
          })),
        },
        orderBy: { createdAt: "desc" },
        take: MAX_PER_KIND,
        select: {
          id: true,
          type: true,
          status: true,
          site: { select: { name: true } },
          customer: { select: { name: true } },
          partner: { select: { name: true } },
        },
      })
    : [];

  const shifts = isStaff
    ? await prisma.shift.findMany({
        where: {
          status: { in: ["PENDING", "IN_PROGRESS"] },
          AND: words.map((w) => ({
            site: {
              OR: [
                { name: { contains: w, mode: "insensitive" as const } },
                { customer: { name: { contains: w, mode: "insensitive" as const } } },
              ],
            },
          })),
        },
        orderBy: { scheduledStartsAt: "asc" },
        take: MAX_PER_KIND,
        select: {
          id: true,
          type: true,
          status: true,
          site: { select: { name: true } },
          officer: { select: { name: true } },
        },
      })
    : [];

  return NextResponse.json({ sites, officers, jobs, shifts });
}
