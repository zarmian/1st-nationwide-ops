"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";
import { runDailyCheckNow, saveDailyCheckSettings, sendTestEmail } from "../_actions";

/** On/off and recipients for the morning email, plus "Run the check now",
 *  whether email is set up, and "Send a test email". */
export function SettingsForm({
  enabled: enabled0,
  recipients: recipients0,
  fallback,
  emailSender,
}: {
  enabled: boolean;
  recipients: string;
  /** Who gets it when no addresses are set (the app's admin email). */
  fallback: string | null;
  /** Who the app's email goes out from; null when email isn't set up. */
  emailSender: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const [saving, startSave] = useTransition();
  const [running, startRun] = useTransition();
  const [testing, startTest] = useTransition();
  const [enabled, setEnabled] = useState(enabled0);
  const [recipients, setRecipients] = useState(recipients0);
  const dirty = enabled !== enabled0 || recipients.trim() !== recipients0;

  return (
    <div className="space-y-3">
      <label className="flex items-start gap-3 cursor-pointer">
        <input
          type="checkbox"
          name="enabled"
          className="checkbox mt-0.5"
          checked={enabled}
          disabled={saving}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        <span>
          <span className="font-medium text-slate-900">Run the check every morning and email it</span>
          <span className="block text-sm text-slate-500">
            At about 7:30, after the early-morning syncs.
          </span>
        </span>
      </label>
      <label htmlFor="dc-recipients" className="block">
        <span className="label">Send it to</span>
        <input
          id="dc-recipients"
          name="recipients"
          type="text"
          inputMode="email"
          autoComplete="off"
          spellCheck={false}
          className="input"
          placeholder={fallback ? `${fallback} (the admin email)` : "office@example.co.uk"}
          value={recipients}
          disabled={saving}
          onChange={(e) => setRecipients(e.target.value)}
        />
        <span className="block text-xs text-slate-500 mt-1">
          One or more addresses, separated by commas. Leave empty to use the admin email.
        </span>
      </label>
      <p className={`text-xs rounded-lg px-3 py-2 ${emailSender ? "bg-slate-50 text-slate-600" : "bg-amber-50 text-amber-800"}`}>
        {emailSender ? (
          <>The app&rsquo;s email goes out from {emailSender}.</>
        ) : (
          <>
            Email isn&rsquo;t set up yet, so nothing is emailed. To send from the company mailbox, add{" "}
            <code>SMTP_HOST</code>, <code>SMTP_PORT</code>, <code>SMTP_USER</code>, <code>SMTP_PASS</code> and{" "}
            <code>EMAIL_FROM</code> in Vercel (Settings → Environment Variables), then redeploy.
          </>
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!dirty || saving}
          onClick={() =>
            startSave(async () => {
              const res = await saveDailyCheckSettings({ enabled, recipients: recipients.trim() });
              if (res.ok) {
                toast.show({ tone: "success", message: "Saved." });
                router.refresh();
              } else toast.show({ tone: "error", message: res.error });
            })
          }
        >
          {saving ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={running}
          onClick={() =>
            startRun(async () => {
              const res = await runDailyCheckNow();
              if (res.ok) {
                toast.show({
                  tone: res.data.total ? "info" : "success",
                  message: res.data.total ? `Done — ${res.data.total} to look at.` : "Done — all clear.",
                });
                router.push(`/admin/daily-check?id=${res.data.id}`);
                router.refresh();
              } else toast.show({ tone: "error", message: res.error });
            })
          }
        >
          {running ? "Checking…" : "Run the check now"}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={testing || !emailSender}
          title={emailSender ? undefined : "Email isn't set up yet"}
          onClick={() =>
            startTest(async () => {
              const res = await sendTestEmail();
              if (res.ok) toast.show({ tone: "success", message: `Test email sent to ${res.data.to}.` });
              else toast.show({ tone: "error", message: res.error });
            })
          }
        >
          {testing ? "Sending…" : "Send a test email"}
        </button>
      </div>
    </div>
  );
}
