"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";
import { runStaticShiftsNow, saveStaticShiftsOn } from "../_actions";

/** The 9am static-shift check: on/off, and "Run it now". */
export function StaticShiftControls({ on: on0 }: { on: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [saving, startSave] = useTransition();
  const [running, startRun] = useTransition();
  const [on, setOn] = useState(on0);

  return (
    <div className="space-y-3">
      <label className="flex items-start gap-3 cursor-pointer">
        <input
          type="checkbox"
          name="staticShiftsOn"
          className="checkbox mt-0.5"
          checked={on}
          disabled={saving}
          onChange={(e) => {
            const next = e.target.checked;
            setOn(next);
            startSave(async () => {
              const res = await saveStaticShiftsOn(next);
              if (res.ok) {
                toast.show({ tone: "success", message: next ? "The 9am check is on." : "The 9am check is off." });
                router.refresh();
              } else {
                setOn(!next);
                toast.show({ tone: "error", message: res.error });
              }
            });
          }}
        />
        <span>
          <span className="font-medium text-slate-900">Add missing static shifts at 9am every day</span>
          <span className="block text-sm text-slate-500">
            Nights with Site Patrol Form rounds at a site but no shift get their shift, at the site&rsquo;s usual
            times, marked &ldquo;Auto-added — check it&rdquo;.
          </span>
        </span>
      </label>
      <button
        type="button"
        className="btn btn-secondary"
        disabled={running}
        onClick={() =>
          startRun(async () => {
            const res = await runStaticShiftsNow();
            if (res.ok) {
              const { added, notAdded } = res.data;
              toast.show({
                tone: added ? "info" : "success",
                message:
                  (added ? `Added ${added} shift${added === 1 ? "" : "s"} — check them below.` : "No shifts to add.") +
                  (notAdded ? ` ${notAdded} night${notAdded === 1 ? "" : "s"} left for you to look at.` : ""),
              });
              router.refresh();
            } else toast.show({ tone: "error", message: res.error });
          })
        }
      >
        {running ? "Checking…" : "Run it now"}
      </button>
    </div>
  );
}
