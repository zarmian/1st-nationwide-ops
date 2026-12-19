import type { FieldDef } from "@/lib/formTemplates";
import { isPendingFile, type PhotoValue } from "./pendingFiles";

/**
 * When the officer switches the type of job or the site, the form's
 * questions can change (each type and client has its own form). Nothing
 * they filled in is lost (owner, Dec 2026):
 *  - every answer stays under its own question — switching back brings it
 *    back, and a question both forms share keeps its answer;
 *  - photos move onto the new form's photo questions that are still empty
 *    (each up to its own limit), and the signature onto its empty
 *    signature question.
 * Only the questions of the form on screen are sent with the report.
 * Pure.
 */
export function carryAnswers(
  values: Record<string, unknown>,
  from: FieldDef[],
  to: FieldDef[],
): Record<string, unknown> {
  const out = { ...values };

  // The old form's photos, each once.
  const seen = new Set<string>();
  const photos: PhotoValue[] = [];
  for (const f of from) {
    if (f.type !== "multiphoto") continue;
    const list = values[f.key];
    if (!Array.isArray(list)) continue;
    for (const p of list as PhotoValue[]) {
      const id = isPendingFile(p) ? `pending:${p.pendingId}` : `sent:${p.url}`;
      if (seen.has(id)) continue;
      seen.add(id);
      photos.push(p);
    }
  }
  let next = 0;
  for (const f of to) {
    if (f.type !== "multiphoto" || next >= photos.length) continue;
    const current = out[f.key];
    if (Array.isArray(current) && current.length > 0) continue;
    const max = f.meta?.maxCount ?? 10;
    out[f.key] = photos.slice(next, next + max);
    next += max;
  }

  // The signature, onto an empty signature question.
  const signature = from
    .filter((f) => f.type === "signature")
    .map((f) => values[f.key])
    .find((v) => v != null && v !== "");
  if (signature != null) {
    const target = to.find((f) => f.type === "signature" && (out[f.key] == null || out[f.key] === ""));
    if (target) out[target.key] = signature;
  }
  return out;
}
