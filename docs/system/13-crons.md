# Scheduled jobs (crons)

> Seventeen Vercel Cron routes under `src/app/api/cron/*` — they start the partner syncs when GitHub skips them (hourly), materialise schedules into work, sweep statuses to LATE/MISSED, drain the WhatsApp and SMS queues every minute, re-check FastField reports every 5 minutes, chase partners and check-ins every 15 minutes, chase overdue invoices daily, remind about contract renewals and officer-compliance expiries weekly, email the daily client report each morning, and send reminders/briefs/pay summaries — each a `GET` gated by `CRON_SECRET`.

## Purpose & scope

Everything driven by the clock rather than a user. Covers the `crons` array in `vercel.json`, each route in `src/app/api/cron/*/route.ts`, and the shared auth guard `src/lib/cronAuth.ts`. For what the drainers actually send, see [`10-notifications.md`](./10-notifications.md); for the schedule/visit/shift models they read and write, see [`01-data-model.md`](./01-data-model.md); for the partner-chase logic (mode 3), see [`08-partners.md`](./08-partners.md); for `CRON_SECRET` and Vercel cron plan limits, see [`15-deployment-and-ops.md`](./15-deployment-and-ops.md).

## Timezone & auth (read first)

- **All Vercel cron schedules are UTC.** Daily times below are UTC, so their UK wall-clock drifts one hour with BST (e.g. `telegram-brief` at `0 7 * * *` = 07:00 UTC ≈ 07:00–08:00 UK). Business logic that needs UK days/times uses `src/lib/dates.ts` and the UK-day helpers, **not** server-local time (see [`14-conventions-and-ui.md`](./14-conventions-and-ui.md)).
- **Auth: `isAuthorisedCron(req)`** (`src/lib/cronAuth.ts`). Vercel sends `Authorization: Bearer <CRON_SECRET>`; the guard returns `true` only on an exact match. If `CRON_SECRET` is unset it returns `true` **only when `NODE_ENV !== "production"`** — so you can `curl` endpoints by hand in dev, but production without the secret rejects everything. Every route returns `401 { error: "Unauthorised" }` when the guard fails.
- All cron routes are **`GET`** handlers. Like every `/api/*` route they are outside the sign-in middleware (its matcher excludes all of `api/`), so a cron is never sent to `/login`; each one checks `CRON_SECRET` itself. Several accept query overrides (`?date=`, `?force=`) that remain `CRON_SECRET`-gated, so they are not externally callable.

## The schedule

| Path | Schedule (UTC) | Cadence | What it does | Key side effects |
|---|---|---|---|---|
| `/api/cron/patrol-visits` | `5 0 * * *` | daily 00:05 | Materialise `PatrolVisit`s from active `PatrolSchedule`s for today + tomorrow (UK), cancel exact duplicates, merge the duplicate site records in `SITE_MERGES`, merge Nexus patrol stubs (back to Sept 2026) into the visit they duplicate, then bill finished work from the last 35 days that still has no bill (bill only, never pay). | Inserts `PatrolVisit` rows (idempotent); cancels extra PENDING visits; moves a duplicate site's records to the real one; links Nexus references onto visits and deletes the untouched stubs. |
| `/api/cron/lockunlock-jobs` | `10 0 * * *` | daily 00:10 | Materialise lock/unlock `Job`s from active `LockUnlockSchedule`s for today + tomorrow (UK). | Inserts `LOCK`/`UNLOCK` `Job` rows (idempotent). |
| `/api/cron/visit-statuses` | `0 * * * *` | hourly | Flip overdue visits `PENDING→LATE` (>1 h) and `PENDING/LATE/IN_PROGRESS→MISSED` (>24 h). | Status updates (in a tx) + `VISIT_LATE`/`VISIT_MISSED` notifications. |
| `/api/cron/blob-cleanup` | `0 3 * * *` | daily 03:00 | Delete Vercel Blob media older than 180 days under `uploads/`. | Permanent blob deletion; submissions keep dead URLs. |
| `/api/cron/whatsapp-queue` | `* * * * *` | every minute | `drainQueue()` — send `PENDING` WhatsApp rows via Meta. | `Notification` rows → `SENT`/`FAILED`/`SKIPPED`. |
| `/api/cron/sms-queue` | `* * * * *` | every minute | `drainQueue("SMS")` — send `PENDING` SMS rows via httpsms. | `Notification` rows → `SENT`/`FAILED`/`SKIPPED`. |
| `/api/cron/shift-checks` | `*/15 * * * *` | every 15 min | **Three sweeps**: shift/job no-shows → `MISSED`; overdue in-progress check-ins; partner-update chase. | `Shift`→`MISSED`; `OFFICER_NO_SHOW`/`SHIFT_CHECK_OVERDUE` notifications; Telegram no-show + partner-chase; stamps `Job.lastPartnerChaseAt`. |
| `/api/cron/fastfield-recheck` | `*/5 * * * *` | every 5 min | First the FastField **shift check** (up to 15 s): reports left on a deleted activity come off it; reports the robot took off are put back on a shift they now fit; then each report the robot put on a shift (never a hand link) that isn't checked yet, whose shift changed, or that was judged under older rules is checked — one that doesn't fit (by its typed times, more than 30 min before the shift's start or after its end) moves to a shift at the site it fits, else comes off, unless it has already gone to the client. Then **try waiting FastField reports again** (up to 30 s). One run lock for both; each step runs on its own. See below and [`18-fastfield.md`](./18-fastfield.md). | Moves / takes off / puts back shift reports (stamps `FastFieldReport.shiftCheckedAt`, `unlinkedAt`/`unlinkedBy`, `rulesVersion`; history on the shifts); takes reports off deleted activities; links/creates as the import would (billed and paid in the link's transaction); stamps `checkedAt`. Database only — no GitHub Actions minutes. |
| `/api/cron/telegram-brief` | `0 7 * * *` | daily 07:00 | Broadcast today's schedule to linked dispatch on Telegram. | Telegram DMs (no DB writes). |
| `/api/cron/upcoming-reminders` | `*/5 * * * *` | every 5 min | Text officers about shifts/jobs starting in 30–60 min. | `SHIFT_REMINDER`/`JOB_REMINDER` SMS rows (deduped). |
| `/api/cron/pay-summary` | `0 9 1 * *` | 1st of month 09:00 | Text each active officer their prior-month pay total. | `PAY_SUMMARY` SMS rows (one per officer/month). |
| `/api/cron/invoice-reminders` | `0 8 * * *` | daily 08:00 | Email customers whose `SENT` invoices have crossed an overdue threshold (1/7/14/30 days), highest unsent stage only. | Reminder emails + `InvoiceReminder` rows (one per invoice/stage). No-op until email is configured. |
| `/api/cron/contract-renewals` | `0 8 * * 1` | Mon 08:00 | Email a digest of active `Contract`s renewing within 30 days (or overdue). | One digest email to `ADMIN_EMAIL`/`COMPANY.email`. No-op until email + a recipient are set. |
| `/api/cron/compliance-alerts` | `30 8 * * 1` | Mon 08:30 | Email a digest of officer vetting items expired / expiring ≤30 days / (SIA) unrecorded — licences, right-to-work, DBS, training certs. | One digest email to `ADMIN_EMAIL`/`COMPANY.email`. No-op until email + a recipient are set. |
| `/api/cron/daily-check` | `30 6 * * *` | daily 06:30 | Look over everything since the last morning check: the same visit recorded twice, our own work with no report, FastField reports whose GPS / site / form / officer don't fit, incidents Claude finds in the reports, late syncs. See [`19-daily-check.md`](./19-daily-check.md). | A `DailyCheck` row + one email to the office (Admin → Daily check). Read-only; on by default. |
| `/api/cron/daily-client-report` | `0 7 * * *` | daily 07:00 | Email **yesterday's** Shurgard report (PDF attached), **only** when the Shurgard customer has `dailyReportOn = true`. | One email to the configured recipient + a `ClientReportSend` row. Idempotent (skips a day already `SENT`). Off by default. |
| `/api/cron/static-shifts` | `0 8,9 * * *` | daily 9am UK (it runs on whichever of 08:00 / 09:00 UTC is 9am in London) | **The 9am static-shift check** (`lib/staticShiftCheck.ts`): adds a static shift for every night in the last 7 days with waiting Site Patrol Form rounds at a site (placed there by site name and map location) and no shift recorded, at the site's usual times, marked "Auto-added — check it". Nights not over yet, over 24 h or in the way of a shift are listed. Switch: Admin → Daily check. `?force=1` runs it at any hour. See [`19-daily-check.md`](./19-daily-check.md#the-9am-static-shift-check). | Completed `Shift` rows (`autoAddedBy = "shift-check"`, billed, `added_by_check` history) + the run's result on `DailyCheckSettings`. Database only — no GitHub Actions minutes. |
| `/api/cron/sync-kick` | `20 * * * *` | hourly at :20 | **Backup timer for the GitHub sync workflows** (`lib/syncKick.ts`). Starts `partner-syncs.yml` when its last real sync is 4½+ hours old, and `nexus-sync.yml` 26+ hours after its last run. Never while a run is queued or going, or within 3 hours of a run started by hand or by the timer. Needs `GITHUB_SYNC_TOKEN`; does nothing without it. See below. | A `workflow_dispatch` run on `main` (it shows on GitHub as started by hand, and always syncs). Nothing in the database. |

## Per-cron mechanics

### `patrol-visits` (`5 0 * * *`)
Thin wrapper over `materializePatrolVisits({ anchor, offsets })` in `src/lib/scheduleSync.ts`. Default: `anchor = now`, `offsets = [0, 1]` (today **and** tomorrow in UK terms, giving dispatch a day-ahead view). `?date=YYYY-MM-DD` sets `offsets = [0]` for a single-day back-fill without spilling into tomorrow; an unparseable date → `400`. The same lib function backs the dispatcher's "Sync schedules" button, so cron and button share one code path. Materialisation is idempotent (re-running does not duplicate visits).

It then runs three clean-ups, the same ones as **Patrols → Clean up duplicates**:
- `dedupePatrolVisits` (`lib/patrolDedup.ts`) cancels extra PENDING visits at the exact same site, time and kind. It never cancels one linked to a partner's activity.
- `runSiteMerges` (`lib/siteMerge.ts`) merges the duplicate site records listed in `SITE_MERGES` into the real site. Swail House was the first.
- `mergeNexusDuplicates` (`lib/nexusVisits.ts`) merges the completed Nexus patrol / VPI stubs, back to September 2026, into the visit on our schedule they duplicate. See [`docs/nexus-sync.md`](../nexus-sync.md#patrols-already-on-our-schedule).

Last, the **billing catch-up** (`billUnbilledDoneWork`, `lib/billingCatchUp.ts`). Finished jobs and patrol visits from the last 35 days that still have no bill get one where there's now a rate. Typical cases are a Nexus job whose site had no rate when its robot recorded it, or a partner job whose site was matched later. It fills the bill only, never officer pay, so past payroll doesn't move. It skips possible duplicates, shift jobs and jobs tied to a visit, and handles at most 300 of each kind a night, newest first.

The response carries the results (`dedupe`, `sites`, `nexus`, `billing`). It allows 120 s.

### `lockunlock-jobs` (`10 0 * * *`)
Wrapper over `materializeLockUnlockJobs` (same `anchor`/`offsets` semantics and `?date=` override). For each UK day it loads active `LockUnlockSchedule`s whose `days` array contains that weekday, skips inactive sites, and for each schedule's `unlockTime` / `lockdownTime` calls `maybeCreateLockUnlock` to insert an `UNLOCK` / `LOCK` `Job` — carrying the site's `customerId`, `partnerId`, and `assignedOfficerId`. Returns per-day counts `{ createdUnlock, createdLock, skipped }`. Runs 5 min after `patrol-visits` to stagger the midnight load.

### `visit-statuses` (`0 * * * *`)
Hourly status sweep. Computes `lateCutoff = now − 1 h` and `missedCutoff = now − 24 h`, then:
- `PENDING` with `scheduledAt ∈ (missedCutoff, lateCutoff]` → **`LATE`**.
- `PENDING/LATE/IN_PROGRESS` with `scheduledAt ≤ missedCutoff` → **`MISSED`**.

It reads the to-flip ids **before** running the two `updateMany`s inside a `$transaction`, so it can then queue `notifyVisitLateOrMissed` for each affected visit (best-effort, per-item `.catch`). Those notifications go to the WhatsApp queue **and** broadcast to Telegram via `queueAll` ([`10-notifications.md`](./10-notifications.md)). Returns `{ flippedToLate, flippedToMissed }`.

### `blob-cleanup` (`0 3 * * *`)
180-day retention over Vercel Blob. Paginates `list({ prefix: "uploads/" })`, collects every blob with `uploadedAt < cutoff`, and deletes them via `del()` in chunks of ≤1000. Submissions that referenced a deleted blob keep the now-dead URL — an **intentional** broken-image signal that the media has aged out. Returns `{ scanned, deleted, cutoff }`.

### `whatsapp-queue` / `sms-queue` (`* * * * *`)
Both call the generic `drainQueue` with their channel (`drainQueue()` and `drainQueue("SMS")` respectively) — same `Notification` table, filtered by `channel` so retries don't bleed across providers. Up to 50 oldest `PENDING` rows per run. If the provider isn't configured, rows are marked `SKIPPED` with a diagnostic rather than left pending. Full drainer semantics: [`10-notifications.md`](./10-notifications.md).

### `shift-checks` (`*/15 * * * *`)
Does **three** things in one pass:

1. **Shift no-shows → `MISSED`.** Loads `PENDING` shifts with `scheduledStartsAt < now`; the per-row grace check (`scheduledStartsAt + graceMinutes`) is done in JS because grace varies per row. For each past-grace shift it queues `notifyOfficerNoShow` (SMS) **and** `alertNoShowTelegram` **before** flipping `status → MISSED`. Ordering matters: queuing before the flip means a notification failure leaves the shift `PENDING` for the next run to retry, and the flip drops the shift from the query so the alert fires exactly once (`queueSmsOnce` also dedupes).
   - **1b. Late jobs.** `APPROVED`/`SUBMITTED` jobs with an assignee, `startedAt = null`, and `scheduledFor < now − 15 min` → `notifyOfficerNoShow(Job)`; `alertNoShowTelegram(Job)` only fires when the SMS was freshly queued (`n > 0`), keeping the Telegram alert to once per job. No status flip — dedup is entirely via `queueSmsOnce`.
2. **Overdue in-progress check-ins.** For each `IN_PROGRESS` shift, `last = latest SHIFT_CHECK FormSubmission.submittedAt ?? actualStartedAt`; if `now ≥ last + (checkIntervalMin + graceMinutes)` and no `SHIFT_CHECK_OVERDUE` notification exists with `createdAt > last`, queue `notifyShiftCheckOverdue` (WhatsApp queue + Telegram). When that queues **no** WhatsApp row (no WhatsApp recipients configured), the cron inserts a `SKIPPED` "Telegram-only overdue check-in marker" row so the gate holds the Telegram broadcast to once per overdue window (dedup pattern 3 in [`10-notifications.md`](./10-notifications.md)).
3. **Partner-update chase (mode 3).** Jobs with `handledByPartnerId` set, `status ∈ {OPEN, ASSIGNED, IN_PROGRESS, SUBMITTED, REVIEW_PENDING}`, `completedAt = null`, `partnerReportRef = null`, `scheduledFor` null-or-past, and `lastPartnerChaseAt` null-or-`≤ now − 14 min` → `alertPartnerUpdateDueTelegram`, then stamp `lastPartnerChaseAt = now` **regardless of Telegram delivery**. The 14-min floor guarantees the `*/15` cron always re-clears it, so dispatch is nudged roughly every 15 min until the job closes/cancels/completes or a partner report reference is logged. Returns a rich `{ markedMissed, flagged, jobNoShowQueued, partnerChased, … }`.

### `fastfield-recheck` (`*/5 * * * *`)
`runtime = "nodejs"`, `maxDuration = 60`, database only (no FastField calls). Two steps, in this order, each in its own `try`: if one throws, the other still runs, and the reply carries that step's error code (`errors: { shiftCheck?, retry? }`, never the message). It answers 500 only when both fail. Full rules: [`18-fastfield.md`](./18-fastfield.md).
1. **`checkShiftLinks({ budgetMs: 15_000 })`** — the shift check:
   - reports still LINKED / CREATED whose activity was deleted under them come off it (`fastfield_released`, `activity_deleted`);
   - **put-back** (up to half the budget): reports the robot took off (`unlinkedBy` ROBOT) go back on a shift at their site that they now fit — shifts only, never a job or visit;
   - then the robot's own shift links (`linkedByHand` false) with an empty `shiftCheckedAt`, a shift edited after it, or a `rulesVersion` below `FASTFIELD_RULES_VERSION`, newest first, 300 at a time: a report that fits is stamped; one that doesn't is kept if it has already gone to the client, else moved to another shift at the site it fits, else taken off to wait for a person.
   - The reply's `shiftCheck` has `{ checked, fit, moved, takenOff, kept, putBack, released, more }`.
2. **`retryUnmatched({ budgetMs: 30_000 })`** — waiting reports from the last 30 days on forms set to On (never one taken off its activity), those whose site had a job, shift or visit added or changed near their time first (a shift logged the morning after), then those judged under older rules or since a site changed, then any not tried for a day. The reply has `checked`, `linked`, `created`, `notReached`, `failed`.

Both steps share one **run lock** (the `RunLock` row `fastfield-matcher`) with the FastField robot's `retry` and the admin's "Try matching again". While another copy holds it, a step does nothing and says `busy` (the next run, 5 minutes later, carries on). The lease is the step's budget plus a minute, so a crashed run frees it by itself. Every report the robot judges is stamped (`checkedAt` / `shiftCheckedAt`, `rulesVersion`), so each run carries on where the last stopped.

### `telegram-brief` (`0 7 * * *`)
`runtime = "nodejs"`, `force-dynamic`. No-op when `!isTelegramConfigured()`. Builds `dayRundownMessage("today")` (`src/lib/dayActivities.ts`) and `broadcastToLinkedStaff` it under a `🌅 Morning brief` heading to every linked `ADMIN`/`DISPATCHER`. No DB writes.

### `upcoming-reminders` (`*/5 * * * *`)
Window `from = now + 30 min`, `to = now + 60 min`. In parallel: `PENDING` shifts with an officer and `scheduledStartsAt ∈ [from, to]` → `notifyShiftReminder`; `APPROVED`/`SUBMITTED` jobs with an assignee, `startedAt = null`, and `scheduledFor ∈ [from, to]` → `notifyJobReminder`. Both use the idempotent `queueSmsOnce` path (unique per `Shift`/`Job` id + kind), so the 30-min-wide window guarantees a 5-min cron texts each upcoming row **exactly once** even if a run is delayed.

### `pay-summary` (`0 9 1 * *`)
09:00 UTC on the 1st: sums the **prior calendar month** for each active `OFFICER`/`DISPATCHER` with a `phone`, across `PatrolVisit.paidAmount` (`COMPLETED`), `Job.paidAmount` (not `CANCELLED`, `completedAt` set), and `Shift.paidAmount` (`COMPLETED`). Crucially, month membership is by **scheduled** date via `visitScheduledRange` / `jobScheduledRange` / `shiftScheduledRange` (`src/lib/activityWhen.ts`) — never `createdAt` (see [`14-conventions-and-ui.md`](./14-conventions-and-ui.md)). Officers with zero activities and zero pay are skipped. `notifyOfficerPaySummary` queues a `PAY_SUMMARY` SMS with composite `eventEntityId = <officerId>:<YYYY-MM>` for month-level idempotency. `?force=YYYY-MM` overrides the month (for admin testing) and stays `CRON_SECRET`-gated.

### `compliance-alerts` (`30 8 * * 1`)
`runtime = "nodejs"`, `force-dynamic`. Calls `expiringComplianceItems(30)` (`src/lib/compliance.ts`) — a flat, expired-first list of officer vetting items that are expired, expiring within 30 days, or (SIA only) unrecorded — and emails an HTML+text digest to `ADMIN_EMAIL` (falling back to `COMPANY.email`). No work → `{ items: 0 }`; email unconfigured or no recipient → `{ emailed: false, reason }`. It only reads, so it's naturally idempotent (re-running re-sends the same digest). Surfaces the same data the `/compliance` register shows.

### `daily-client-report` (`0 7 * * *`)
`runtime = "nodejs"`, `force-dynamic`. Covers **yesterday** (`ukDayPlus(now, -1)` — the last complete UK day). Gated four ways before it sends: a Shurgard customer must exist, `dailyReportOn` must be `true` (**off by default** — the safety catch so nothing reaches a client before the format is agreed), a recipient must resolve (`dailyReportRecipient → contactEmail`), and no `ClientReportSend` row may already be `SENT` for that day (idempotency). When all pass, `deliverShurgardReport` (`src/lib/reports/clientReportDelivery.ts`) renders the existing PDF, emails it with an HTML+text body, and logs the attempt. Manual sends come from the `/reports` page's delivery panel, not this cron. See [`07-officer-reports-forms.md`](./07-officer-reports-forms.md).

## Portal syncs (GitHub Actions, not Vercel)

The partner-portal robots need a real browser, which Vercel can't run, so they're **GitHub Actions workflows** (`.github/workflows/*.yml`) that POST to `/api/imports/*` with the shared `NEXUS_IMPORT_SECRET` bearer. The four activity syncs run **one after another in a single job** (`partner-syncs.yml`) — one browser install and one billed job instead of four.

| Workflow | Schedule (UTC) | What it reads | Doc |
|---|---|---|---|
| `partner-syncs.yml` | `7 1-23/4 * * *` — every 4 h (01:07, 05:07 … 21:07), plus backup start times `37 3-23/4 * * *` (03:37, 07:37 … 23:37) that only sync if the last sync was 3+ hours ago (1+ hour while the repo is public) | 1. Nexus dashboard "Upcoming Activities" → open VPI job stubs (+ **New Nexus callout** alert) · 2. Nexus Activities report, completed, last 3 days → completed job stubs · 3. Keyholding (Chase2Base) Jobs, last 3 days → next 7 days → linked/created jobs + patrol visits · 4. FastField submissions, last 3 days → our officers' reports attached to their static shifts / activities (forms set to On at `/admin/fastfield` only; 8-minute limit) | [`docs/nexus-sync.md`](../nexus-sync.md), [`docs/keyholding-sync.md`](../keyholding-sync.md), [`docs/fastfield-sync.md`](../fastfield-sync.md) |
| `nexus-sync.yml` | `30 5 * * *` — daily 05:30 | Nexus Sites report → sites + rates | [`docs/nexus-sync.md`](../nexus-sync.md) |
| `nexus-callouts.yml` · `nexus-activities.yml` · `keyholding-jobs.yml` · `fastfield-forms.yml` | manual only | The same four syncs one at a time, with Preview / From–To inputs for dry runs and backfills (`fastfield-forms.yml` runs up to ~110 min and defaults to Preview) | — |
| `fastfield-discovery.yml` | manual only | Explores the FastField portal with every value masked — for debugging if FastField changes its pages | [`18-fastfield.md`](./18-fastfield.md) |

GitHub treats `schedule:` as best-effort: on a busy day it starts runs late or skips some, so "every 4 hours" is approximate. To make up for that there's a **backup start time** between each pair of regular ones: every scheduled run first checks when the syncs last ran (the start of the "Nexus callouts" step in the latest earlier run that synced) and, if that was recent, stops after about a minute without syncing. Once the repo is private, recent means under 3 hours ago: the syncs stay about 4 hours apart and inside the free minutes, and a run GitHub skipped is made up within about 2 hours instead of 4. While the repo is public, Actions minutes are free and recent means under 1 hour ago. GitHub often starts two runs 1–2 hours apart and then none for hours, and the 3-hour rule stopped the second one (9–14 Nov 2026: syncs 6 hours apart on average; with 1 hour they'd have been under 5). If the check can't tell whether the repo is public, it uses 3 hours. Only an explicit "not due" stops a run: if the check can't reach GitHub's API or gets anything odd back, the syncs run as usual. A run started by hand always syncs. Every import is idempotent (deduped on the partner's reference, or FastField's submission id), so a late, skipped or doubled run is harmless — the rolling windows overlap and the next run catches up. All the sync workflows share the `partner-syncs` concurrency group, so two imports never overlap. In the combined job a failing sync doesn't stop the others; the run is marked failed afterwards, so GitHub emails the owner. Every robot installs its browser with `scripts/install-browser.sh`: each try gets 5 minutes, and if the full install fails or stalls (on 11 Nov 2026 the runner's package mirror hung until the 45-minute job limit cancelled the run), a second try fetches just the browser, using the system libraries already on GitHub's Ubuntu image. The robot workflows are pinned to `ubuntu-24.04`, because `ubuntu-latest` is moving to Ubuntu 26, which the pinned Playwright 1.48 wasn't built for.

**Backup timer** (`/api/cron/sync-kick`, `lib/syncKick.ts`; the owner's choice, Dec 2026).
- **Why:** GitHub skipped most start times for days on end (1–8 Dec 2026: gaps of 10–17 hours with no sync, backup start times and all). Vercel's cron is reliable.
- **What it does:** every hour it reads GitHub's own record of the runs. When a sync is overdue and none is queued or going, it starts it with `workflow_dispatch` on `main`.
  - `partner-syncs.yml` is overdue when the last run whose "Nexus callouts" step really ran (not a backup start that stopped early) started 4½+ hours ago.
  - `nexus-sync.yml` is overdue 26+ hours after its last run started.
- **Failing runs:** it waits 3 hours after any run started by hand or by itself. A run that fails before syncing isn't restarted every hour, and doesn't use up minutes.
- **Missing information:** if GitHub's record can't be read, it starts nothing.
- **Setup:** it needs `GITHUB_SYNC_TOKEN` in Vercel: a fine-grained token for this repository with *Actions: Read and write*. Without it, it does nothing, and Admin → Daily check says the timer is off.
- **Logs:** the workflow name and the HTTP status only — never the token.
- **Minutes:** it only makes up runs GitHub skipped, so the syncs stay about as often as planned and the budget below still holds. Runs it starts show on GitHub as `workflow_dispatch`.

**Actions minutes budget.** The repository is private, and GitHub's free plan includes **2,000 Actions minutes a month** for private repos (each job is rounded **up** to a whole minute). Rough usage: partner syncs ~5 min × 6 a day ≈ 930 (the FastField step adds about a minute), backup start times that find the syncs ran recently ~1 min × up to 6 a day ≈ 190, the Nexus site sync ~14 min a day ≈ 430, CI ~2 min per run (PR + push to `main`) ≈ 200 → **~1,750 a month**, plus one-off backfills (the FastField backfill from 1 Sept 2026 is roughly 1–2 hours, once). If the allowance runs out, scheduled runs stop until the 1st of the next month unless a payment method/budget is set. Check this budget before adding a schedule or making a sync more frequent. The backup check's 1-hour rule applies only while the repo is public, when Actions minutes are free; a private repo gets the 3-hour rule these numbers assume.

**Logs and captures.** Treat Actions logs and artifacts as visible to anyone with repository access (the repo was public until October 2026). The robots log **counts only**, and their captures (parsed rows + page HTML + screenshot — client site names and addresses) are uploaded only when a run **fails or is started by hand**, with `retention-days: 1`. The FastField robot saves no captures at all. Never print rows, addresses or customer lists in a robot or in an import endpoint's error message.

## Business rules & invariants

- **Idempotency is the design principle.** Every cron is safe to re-run: materialisers de-dupe by natural key; status sweeps re-select only rows still in the pre-flip state; notification helpers use `queueSmsOnce` / marker rows / composite ids. This tolerates Vercel's "approximately on schedule, at least once" delivery.
- **Notify-before-mutate** in `shift-checks` (queue the alert, then flip to `MISSED`) so a delivery failure retries next run instead of silently dropping the alert.
- **Status thresholds:** visit `LATE` at +1 h, `MISSED` at +24 h; shift `MISSED` at `scheduledStartsAt + graceMinutes`; check-in overdue at `lastCheck + checkIntervalMin + graceMinutes`; job no-show at `scheduledFor + 15 min`.
- **Best-effort side effects never fail the cron** — each notify call is individually `.catch`-logged so one bad row doesn't abort the sweep; the route still returns `200` with counts.
- **Batch caps:** queue drainers take 50/run; `shift-checks` late-job and partner-chase queries `take: 100`. Large backlogs clear over successive runs, oldest first.
- **`CRON_SECRET` is the only credential** — these routes have no user session and no role check; the secret is the entire boundary. Do not add logic that trusts a caller identity.

## Entry points

- **Registration:** `vercel.json` `crons[]` (path + UTC schedule). Adding a route here + a `route.ts` is all Vercel needs.
- **Handlers:** `src/app/api/cron/<name>/route.ts`, each a `GET` beginning with `isAuthorisedCron(req)`.
- **Shared logic invoked elsewhere:** `materializePatrolVisits` / `materializeLockUnlockJobs` (also the dispatcher "Sync schedules" button); `drainQueue` (the two queue crons); all `notify*` helpers ([`10-notifications.md`](./10-notifications.md)).
- **Manual/dev invocation:** `curl` the path locally when `CRON_SECRET` is unset (dev only), or in prod `curl -H "Authorization: Bearer $CRON_SECRET" …`; use `?date=` / `?force=` for back-fills.

## Extension points & gotchas

- **Vercel plan limits.** The two `* * * * *` crons need a plan that permits per-minute cron frequency; on a plan capped at daily/hourly crons they silently won't run at that cadence and the notification queues won't drain. Confirm the Vercel plan before relying on minute-level delivery — see [`15-deployment-and-ops.md`](./15-deployment-and-ops.md).
- **Everything is UTC.** A schedule written as "9am" fires at 09:00 UTC = 10:00 UK during BST. If a cron must fire at a fixed UK wall-clock time year-round, it needs either two schedules or in-handler UK-time gating — the cron expression alone can't do DST.
- **Adding a cron:** register in `vercel.json`, create `src/app/api/cron/<name>/route.ts`, start with the `isAuthorisedCron` guard, and make the work idempotent (assume it runs late and possibly twice). Return a JSON summary of counts — the existing routes all do, which makes the Vercel cron logs useful.
- **Don't move side effects before their guard.** The no-show ordering and the `lastPartnerChaseAt` stamp-always pattern are deliberate; reordering them reintroduces double-alerts or missed alerts.
- **`blob-cleanup` is destructive and unrecoverable** — it hard-deletes blobs and does not scrub the URLs off submissions. Changing `RETENTION_DAYS` or the `uploads/` prefix has immediate data-loss consequences.
- **Schedule materialisation depends on `active` flags and UK weekday matching** — a schedule with `active = false`, an inactive site, or a `days` array missing the weekday produces nothing; "the visit didn't appear" is usually one of those, not a cron failure.
- **Cron delivery is at-least-once and approximate.** Never assume exactly-once or exact timing; the windows (30–60 min reminders, 14-min chase floor) are sized to absorb jitter — keep that slack if you retune them.
