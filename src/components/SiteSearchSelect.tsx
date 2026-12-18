"use client";

import { useState } from "react";
import { siteMatchesSearch } from "@/lib/siteSearch";

export type SiteChoice = {
  id: string;
  name: string;
  code: string | null;
  postcodeFormatted: string;
  /** The client and partner, so "Shurgard Harrow" or "Nexus Harrow" narrows the list. */
  customerName?: string | null;
  partnerName?: string | null;
};

/**
 * A site dropdown with a search box above it. The search goes word by word,
 * client and partner names included (lib/siteSearch.ts), so "Shurgard
 * Harrow" or "Shurgar Romford" narrows the list to Shurgard's site. The
 * chosen site stays in the list whatever is typed, so searching never loses
 * the choice.
 */
export function SiteSearchSelect({
  id,
  name,
  sites,
  defaultValue,
  required,
}: {
  id: string;
  name: string;
  sites: SiteChoice[];
  defaultValue?: string;
  required?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [value, setValue] = useState(defaultValue ?? "");
  const searching = query.trim() !== "";
  const shown = searching
    ? sites.filter((s) => s.id === value || siteMatchesSearch({ ...s, postcode: s.postcodeFormatted }, query))
    : sites;
  const matches = searching ? shown.filter((s) => s.id !== value).length : sites.length;

  return (
    <>
      <input
        type="search"
        placeholder="Search name, code, postcode or client…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className="input mb-2"
        aria-label="Search sites"
        aria-controls={id}
        autoComplete="off"
        spellCheck={false}
      />
      <select
        id={id}
        name={name}
        className="input"
        required={required}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      >
        <option value="">— pick a site —</option>
        {shown.map((s) => (
          <option key={s.id} value={s.id}>
            {s.code ? `${s.code} · ` : ""}
            {s.name} · {s.postcodeFormatted}
          </option>
        ))}
      </select>
      {searching && matches === 0 ? (
        <p className="text-xs text-slate-500 mt-1" role="status">
          No site matches “{query.trim()}”.
        </p>
      ) : null}
    </>
  );
}
