"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";
import { setCalloutOfficer } from "../_actions";

/** One button on a callout the daily check listed: put the suggested officer
 *  on it, or (for one the check filled in) take them off again. */
export function OfficerFix({
  jobId,
  officerId,
  expectCurrent,
  label,
  confirmText,
}: {
  jobId: string;
  /** Who to put on it; null takes the officer off. */
  officerId: string | null;
  /** The officer the page shows now (null = none). */
  expectCurrent: string | null;
  label: string;
  confirmText: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-secondary text-xs min-h-[2.75rem] sm:min-h-0"
      disabled={pending || done}
      onClick={() => {
        if (!window.confirm(confirmText)) return;
        start(async () => {
          try {
            const res = await setCalloutOfficer({ jobId, officerId, expectCurrent });
            if (!res.ok) {
              toast.show({ tone: "error", message: res.error });
              return;
            }
            setDone(true);
            toast.show({ tone: "success", message: res.data.message });
            router.refresh();
          } catch {
            toast.show({ tone: "error", message: "That didn't go through — try again in a minute." });
          }
        });
      }}
    >
      {pending ? "Saving…" : done ? "Done" : label}
    </button>
  );
}
