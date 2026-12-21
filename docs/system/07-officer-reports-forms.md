# Officer Reports & Forms

> The public `/submit` officer-report flow, its admin-defined dynamic form templates/blueprints, the submission → review → client-report pipeline, and the activities/Shurgard report exports.

## Purpose & scope

- Give any officer (staff or outside subcontractor, **no login required**) one permanent URL to file a report against a site + job type.
- Let admins define **what** each report asks for, per customer/partner/site, without a deploy (`FormTemplate` + `FormBlueprint`, JSON field definitions).
- Complete every submission straight away (the owner removed the review step, Dec 2026). The review queue and its `ClientReport` stub only matter for reports submitted before then.
- Produce staff-facing activity/Shurgard exports (PDF/CSV) off the same activity data.
- **FastField reports** — our officers' reports filed on FastField (Shurgard and a few other clients) are imported by a robot and attached to their activities as approved submissions → [`18-fastfield.md`](./18-fastfield.md).
- **Out of scope / cross-refs:** the `Job`/`PatrolVisit`/`Shift` records a submission completes → [`06-dispatch-jobs-alarms.md`](./06-dispatch-jobs-alarms.md); billing/pay snapshots triggered on submit/approve → [`09-finance-billing-pay.md`](./09-finance-billing-pay.md); the alarm-ack SMS + notifications → [`10-notifications.md`](./10-notifications.md); the three partner modes that decide whether a submission/report exists at all → [`08-partners.md`](./08-partners.md).

## Data model

Source: `prisma/schema.prisma`. Money is `Decimal(10,2)`; all ids are `uuid` unless noted.

### Enums

| Enum | Values | Notes |
|---|---|---|
| `SubmissionForm` | `ALARM_RESPONSE`, `PATROL`, `LOCK`, `UNLOCK`, `KEY_COLLECTION`, `KEY_DROPOFF`, `VPI`, `ADHOC`, `SHIFT_CHECK` | The report kind. `SHIFT_CHECK` is used only by shift-linked check-ins, not offered in the `/submit` picker. |
| `TemplateScope` | `GLOBAL`, `CUSTOMER`, `PARTNER`, `SITE` | Resolution precedence, most-specific first. |
| `ReviewStatus` | `PENDING`, `APPROVED`, `REJECTED`, `EDITED_AND_APPROVED` | `EDITED_AND_APPROVED` set when the reviewer changed any field before approving. |
| `ReportChannel` | `EMAIL`, `PORTAL_DOWNLOAD`, `WHATSAPP` | Only `EMAIL` is written today. |
| `ReportStatus` | `PENDING`, `SENT`, `FAILED`, `CANCELLED` | **Nothing transitions a `ClientReport` out of `PENDING`** — see gotchas. |

### Models

**`FormTemplate`** — the resolvable, active form an officer fills.
- `name`; `jobType SubmissionForm?` (**null = "any job type"**); `scope TemplateScope`.
- Target FKs, all nullable, cascade-delete with their parent: `customerId`, `partnerId`, `siteId`.
- `fields Json @default("[]")` — array of field defs (see field schema below).
- `blueprintId String?` (SetNull) — provenance only; not re-read at submit time.
- `active Boolean @default(true)` — only active templates resolve.
- `createdById` → `User` (author). Back-relation `submissions FormSubmission[]`.
- Indexed on `[scope, jobType, active]`, plus each target FK.

**`FormBlueprint`** — reusable **starting point** for templates (not resolved at submit time).
- `slug @unique`, `name`, `description?`, `jobType SubmissionForm?`, `fields Json`, `source String?` (e.g. "FastField form 549243"), `builtin Boolean`, `active Boolean`.
- Back-relation `templates FormTemplate[]`.

**`FormSubmission`** — one officer report.
- `form SubmissionForm`; `formTemplateId?` (SetNull) — null when no template matched.
- Activity links, all nullable, all SetNull: `siteId`, `jobId`, `patrolVisitId`, `shiftId`. A submission can exist with only a site.
- `submittedByUserId?` (null for anonymous officers); `officerNameRaw String` (**always** captured, even when logged in).
- `arrivedAt?`, `departedAt?` — officer's on-/off-site times.
- `payload Json @default("{}")` — validated, coerced answer map keyed by field `key`.
- `review ReportReview?` (1:1).

**`ReportReview`** — the admin sign-off record (created for **every** submission).
- `submissionId @unique` (cascade); `status ReviewStatus @default(PENDING)`.
- `reviewerId?` → `User`; `reviewedAt?`; `reviewerNotes?` (internal, never shown to client).
- `edits Json?` — `{ field: { from, to } }` diff of reviewer changes.
- `clientReports ClientReport[]`.

**`ClientReport`** — a queued customer deliverable.
- `reviewId` (cascade); `channel ReportChannel @default(EMAIL)`; `toAddress String`; `subject?`; `pdfUrl?`; `status ReportStatus @default(PENDING)`; `sentAt?`; `failureReason?`.

### Field-definition schema (`src/lib/formTemplates.ts`)

`fields` JSON is an array validated by `FieldDefSchema` / `FieldsArraySchema` (Zod):
- `key` (lowercase snake, unique per template), `label`, `type`, `required`, `options?`, `helpText?`, `defaultValue?`, `meta?.maxCount` (photos), `showIf?`.
- **Conditional questions** (`showIf: { key, is }`, `src/lib/formConditions.ts`; the owner's request, Dec 2026): a question shows only when an **earlier** Yes/No/N/A (`is` = `yes`/`no`/`na`), tick-box (`ticked`/`not_ticked`) or drop-down (`is` = one of its options) question has that answer — "if Yes, ask for the police reference; if No, ask why not, or nothing". On a **section heading** it shows or hides the heading and every question under it, down to the next section. A question depending on one that's hidden is hidden too. Built in the form builder with **Show this question / section: When “…” is … [answer]** (`ConditionPicker` in `FieldEditor.tsx`, which says when a condition no longer fits — the question moved below it, was removed or changed type; renaming a question's key keeps its dependents). `FieldsArraySchema` refuses a condition that isn't on an earlier such question with one of its answers (`conditionProblem`).
- 14 `FIELD_TYPES`: `text`, `textarea`, `checkbox`, `select`, `number`, `date`, `time`, `datetime`, `tri`, `location`, `section`, `signature`, `multiphoto`.
- `section` is a non-input divider (label only, auto key `section_\d+`). `select` must have ≥1 option. Max 40 fields.
- Tri-state encoding: `0=No, 1=Yes, 2=N/A` (`TRI_LABELS`).
- Stored payload shapes: `location` → `{lat,lng,accuracy?,capturedAt?}`; `signature` → blob URL string; `multiphoto` → `[{url,name}]`.

## Key files

- `src/lib/formTemplates.ts` — field schema, `FIELD_TYPES`, `SUBMISSION_FORM_LABEL`, server `resolveTemplate` (see gotcha), `parseFields`, `validatePayload`, tri labels. Unit test: `src/lib/formTemplates.test.ts`.
- `src/app/submit/page.tsx` — public server component; loads active sites + **all** active templates + prefill from `?jobId/?visitId/?shiftId/?siteId`.
- `src/app/submit/SubmitForm.tsx` — client form: site/type pickers, per-type `FieldInput` renderer, **client-side** `resolveTemplate` (the one actually used), the saved-on-the-phone draft, sending waiting photos then POSTing to `/api/submissions`.
- `src/app/submit/_components/PhotoGrid.tsx` / `SignaturePad.tsx` — take photos / a signature and **keep them on the phone** (no upload until Submit).
- `src/app/submit/_lib/pendingFiles.ts` (a waiting photo/signature in the answers, swapped for its URL once sent), `sendPendingFiles.ts` (the sending, one by one), `draftStore.ts` (the unsent report in IndexedDB) — see "Works without signal" below.
- `src/app/api/submissions/route.ts` — POST handler: validate, create submission + review, cascade activity/finance side-effects.
- `src/app/api/blob/upload-token/route.ts` — issues scoped Vercel Blob upload tokens (public, rate-limited).
- `src/app/(app)/admin/reports/page.tsx` — review queue (PENDING + REJECTED).
- `src/app/(app)/admin/reports/[id]/page.tsx` — review detail (payload render, times, billing, approve/reject).
- `src/app/(app)/admin/reports/_actions.ts` — `approveReview`, `rejectReview`.
- `src/app/(app)/admin/reports/[id]/_components/ReviewActions.tsx` — approve/reject client forms.
- `src/app/(app)/admin/forms/**` — template list/new/edit; `_actions.ts` (create/update/duplicate/delete), `_components/FormTemplateForm.tsx`, `FieldEditor.tsx`.
- `src/app/(app)/admin/blueprints/**` — blueprint list/new/edit; `_actions.ts`, `_components/BlueprintForm.tsx` (reuses `FieldEditor`).
- `src/lib/reports/activitiesReport.ts` — shared activity-row loader (jobs+visits+shifts merge). `ActivitiesReportPdf.tsx` renders it.
- `src/app/api/reports/activities/route.ts` (PDF), `src/app/api/activities/export/route.ts` (CSV) — staff exports.
- `src/lib/reports/shurgardReport.ts` + `src/app/api/reports/shurgard/route.ts` + `ShurgardReportPdf.tsx` — the daily Shurgard PDF (download).
- **Weekly site report** — `src/app/(app)/reports/weekly/page.tsx` (Reports → Weekly site report), `src/lib/reports/weeklySiteReport.ts` (which reports, which day), `src/lib/reports/fastfieldAnswerRows.ts` (a FastField report's answers for print), `src/lib/reports/pdfPhotos.ts` (photos shrunk for print with `sharp`), `src/lib/reports/WeeklySiteReportPdf.tsx` + `src/app/api/reports/weekly/route.ts` (the one-file PDF). `src/app/(app)/reports/layout.tsx` + `_components/ReportsNav.tsx` are the Daily / Weekly tabs.
- **Map pictures** (§G) — `src/lib/mapPicture.ts` (shared helpers: `mapPoint`, `mapKey`, `googleMapsUrl`, `MAP_CREDIT`), `src/lib/staticMap.ts` (drawing from OpenStreetMap tiles, the `MapTile` store, `loadMapsForPrint`), `src/lib/reports/PdfMapAnswer.tsx` (a location answer in a PDF), `src/components/MapPicture.tsx` (on a page) and `src/app/api/maps/static/route.ts` (the picture for pages).
- `src/lib/reports/clientReportDelivery.ts` — **emailing** the daily report: `deliverShurgardReport` (renders the PDF + HTML/text body, sends via Resend, logs a `ClientReportSend` row), recipient resolution, idempotency. `src/app/(app)/reports/{page.tsx,_actions.ts,_components/ReportDelivery.tsx}` is the delivery panel (recipient, auto-send toggle, "Send now", send history); `src/app/api/cron/daily-client-report/route.ts` is the morning cron ([`13-crons.md`](./13-crons.md)).

## Core flows

### A. Officer submits a report
1. **Open** `GET /submit` (public — left out of the sign-in guard's matcher in `src/middleware.ts`). `SubmitPage` (`submit/page.tsx`) loads all active sites and all active templates, plus any prefill from `?jobId/?visitId/?shiftId`. Officer name pre-fills from session if logged in, else `?officerName`.
2. **Times are automatic, never typed** (owner, Dec 2026): **arrival** = when the form was opened, **departure** = when Submit is pressed — shown read-only ("Arrived 21:05, when you opened this form"). A press that can't be sent (no signal) records the departure and keeps it, in the saved draft too, so pressing again later doesn't move it; a press the server sends back for a fix takes the departure again at the next press. The server pulls a time more than 5 min in the future back to now and never has the departure before the arrival (`reportTimes`, `lib/submissionTimes.ts`).
3. **Pick** site + job type in `SubmitForm`. `resolveTemplate(siteId, formType, sites, templates)` (client, `SubmitForm.tsx:709`) selects the winning template purely client-side from the preloaded set (see resolution rules below).
4. **Render** each field via `FieldInput` by `type` — only the questions showing (`visibleKeys(fields, values)`, worked out again on every answer, so follow-ups appear and disappear as the officer answers). `tri` renders 3 buttons; `location` calls `navigator.geolocation`; `signature`/`multiphoto` take a signature / photos and keep them on the phone as `PendingFile`s (`{pendingId, blob, name}`, copied into memory when taken).
5. **Submit — photos first**: `onSubmit` sends the waiting photos and signature one by one (`sendPendingFiles` → `upload()` → `POST /api/blob/upload-token`, which validates `siteId` + content-type + 15 MB cap and returns a scoped token; the file lands under `uploads/photos|signatures/…`). Each one sent is swapped for its URL in the answers straight away (`withSent`), so if the signal drops part-way, pressing Submit again sends only the rest.
6. **Then the report**: `POST /api/submissions` with `{siteId, jobId?, patrolVisitId?, shiftId?, form, formTemplateId?, officerNameRaw, arrivedAt?, departedAt?, lat?, lng?, locatedAt?, clientRef, payload}`. The location is the fix taken **while the report was filled in** (first answer, refreshed when photos are taken), else a best-effort fix now (8 s, never blocks); `locatedAt` is when it was taken. A shift-linked submit forces `form = "SHIFT_CHECK"`.
7. **Server** (`api/submissions/route.ts`): rate-limits anonymous callers (`submissionLimiter`); Zod-parses the body; **a report sent without a job, visit or shift goes on the one already scheduled for it** (§A3); **a `clientRef` already saved returns `{ok, id, already: true}` without saving again** (the reply was lost to a dropped signal and the officer pressed Submit again; a simultaneous double is caught by the unique index, P2002); stamps the activity's GPS with the phone's `locatedAt` when believable (not ahead of now, under a week old), else now; verifies the site is active; if `formTemplateId` set, re-loads the template, asserts `jobType` matches (or is null), and runs `validatePayload(fields, payload)` — coercing/validating each field, rejecting with `fieldErrors` on failure. Questions hidden by their conditions aren't required, and their answers aren't kept (the officer's form sends only the questions showing; the server drops the rest too) — so displays, the client report and PDFs never show them. **Payload is only validated when a template id is present.**
8. **Persist**: create `FormSubmission`; create its `ReportReview` already **approved** (`status=APPROVED`, `reviewedAt=now`) — every form, since the owner removed the review step (Dec 2026; before that only `PATROL | VPI | LOCK | UNLOCK` were, and the rest waited `PENDING`). The linked job goes straight to `APPROVED` (completed, never `SUBMITTED`), is billed and its officer paid (`snapshotJobFinanceIfNeeded`), and for an alarm response whose customer opted in, `notifyAlarmCustomerAck` sends the "attended" text — what approving used to do, bar the never-sent `ClientReport` stub.
9. **Cascade side-effects** (best-effort, non-blocking):
   - Linked `Job` → `APPROVED` (auto forms) or `SUBMITTED`; maps `arrivedAt→startedAt`, `departedAt→completedAt`; stamps GPS. Auto forms call `snapshotJobFinanceIfNeeded` (`src/lib/billing.ts`).
   - Linked `PatrolVisit` → `COMPLETED`; fires `notifyVisitCompleted`; snapshots visit billing + officer pay via `billForSite`/`payForOfficer` anchored on `scheduleDate`.
   - Linked `Shift` → stamps GPS only.
9. Response `{ok, id, linked}`; **the page goes straight back to the report form, empty** (owner, Dec 2026 — no thank-you page): `startFresh` clears the site, type, answers, photos and times (a new arrival), keeps the officer's name, keeps the site only when the address is that site's own link (`?siteId=`, e.g. a QR code), drops a one-off `jobId` / `visitId` / `shiftId` from the address (`router.replace`), scrolls to the top and shows "✓ Report sent, thanks Wes. It's been added to the lock-up at 21:00, already on the schedule. This is a new form for your next report." — cleared when the next report is started.

### A2. Works without signal (Dec 2026)
Sites often have no signal. The owner asked for photos to go **when Submit is pressed**, not as they're taken:
- **Photos and the signature wait on the phone** (`PhotoGrid` / `SignaturePad`), with "saved on this phone and sent when you press Submit" under them. Taking them needs no signal.
- **Every unfinished report is a draft on the phone** (`draftStore.ts`, IndexedDB `onw-report-drafts`): the answers, site, type, name, times, the location fix and the report's `clientRef` in store `drafts`, each waiting photo once in store `files` (`<draft>|<pendingId>`), so saving after every pause in typing never rewrites photos. **One draft per report** (owner, Dec 2026): a job / visit / shift link's (`job:<id>`, `visit:<id>`, `shift:<id>`), else the report's own (`report:<clientRef>`; the old single `general` draft is still listed). While a report has anything in it the form says "✓ Saved on this phone as a draft, photos included" with **New report** (starts another; this one stays in the drafts) and **Delete**. When the form opens, the latest draft comes back ("Your unsent report from … is back, with N photos waiting to send"); the others are listed under **Unsent reports on this phone** (site · type · photos · saved time) with **Continue** (a job / visit / shift draft opens on its own link) and **Delete** (asks first). A draft is deleted once its report is sent; dropped after a week. Where the browser won't store it, the form says to keep the page open.
- **Switching the type of job or the site loses nothing** (`carryAnswers.ts`): each type and client can have its own questions, so answers stay under their own questions (switching back brings them back; a question both forms share keeps its answer), and photos and the signature move onto the new form's empty photo / signature questions (each up to its limit). Only the questions on screen are sent.
- **Photos are shrunk on the phone when taken** (`shrinkPhoto.ts`): longest side at most 1600 px, JPEG 0.8 — usually a tenth of the camera's file (the original is kept when the phone can't redraw it, or it's already smaller). **Max photos** per question: set in Admin → Forms (1–20; 10 when not set).
- **No signal at Submit** (`navigator.onLine` false, an upload that fails, or the POST not reaching us): "No signal, so the report couldn't be sent. It's saved on this phone with its photos — press Submit again when you have signal." A "No signal right now" note shows while the phone is offline.
- **Sending**: photos go **three at a time**, the button showing "Sending 5 photos… 40%" (by size). Each photo gets 2 tries; a try is dropped the moment the phone goes offline, or after 20 s with no progress (the blob library would otherwise retry for minutes) — a slow upload that's still moving carries on. Submit waits at most 3 s for a GPS fix when none was taken while filling in.
- **Never twice**: the report's `clientRef` (`FormSubmission.clientRef`, unique) is the same on every try.
- The duty page's check-in photos (`/duty/[token]`, `CameraCapture`) still upload as they're taken.

### A3. A report goes on the activity already scheduled (Dec 2026)
The owner asked that a report sent from the form be joined with the activity already scheduled for it, so the two are one — not a report on its own (an "orphan" row on Activities) beside a patrol visit marked missed. When the POST has no `jobId` / `patrolVisitId` / `shiftId` (any form but `SHIFT_CHECK`), `findSubmissionLink` (`lib/submissionLinkFind.ts`) loads the work at the site within 3 hours of the report and `planSubmissionLink` (`lib/submissionLink.ts`, pure, tested) picks — **by place and time only, never by the kind of work**: a lock-up or unlock is often sent as a "patrol" (owner, Dec 2026), so the form's type is never relied on.
1. **The nearest job or patrol visit at the site within 3 hours** either side (`nearestActivity`: nearest time, then the earlier, then by id), of any kind:
   - **no report yet** → it takes the report: completed, billed and paid like a report sent from the job (jobs: `APPROVED`, times, `snapshotJobFinanceIfNeeded`, alarm "attended" text; visits: `COMPLETED`, times, `snapshotVisitFinanceIfNeeded` — priced by the visit's own kind, so a VPI schedule's visit as a VPI). A signed-in **officer** goes on matched work that has nobody on it (never office staff, never an anonymous report);
   - **already reported** (ours or FastField's) → the report **joins** it only within **30 minutes** (`JOIN_WITHIN_MIN`; a second report for the same work) and nothing on it changes — no second bill, times kept. Further off it's other work and isn't hidden in it.
2. **During a static / dog-handler shift** at the site (`shiftsOn`, 30 min' grace either end) a job or visit takes the report only within **30 minutes** (`ON_SHIFT_WITHIN_MIN`); otherwise the **shift** does (`pickShift`) — a guard's rounds every hour or two mustn't pile onto the lock-up an hour away. A shift takes any number of rounds; nothing is billed.
3. Else the report stays on its own, as before. Nothing further than 3 hours is ever matched (without the kind of work to go by, that could complete the wrong job — an evening report, that morning's unlock).

Never a partner's work (`handledByPartnerId`), a cancelled one, or a job that stands for a shift. Each link writes a `report_linked` line on the activity's history ("Officer's report added", with why: "Added to the lock-up at 21:00 (5 min apart) …"), and the response's `linked` (`{kind, label}`) shows in the officer's "Report sent" note on the fresh form ("It's been added to the lock-up at 21:00, already on the schedule."). The report's time is its typed arrival to departure (`submissionSpan`; either stands in for the other, else when it was sent). If the lookup fails, the report is still saved, on its own — and **every 15 minutes** (`api/cron/link-reports` → `attachWaitingReports`, `lib/submissionRelink.ts`) reports still on their own from the last 14 days are tried again by the same rules: reports sent before this matching went live (19 Dec 2026, ~07:45), or before their job was added. What a report does to its activity — complete, bill, pay, the history line — is one helper for both (`applyReportToActivity`, `lib/submissionAttach.ts`); a report linked over 2 hours after it came in sends no customer texts, and its location isn't kept on the report, so it gives the activity no GPS fix. Reports sent from a job / visit / shift link (prefilled ids) are unchanged. (The FastField robot's own matching, `lib/fastfield.ts`, still prefers the form's type — FastField is being retired.)

### B. Admin reviews & queues the client report
1. `/admin/reports` (`admin/reports/page.tsx`) lists reviews with `status ∈ {PENDING, REJECTED}`, oldest first.
2. `/admin/reports/[id]` renders the submission: site, customer/partner (falling back to the site's account for cron-created jobs), arrived/departed, matched billing, and a typed `FragmentRow` render of every payload key (tri labels, signature `<img>`, photo grid, location → Google-Maps link).
3. **Approve** (`ReviewActions.ApproveForm` → `approveReview` in `_actions.ts`): re-checks role is `ADMIN|DISPATCHER`; parses optional edits to officer name / arrived / departed; computes `edits` diff; in a transaction updates the submission (if edited), sets review `APPROVED` or `EDITED_AND_APPROVED`, and — **only if `job && !job.reportedViaPartnerApp && job.customer?.contactEmail`** — creates a `PENDING` `ClientReport` (`channel=EMAIL`, `toAddress=customer email`, generated `subject`). Moves the `Job` to `APPROVED`. Outside the tx: `snapshotJobFinanceIfNeeded`, and for opted-in alarm customers `notifyAlarmCustomerAck`. Redirects to `/admin/reports`.
4. **Reject** (`rejectReview`): requires a ≥3-char reason; sets review `REJECTED` + `reviewerNotes`; no `Job`/`ClientReport` change. Rejected rows stay in the queue.

### C. Template & blueprint authoring
1. `/admin/blueprints/new` → `createBlueprint` (unique slug enforced) stores a reusable field set.
2. `/admin/forms/new` shows a **BlueprintPicker** (`?from=<id>` or `?from=blank`); chosen blueprint's fields pre-fill the `FormTemplateForm`. `createTemplate` validates scope↔target coherence (CUSTOMER needs customerId, etc.) and `FieldsArraySchema`, then redirects to edit.
3. Edit uses `updateTemplate`; `duplicateTemplate` clones fields but resets scope→GLOBAL and `active=false`; `deleteTemplate` **soft-deletes (deactivates)** if any submissions reference it, else hard-deletes.

### D. Activity / Shurgard exports (read-only)
1. `loadActivitiesReportRows(params)` (`activitiesReport.ts`) merges `PatrolVisit` + `Job` + `Shift`, each anchored on its **scheduled** date (`activityWhen.ts`), applies customer/partner/officer/site/region/kind/status filters, normalises to `ActivityReportRow[]`, sorts desc.
2. `GET /api/reports/activities` → PDF (staff; no money columns; defaults status to `completed`). Its *Location* column (only when a visit or shift in it has a position) is an **"Open map" link** to Google Maps, never the coordinates (Dec 2026). `GET /api/activities/export` → CSV (**admin only**; includes billed/paid; keeps `lat, lng` — it's for spreadsheets).
3. `GET /api/reports/shurgard?date=` → `loadShurgardReport` groups Shurgard callouts/lock-unlocks by site (labels e.g. "Norbury (Lock and Unlock)", "(Nexus)" for subcontracted) + static-guarding shifts → PDF.

### E. Weekly site report (FastField reports, a week or 9 days from a start date, one PDF)
1. **Page** `/reports/weekly?site=<id>&date=YYYY-MM-DD` (staff). Any day picks its week, Monday to Sunday. With `&period=from` it is **that day and the next 8** (the owner's option, Dec 2026: 27 Nov → 5 Dec). Older `week=` links work like `date=`. The *Period* choice on the form picks between the two. *Previous / Next* step a week, or the 9 days before / after (`periodFromParams`, `periodQuery`, `shiftPeriod`). Site picker: sites with FastField reports matched to them in the last 90 days first (busiest first), then every other active site. Shows each day Monday → Sunday with its reports (typed time, form, officer, photo count, first note; *Waiting to be linked* / *Set aside* tags; admins click through to `/admin/fastfield/[id]`).
2. **Which reports are the site's** (`loadWeeklySiteReport`): on a job / patrol visit / shift → that activity's site (else the robot's match when the activity has no site); on nothing → the site the robot matched (`FastFieldReport.siteId`); matched to no site → the site its typed name, postcode or GPS points to, by the robot's own `pickSite` (among the form's client's sites when the form is set to one client). **Every status counts** — linked, created, waiting, and set aside (a skipped place's reports are still that site's). Refused-import stubs have no answers or site, so they never count.
3. **Which day — typed times only.** A report goes on the UK day of its typed arrival (else typed departure), in typed-time order; never the phone's opened/finished times, never the send time. Reports are searched by send time from 1 h before the week to 4 days after it (a typed time is believed up to 72 h before sending). A report with no usable typed time can't go on a day: those FastField received during the week are listed on the page in an amber note, and left out of the PDF.
4. **PDF** `GET /api/reports/weekly?site=&date=[&period=from]` (`ADMIN`/`DISPATCHER`, `maxDuration` 120): page 1 = site, address, "Prepared for" (client or partner), reports per day + the total (*Whole week* / *All 9 days*; a 9-day file is named `site-report-<site>-<first>-to-<last>.pdf`); then each day with reports on a new page, each report in full (`answerRows`: answers in form order, blanks left out, dates as typed, Yes/No/N/A, a location as a **map picture** + address (§G), photos with comments, signature; photos the answers don't hold come last as "Other photos"). Photos are fetched **only from our Blob store's `uploads/fastfield/`** (`isOurPhotoUrl`), shrunk to ≤640 px JPEG q60 (WebP → JPEG, EXIF-rotated), 6 at a time, with a 75 s budget; ones that fail are left out and counted on page 1. The response is **streamed** (`renderToStream` → `Readable.toWeb`) so a big week isn't caught by the 4.5 MB function-response cap. Measured locally: 100 reports with 300 different 1600 px photos → 8 MB PDF, ~12 s, ~450 MB extra memory.

### F. One activity's report (PDF, Dec 2026)
**Download report (PDF)** on a job (`/dispatch/[id]`), a patrol visit (`/patrols/visits/[id]`) and a report linked to either (`/admin/reports/[id]`) → `GET /api/reports/activity/job|visit/<id>` (`ADMIN`/`DISPATCHER`). For the client: the kind of work (job type label / Patrol visit / Void property inspection), the site, address and who it's for, **"Attended by 1st Nationwide Mobile Patrol" — never an officer's name** (owner, Dec 2026; `ATTENDED_BY`), status, on site, completed (not the scheduled time nor how long — owner, Dec 2026), "Location: confirmed at the site (phone GPS)" only when the fix was inside the geofence (`proofVerdict`; nothing said otherwise), then every report on it in time order — the report form's (`submissionRows`: questions that were showing, in form order, Yes/No/N/A, a location as a map picture (§G), photos, signature, section headings over answers only) and FastField's (`answerRows`); a visit's own photos the reports don't hold come last. **Answers that give an officer's name or licence are left out** (`namesTheOfficer`, `lib/fastfield.ts`: name / SIA / "attended by" questions, not notes, checks, signatures or photos). Nothing internal: no pay, rates, billing, raw GPS, distances, notes or job instructions. Photos fetched only from our Blob store's `uploads/photos/`, `uploads/signatures/` and `uploads/fastfield/` (`loadPhotosForPrint` `folders`), shrunk to 900 px; ones that fail are left out and counted. Files: `lib/reports/activityReport.ts`, `lib/reports/ActivityReportPdf.tsx`, `app/api/reports/activity/[kind]/[id]/route.ts`. Static shifts keep their own report (`/api/shifts/<id>/report`).

### G. Map pictures instead of coordinates (Dec 2026)
The owner asked for "a screenshot of the map" wherever a report gave a location as numbers. Now a **location answer** (the report form's `location` question, FastField's *Location* answer) shows as a small street map with a red pin where the phone was, with the address under it when FastField looked one up — **never the coordinates**:
- **PDFs** — weekly site report (§E) and one activity's report (§F): a 456 × 200 px picture shown at 342 × 150 pt (0.75 pt a pixel, so street names read at screen size), credited "Map © OpenStreetMap contributors"; clicking it opens the place on Google Maps. The routes draw the maps alongside the photos (`loadMapsForPrint`, keyed by `mapKey`, merged into the PDF's `images`) within their own budget (weekly 25 s, activity 15 s). The activities list (§D) has an "Open map" link instead.
- **Pages** — `FastFieldAnswers` (the review page, `/admin/fastfield/[id]`, the client portal's activity page), the report form answers on `/admin/reports/[id]` (with "Accurate to about N m" when the phone said), and a patrol visit's *On-site evidence → Location*. `MapPicture` (client component) loads `GET /api/maps/static?lat=&lng=` — **signed-in only** (staff, officers, client portal; 401 otherwise, so it can't be used to pull OpenStreetMap through us), 400 for no real place (`mapPoint`: numbers in range, not 0,0), 503 when it can't be drawn, else a JPEG the browser keeps a week.
- **Drawing** (`lib/staticMap.ts`): OpenStreetMap's standard 256-px tiles at zoom 17 (street level — about 340 × 150 m in London), stitched with `sharp` (`planMap` → `drawMap`), the pin an SVG laid on top. No sign-up, no key, no cost. OpenStreetMap's tile rules are kept: the credit under every picture; the app named in the User-Agent (`ops-report-maps/1.0` — no contact details); no cache-busting headers; **at most 2 downloads at once**, none after the budget, **at most 60 per request**; and tiles **kept, not downloaded again** — in `MapTile`, fetched again after 30 days (the rules ask at least 7; an older copy is used if that fails), deleted after 120 days unused. A picture needs ≤ 6 tiles, and a site's tiles are reused by every report after its first, so a week of one site's reports downloads one place's tiles once.
- **When a map can't be drawn** (OpenStreetMap unreachable or slow, a tile missing — no map with holes): the PDF shows the address and an **"Open the map"** link; the page shows the link ("The map couldn't be shown — open it in Google Maps"). A report never fails because of a map. Logs never carry places.
- Not changed: the report form itself still shows the officer their own position as numbers while they fill it in (it works without signal, where a map couldn't load); the CSV export keeps `lat, lng`.

## Business rules & invariants

- **`/submit` is public** and the POST is rate-limited only for anonymous callers. The blob token route is public + rate-limited and enforces `siteId` active + content-type + 15 MB.
- **Resolution order = SITE → CUSTOMER → PARTNER → GLOBAL**, first active match wins; within a scope an **exact `jobType` match beats a null (any) template**. Implemented twice (see gotchas).
- **Every submission gets exactly one `ReportReview`, approved at once** — nothing new reaches the review queue (Dec 2026). `/admin/reports` only shows reports submitted before then that were still pending or rejected; approving one there works as before.
- **A `ClientReport` is created only at manual approval, and only for direct-customer jobs** — `job` present, `!reportedViaPartnerApp`, `job.customer.contactEmail` set. Auto-approved forms therefore never yield a client report (they never hit `approveReview`). Partner-app jobs never do either.
- **`officerNameRaw` is always stored** (the human-typed name), independent of `submittedByUserId`.
- Payload values are validated **only when a `formTemplateId` accompanies the submission**; a template-less submission saves raw `payload` untouched (name + times are still captured).
- Template `jobType` on a submission must match the posted `form` (or be null), else 400.
- `deleteTemplate`/`deleteBlueprint` never destroy history: anything referenced (submissions / templates) or `builtin` is deactivated instead of deleted.
- Activity attribution is by **scheduled date, never `createdAt`** — a backdated entry lands on the day it was for.
- All display times are Europe/London wall-clock via `src/lib/dates.ts`; the review detail explicitly avoids raw UTC.

## Entry points

**Public routes**
- `GET /submit` (`submit/page.tsx`) — the officer form (SSR data load + prefill).
- `POST /api/submissions` (`api/submissions/route.ts`) — create submission + review + cascade side-effects.
- `POST /api/blob/upload-token` (`api/blob/upload-token/route.ts`) — scoped Vercel Blob upload token.

**Server actions**
- `admin/reports/_actions.ts` — `approveReview`, `rejectReview` (role `ADMIN|DISPATCHER`).
- `admin/forms/_actions.ts` — `createTemplate`, `updateTemplate`, `duplicateTemplate`, `deleteTemplate` (`requireAdmin`).
- `admin/blueprints/_actions.ts` — `createBlueprint`, `updateBlueprint`, `deleteBlueprint` (`requireAdmin`).

**Staff export routes (GET, `ADMIN`/`DISPATCHER`)**
- `/api/reports/activities` (PDF), `/api/activities/export` (CSV, admin-only), `/api/reports/shurgard` (PDF), `/api/reports/weekly` (weekly site report PDF, streamed).

**Crons:** `daily-client-report` (`0 7 * * *`) emails yesterday's Shurgard report when the customer's `dailyReportOn` is set — see [`13-crons.md`](./13-crons.md). The per-submission `ClientReport` model, by contrast, still has no send cron (see gotchas).

## Extension points & gotchas

- **Two `resolveTemplate` implementations.** The **client** one in `SubmitForm.tsx` is what `/submit` actually uses (it filters the preloaded template list). The **server** `resolveTemplate` in `formTemplates.ts` (DB-querying) is exported/tested but **not called by any route** — reserved/dead. A rebuild should collapse to one server resolver and stop shipping every template to the browser.
- **Two separate "client report" tracks — don't conflate them.** (1) The **daily Shurgard report** now emails itself: `deliverShurgardReport` sends the PDF and logs a `ClientReportSend` row, driven by the `/reports` delivery panel ("Send now") and the `daily-client-report` cron (off until `Customer.dailyReportOn` + a recipient are set, and email is configured). (2) The per-submission **`ClientReport`** model is still a stub — rows are created `PENDING` at approval and nothing flips them to `SENT/FAILED` (no send cron, no `pdfUrl` writer), so approving direct-customer reports silently accrues `PENDING` rows. The activities PDF/CSV remain on-demand downloads.
- **UI↔action mismatch on report eligibility.** `admin/reports/[id]/page.tsx` computes `reportable` and the "will be queued to X" banner using `job?.customer ?? sub.site?.customer` (site fallback), but `approveReview` only creates a `ClientReport` when **`job.customer`** has an email — a cron-created site-only job (no `job.customerId`) shows the banner yet produces no report.
- **Auto-approve set is hard-coded** in `api/submissions/route.ts` (`PATROL/VPI/LOCK/UNLOCK`), not data-driven — changing which kinds skip review needs a code change.
- **Blob orphans**: uploaded files are referenced only inside the submission payload; abandoned uploads under `uploads/` are swept by the retention cron, not tracked in the DB.
- **`isBlobUrl` accepts any `https://` URL** (`formTemplates.ts`) — signature/photo validation trusts the client URL because the token route is the real gate. Preserve that server-side lockdown if you change uploaders.
- **`SHIFT_CHECK`** is a first-class `SubmissionForm` but is never selectable in `/submit`; it is forced only when a `shiftId` is present. Field editors omit it from their job-type lists.
- Adding a field **type** touches four places: `FIELD_TYPES` + `validatePayload` (`formTemplates.ts`), `FieldInput` render (`SubmitForm.tsx`), `FieldEditor` (`admin/forms/_components`), and the `FragmentRow` render (`admin/reports/[id]/page.tsx`).
