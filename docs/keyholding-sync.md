# Keyholding Company sync (Chase2Base jobs)

Keyholding Company's portal is **Chase2Base** (`chase2base.co.uk/app/#login`) —
a CUBA Platform / Vaadin 8 app with **no REST API** (everything syncs over
Vaadin UIDL). So a robot drives the real screen, like a person would.

## How it works

`scripts/keyholding-jobs.mjs` (workflow **Keyholding jobs**):

1. Logs in (`input.c-login-username` / `input.c-login-password` /
   `.c-login-submit-button`).
   - **Bookings notice:** when Keyholding has job bookings waiting for us to
     accept in their Ops Controller screen, Chase2Base shows an
     "Acceptance / Allocation required" pop-up. Its grey curtain blocks every
     click. The robot presses its **OK**, which only closes the notice and
     accepts nothing, and logs how many bookings are waiting (a count only).
   - **Any other pop-up** stops the run with a message, rather than being
     clicked through blind. The failure capture has a screenshot of it.
   - On 19 Oct 2026 this notice failed two syncs.
2. Opens **Jobs Management → Jobs** (click the `role=menuitem`, then "Jobs" in
   the popup).
3. Types the **From / To** dates into the two `input.v-datefield-textfield`
   (char-by-char + Tab — Vaadin ignores a raw fill; never Escape, it closes the
   screen) and clicks **Find**.
4. Reads the results table (Vaadin Table) — rows are `v-table-row` **and**
   `v-table-row-odd` — mapping the 34 cells by position. One page holds 50
   rows; a single page's status reads "42 rows", a longer list "1-50 rows of …".
   - **More than one page:** it searches the two halves of the date range
     instead (and halves again, down to a single day) until each search fits
     on one page. On 28 Oct 2026 the portal's **`.c-paging-next`** button
     stopped moving past rows 1–50, and the robot paged in place until the
     20-minute limit.
   - Paging is only left for a single day with more than 50 jobs. It stops as
     soon as a page brings no new jobs.
5. POSTs the rows (chunked) to `/api/imports/keyholding-jobs`.

Every **4 hours** (the last step of the **Partner syncs** workflow) it reads
the **last 3 days → next 7 days** (recent completions + upcoming jobs). By hand
(workflow **Keyholding jobs**) you can set any From/To (backfill) and tick
**Preview** for a dry run.

## What lands in the system (`src/lib/keyholdingJobs.ts`)

- One job per Keyholding job number (`#`, e.g. `J21634508`), stored in
  `Job.partnerActivityRef` — re-runs update, never duplicate.
- Keyholding is one of our **customers** (a Customer record, not a Partner).
  New jobs are tied to that customer (`customerId`), with
  `reportedViaPartnerApp = true` — their app is the record, so no /submit or
  client report from us. Source follows Keyholding's: "Scheduled" → scheduled,
  "Booked" → customer request. The customer is found by name ("Keyholding
  Company", or the single customer whose name contains "keyholding"/"khc";
  override with `KEYHOLDING_CUSTOMER_NAME`). If none/ambiguous, the run stops
  and says so (naming only customers that look like Keyholding — never the
  whole customer list, which doesn't belong in a run log). Site matching prefers that customer's sites.
- **Type** from Service: Unlock / Lock / Patrol (external & internal) /
  Alarm response / Survey / Ad-hoc (welfare checks).
- **Status** from Execution Status: Done → completed, Cancelled → cancelled,
  At Location → in progress, Booked / Allocated / Waiting → open (to allocate).
- **Times:** Date → scheduled, Started/On Site → started, Finished/Leave Site
  → completed.
- **Officer: left unallocated** — the Executor column is ignored and the
  office allocates; re-imports never touch an allocation.
- **Site:** matched by the postcode in Addresses (then property name).
  - A job for a property that isn't in the system comes in **without a site**.
    Its notes keep the property (`Property: Name (#number).`) and the address.
    The next imports attach the site by themselves once a site at that
    postcode exists, for jobs still in the window.
  - On the job's **Edit** page, the site list offers **"Add as a new site:
    …"** (`src/lib/keyholdingSite.ts`). It makes the site from the property's
    name, address, town and postcode, for the job's customer, places it on the
    map from the postcode, sets the service from the job's type and notes the
    Keyholding property number. It then attaches this job and every other job
    still waiting for the same property.
  - Region and rates aren't set, so fill them in on the new site.
  - When a site at that postcode is already in the system, that site is listed
    first instead ("Same postcode: …") and no new one is offered.
- **Link, don't duplicate.** Most of these jobs already exist — generated from
  the site's lock/unlock/patrol schedule, or entered by hand. So each Keyholding
  job is first **linked** to the existing job at the same site, same type,
  scheduled within ±3h (nearest in time, one-to-one, never one already linked).
  Linking attaches the `J…` number and brings the job up to date from
  Keyholding — but only ever moves it **forward** (never un-completes it),
  never touches a cancelled one, only fills attend/finish times that are
  missing, never changes the officer, customer/partner or billing, and
  **appends** a note rather than replacing. Only a job with **no** match is
  created.
- **Patrols link to patrol visits.** Patrols live as `PatrolVisit`s (made by
  the site's patrol schedule), not jobs — so a Keyholding patrol links to the
  matching visit (same site, ±3h, nearest; ref in
  `PatrolVisit.partnerActivityRef`): Done → visit completed (even one we'd
  marked late/missed) with the arrive/leave times filled if blank; never
  un-completes, never cancels one in progress, never changes the officer.
- **Billing:** a job the import created (and keeps in step) is billed once
  it's done — at the site's rate, else the Keyholding customer's rate card —
  and its officer paid when one is on it; a patrol visit it completes is
  billed like one the office closed. Only ever what's still empty
  (`fillImportedFinance`); a job it links to keeps its own billing. Work with
  no rate shows on **Finance → Exceptions** and is billed by the nightly
  catch-up once the rate is set. The robot's line says how many it billed
  (`billed N`).
- **Self-healing:** a patrol *job* an earlier import created that duplicates a
  visit is merged into it (reference moved to the visit, the copy deleted) —
  only when nobody has touched it (no officer, invoice or form). Touched ones
  are left and counted "for review". Re-running a window cleans up any
  duplicates in it. (The June→Sept backfill preview: 628 jobs, ~423 link to existing
  schedule jobs, the rest are new — on-demand jobs, alarm calls, etc.)

## Secrets

| Secret | Value |
| --- | --- |
| `KEYHOLDING_PORTAL_USERNAME` / `KEYHOLDING_PORTAL_PASSWORD` | Chase2Base login |
| `KEYHOLDING_JOBS_IMPORT_URL` | `https://1st-nationwide-ops.vercel.app/api/imports/keyholding-jobs` |
| `NEXUS_IMPORT_SECRET` | shared import secret (already set) |

Without `KEYHOLDING_JOBS_IMPORT_URL` the robot reads + saves the capture only.

**Logs and captures:** the run log shows counts only, and the capture (jobs
JSON + page HTML + screenshot) is uploaded only when this robot fails or is
started by hand, kept 1 day — and never while the repository is public (Dec
2026), when anyone on GitHub could download it. Routine scheduled runs keep no
client data, and another robot failing in the same run uploads nothing of this
one's.

`scripts/keyholding-discovery.mjs` (workflow **Keyholding discovery**) is the
capture tool used to reverse-engineer the screens — re-run it if Chase2Base
changes its layout.
