"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { FieldDef } from "@/lib/formTemplates";
import { visibleKeys } from "@/lib/formConditions";
import { siteMatchesSearch } from "@/lib/siteSearch";
import { SignaturePad } from "./_components/SignaturePad";
import { PhotoGrid } from "./_components/PhotoGrid";
import { countPending, newPendingId, withSent, type PhotoValue, type SignatureValue } from "./_lib/pendingFiles";
import { sendPendingFiles } from "./_lib/sendPendingFiles";
import {
  deleteDraft,
  draftKey,
  isReportDraftKey,
  listDrafts,
  loadDraft,
  saveDraft,
  type DraftSummary,
  type ReportDraft,
} from "./_lib/draftStore";
import { carryAnswers } from "./_lib/carryAnswers";

/** Said whenever sending fails for want of signal — nothing is lost. */
const NO_SIGNAL =
  "No signal, so the report couldn't be sent. It's saved on this phone with its photos — press Submit again when you have signal.";

type Fix = { lat: number; lng: number; at: number };

/** A best-effort GPS fix, bounded so a denied or slow prompt never blocks. */
function currentFix(timeout = 8000): Promise<Fix | null> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      resolve(null);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, at: Date.now() }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout, maximumAge: 60000 },
    );
  });
}

const SAVED_AT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

type Site = {
  id: string;
  name: string;
  postcode: string | null;
  customerId: string | null;
  partnerId: string | null;
};

export type SubmitTemplate = {
  id: string;
  name: string;
  jobType: string | null;
  scope: "GLOBAL" | "CUSTOMER" | "PARTNER" | "SITE";
  customerId: string | null;
  partnerId: string | null;
  siteId: string | null;
  fields: FieldDef[];
};

const FORM_TYPES = [
  { value: "PATROL", label: "Mobile patrol visit" },
  { value: "ALARM_RESPONSE", label: "Alarm response" },
  { value: "LOCK", label: "Lock-up" },
  { value: "UNLOCK", label: "Unlock" },
  { value: "KEY_COLLECTION", label: "Key collection" },
  { value: "KEY_DROPOFF", label: "Key drop-off" },
  { value: "VPI", label: "Void property inspection" },
  { value: "ADHOC", label: "Other / ad-hoc" },
];

export function SubmitForm({
  sites,
  templates,
  officerName,
  officerSia,
  isInternal,
  prefilledSiteId,
  prefilledJobId,
  prefilledJobType,
  prefilledVisitId,
  prefilledShiftId,
  lockedFromJob = false,
}: {
  sites: Site[];
  templates: SubmitTemplate[];
  officerName: string;
  officerSia?: string | null;
  isInternal: boolean;
  prefilledSiteId: string | null;
  prefilledJobId: string | null;
  prefilledJobType: string | null;
  prefilledVisitId: string | null;
  prefilledShiftId: string | null;
  lockedFromJob?: boolean;
}) {
  const [siteId, setSiteId] = useState(prefilledSiteId ?? "");
  const [siteSearch, setSiteSearch] = useState("");
  const [formType, setFormType] = useState(
    mapJobTypeToForm(prefilledJobType) ?? "PATROL",
  );
  const [name, setName] = useState(officerName);
  // Times are automatic — officers can't edit them (owner, Dec 2026):
  // arrival is when the form was opened; departure when Submit is pressed.
  // `departedAt` holds a departure already recorded by a press that couldn't
  // be sent (no signal), so pressing again later keeps that time.
  const [arrivedAt, setArrivedAt] = useState(() => new Date().toISOString());
  const [departedAt, setDepartedAt] = useState("");
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [submitting, setSubmitting] = useState(false);
  // After a report is sent the form starts again, empty, with this note on
  // top (owner, Dec 2026) — and the scheduled work it went on, if any.
  const [sentNote, setSentNote] = useState<{ linked: { kind: string; label: string } | null } | null>(null);
  const sentRef = useRef<HTMLDivElement | null>(null);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  // Sending the photos and signatures that waited on the phone ("2 of 5").
  const [sending, setSending] = useState<{ sent: number; total: number; percent: number } | null>(null);
  // Where the phone was while the report was filled in — sent as the proof
  // of presence, so a report sent later, away from the site (no signal
  // there), still shows it was done on site.
  const [fix, setFix] = useState<Fix | null>(null);
  const fixAskedAt = useRef(0);
  // This report's own reference, sent with every try: if the signal drops
  // just after it reaches the office, sending again doesn't make a copy.
  const [clientRef, setClientRef] = useState(() => newPendingId());
  // The unsent report, kept on the phone (IndexedDB) as it's filled in,
  // photos included — its own draft (draftStore.ts): the job / visit /
  // shift's, else one per report, so a report left unfinished stays in the
  // phone's drafts while the officer starts another.
  const linkedKey =
    prefilledJobId || prefilledVisitId || prefilledShiftId
      ? draftKey({ jobId: prefilledJobId, visitId: prefilledVisitId, shiftId: prefilledShiftId })
      : null;
  const [openDraftKey, setOpenDraftKey] = useState<string | null>(null);
  const draftId = linkedKey ?? openDraftKey ?? draftKey({}, clientRef);
  const draftLoaded = useRef(false);
  const [restored, setRestored] = useState<{ savedAt: number; waiting: number } | null>(null);
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [cannotKeep, setCannotKeep] = useState(false);
  const [online, setOnline] = useState(true);

  // Warn before navigating away with unsaved input — a long report is easy
  // to lose to an accidental back-swipe.
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  // After a failed submit, move focus to the first invalid field so the
  // officer is taken straight to what needs fixing.
  useEffect(() => {
    if (Object.keys(fieldErrors).length === 0) return;
    const el = document.querySelector<HTMLElement>('[aria-invalid="true"]');
    el?.focus();
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [fieldErrors]);

  // Signal comes and goes on site: say so, so nobody waits on a spinner.
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  /** Put a saved draft back on the form. */
  function restoreDraft(key: string, d: ReportDraft) {
    if (!lockedFromJob) {
      setSiteId(d.siteId);
      setFormType(d.formType || "PATROL");
    }
    setName(d.name || officerName);
    setArrivedAt(isoOr(d.arrivedAt, new Date().toISOString()));
    setDepartedAt(isoOr(d.departedAt, ""));
    setValues(d.values ?? {});
    setFix(d.fix ?? null);
    if (d.clientRef) setClientRef(d.clientRef);
    setOpenDraftKey(isReportDraftKey(key) ? key : null);
    setFieldErrors({});
    setError(null);
    setSentNote(null);
    setDirty(true);
    setRestored({ savedAt: d.savedAt, waiting: countPending(d.values ?? {}) });
  }

  const refreshDrafts = useCallback(() => {
    listDrafts().then(setDrafts);
  }, []);

  // Bring back the latest unsent report (no signal, or the page closed) —
  // the job's, visit's or shift's on its own link — and list the others.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const all = await listDrafts();
      const key = linkedKey ?? all.find((x) => isReportDraftKey(x.key))?.key ?? null;
      const d = key ? await loadDraft(key) : null;
      if (cancelled) return;
      if (key && d) restoreDraft(key, d);
      setDrafts(all);
    })().finally(() => {
      draftLoaded.current = true;
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per report link
  }, [linkedKey]);

  // The type of job or the site changed, so may the questions: nothing
  // filled in is lost — photos and the signature move onto the new form
  // (carryAnswers.ts).
  const prevTemplate = useRef<SubmitTemplate | null>(null);

  // Keep the report on the phone as it's filled in, photos included.
  useEffect(() => {
    if (!draftLoaded.current || !dirty) return;
    const t = setTimeout(() => {
      saveDraft(draftId, {
        savedAt: Date.now(),
        siteId,
        formType,
        name,
        arrivedAt,
        departedAt,
        values,
        fix,
        clientRef,
      }).then((ok) => setCannotKeep(!ok));
    }, 400);
    return () => clearTimeout(t);
  }, [draftId, dirty, siteId, formType, name, arrivedAt, departedAt, values, fix, clientRef]);

  /** Note where the phone is: once when the report is first touched, and
   *  again (at most once a minute) when photos are taken — they're taken
   *  on site. */
  const noteLocation = useCallback(
    (refresh = false) => {
      const now = Date.now();
      if (fix && !refresh) return;
      if (now - fixAskedAt.current < 60_000) return;
      fixAskedAt.current = now;
      currentFix(15000).then((f) => {
        if (f) setFix(f);
      });
    },
    [fix],
  );

  /** The form as on opening: a new report (new reference, new arrival),
   *  the officer's name kept. */
  function blankForm(site: string) {
    setRestored(null);
    setSending(null);
    setOpenDraftKey(null);
    if (!lockedFromJob) {
      setSiteId(site);
      setFormType(mapJobTypeToForm(prefilledJobType) ?? "PATROL");
    }
    setSiteSearch("");
    setValues({});
    setArrivedAt(new Date().toISOString());
    setDepartedAt("");
    setFix(null);
    fixAskedAt.current = 0;
    setClientRef(newPendingId());
    setFieldErrors({});
    setError(null);
    setDirty(false);
  }

  /** Save what's on the form now (the timed save may not have run yet). */
  async function saveNow() {
    if (!dirty) return;
    await saveDraft(draftId, { savedAt: Date.now(), siteId, formType, name, arrivedAt, departedAt, values, fix, clientRef });
  }

  /** Throw this report away, photos and all, and start again. */
  async function deleteThisDraft() {
    if (!window.confirm("Delete this unsent report and its photos?")) return;
    await deleteDraft(draftId);
    blankForm(prefilledSiteId ?? "");
    refreshDrafts();
  }

  /** Start another report — this one stays in the drafts on this phone. */
  async function newReport() {
    await saveNow();
    blankForm("");
    refreshDrafts();
  }

  /** Go back to an unsent report: one for a job / visit / shift opens on
   *  its own link; any other comes back here. This one is kept. */
  async function continueDraft(x: DraftSummary) {
    await saveNow();
    if (x.link) {
      router.push(`${pathname}?${x.link.param}=${encodeURIComponent(x.link.id)}`);
      return;
    }
    const d = await loadDraft(x.key);
    if (d) restoreDraft(x.key, d);
    refreshDrafts();
    requestAnimationFrame(() => window.scrollTo({ top: 0 }));
  }

  async function deleteOtherDraft(x: DraftSummary) {
    if (!window.confirm("Delete this unsent report and its photos?")) return;
    await deleteDraft(x.key);
    refreshDrafts();
  }

  // Word by word, any order: "Shurgard Harrow", "harrow HA3" (lib/siteSearch.ts).
  // Name and postcode only — this page is public, so no client names. The
  // chosen site is always listed (say a report brought back from the phone).
  const filteredSites = useMemo(() => {
    const shown = siteSearch.trim()
      ? sites.filter((s) => s.id === siteId || siteMatchesSearch({ name: s.name, postcode: s.postcode }, siteSearch))
      : sites.slice(0, 20);
    const chosen = siteId && !shown.some((s) => s.id === siteId) ? sites.find((s) => s.id === siteId) : null;
    return chosen ? [chosen, ...shown] : shown;
  }, [sites, siteSearch, siteId]);

  const template = useMemo(
    () => resolveTemplate(siteId, formType, sites, templates),
    [siteId, formType, sites, templates],
  );
  useEffect(() => {
    const prev = prevTemplate.current;
    prevTemplate.current = template;
    if (prev && template && prev.id !== template.id) {
      setValues((v) => carryAnswers(v, prev.fields, template.fields));
    }
  }, [template]);

  function setField(key: string, v: unknown) {
    setDirty(true);
    setSentNote(null);
    noteLocation();
    setValues((prev) => ({ ...prev, [key]: v }));
    if (fieldErrors[key]) {
      const next = { ...fieldErrors };
      delete next[key];
      setFieldErrors(next);
    }
  }

  /** Back to the report form, empty, for the next report — the officer's
   *  name kept, the site kept only when the page is that site's own link.
   *  A one-off job / visit / shift link is dropped from the address. */
  function startFresh(linked: { kind: string; label: string } | null) {
    const params = new URLSearchParams(searchParams?.toString() ?? "");
    const oneOff = ["jobId", "visitId", "shiftId"].filter((k) => params.has(k));
    for (const k of oneOff) params.delete(k);
    const siteLink = oneOff.length === 0 ? params.get("siteId") : null;
    setRestored(null);
    setSending(null);
    setOpenDraftKey(null);
    setSiteId(siteLink && sites.some((x) => x.id === siteLink) ? siteLink : "");
    setSiteSearch("");
    setFormType("PATROL");
    setValues({});
    setArrivedAt(new Date().toISOString());
    setDepartedAt("");
    setFix(null);
    fixAskedAt.current = 0;
    setClientRef(newPendingId());
    setFieldErrors({});
    setError(null);
    setDirty(false);
    setSentNote({ linked });
    refreshDrafts();
    if (oneOff.length) {
      const rest = params.toString();
      router.replace(rest ? `${pathname}?${rest}` : pathname);
    }
    requestAnimationFrame(() => {
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
      sentRef.current?.focus({ preventScroll: true });
    });
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!siteId) {
      setError("Please pick a site.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setFieldErrors({});
    // Departure: now — or the time of an earlier press that had no signal.
    const departed = departedAt || new Date().toISOString();
    const noSignal = () => {
      setDepartedAt(departed);
      setError(NO_SIGNAL);
      setSubmitting(false);
    };
    // Only the questions showing: one hidden by an answer (a "Yes"
    // follow-up after picking No) isn't sent.
    const shown = template ? visibleKeys(template.fields, values) : null;
    let answers = shown ? Object.fromEntries(Object.entries(values).filter(([k]) => shown.has(k))) : values;

    // Photos and signatures waited on the phone (many sites have no
    // signal) — send them now, one by one. Each one sent is kept, so if the
    // signal drops part-way, pressing Submit again sends only the rest.
    if (countPending(answers) > 0) {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        noSignal();
        return;
      }
      try {
        answers = await sendPendingFiles(answers, siteId, {
          onProgress: (sent, total, percent) => setSending({ sent, total, percent }),
          // Swap the sent file wherever it sits (it can be on two questions).
          onSent: (_k, pendingId, url) =>
            setValues((prev) => {
              let next = prev;
              for (const [key, v] of Object.entries(prev)) {
                if (Array.isArray(v) || (v && typeof v === "object")) next = withSent(next, key, pendingId, url);
              }
              return next;
            }),
        });
      } catch {
        noSignal();
        setSending(null);
        return;
      }
      setSending(null);
    }

    // Where the report was filled in (taken on site), else where the phone is now.
    // (Waits at most 3 s for a fix now — never holds up sending.)
    const coords = fix ?? (await currentFix(3000));
    let res: Response;
    try {
      res = await fetch("/api/submissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          siteId,
          jobId: prefilledJobId,
          patrolVisitId: prefilledVisitId,
          shiftId: prefilledShiftId,
          form: prefilledShiftId ? "SHIFT_CHECK" : formType,
          formTemplateId: template?.id ?? null,
          officerNameRaw: name,
          arrivedAt,
          departedAt: departed < arrivedAt ? arrivedAt : departed,
          lat: coords?.lat ?? null,
          lng: coords?.lng ?? null,
          locatedAt: coords ? new Date(coords.at).toISOString() : null,
          clientRef,
          payload: answers,
        }),
      });
    } catch {
      // The request never reached us — no signal. Everything stays saved.
      noSignal();
      return;
    }
    try {
      const j = await res.json().catch(() => null);
      if (!res.ok) {
        // Something to fix on the form: they're still filling it in, so the
        // departure is taken again at the next press.
        setDepartedAt("");
        if (j?.fieldErrors) setFieldErrors(j.fieldErrors);
        throw new Error(j?.error ?? "Could not save the report");
      }
      void deleteDraft(draftId);
      startFresh(j?.linked ?? null);
    } catch (err: any) {
      setError(err.message ?? "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  }

  // The drafts other than the one on the form.
  const otherDrafts = drafts.filter((x) => x.key !== draftId);
  const draftTitle = (x: DraftSummary) =>
    [
      sites.find((st) => st.id === x.siteId)?.name ?? "No site yet",
      FORM_TYPES.find((t) => t.value === x.formType)?.label ?? null,
      x.photos ? `${x.photos} photo${x.photos === 1 ? "" : "s"}` : null,
    ]
      .filter(Boolean)
      .join(" · ");

  const lockedSite = lockedFromJob
    ? sites.find((s) => s.id === siteId) ?? null
    : null;
  const lockedTypeLabel = lockedFromJob
    ? FORM_TYPES.find((t) => t.value === formType)?.label ?? formType
    : null;

  return (
    <form className="card p-6 space-y-4" onSubmit={onSubmit}>
      {sentNote && (
        <div
          ref={sentRef}
          tabIndex={-1}
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900 flex items-start gap-3 outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
        >
          <span aria-hidden="true" className="font-semibold">
            ✓
          </span>
          <span className="flex-1">
            Report sent{name.trim() ? `, thanks ${name.trim().split(/\s+/)[0]}` : ""}.
            {sentNote.linked ? ` It's been added to ${sentNote.linked.label}, already on the schedule.` : ""} This is a
            new form for your next report.
          </span>
          <button
            type="button"
            onClick={() => setSentNote(null)}
            className="-m-2 p-2 text-emerald-900/70 hover:text-emerald-900"
            aria-label="Close this message"
          >
            ×
          </button>
        </div>
      )}
      {restored && (
        <div
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 flex flex-wrap items-center gap-x-3 gap-y-2"
        >
          <span className="flex-1 min-w-[12rem]">
            Your unsent report from {SAVED_AT.format(new Date(restored.savedAt))} is back
            {restored.waiting > 0
              ? `, with ${restored.waiting} photo${restored.waiting === 1 ? "" : "s"} waiting to send`
              : ""}
            . Carry on, or start a new one — this one stays in your drafts.
          </span>
          <span className="flex gap-2">
            {!linkedKey && (
              <button type="button" onClick={newReport} className="btn-secondary text-sm">
                New report
              </button>
            )}
            <button type="button" onClick={deleteThisDraft} className="btn-ghost text-sm">
              Delete it
            </button>
          </span>
        </div>
      )}
      {!restored && dirty && !cannotKeep && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
          <span className="flex-1 min-w-[10rem]">✓ Saved on this phone as a draft, photos included.</span>
          {!linkedKey && (
            <button type="button" onClick={newReport} className="btn-ghost text-xs">
              New report
            </button>
          )}
          <button type="button" onClick={deleteThisDraft} className="btn-ghost text-xs">
            Delete
          </button>
        </div>
      )}
      {otherDrafts.length > 0 && (
        <details className="rounded-xl border border-slate-200 bg-white p-3 text-sm" open={otherDrafts.length <= 3}>
          <summary className="cursor-pointer font-medium text-brand-navy">
            Unsent reports on this phone ({otherDrafts.length})
          </summary>
          <ul className="mt-2 space-y-2">
            {otherDrafts.map((x) => (
              <li key={x.key} className="flex flex-wrap items-center gap-2">
                <span className="flex-1 min-w-[12rem] text-slate-700">
                  {draftTitle(x)}
                  <span className="text-slate-500"> · saved {SAVED_AT.format(new Date(x.savedAt))}</span>
                </span>
                <button type="button" onClick={() => continueDraft(x)} className="btn-secondary text-sm">
                  Continue
                </button>
                <button
                  type="button"
                  onClick={() => deleteOtherDraft(x)}
                  className="btn-ghost text-sm"
                  aria-label={`Delete the unsent report: ${draftTitle(x)}`}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {!online && (
        <div role="status" className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
          No signal right now. Carry on: the report and photos are saved on this phone, and you can send
          them once you have signal.
        </div>
      )}
      {lockedFromJob ? (
        <div className="rounded-xl border border-brand-blue/40 bg-brand-blue-light/40 p-3 text-sm">
          <div className="text-xs uppercase tracking-wider text-brand-blue-dark mb-1">
            Claimed job
          </div>
          <div className="font-medium text-brand-navy">
            {lockedSite?.name ?? "Site"}
            {lockedSite?.postcode ? ` · ${lockedSite.postcode}` : ""}
          </div>
          <div className="text-xs text-slate-600 mt-0.5">{lockedTypeLabel}</div>
        </div>
      ) : (
        <>
          <div>
            <label className="label" htmlFor="jobType">
              Type of job
            </label>
            <select
              id="jobType"
              value={formType}
              onChange={(e) => {
                // Nothing is lost: answers stay, photos follow (carryAnswers).
                setDirty(true);
                setFormType(e.target.value);
                setFieldErrors({});
              }}
              className="input"
            >
              {FORM_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="label" htmlFor="siteSelect">
              Site
            </label>
            <input
              type="search"
              placeholder="Search site name or postcode…"
              value={siteSearch}
              onChange={(e) => setSiteSearch(e.target.value)}
              className="input mb-2"
              aria-label="Search sites"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              inputMode="search"
              enterKeyHint="search"
            />
            <select
              id="siteSelect"
              value={siteId}
              onChange={(e) => {
                setDirty(true);
                setSentNote(null);
                setSiteId(e.target.value);
                setFieldErrors({});
              }}
              className="input"
              required
            >
              <option value="">— pick a site —</option>
              {filteredSites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.postcode ? ` · ${s.postcode}` : ""}
                </option>
              ))}
            </select>
          </div>
        </>
      )}

      <div>
        <label className="label" htmlFor="officerName">
          Your name
        </label>
        <input
          id="officerName"
          type="text"
          value={name}
          onChange={(e) => {
            setDirty(true);
            setName(e.target.value);
          }}
          placeholder="e.g. Jordan Smith"
          className="input"
          required
          readOnly={isInternal && !!officerName}
          autoComplete="name"
          autoCapitalize="words"
          enterKeyHint="next"
        />
        {isInternal && (
          <p className="text-xs text-slate-500 mt-1">
            Pre-filled from your account
            {officerSia ? ` · SIA ${officerSia}` : ""}.
          </p>
        )}
      </div>

      <dl className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 space-y-1">
        <div className="flex flex-wrap gap-x-2">
          <dt className="font-medium text-brand-navy">Arrived</dt>
          <dd>
            <time dateTime={arrivedAt}>{whenText(arrivedAt)}</time>, when you opened this form
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-2">
          <dt className="font-medium text-brand-navy">Departed</dt>
          <dd>
            {departedAt ? (
              <>
                <time dateTime={departedAt}>{whenText(departedAt)}</time>, when you first pressed Submit
              </>
            ) : (
              "recorded when you press Submit"
            )}
          </dd>
        </div>
      </dl>

      {siteId && (
        <TemplateBody
          template={template}
          values={values}
          setField={setField}
          fieldErrors={fieldErrors}
          onPhotosAdded={() => noteLocation(true)}
        />
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      <button
        type="submit"
        className="btn-primary w-full"
        disabled={submitting}
        aria-busy={submitting}
      >
        {submitting && sending
          ? `Sending ${sending.total === 1 ? "photo" : `${sending.total} photos`}… ${sending.percent}%`
          : submitting
            ? "Sending report…"
            : "Submit report"}
      </button>
      {cannotKeep && (
        <p className="text-xs text-amber-700">
          This browser won&apos;t save the report on the phone — keep this page open until it&apos;s sent.
        </p>
      )}
    </form>
  );
}

function TemplateBody({
  template,
  values,
  setField,
  fieldErrors,
  onPhotosAdded,
}: {
  template: SubmitTemplate | null;
  values: Record<string, unknown>;
  setField: (k: string, v: unknown) => void;
  fieldErrors: Record<string, string>;
  onPhotosAdded: () => void;
}) {
  if (!template) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
        No form template configured for this site + job type. Submission will
        save with just officer name and arrival/departure. Tell admin to set up
        a template at /admin/forms.
      </div>
    );
  }
  // Questions (and sections) shown only for some answers come and go as the
  // officer answers (lib/formConditions.ts).
  const shown = visibleKeys(template.fields, values);

  return (
    <div className="space-y-3 border-t border-slate-200 pt-4">
      <div className="text-xs uppercase tracking-wider text-slate-500">
        {template.name}
      </div>
      {template.fields.length === 0 && (
        <p className="text-sm text-slate-500 italic">
          This template has no fields yet.
        </p>
      )}
      {template.fields
        .filter((f) => shown.has(f.key))
        .map((f) => (
          <FieldInput
            key={f.key}
            field={f}
            value={values[f.key]}
            onChange={(v) => setField(f.key, v)}
            error={fieldErrors[f.key]}
            onPhotosAdded={onPhotosAdded}
          />
        ))}
    </div>
  );
}

function FieldInput({
  field,
  value,
  onChange,
  error,
  onPhotosAdded,
}: {
  field: FieldDef;
  value: unknown;
  onChange: (v: unknown) => void;
  error?: string;
  onPhotosAdded: () => void;
}) {
  const id = `f_${field.key}`;
  const labelEl = (
    <label className="label" htmlFor={id}>
      {field.label}
      {field.required && <span className="text-red-500 ml-0.5">*</span>}
    </label>
  );
  const helpEl = field.helpText ? (
    <p className="text-xs text-slate-500 mt-1">{field.helpText}</p>
  ) : null;
  const errorEl = error ? (
    <p className="text-xs text-red-600 mt-1">{error}</p>
  ) : null;

  switch (field.type) {
    case "section":
      return (
        <div className="pt-3 pb-1 border-b border-slate-200">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-brand-blue-dark">
            {field.label}
          </h3>
        </div>
      );
    case "tri":
      return (
        <div>
          {labelEl}
          <div className="grid grid-cols-3 gap-2">
            {[
              { v: 1, label: "Yes" },
              { v: 0, label: "No" },
              { v: 2, label: "N/A" },
            ].map((opt) => {
              const selected = Number(value) === opt.v;
              return (
                <button
                  key={opt.v}
                  type="button"
                  onClick={() => onChange(opt.v)}
                  className={
                    "min-h-[2.75rem] rounded-xl border px-3 py-2 text-sm font-medium transition " +
                    (selected
                      ? "border-brand-blue bg-brand-blue-light text-brand-blue-dark"
                      : "border-slate-200 bg-white text-slate-600 hover:border-slate-300")
                  }
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          {helpEl}
          {errorEl}
        </div>
      );
    case "location": {
      const loc = value as
        | { lat: number; lng: number; accuracy?: number | null; capturedAt?: string | null }
        | null
        | undefined;
      const captured = !!(loc && typeof loc.lat === "number");
      return (
        <div>
          {labelEl}
          <div className="rounded-xl border border-slate-200 p-3 space-y-2 bg-white">
            {captured ? (
              <div className="text-sm text-slate-700 space-y-0.5">
                <div className="font-mono text-xs">
                  Lat: {loc!.lat.toFixed(6)} · Long: {loc!.lng.toFixed(6)}
                </div>
                {loc!.accuracy != null && (
                  <div className="text-xs text-slate-500">
                    Accuracy ±{Math.round(loc!.accuracy)}m
                  </div>
                )}
                {loc!.capturedAt && (
                  <div className="text-xs text-slate-500">
                    Captured{" "}
                    {new Date(loc!.capturedAt).toLocaleTimeString("en-GB", {
                      timeZone: "Europe/London",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-sm text-slate-500 italic">
                Not captured yet.
              </p>
            )}
            <button
              type="button"
              onClick={() => {
                if (typeof navigator === "undefined" || !navigator.geolocation) {
                  onChange(null);
                  return;
                }
                navigator.geolocation.getCurrentPosition(
                  (pos) => {
                    onChange({
                      lat: pos.coords.latitude,
                      lng: pos.coords.longitude,
                      accuracy: pos.coords.accuracy,
                      capturedAt: new Date().toISOString(),
                    });
                  },
                  () => {
                    onChange(null);
                  },
                  { enableHighAccuracy: true, timeout: 15000 },
                );
              }}
              className="btn-secondary text-sm w-full"
            >
              {captured ? "Re-capture location" : "Capture location"}
            </button>
          </div>
          {helpEl}
          {errorEl}
        </div>
      );
    }
    case "checkbox":
      return (
        <div>
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input
              id={id}
              type="checkbox"
              checked={Boolean(value)}
              onChange={(e) => onChange(e.target.checked)}
              className="checkbox"
            />
            <span>
              {field.label}
              {field.required && <span className="text-red-500 ml-0.5">*</span>}
            </span>
          </label>
          {helpEl}
          {errorEl}
        </div>
      );
    case "textarea":
      return (
        <div>
          {labelEl}
          <textarea
            id={id}
            value={(value as string) ?? ""}
            onChange={(e) => onChange(e.target.value)}
            className="input min-h-[100px]"
            required={field.required}
            aria-invalid={error ? true : undefined}
          />
          {helpEl}
          {errorEl}
        </div>
      );
    case "select":
      return (
        <div>
          {labelEl}
          <select
            id={id}
            value={(value as string) ?? ""}
            onChange={(e) => onChange(e.target.value)}
            className="input"
            required={field.required}
            aria-invalid={error ? true : undefined}
          >
            <option value="">— select —</option>
            {field.options?.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
          {helpEl}
          {errorEl}
        </div>
      );
    case "number":
      return (
        <div>
          {labelEl}
          <input
            id={id}
            type="number"
            inputMode="decimal"
            value={(value as string) ?? ""}
            onChange={(e) => onChange(e.target.value)}
            className="input"
            required={field.required}
            aria-invalid={error ? true : undefined}
          />
          {helpEl}
          {errorEl}
        </div>
      );
    case "date":
    case "time":
    case "datetime":
      return (
        <div>
          {labelEl}
          <input
            id={id}
            type={field.type === "datetime" ? "datetime-local" : field.type}
            value={(value as string) ?? ""}
            onChange={(e) => onChange(e.target.value)}
            className="input"
            required={field.required}
            aria-invalid={error ? true : undefined}
          />
          {helpEl}
          {errorEl}
        </div>
      );
    case "signature":
      return (
        <div>
          {labelEl}
          <SignaturePad
            value={(value as SignatureValue | undefined) ?? null}
            onChange={(v) => onChange(v)}
          />
          {helpEl}
          {errorEl}
        </div>
      );
    case "multiphoto": {
      const photos = (Array.isArray(value) ? value : []) as PhotoValue[];
      // 10 when the form doesn't set it (Admin → Forms → Max photos, up to 20).
      const max = field.meta?.maxCount ?? 10;
      return (
        <div>
          {labelEl}
          <PhotoGrid
            value={photos}
            onChange={(next) => onChange(next)}
            maxCount={max}
            onAdded={onPhotosAdded}
          />
          {helpEl}
          {errorEl}
        </div>
      );
    }
    case "text":
    default:
      return (
        <div>
          {labelEl}
          <input
            id={id}
            type="text"
            value={(value as string) ?? ""}
            onChange={(e) => onChange(e.target.value)}
            className="input"
            required={field.required}
            aria-invalid={error ? true : undefined}
          />
          {helpEl}
          {errorEl}
        </div>
      );
  }
}

function resolveTemplate(
  siteId: string,
  jobType: string,
  sites: Site[],
  templates: SubmitTemplate[],
): SubmitTemplate | null {
  const site = sites.find((s) => s.id === siteId);
  // Within a scope, exact jobType match beats a null (any-job-type) template.
  const matchJobType = (t: SubmitTemplate) =>
    t.jobType === jobType || t.jobType === null;
  const pickBest = (matches: SubmitTemplate[]): SubmitTemplate | null => {
    if (matches.length === 0) return null;
    const exact = matches.find((m) => m.jobType === jobType);
    return exact ?? matches[0];
  };

  if (siteId) {
    const t = pickBest(
      templates.filter(
        (x) => x.scope === "SITE" && x.siteId === siteId && matchJobType(x),
      ),
    );
    if (t) return t;
  }
  if (site?.customerId) {
    const t = pickBest(
      templates.filter(
        (x) =>
          x.scope === "CUSTOMER" &&
          x.customerId === site.customerId &&
          matchJobType(x),
      ),
    );
    if (t) return t;
  }
  if (site?.partnerId) {
    const t = pickBest(
      templates.filter(
        (x) =>
          x.scope === "PARTNER" &&
          x.partnerId === site.partnerId &&
          matchJobType(x),
      ),
    );
    if (t) return t;
  }
  return pickBest(
    templates.filter((x) => x.scope === "GLOBAL" && matchJobType(x)),
  );
}

/** A stored time as ISO — drafts from before Dec 2026 hold "YYYY-MM-DDTHH:mm"
 *  local times — else the fallback. */
function isoOr(v: string | null | undefined, fallback: string): string {
  if (!v) return fallback;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
}

const TIME_ONLY = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/** "21:05", or "18 Dec, 21:05" when it isn't today. */
function whenText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toDateString() === new Date().toDateString() ? TIME_ONLY.format(d) : SAVED_AT.format(d);
}

function mapJobTypeToForm(t: string | null): string | null {
  if (!t) return null;
  const map: Record<string, string> = {
    ALARM_RESPONSE: "ALARM_RESPONSE",
    PATROL: "PATROL",
    LOCK: "LOCK",
    UNLOCK: "UNLOCK",
    KEY_COLLECTION: "KEY_COLLECTION",
    KEY_DROPOFF: "KEY_DROPOFF",
    VPI: "VPI",
    SURVEY: "ADHOC",
    SHIFT_CHECK: "SHIFT_CHECK",
  };
  return map[t] ?? "ADHOC";
}
