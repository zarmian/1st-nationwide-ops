"use server";

import { revalidatePath } from "next/cache";
import { requireStaff } from "@/lib/authz";
import { isUuid } from "@/lib/clientPreview";
import { markAutoAddedChecked } from "@/lib/autoAdd";

/** "Looks right" on a shift or callout added automatically: stops highlighting it. */
export async function confirmAutoAdded(input: {
  kind: "job" | "shift";
  id: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const me = await requireStaff();
  if ((input.kind !== "job" && input.kind !== "shift") || !isUuid(input.id)) {
    return { ok: false, error: "That isn't something that can be checked." };
  }
  const res = await markAutoAddedChecked(input.kind, input.id, me.id);
  if (!res.ok) return res;
  revalidatePath(input.kind === "job" ? `/dispatch/${input.id}` : `/shifts/${input.id}`);
  revalidatePath("/activities");
  revalidatePath("/dispatch");
  revalidatePath("/shifts");
  return { ok: true };
}
