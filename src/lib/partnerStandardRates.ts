/**
 * A partner's standard rates — what a partner that sends us work (Nexus)
 * pays per service when the site has no rate of its own. For each service it
 * is the rate most of that partner's live sites have (their SiteRate rows,
 * which the nightly Nexus site sync writes from Nexus's own export), so it
 * follows Nexus's rate card by itself. The owner chose this (Dec 2026) for
 * Nexus's one-off "ad hoc" sites, and for Nexus jobs that matched none of our
 * sites.
 *
 * Billing order: the site's own rate → its customer's rate card → its
 * partner's standard rate (billForSite, recalculateBilling). A partner job
 * with no site is billed at the standard rate (fillJobFinance). A service
 * fewer than MIN_SITES of the partner's sites price has no standard rate.
 */
import { Prisma, type RateService, type RateUnit } from "@prisma/client";
import { prisma } from "@/lib/db";

type Db = Prisma.TransactionClient;

/** A service needs this many of the partner's sites priced to have a standard rate. */
export const MIN_SITES = 5;
const TTL_MS = 10 * 60 * 1000;

export type StandardRate = {
  /** A label for billing's matchedRateId (never stored). */
  id: string;
  service: RateService;
  amount: Prisma.Decimal;
  currency: string;
  unit: RateUnit;
  includedMinutes: null;
  excessRatePerMin: null;
  /** Sites with this rate, of the sites pricing the service. */
  sites: number;
  of: number;
};

export type RateGroup = {
  service: RateService;
  amount: number;
  currency: string;
  unit: RateUnit;
  count: number;
  sampleId: string;
};

/** For each service, the rate most sites have (a tie goes to the lower amount). Pure. */
export function pickStandardRates(groups: RateGroup[], minSites = MIN_SITES): StandardRate[] {
  const byService = new Map<RateService, RateGroup[]>();
  for (const g of groups) byService.set(g.service, [...(byService.get(g.service) ?? []), g]);
  const out: StandardRate[] = [];
  for (const [service, gs] of byService) {
    const of = gs.reduce((n, g) => n + g.count, 0);
    if (of < minSites) continue;
    const top = [...gs].sort((a, b) => b.count - a.count || a.amount - b.amount)[0]!;
    out.push({
      id: top.sampleId,
      service,
      amount: new Prisma.Decimal(top.amount),
      currency: top.currency,
      unit: top.unit,
      includedMinutes: null,
      excessRatePerMin: null,
      sites: top.count,
      of,
    });
  }
  return out.sort((a, b) => a.service.localeCompare(b.service));
}

const cache = new Map<string, { at: number; rates: StandardRate[] }>();

/** Forget cached standard rates (tests, or right after a rate import). */
export function clearStandardRatesCache(): void {
  cache.clear();
}

/** The partner's standard rates (cached for a few minutes). */
export async function partnerStandardRates(partnerId: string, db: Db = prisma): Promise<StandardRate[]> {
  const hit = cache.get(partnerId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.rates;
  const groups = await db.siteRate.groupBy({
    by: ["service", "amount", "currency", "unit"],
    where: { site: { partnerId, active: true } },
    _count: { _all: true },
  });
  const rates = pickStandardRates(
    groups.map((g) => ({
      service: g.service,
      amount: Number(g.amount),
      currency: g.currency,
      unit: g.unit,
      count: g._count._all,
      sampleId: `standard:${partnerId}:${g.service}`,
    })),
  );
  cache.set(partnerId, { at: Date.now(), rates });
  return rates;
}
