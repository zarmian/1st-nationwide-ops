import { prisma } from "@/lib/db";
import type { SiteChoice } from "@/components/SiteSearchSelect";

/**
 * Active sites for a staff site picker, name order, each with its client's
 * and partner's names so the picker's search finds "Shurgard Harrow" or
 * "Nexus Harrow" (lib/siteSearch.ts). Staff pages only — the public report
 * form leaves client names out.
 */
export async function activeSiteChoices(): Promise<SiteChoice[]> {
  const rows = await prisma.site.findMany({
    where: { active: true },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      code: true,
      postcodeFormatted: true,
      customer: { select: { name: true } },
      partner: { select: { name: true } },
    },
  });
  return rows.map(({ customer, partner, ...s }) => ({
    ...s,
    customerName: customer?.name ?? null,
    partnerName: partner?.name ?? null,
  }));
}
