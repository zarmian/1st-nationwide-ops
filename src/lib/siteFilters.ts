/**
 * Shared Sites-list filtering + sorting, used by the /sites page and the
 * /api/sites/export route so the exported set always matches what's on screen.
 */
import type { Prisma } from "@prisma/client";
import { searchWords } from "@/lib/siteSearch";

/** Sentinel value meaning "this relation is unset" (no region / owner). */
export const NONE_VALUE = "__none__";

export type SiteFilterParams = {
  q?: string;
  region?: string; // region NAME, or NONE_VALUE for "no region"
  service?: string;
  type?: string;
  partner?: string; // partnerId, or NONE_VALUE for "no partner"
  customer?: string; // customerId, or NONE_VALUE for "no customer"
  status?: string; // "active" (default) | "inactive" | "all"
};

/**
 * The search box, word by word (lib/siteSearch.ts): each word must appear in
 * the site's name, code, address, town or postcode, or its customer's or
 * partner's name — so "Shurgard Harrow" and "Shurgar Romford" find only
 * Shurgard's site. One condition per word, to AND with the other filters.
 */
export function siteSearchWhere(q: string): Prisma.SiteWhereInput[] {
  return searchWords(q).map((w) => ({
    OR: [
      { name: { contains: w, mode: "insensitive" } },
      { code: { contains: w, mode: "insensitive" } },
      { addressLine: { contains: w, mode: "insensitive" } },
      { city: { contains: w, mode: "insensitive" } },
      // Postcodes are stored without spaces; a word never has one.
      { postcode: { contains: w, mode: "insensitive" } },
      { customer: { name: { contains: w, mode: "insensitive" } } },
      { partner: { name: { contains: w, mode: "insensitive" } } },
    ],
  }));
}

export function buildSiteWhereAnd(
  p: SiteFilterParams,
): Prisma.SiteWhereInput[] {
  const and: Prisma.SiteWhereInput[] = [];

  if (p.q) and.push(...siteSearchWhere(p.q));

  if (p.region) {
    and.push(
      p.region === NONE_VALUE
        ? { regionId: null }
        : { region: { name: { equals: p.region, mode: "insensitive" } } },
    );
  }
  if (p.partner) {
    and.push(
      p.partner === NONE_VALUE ? { partnerId: null } : { partnerId: p.partner },
    );
  }
  if (p.customer) {
    and.push(
      p.customer === NONE_VALUE
        ? { customerId: null }
        : { customerId: p.customer },
    );
  }
  if (p.service) and.push({ services: { has: p.service as any } });
  if (p.type) and.push({ type: p.type as any });

  const status = p.status || "active";
  if (status === "active") and.push({ active: true });
  else if (status === "inactive") and.push({ active: false });
  // "all" → no active filter.

  return and;
}

export const SITE_SORTS = [
  { v: "code", label: "Code" },
  { v: "name", label: "Name" },
  { v: "region", label: "Region" },
  { v: "customer", label: "Customer" },
  { v: "partner", label: "Partner" },
  { v: "recent", label: "Newest first" },
] as const;

export function siteOrderBy(
  sort?: string,
): Prisma.SiteOrderByWithRelationInput[] {
  switch (sort) {
    case "name":
      return [{ name: "asc" }];
    case "region":
      return [{ region: { name: "asc" } }, { name: "asc" }];
    case "customer":
      return [{ customer: { name: "asc" } }, { name: "asc" }];
    case "partner":
      return [{ partner: { name: "asc" } }, { name: "asc" }];
    case "recent":
      return [{ createdAt: "desc" }];
    case "code":
    default:
      return [{ code: "asc" }, { name: "asc" }];
  }
}
