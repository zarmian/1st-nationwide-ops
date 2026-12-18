# 19 — Daily check

## Purpose & scope

Every morning the app looks over everything since the last check and tells the office what needs a look. It is emailed, and the history is on **Admin → Daily check** (`/admin/daily-check`).

| Section | What it catches |
|---|---|
| **Incidents and security issues** | **Claude** reads the FastField reports that came in and lists real incidents, each rated high / medium / low: break-ins, damage, intruders, police or fire called, doors or gates found open, alarm faults, injuries, people locked in. If Claude isn't configured or can't be reached, a keyword scan stands in. Both read each **question with its answer** (owner's request, 10 Dec 2026): "Fire Services/Police Called? Yes/No" answered **No** is not an incident; answered **Yes** it is; "Site secure? No" is. A question asking whether something bad happened (police or fire called, damage, intruders…) answered No or N/A is left out of what Claude reads, and so is a **routine check** answered Yes ("All Floors/Fire Doors/Windows Checked? Yes" — fire doors are doors, not a fire; `isCheckQuestion`: checked, secure, locked, set, closed, tested…); a check answered No is kept (the keyword backup lists it as *Insecure site* or *Check not done*). The "Yes/No" typed into a question is taken off, and each line reads "Q: … A: …" (`questionText`, `yesNoAnswer`, `reportText` in `dailyCheckRules.ts`). Fire doors, exits, escapes and extinguishers in written notes aren't a fire either. |
| **Possible duplicates** | The same visit recorded twice at a site. The motivating case was **Swail House**: our patrol schedule makes a 22:00 visit, and the Nexus imports added a stub for the same patrol (window 19:00–23:00). The Nexus imports now link such patrols to the visit, and merge the stubs they made before. So a Nexus pair listed here is one someone has worked on (marked ⚠). Another case is a callout logged by the office that was also made from a FastField report. |
| **Missing reports** | Our own officers' jobs, patrols and static / dog-handler shifts with no report attached. A report can be a FormSubmission, a FastField report, or a shift check-in. Work reported in a partner's own app is left out: `reportedViaPartnerApp`, partner-handled work, Nexus sites, Keyholding sites, and Keyholding customer sites. This section runs only once at least one FastField form is **On**. |
| **FastField report problems** | The phone's GPS was more than 500 m from the site, or beyond the site's own geofence if that is larger. The typed site name reads like a different site, or the typed postcode is another site's. The form doesn't fit the job (a patrol form on a callout, a callout form on a patrol or shift, an unlock on a lock-up). The named officer isn't on the staff list, so pay can't be matched. |
| **Who did the callouts** | Each callout, alarm response, lock-up, unlock and other job of ours that was done in the period, checked against who should have done it: the officer's own report on it, who was on the rota then, and who usually does the site. A job with **no officer** — or on the company account, **1st Nationwide Security**, which isn't a person — gets the officer its report or the rota points to (*Filled in*, with **Undo**). A job whose officer **looks wrong**, or with no officer where only "who usually does it" is known, is listed with a **Change to …** button. See [Who did the callouts](#who-did-the-callouts) below. |
| **Syncs** | When FastField, Nexus and Keyholding last synced. A sync is flagged *late* after 8 hours, which is two missed 4-hourly runs. Also shows how many FastField reports are waiting to be linked by hand. |

Claude also writes a 2–3 sentence **overview** at the top: how the day went and what to look at first.

The page also holds the **9am static-shift check** (below), which doesn't wait for anyone: it adds the static shifts the guards' FastField rounds show were worked but nobody recorded.

## Data model

Migration `20261018180000_daily_check`, additive.

| Model | What it is |
|---|---|
| `DailyCheck` | One row per run. `periodStart` / `periodEnd` mark which activities were checked. `findings Json` holds the sections (`DailyCheckFindings` in `lib/dailyCheck.ts`), `counts Json` the per-section counts and `total`, and `overview` Claude's text. `trigger` is `cron` or `manual`. `emailedTo` / `emailedAt` record the email. |
| `DailyCheckSettings` | A single row (id 1): `enabled` (default on) and `recipients` (comma-separated; empty means `ADMIN_EMAIL`). The 9am static-shift check's switch `staticShiftsOn` (default on) and its last run, `staticShiftsRanAt` + `staticShiftsResult` (a `StaticShiftRun`: what it added and what it left, and why) — migration `20261209120000_auto_added`. |

## Key files

| File | Role |
|---|---|
| `src/lib/dailyCheckRules.ts` | Pure rules: `findDuplicatePairs`, `reportIssues`, `keywordIncidents`, `reportText`, and reading a question with its answer (`questionText`, `isIncidentQuestion`, `yesNoAnswer`: the form's Yes/No/N/A control, a switch, true/false, or a typed yes / no / "No police called"). Tests: `dailyCheckRules.test.ts`. |
| `src/lib/dailyCheck.ts` | `runDailyCheck`: works out the period, loads jobs, visits, shifts and reports, checks who did the callouts (`checkOfficers`), asks Claude, saves the row and emails it (`dailyCheckEmail`). |
| `src/lib/calloutOfficers.ts` | Who should have done a job: learns who usually does each site and postcode area, reads the rota, and judges each job (`checkJobs`). Tests: `calloutOfficers.test.ts`. Also used by the Claude connector's `review_callout_officers`. |
| `src/lib/officerAssignment.ts` | `setActivityOfficer`: the one way the officer on a job, patrol visit or shift is changed by the check, its page and Claude — pay worked out again, a history line, never over someone's change. |
| `src/app/api/cron/daily-check/route.ts` | The morning cron, `30 6 * * *` UTC (07:30 BST / 06:30 GMT), which runs after the 05:07 portal syncs. |
| `src/app/(app)/admin/daily-check/*` | The page: settings (on/off, recipients), **Run the check now**, the latest or a chosen check, and the history. `setCalloutOfficer` (in `_actions.ts`) and `OfficerFix` are the **Change to …** / **Undo** buttons. |
| `src/lib/anthropic.ts` | `extractWithTool`: a single forced tool call that returns `{ overview, incidents[] }`. |
| `src/lib/staticShiftCheck.ts` | The 9am static-shift check: `findMissingStaticShifts` (also the Claude connector's `review_static_shifts`) and `runStaticShiftCheck`. Pure helpers (`uncoveredNights`, `usualSlots`, `proposeShift`, `fitAround`, `isRound`, `isNineUk`) tested in `staticShiftCheck.test.ts`. |
| `src/lib/autoAdd.ts` | `addStaticShift` (the shift it adds, billed and paid like *Record a completed shift*), `autoAddedShiftAt` + `replaceAutoAddedShift` (a person's own record of the shift replaces it), `markAutoAddedChecked` (**Looks right**). |
| `src/app/api/cron/static-shifts/route.ts` | The 9am cron (`0 8,9 * * *` UTC — it runs on the one that's 9am in London). |
| `src/app/(app)/admin/daily-check/_components/StaticShiftsCard.tsx` | Its card: on/off, **Run it now**, the last run, the auto-added shifts nobody has checked, and the nights it left. |
| `src/lib/email.ts` | Sending: through the company's mailbox (SMTP), else Resend. The settings card says where email goes out from and has **Send a test email** (`sendTestEmail` in `_actions.ts`: to the recipients, else the admin email). |

## Core flow (`runDailyCheck`)

1. **Period.**
   - It runs from the end of the last *morning* run up to an hour before the FastField robot's latest run (`max(FastFieldForm.lastSeenAt)`). This means every activity is checked once, after its report has had time to come in.
   - The first run looks back 24 h. The period is capped at 7 days.
   - **Run the check now** uses the same period but doesn't move it.
2. **Activities.** Jobs (callouts, patrols, VPIs, lock-ups, unlocks, key jobs) and patrol visits are loaded from 6 h either side of the period, so a duplicate whose other half is just outside still pairs up. Each gets:
   - a **source**: Nexus (`LINK-…` ref), Keyholding, FastField report, Recorded by the office, Our schedule, or Dispatch;
   - a **main time**: when it was done if known, else when it was scheduled.
3. **Duplicates** (`findDuplicatePairs`):
   - **Candidates:** records at the same site, of the same family, whose times (padded by 30 min) overlap. The families are patrol and VPI; callout, ad-hoc and key jobs; lock-ups; and unlocks.
   - **One place, two site records:** sites with the same postcode, where one name contains the other, count as one place (`samePlaceIds`). Swail House is the example: "Swail House" from the Nexus import and "Swail House, Ashley Road, Epsom" set up by hand. The finding names both records. Different businesses at one postcode (a business park) are kept apart.
   - **Source rule:** the two records must come from different sources, or be the same type from the same source within 30 min. So our own patrol and VPI at one time are two services, while Nexus's VPI and our patrol are one visit.
   - **Pairing:** each record pairs once, closest first. So a site with two patrols a night pairs each with its own Nexus activity.
   - A job that stands for its own visit (`Job.patrolVisitId`) is never paired with that visit.
4. **Missing reports.** Activities in the period with no report, as described in the table above.
5. **Who did the callouts** (`checkOfficers`). Our jobs done in the period (not partner-handled, not cancelled, not still waiting) are judged as described [below](#who-did-the-callouts). Sure ones with no officer are filled in, at most 100 a run. The rest that don't fit are listed, wrong ones first, at most 200.
6. **Reports.**
   - Every FastField report that came in since the last morning run (not set aside) is checked with `reportIssues`.
   - Claude reads up to the 200 newest. It gets each report's written answers and Yes/No answers, but not photos, signatures, GPS or links.
7. **Save and email.**
   - The row is saved.
   - The morning run emails the recipients, unless the check is switched off, no recipient is set, or email isn't configured.
   - The email lists up to 25 items per section, with links into the app.

## Business rules & invariants

- **Read-only, with one exception.** The check never changes a report. It changes an activity only to fill in the officer on a job that has none (or is on the company account), when the officer's report or the rota says who. Everything else it only reports.
- **Noise control:**
  - "Missing reports" waits until FastField import is on.
  - Partner-app work is left out.
  - Same-source records only pair when they're the same type within 30 min.
- **Privacy.**
  - The FastField answers sent to Claude are the same report text the office already reads, with photos and links left out.
  - The server logs only error codes.
  - Findings stay in the app's own database and the office email.
- **Cost.** One Claude call a day, plus one for each **Run the check now**.

## Who did the callouts

How a job is judged (`lib/calloutOfficers.ts`):

1. **The report.** The officer who sent its `/submit` report, or the officer a FastField report on it names (by SIA number, else name). That decides it.
2. **Who usually does the site, and who was on the rota.**
   - From the last **120 days** of jobs, the app learns which officers do each site.
   - A site with fewer than 3 jobs is judged by its **postcode area** (BR, SE, RG…) instead, once the area has 5.
   - An officer with at least **20%** of the site's jobs is one of its usual officers.
   - Of those, the one on the rota when the job was done is expected, the busiest first. The rota is North or South Mobile: day 09:00–18:00, night 18:00–09:00, 24-hour 09:00–09:00, UK time.
3. **Who usually does it, alone.** With none of them on the rota, one officer with at least **60%** of the site's jobs is expected. This is a weaker sign.

**When it was done** is the time the job was started, else finished. If that is more than **12 hours** from its scheduled time, the scheduled time is used and the rota isn't. That happens, for example, when an import marks the job done days later. Without the rota, the job can only get step 1 or step 3, so at most a suggestion. The rota is read around the jobs' own times, not just the check's period.

Then:

| The job | What the check does |
|---|---|
| No officer (or the company account), and the report or the rota says who | Puts that officer on it — **Filled in**. Their pay for it is worked out from their rates (own rate, else the company default). |
| No officer, and only step 3 points to someone | Lists it — **No officer — probably X** — with **Change to X**. |
| An officer, and the report or the rota points to someone else | Lists it — **Looks wrong** — with **Change to X**. Never changed by itself. |
| An officer who is one of the site's usual officers, when only step 3 is known | Fits. |
| Nothing to go on (a new site in a new area, nobody on the rota) | Left alone. |

- **Only our own active officers** (role Officer) are ever expected. Never office staff, and never someone who has left.
- **The company account.**
  - "1st Nationwide Security" is an officer account that isn't a person. FastField reports sent from the shared company login, and callouts logged without a name, land on it.
  - It's never learned from or expected, and a job on it counts as having no officer.
  - It's recognised by name (`isCompanyAccount`: the word "Nationwide").
- **Changing the officer** (`setActivityOfficer` — the check, its buttons and Claude all use it):
  - Done work: the new officer's pay for it is worked out again, the same way completing it does (same service, minutes and accounting date). Taking the officer off clears it. The customer's bill is never touched.
  - Work not started yet moves between Open and Assigned, as in Dispatch.
  - Cancelled and partner-handled work isn't changed.
  - Every change writes an `officer_changed` history line, saved together with the change. It records from, to, how (`daily_check`, `office` or `claude`), the reason, and whether the pay was worked out again.
  - It only changes the officer if it is still the one that was seen. So a person's change in the meantime is never overwritten, and a second run changes nothing more.
- **Undo** on a filled-in job puts it back as it was (no officer, or the company account) and takes the pay with it.

## The 9am static-shift check

Asked for by the owner in Dec 2026: "any shift that wasn't manually added is added". Every day at **9am** (UK, summer or winter) the app looks at the last **7 days** of FastField rounds and adds the static guarding shifts they show were worked but nobody recorded. It's on by default; the switch and **Run it now** are on Admin → Daily check.

**How the office records static guarding** (learned from Oct–Dec 2026, 147 shifts at 33 sites): each night after the event, as one completed shift per site (*Record completed shift*: no check-ins, actual = scheduled times), at the site's fixed times for the weekday — London Shurgard weekdays 18:00–09:00, Saturday 16:00–10:00, Sunday 15:00–09:00; other sites with their own times, some with a day and a night shift at weekends — almost always on the company account (*1st Nationwide Security*). Guarding comes in runs after incidents. The guard files a round on the **Site Patrol Form** about every hour and a half; the robot puts it on the shift if the shift is there. So the sure sign of a missing shift is rounds **waiting** with no shift.

- **The owner's rule (10 Dec 2026):** what decides it is whether a static guard was on site — not how many rounds came in, not who filed them (guards keep changing), not whether the site has had shifts before. A Site Patrol Form round at a site means a guard was there, and the night needs a shift. The reports themselves stay as they are.
- **Rounds:** waiting reports (`UNMATCHED`, on a form set to On, not taken off an activity) at a site, that are a guard's round — the report says it's a patrol, or doesn't say and the form reports patrols or static / dog-handler shifts or has "patrol" in its name (`isRound`; in practice the **Site Patrol Form**) — placed at the site by its site name **and** its map location: GPS, when the report has one, within 500 m of the site or inside its geofence if larger (`onSite`) — with a typed time no shift there covers (30 minutes either side, the robot's rule). Rounds 5+ hours apart are different nights.
- **The shift for a night** (`proposeShift`): the site's usual times for that weekday, else the client's usual times (its other sites) for that weekday, else the site's usual times on any day — whichever comes first that covers at least half the night's rounds, starting the day of its first round or the day before. A site with a day and a night shift has both as usual times. It's stretched to cover every round and fitted around a shift already recorded just before or after (`fitAround`). With none, from the first round to the last, 30 minutes either side, to the half hour. "Usual" is learned only from shifts a person recorded (or checked) in the last 8 weeks.
- **Officer:** the one the site's shifts are usually on in the last 90 days (in practice the company account), else the company account. Names typed on the rounds aren't used.
- **It adds every such night** whose shift is over, that FastField has synced since (the latest sync after the shift's end + 30 minutes — the last time any form was stamped `lastSeenAt` — so the night's last rounds are in; otherwise a half-imported night would get too short a shift and a second one later), is 24 hours or less, and overlaps no shift. The rest are listed on the card with the reason (not over or not synced yet — the next run adds it; rounds round the clock; in the way of a shift already there).
- **What it adds:** a completed shift like *Record a completed shift* — billed on its hours from the site's rate, the officer paid from their rates (none for the company account) — with `autoAddedBy = "shift-check"`, the notes, and an `added_by_check` history line (no user; *9am check*). Waiting rounds link to it within 5 minutes (`fastfield-recheck`).
- **Highlighted** "Auto-added — check it" (amber) on the shift, Shifts, the activities log and Dispatch until someone presses **Looks right** on it, then "Auto-added" (grey).
- **No doubles:** when the office records the same shift by hand (*Record completed shift*, overlapping it at the same site), their record **replaces** the auto-added one: the same row (its rounds stay on it), their times, officer or partner and notes, billed and paid again, marked checked, and an `auto_added_replaced` history line in words. A second run adds nothing more (the rounds are covered).
- **Logs** carry counts and error codes only.

## Extension points & gotchas

- **The 9am check's settings** (`CHECK_WINDOW_DAYS`, `ON_SITE_M`) are at the top of `staticShiftCheck.ts`. A site with no usual times anywhere (no shifts of its own or its client's) gets times from its rounds, 30 minutes either side — check those. A night longer than 24 hours, or a site guarded round the clock with no shift between, is left for a person. Planned shifts (*New shift*, with a duty link) don't replace an auto-added one — the office records past nights with *Record completed shift*.

- **Swail House duplicates are fixed at source.**
  - The cause was two site records for one site, plus Nexus jobs that weren't matched to our patrols. The records are merged (`lib/siteMerge.ts`).
  - Both Nexus imports now link a patrol or VPI to the matching visit on our schedule, instead of making a stub. That includes weekly VPIs (`lib/nexusVisits.ts`).
  - The stubs they made before, back to September 2026, are merged into the visit nightly.
  - A stub someone has worked on is left for the office and marked ⚠. The check still lists that pair.
  - See [`docs/nexus-sync.md`](../nexus-sync.md#patrols-already-on-our-schedule).
- **Sync health.** The Nexus line uses the newest Nexus job stub's update time. Patrols that link to a visit don't touch a stub. A quiet spell with only such patrols could therefore show *late* while the sync is fine. Alarm responses and other activities still make stubs, so this is unlikely.
- **Partner apps.** The "reported elsewhere" partners are found by name: `NEXUS_PARTNER_NAME`, any partner whose name contains "keyholding", and the Keyholding customer. A new partner whose app our officers fill in would need adding.
- **Claude model.** It uses `ANTHROPIC_MODEL`, or the default in `lib/anthropic.ts`, the same as the Telegram bot.
- **Who did the callouts.**
  - The learning counts every job of ours with an officer, the period's own included. A site where the office often picks the wrong officer will learn some of that; the report always wins over it.
  - Rota rows from the older region-based rota (before Nov 2026) still count as "on the rota" for older dates.
  - The thresholds (`LEARN_DAYS`, `MIN_SITE_JOBS`, `MIN_AREA_JOBS`, `USUAL_SHARE`, `MAIN_SHARE`) are at the top of `calloutOfficers.ts`.
  - A second company-style account would need "Nationwide" in its name, or a change to `isCompanyAccount`.
  - Checks saved before this section existed say "This check ran before callouts were checked for the right officer."
