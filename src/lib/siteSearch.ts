/**
 * Site search, word by word: every word typed must appear somewhere in the
 * site — its name, code, address, postcode, or the client or partner it is
 * for — in any order, and part of a word counts. So "Shurgard Harrow",
 * "harrow shurgard" and "Shurgar Romford" find only Shurgard's site, where
 * matching the whole phrase found nothing.
 *
 * `siteMatchesSearch` filters the site pickers in the browser (Dispatch's
 * new job and record-a-callout forms, the officer report form);
 * `siteSearchWhere` in siteFilters.ts runs the same rule in the database for
 * the Sites page, its CSV export and the Claude connector's site search.
 *
 * Pure and client-safe.
 */

/** At most this many words count — a pasted paragraph mustn't build a huge query. */
const MAX_WORDS = 10;

/**
 * The words of a search, lower-cased, with punctuation trimmed from their
 * ends ("Harrow," → "harrow"; "SH-53" keeps its hyphen). Empty when there's
 * nothing to search for.
 */
export function searchWords(q: string | null | undefined): string[] {
  return (q ?? "")
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean)
    .slice(0, MAX_WORDS);
}

export type SearchableSite = {
  name: string;
  code?: string | null;
  /** Spaced or not ("HA3 6NY" / "HA36NY") — both spellings are searched. */
  postcode?: string | null;
  address?: string | null;
  /** The customer the site is for (left out on the public report form). */
  customerName?: string | null;
  /** The partner the site is operated for. */
  partnerName?: string | null;
};

/** Whether every word of the search appears somewhere in the site. An empty search matches every site. */
export function siteMatchesSearch(site: SearchableSite, q: string | null | undefined): boolean {
  const words = searchWords(q);
  if (words.length === 0) return true;
  const postcode = site.postcode ?? "";
  const haystack = [
    site.name,
    site.code,
    site.address,
    postcode,
    postcode.replace(/\s+/g, ""),
    site.customerName,
    site.partnerName,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return words.every((w) => haystack.includes(w));
}
