"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";
import { confirmAutoAdded } from "../_actions/autoAdded";

/** "Looks right": the shift or callout added automatically has been checked. */
export function AutoAddedCheck({ kind, id }: { kind: "job" | "shift"; id: string }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn-secondary text-sm"
      disabled={pending || done}
      title="You've checked what was added automatically: it stops being highlighted."
      onClick={() =>
        start(async () => {
          try {
            const res = await confirmAutoAdded({ kind, id });
            if (!res.ok) {
              toast.show({ tone: "error", message: res.error });
              return;
            }
            setDone(true);
            toast.show({ tone: "success", message: "Marked as checked." });
            router.refresh();
          } catch {
            toast.show({ tone: "error", message: "That didn't go through — try again in a minute." });
          }
        })
      }
    >
      {pending ? "Saving…" : done ? "Checked" : "Looks right"}
    </button>
  );
}
