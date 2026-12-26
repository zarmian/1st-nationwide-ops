# 1st Nationwide Ops — context for Claude

## What this project is

Internal operations platform for **1st Nationwide Security Services Ltd** (UK). Replaces the "Nexus" Google Sheet with a single source of truth for sites, keys, patrols, alarm responses, lock/unlocks, VPI, officer reports, and the daily client report email flow.

The user (Zaryab Rashid, `zarmian@gmail.com`) is **non-technical** — running the business, not the codebase. Drive every change end-to-end. Don't ask the user to run commands unless absolutely needed; do it yourself, then have them review the result.

> **Authoritative, up-to-date reference: [`docs/system/`](docs/system/README.md)** — a maintained, module-by-module guide (data model, dispatch/jobs/alarms, officer reports, finance, crons, officer compliance, …). The "Current state" and "What's NOT done yet" lists further down this file predate the finance build-out and the operational features (SIA compliance register, automated daily client report, alarm SLA + close-out, officer proof-of-presence) and are kept only for historical context — trust `docs/system/` and the code over them.

## Operating model — important

1NW operates in three relationship modes simultaneously. The schema and reports must handle all three:

1. **Direct customer** — Shurgard, Aegis, Orbis. We get the alarm/job, our officer attends, our admin reviews the report, we send a daily email/PDF.
2. **Partner-as-customer (we're their subcontractor)** — Nexus Security uses us for their London alarm activations. Keyholding Company also sends us on-demand jobs. **Our officer fills in the partner's app, not ours.** We keep an internal stub record (site, time, who attended, outcome) for officer pay tracking. No `ClientReport` is generated.
3. **Partner-as-subcontractor (we sub work to them)** — Shurgard sites outside London get subcontracted to Nexus. Their officer fills in their own app. They email the report back to us. We then ingest that into our daily Shurgard email.

Schema reflects this:
- `Partner` model with `PartnerRole` (CUSTOMER / SUBCONTRACTOR / BOTH). Nexus and Keyholding Co are BOTH.
- `Site.partnerId` — partner-customer sites (Nexus's London sites) tagged via this.
- `Job.reportedViaPartnerApp: Boolean` — when true, no `/submit` flow, no `ClientReport`.
- `Job.partnerReportRef: String?` — for pasting the partner's PDF reference when they send their report back.

**Don't assume a Job has a Customer — it may have only a Partner. Don't assume every Job produces a ClientReport — partner-app jobs don't. Officer pay tracking uses FormSubmission OR the Job stub (when reportedViaPartnerApp=true).**

## Tech stack

- Next.js 14 (App Router) + TypeScript
- Prisma ORM
- Postgres on Supabase EU-West (London region)
- NextAuth v4 (email + password, bcrypt)
- Tailwind CSS — brand tokens: mint `#2FCB80`, navy `#0F1929`
- Vercel deployment, auto-deploy from `main`

## Deployment workflow

```
edit files → commit + push (GitHub Desktop) → Vercel auto-deploys
```

**Live URL:** https://1st-nationwide-ops.vercel.app
**Repo:** https://github.com/zarmian/1st-nationwide-ops

### Env vars (set in Vercel)
- `DATABASE_URL` — Supabase Transaction pooler (port 6543)
- `DIRECT_URL` — Supabase **Session pooler** (port 5432) **NOT** "Direct connection" (IPv6-only, won't work from Vercel)
- `NEXTAUTH_SECRET`
- `NEXTAUTH_URL` — `https://1st-nationwide-ops.vercel.app`
- `INIT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` — used by `/api/admin/init` (one-time bootstrap)

### Build command
```
prisma generate && prisma migrate deploy && next build
```

`prisma migrate deploy` applies any new migrations in
`prisma/migrations/` to Supabase on each deploy.

**When you change `schema.prisma` you MUST also commit a matching
migration in `prisma/migrations/<timestamp>_<name>/migration.sql`** —
otherwise the deployed app crashes with P2022 ("column does not
exist") or P2010 ("relation does not exist"). The migrations
directory already has 18+ entries; copy one as a template, name new
ones with a UTC timestamp prefix so they sort chronologically.

The earlier `prisma db push --accept-data-loss` flow was retired
because it can silently drop columns. Don't reintroduce it.

## Folder layout

```
prisma/
├── schema.prisma          # the data model (19 models)
└── seed.ts                # imports CSVs from ../import_out (NOT YET RUN)
src/
├── app/
│   ├── (app)/             # authenticated pages (TopNav layout)
│   │   ├── sites/         # list + detail
│   │   ├── m/today/       # officer mobile
│   │   ├── dispatch/      # live job board
│   │   └── admin/reports/ # review queue
│   ├── api/
│   │   ├── auth/[...nextauth]/  # NextAuth endpoints
│   │   ├── admin/init/          # one-time admin bootstrap
│   │   └── submissions/         # /submit form POST handler
│   ├── login/             # login + LoginForm (Suspense-wrapped)
│   └── submit/            # PUBLIC officer report form
├── components/            # BrandLogo, TopNav, Providers
├── lib/                   # auth.ts, db.ts (Prisma singleton)
├── middleware.ts          # sign-in guard for pages, must stay in src/ — /submit is intentionally public
└── types/                 # next-auth.d.ts (session augmentation)
tailwind.config.ts         # brand tokens
```

## Current state — what works

- Login at `/login` with the admin user created via `/api/admin/init`
- Database schema applied (19 tables in Supabase)
- Empty Sites page renders at `/sites`
- Empty Dispatch board renders at `/dispatch`
- Empty admin review queue renders at `/admin/reports`
- `/submit` form renders publicly (officer can pick a site, but list is empty)

## What's NOT done yet

- **Real seed data not loaded**. The 485 sites, regions, keys, schedules from the importer's `import_out/*.csv` are still in the user's project folder at `Documents\Claude\Projects\1st Nationwide\import_out\` but haven't been imported. `prisma/seed.ts` reads them but has never run because the user doesn't have Node.js installed.
- **No partners seeded** (Nexus, Keyholding Co, Aegis, Orbis, Shurgard) — these need creating before partner-customer sites can be tagged.
- ~~**Daily Shurgard report email** — placeholder only.~~ **Done** — the daily report now auto-emails (PDF attached) via the `/reports` delivery panel + the `daily-client-report` cron; off by default until a recipient is set and `dailyReportOn` is switched on. The per-submission `ClientReport` model is still a stub. See [`docs/system/07-officer-reports-forms.md`](docs/system/07-officer-reports-forms.md).
- **/submit form** — works end-to-end; captures GPS (now surfaced as **proof of presence** with a geofence verdict on job details + `/presence`). Photo uploads + more per-type fields still via dynamic form templates.
- **Admin review/edit UI** — list page exists, but no detail/edit/approve action yet.
- **Site editing UI** — `/sites/new` and `/sites/[id]/edit` linked but not built.
- **Email ingest from partners (Nexus, Keyholding Co)** — alarm activation emails arrive at our inbox. No automation yet to parse them into `AlarmEvent` rows.
- **Officer pay tracking** — finance fields placeholder on `Job` (Stage 3).
- **Tech spec doc refresh** — at `Documents\Claude\Projects\1st Nationwide\1st_Nationwide_Ops_Technical_Spec.docx`, predates the operating-model changes. Should be rewritten before sharing externally.

## Immediate next steps (suggested order)

1. **Run the seed locally** to load the 485 sites — needs `npm install` + `npm run db:seed` from this folder. The CSVs are at `../../../Claude/Projects/1st Nationwide/import_out/` from the repo root.
2. **Create migration history** — replace `prisma db push` in build with `prisma migrate deploy`, generate the initial migration with `prisma migrate dev --name init`.
3. **Seed partners** — Nexus Security (BOTH), Keyholding Co (BOTH), Aegis (CUSTOMER), Orbis (CUSTOMER), Shurgard (CUSTOMER). Probably a small script in `prisma/seed.ts`.
4. **Build /sites/new + /sites/[id]/edit** so the admin can manage the list manually.
5. **Build the admin review detail page** at `/admin/reports/[id]` — show the submission, allow edits, approve → trigger ClientReport row.

## House rules

- Don't push without local typecheck passing (`npx tsc --noEmit`).
- Don't add `--accept-data-loss` to migrations once we have real data.
- Brand voice for any user-facing copy: clear, no jargon, no security industry clichés.
- The user is non-technical. When asking the user a question, give 2–4 concrete options rather than open-ended.
- GitHub Actions logs/artifacts are visible to anyone with repo access (the repo was public until Oct 2026). Portal-sync robots and import endpoints must never print client data (rows, sites, addresses, customer lists) to logs; captures upload only for the robot that failed (or a manual run), with 1-day retention, and never while the repo is public.
- The repo is private, so GitHub Actions minutes are capped (2,000/month on the free plan, each job rounded up to a whole minute). The partner syncs run about every 4 hours as ONE combined job (`partner-syncs.yml`; backup start times in between stop after a one-minute check when the syncs ran under 3 hours ago, or under 1 hour while the repo is public and minutes are free) to stay inside it — check the budget in `docs/system/13-crons.md` before adding a schedule or making a sync more frequent.
- The Claude connector (`/api/mcp`, see `docs/system/17-claude-connector.md`) is **read-only**, with three deliberate exceptions the owner chose, each an opt-in scope (admins only, ticked on the consent screen): `fastfield:link` adds two tools that change which shift a FastField report is on, as hand links recorded in the shift's history; `activity:officer` adds `set_activity_officer`, which changes who did a job, patrol visit or shift through `setActivityOfficer` (pay worked out again, an `officer_changed` history line); `activity:add` adds `add_static_shift` and `add_callout` (`lib/autoAdd.ts`), which record a shift that has ended or a callout, marked `autoAddedBy` and highlighted "Auto-added — check it" until someone checks it. Its tools must never select `AccessInstruction` (alarm/padlock/lockbox codes, entry steps), password/Telegram/duty-token fields, or give office staff money; use explicit `select`s and the `tools/common.ts` UK-date helpers. Adding any other write action is a deliberate product decision (new scope + consent wording), not a quiet extra tool.
- UI work follows Vercel's Web Interface Guidelines in `AGENTS.md` (accessibility, forms, focus states, touch targets, `Intl` dates/numbers, reduced motion, etc.). Run `/web-interface-guidelines <file>` to audit a page/component against them.
