"use client";

import { useEffect, useMemo, useState } from "react";
import type { FieldDef } from "@/lib/formTemplates";
import { visibleKeys } from "@/lib/formConditions";
import { siteMatchesSearch } from "@/lib/siteSearch";
import { SignaturePad } from "./_components/SignaturePad";
import { PhotoGrid, type Photo } from "./_components/PhotoGrid";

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
  const [arrivedAt, setArrivedAt] = useState(localNow());
  const [departedAt, setDepartedAt] = useState("");
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);

  // Warn before navigating away with unsaved input — a long report is easy
  // to lose to an accidental back-swipe.
  useEffect(() => {
    if (!dirty || submitted) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty, submitted]);

  // After a failed submit, move focus to the first invalid field so the
  // officer is taken straight to what needs fixing.
  useEffect(() => {
    if (Object.keys(fieldErrors).length === 0) return;
    const el = document.querySelector<HTMLElement>('[aria-invalid="true"]');
    el?.focus();
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [fieldErrors]);

  // Word by word, any order: "Shurgard Harrow", "harrow HA3" (lib/siteSearch.ts).
  // Name and postcode only — this page is public, so no client names.
  const filteredSites = siteSearch.trim()
    ? sites.filter((s) => siteMatchesSearch({ name: s.name, postcode: s.postcode }, siteSearch))
    : sites.slice(0, 20);

  const template = useMemo(
    () => resolveTemplate(siteId, formType, sites, templates),
    [siteId, formType, sites, templates],
  );

  function setField(key: string, v: unknown) {
    setDirty(true);
    setValues((prev) => ({ ...prev, [key]: v }));
    if (fieldErrors[key]) {
      const next = { ...fieldErrors };
      delete next[key];
      setFieldErrors(next);
    }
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
    // Best-effort location — bounded so a denied/slow prompt never blocks the
    // submission. Attached to the activity so the report shows where it was.
    const coords = await new Promise<{ lat: number; lng: number } | null>(
      (resolve) => {
        if (typeof navigator === "undefined" || !navigator.geolocation) {
          resolve(null);
          return;
        }
        navigator.geolocation.getCurrentPosition(
          (pos) =>
            resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
          () => resolve(null),
          { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 },
        );
      },
    );
    try {
      const res = await fetch("/api/submissions", {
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
          arrivedAt: arrivedAt ? new Date(arrivedAt).toISOString() : null,
          departedAt: departedAt ? new Date(departedAt).toISOString() : null,
          lat: coords?.lat ?? null,
          lng: coords?.lng ?? null,
          // Only the questions showing: one hidden by an answer (a "Yes"
          // follow-up after picking No) isn't sent.
          payload: template
            ? Object.fromEntries(
                Object.entries(values).filter(([k]) => visibleKeys(template.fields, values).has(k)),
              )
            : values,
        }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok) {
        if (j?.fieldErrors) setFieldErrors(j.fieldErrors);
        throw new Error(j?.error ?? "Could not save the report");
      }
      setSubmitted(true);
    } catch (err: any) {
      setError(err.message ?? "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  }

  if (submitted) {
    return (
      <div className="card p-6 text-center">
        <div className="mx-auto mb-3 h-12 w-12 rounded-full bg-brand-blue-light text-brand-blue-dark grid place-items-center text-2xl">
          ✓
        </div>
        <h2 className="text-lg font-semibold text-brand-navy">
          Report submitted
        </h2>
        <p className="text-sm text-slate-600 mt-1">
          Thanks{name ? `, ${name.split(" ")[0]}` : ""}. Our admin will review and
          send the client copy.
        </p>
        <button
          onClick={() => {
            setSubmitted(false);
            setSiteId("");
            setValues({});
            setArrivedAt(localNow());
            setDepartedAt("");
          }}
          className="btn-primary mt-5"
        >
          Submit another
        </button>
      </div>
    );
  }

  const lockedSite = lockedFromJob
    ? sites.find((s) => s.id === siteId) ?? null
    : null;
  const lockedTypeLabel = lockedFromJob
    ? FORM_TYPES.find((t) => t.value === formType)?.label ?? formType
    : null;

  return (
    <form className="card p-6 space-y-4" onSubmit={onSubmit}>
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
                setFormType(e.target.value);
                setValues({});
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
                setSiteId(e.target.value);
                setValues({});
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

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor="arrivedAt">
            Arrived
          </label>
          <input
            id="arrivedAt"
            type="datetime-local"
            value={arrivedAt}
            onChange={(e) => setArrivedAt(e.target.value)}
            className="input"
          />
        </div>
        <div>
          <label className="label" htmlFor="departedAt">
            Departed
          </label>
          <input
            id="departedAt"
            type="datetime-local"
            value={departedAt}
            onChange={(e) => setDepartedAt(e.target.value)}
            className="input"
          />
        </div>
      </div>

      {siteId && (
        <TemplateBody
          template={template}
          values={values}
          setField={setField}
          fieldErrors={fieldErrors}
          siteId={siteId}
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
        {submitting ? "Submitting…" : "Submit report"}
      </button>
    </form>
  );
}

function TemplateBody({
  template,
  values,
  setField,
  fieldErrors,
  siteId,
}: {
  template: SubmitTemplate | null;
  values: Record<string, unknown>;
  setField: (k: string, v: unknown) => void;
  fieldErrors: Record<string, string>;
  siteId: string;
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
            siteId={siteId}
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
  siteId,
}: {
  field: FieldDef;
  value: unknown;
  onChange: (v: unknown) => void;
  error?: string;
  siteId: string;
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
            value={(value as string | null) ?? null}
            onChange={(url) => onChange(url)}
            siteId={siteId}
          />
          {helpEl}
          {errorEl}
        </div>
      );
    case "multiphoto": {
      const photos = (Array.isArray(value) ? value : []) as Photo[];
      const max = field.meta?.maxCount ?? 5;
      return (
        <div>
          {labelEl}
          <PhotoGrid
            value={photos}
            onChange={(next) => onChange(next)}
            siteId={siteId}
            maxCount={max}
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

function localNow() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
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
