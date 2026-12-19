"use client";

import { conditionAnswers, conditionProblem, isControlType, type ShowIf } from "@/lib/formConditions";

export const FIELD_TYPES = [
  { v: "text", label: "Short text" },
  { v: "textarea", label: "Long text" },
  { v: "checkbox", label: "Checkbox" },
  { v: "select", label: "Drop-down" },
  { v: "number", label: "Number" },
  { v: "date", label: "Date" },
  { v: "time", label: "Time" },
  { v: "datetime", label: "Date + time" },
  { v: "tri", label: "Yes / No / N/A" },
  { v: "location", label: "GPS location (auto-capture)" },
  { v: "signature", label: "Signature" },
  { v: "multiphoto", label: "Photos (multiple)" },
  { v: "section", label: "— Section heading —" },
] as const;

export type FieldRow = {
  key: string;
  label: string;
  type: string;
  required: boolean;
  options?: string[];
  helpText?: string | null;
  meta?: { maxCount?: number } | null;
  /** Show only when an earlier question has this answer. */
  showIf?: ShowIf | null;
};

/**
 * "Show this question / section: Always | When “…” is … [answer]" — a
 * condition on an earlier Yes/No/N/A, tick-box or drop-down question
 * (lib/formConditions.ts). Says what's wrong when the condition no longer
 * fits (the question moved, was removed or changed type).
 */
function ConditionPicker({
  allFields,
  index,
  noun,
  onChange,
}: {
  allFields: FieldRow[];
  index: number;
  noun: "question" | "section";
  onChange: (showIf: ShowIf | null) => void;
}) {
  const value = allFields[index]?.showIf ?? null;
  const earlier = allFields.slice(0, index).filter((f) => f.type !== "section" && isControlType(f.type));
  const control = value ? allFields.find((f) => f.key === value.key && f.type !== "section") : undefined;
  const answers = control ? conditionAnswers(control) : [];
  const problem = conditionProblem(allFields, index);
  const id = `field-${index}-showif`;
  if (!earlier.length && !value) {
    return (
      <p className="text-xs text-slate-500">
        Always shown. To show it only for some answers, put a Yes / No / N/A, tick-box or drop-down question above it.
      </p>
    );
  }
  return (
    <div className="space-y-1">
      <div className="grid sm:grid-cols-[auto_1fr_180px] gap-2 items-center">
        <label className="text-sm text-slate-700" htmlFor={id}>
          Show this {noun}
        </label>
        <select
          id={id}
          className="input"
          value={value ? value.key : ""}
          onChange={(e) => {
            const key = e.target.value;
            if (!key) return onChange(null);
            const c = allFields.find((f) => f.key === key);
            onChange({ key, is: c ? (conditionAnswers(c)[0]?.is ?? "") : "" });
          }}
        >
          <option value="">Always</option>
          {earlier.map((f) => (
            <option key={f.key} value={f.key}>
              When “{f.label || f.key}” is…
            </option>
          ))}
          {value && !earlier.some((f) => f.key === value.key) && (
            <option value={value.key}>When “{control?.label || value.key}” is… (not above it)</option>
          )}
        </select>
        {value ? (
          <select
            aria-label="The answer that shows it"
            className="input"
            value={value.is}
            onChange={(e) => onChange({ key: value.key, is: e.target.value })}
          >
            {answers.map((a) => (
              <option key={a.is} value={a.is}>
                {a.label}
              </option>
            ))}
            {!answers.some((a) => a.is === value.is) && <option value={value.is}>{value.is}</option>}
          </select>
        ) : (
          <span />
        )}
      </div>
      {problem && <p className="text-xs text-red-600">{problem}</p>}
    </div>
  );
}

export function newField(index: number): FieldRow {
  return {
    key: `field_${index}`,
    label: "",
    type: "text",
    required: false,
  };
}

export function newSection(sectionCount: number): FieldRow {
  return {
    key: `section_${sectionCount}_${Date.now().toString(36)}`,
    label: "Section heading",
    type: "section",
    required: false,
  };
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
}

export function FieldEditor({
  field,
  fieldIndex,
  allFields,
  isFirst,
  isLast,
  fieldErrors,
  onChange,
  onRemove,
  onMove,
}: {
  field: FieldRow;
  fieldIndex: number;
  /** Every field on the form, for "Show this question when…". */
  allFields: FieldRow[];
  isFirst: boolean;
  isLast: boolean;
  fieldErrors: Record<string, string[]>;
  onChange: (patch: Partial<FieldRow>) => void;
  onRemove: () => void;
  onMove: (dir: -1 | 1) => void;
}) {
  const errKey = (suffix: string) =>
    fieldErrors[`fields.${fieldIndex}.${suffix}`]?.join(", ");

  if (field.type === "section") {
    return (
      <div className="rounded-xl border-2 border-dashed border-brand-blue/40 bg-brand-blue-light/30 p-3">
        <div className="grid md:grid-cols-[auto_1fr_auto_auto] gap-2 items-center">
          <span className="chip-mint text-[10px]">SECTION</span>
          <input
            className="input font-semibold"
            value={field.label}
            onChange={(e) => onChange({ label: e.target.value })}
            placeholder="Section heading"
            required
          />
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => onMove(-1)}
              disabled={isFirst}
              className="btn-ghost text-xs disabled:text-slate-300"
              aria-label="Move up"
            >
              ↑
            </button>
            <button
              type="button"
              onClick={() => onMove(1)}
              disabled={isLast}
              className="btn-ghost text-xs disabled:text-slate-300"
              aria-label="Move down"
            >
              ↓
            </button>
          </div>
          <button
            type="button"
            onClick={onRemove}
            className="btn-ghost text-sm text-red-600"
          >
            Remove
          </button>
        </div>
        <div className="mt-2">
          <ConditionPicker
            allFields={allFields}
            index={fieldIndex}
            noun="section"
            onChange={(showIf) => onChange({ showIf })}
          />
          <p className="text-xs text-slate-500 mt-1">
            A section shown only for some answers shows or hides every question under it, down to the next section.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-200 p-3 space-y-3 bg-slate-50/40">
      <div className="grid md:grid-cols-[1fr_180px_140px_120px_auto] gap-2 items-end">
        <div>
          <label className="label" htmlFor={`field-${fieldIndex}-label`}>
            Label <span className="text-red-500">*</span>
          </label>
          <input
            id={`field-${fieldIndex}-label`}
            className="input"
            value={field.label}
            onChange={(e) => {
              const label = e.target.value;
              const patch: Partial<FieldRow> = { label };
              if (
                !field.key ||
                field.key === slugify(field.label) ||
                /^field_\d+$/.test(field.key)
              ) {
                patch.key = slugify(label) || field.key;
              }
              onChange(patch);
            }}
            placeholder="All clear?"
            required
          />
          {errKey("label") && (
            <p className="text-xs text-red-600 mt-1">{errKey("label")}</p>
          )}
        </div>
        <div>
          <label className="label" htmlFor={`field-${fieldIndex}-key`}>
            Key <span className="text-red-500">*</span>
          </label>
          <input
            id={`field-${fieldIndex}-key`}
            className="input font-mono text-xs"
            value={field.key}
            onChange={(e) => onChange({ key: e.target.value })}
            placeholder="all_clear"
            required
          />
          {errKey("key") && (
            <p className="text-xs text-red-600 mt-1">{errKey("key")}</p>
          )}
        </div>
        <div>
          <label className="label" htmlFor={`field-${fieldIndex}-type`}>Type</label>
          <select
            id={`field-${fieldIndex}-type`}
            className="input"
            value={field.type}
            onChange={(e) => onChange({ type: e.target.value })}
          >
            {FIELD_TYPES.map((t) => (
              <option key={t.v} value={t.v}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        <label className="flex items-center gap-2 text-sm pb-2 cursor-pointer">
          <input
            type="checkbox"
            checked={field.required}
            onChange={(e) => onChange({ required: e.target.checked })}
            className="checkbox"
          />
          <span>Required</span>
        </label>
        <div className="flex flex-col items-stretch gap-1">
          <button
            type="button"
            onClick={() => onMove(-1)}
            disabled={isFirst}
            className="btn-ghost text-xs disabled:text-slate-300"
            aria-label="Move up"
          >
            ↑
          </button>
          <button
            type="button"
            onClick={() => onMove(1)}
            disabled={isLast}
            className="btn-ghost text-xs disabled:text-slate-300"
            aria-label="Move down"
          >
            ↓
          </button>
        </div>
      </div>

      {field.type === "select" && (
        <div>
          <label className="label" htmlFor={`field-${fieldIndex}-options`}>
            Options (one per line) <span className="text-red-500">*</span>
          </label>
          <textarea
            id={`field-${fieldIndex}-options`}
            className="input min-h-[80px]"
            value={(field.options ?? []).join("\n")}
            onChange={(e) =>
              onChange({
                options: e.target.value
                  .split("\n")
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
            placeholder={"Yes\nNo\nN/A"}
          />
          {errKey("options") && (
            <p className="text-xs text-red-600 mt-1">{errKey("options")}</p>
          )}
        </div>
      )}

      {field.type === "multiphoto" && (
        <div className="grid md:grid-cols-[160px_1fr] gap-2 items-end">
          <div>
            <label className="label" htmlFor={`field-${fieldIndex}-maxphotos`}>
              Max photos
            </label>
            <input
              id={`field-${fieldIndex}-maxphotos`}
              type="number"
              min={1}
              max={20}
              className="input"
              value={field.meta?.maxCount ?? 10}
              onChange={(e) =>
                onChange({
                  meta: {
                    ...(field.meta ?? {}),
                    maxCount: Math.max(1, Math.min(20, Number(e.target.value) || 1)),
                  },
                })
              }
            />
          </div>
          <p className="text-xs text-slate-500 pb-2">
            Officers can attach up to this many photos (at most 20; 10 when not set). They&apos;re
            shrunk on the phone and sent when the officer presses Submit.
          </p>
        </div>
      )}

      <ConditionPicker
        allFields={allFields}
        index={fieldIndex}
        noun="question"
        onChange={(showIf) => onChange({ showIf })}
      />

      <div className="grid md:grid-cols-[1fr_auto] gap-2 items-end">
        <div>
          <label className="label" htmlFor={`field-${fieldIndex}-helptext`}>
            Help text
          </label>
          <input
            id={`field-${fieldIndex}-helptext`}
            className="input"
            value={field.helpText ?? ""}
            onChange={(e) => onChange({ helpText: e.target.value || null })}
            placeholder="Optional hint shown under the field"
          />
        </div>
        <button
          type="button"
          onClick={onRemove}
          className="btn-ghost text-sm text-red-600"
        >
          Remove field
        </button>
      </div>
    </div>
  );
}
