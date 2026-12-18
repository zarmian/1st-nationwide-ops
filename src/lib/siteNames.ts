/**
 * Client name at the front of a site's name. Every site under these
 * customers is named with the client first ("Shurgard Harrow"), so their
 * sites stand apart from other clients' sites in the same town — in lists,
 * the site pickers, the dispatch board, reports and invoices — and typing
 * "Shurgard Harrow" finds them.
 *
 * Applied wherever a site is saved with its customer: the site form, the
 * Sites page's bulk customer change, the sites spreadsheet import, the Nexus
 * site sync and a site added from a Keyholding job. The existing Shurgard
 * sites were renamed by the 20261218120000_shurgard_site_names migration.
 *
 * Pure and client-safe (the site form previews the saved name with it).
 */

/** Lower-cased customer name → the word its sites' names start with. */
const SITE_NAME_PREFIXES: Record<string, string> = {
  shurgard: "Shurgard",
};

/** Characters that may sit between the client's name and the rest. */
const SEPARATORS = String.raw`[\s,;:/()\[\]–—-]`;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The word this customer's site names start with, or null when it has none. */
export function siteNamePrefix(customerName: string | null | undefined): string | null {
  if (!customerName) return null;
  return SITE_NAME_PREFIXES[customerName.trim().toLowerCase()] ?? null;
}

/**
 * The name a site under this customer is saved with — the client's name
 * first: "Harrow" → "Shurgard Harrow", "Harrow (Shurgard)" → "Shurgard
 * Harrow", "shurgard harrow" → "Shurgard harrow". Spaces are tidied; for a
 * customer without a prefix the name is only tidied.
 */
export function withSiteNamePrefix(name: string, customerName: string | null | undefined): string {
  const tidy = name.replace(/\s+/g, " ").trim();
  const prefix = siteNamePrefix(customerName);
  if (!prefix || !tidy) return tidy;
  const word = escapeRe(prefix);
  const leading = new RegExp(`^${word}(?![a-z0-9])`, "i");
  if (leading.test(tidy)) return tidy.replace(leading, prefix);
  // The client named further along ("Harrow (Shurgard)", "Harrow - Shurgard
  // Self Storage"): take it out there and put it in front.
  const rest = tidy
    .replace(new RegExp(`(^|${SEPARATORS}+)${word}(?![a-z0-9])\\)?`, "gi"), " ")
    .replace(/\(\s*\)/g, " ")
    .replace(/\s+/g, " ")
    .replace(new RegExp(`^${SEPARATORS}+|${SEPARATORS}+$`, "g"), "")
    .trim();
  return rest ? `${prefix} ${rest}` : prefix;
}

/**
 * The name without a client's name in front — "Shurgard Harrow" → "Harrow" —
 * so what people type without the client ("Harrow") still counts as the
 * site's exact name. Null when the name doesn't start with one, or nothing
 * is left after it.
 */
export function bareSiteName(name: string): string | null {
  for (const prefix of Object.values(SITE_NAME_PREFIXES)) {
    const m = new RegExp(`^\\s*${escapeRe(prefix)}(?![a-z0-9])${SEPARATORS}*`, "i").exec(name);
    if (m) return name.slice(m[0].length).trim() || null;
  }
  return null;
}

/**
 * Every spelling a site with this name may be stored under — the name as
 * given, and with each client's name in front — so an import row "Harrow"
 * still finds the site now called "Shurgard Harrow".
 */
export function siteNameVariants(name: string): string[] {
  const tidy = name.replace(/\s+/g, " ").trim();
  const out = new Set<string>([tidy]);
  for (const customer of Object.keys(SITE_NAME_PREFIXES)) {
    out.add(withSiteNamePrefix(tidy, customer));
  }
  return [...out].filter(Boolean);
}
