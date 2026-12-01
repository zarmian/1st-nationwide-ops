# 1st Nationwide Ops — System Documentation

Complete, module-by-module documentation of the platform, written so it can be understood, extended, or **rebuilt better**. This is the architecture reference; the setup checklists live one level up in [`../prod-setup.md`](../prod-setup.md) and [`../whatsapp-setup.md`](../whatsapp-setup.md).

Start with the **[Overview](./00-overview.md)** — especially §3 (the three-mode operating model), which is the concept most likely to be misunderstood in a rebuild.

## How these docs are organised

Every module doc follows the same shape, so you can skim consistently:

> **Purpose & scope → Data model → Key files → Core flows → Business rules & invariants → Entry points (actions/routes/crons) → Extension points & gotchas**

## Contents

| # | Doc | Covers |
|---|---|---|
| 00 | [Overview](./00-overview.md) | What it is, tech stack, architecture, the 3-mode operating model, roles, where to start. |
| 01 | [Data Model](./01-data-model.md) | The models and enums (61 + 45), grouped by domain; relationships; migration workflow. |
| 02 | [Access, Auth & Roles](./02-access-auth-roles.md) | NextAuth, the 5 roles, middleware, layout and page-guard gating, rate limiting, duty tokens, admin bootstrap. |
| 03 | [Sites, Customers & Regions](./03-sites-customers-regions.md) | The site register, customers/contacts, access instructions, import & geocoding. |
| 04 | [Keys](./04-keys.md) | Keys, key sets, movements, holders, encrypted access codes. |
| 05 | [Patrols, Shifts & Rota](./05-patrols-shifts-rota.md) | Recurring patrol/lock-unlock schedules → materialised visits/jobs; guarding shifts + hourly checks; the mobile patrol rota (North 24 h, South day/night). |
| 06 | [Dispatch, Jobs & Alarms](./06-dispatch-jobs-alarms.md) | The universal `Job` lifecycle, callouts (dispatcher + bot), alarms. |
| 07 | [Officer Reports & Forms](./07-officer-reports-forms.md) | The public `/submit` flow, dynamic form templates/blueprints, the review queue, client reports, the weekly site report (FastField reports by day, one PDF). |
| 08 | [Partners](./08-partners.md) | The three relationship modes in depth; partner officers, portal, rates. |
| 09 | [Finance: Billing, Rates & Pay](./09-finance-billing-pay.md) | Rate cards + overrides, per-activity billing snapshot, officer pay, payroll, P&L. |
| 10 | [Notifications](./10-notifications.md) | The unified queue → WhatsApp / SMS / Telegram broadcast; domain events; drainers; dedup. |
| 11 | [Telegram Bot](./11-telegram-bot.md) | Conversational dispatch assistant: AI intent router, tools, draft/confirm, linking. |
| 12 | [Integrations & Webhooks](./12-integrations-webhooks.md) | bOnline calls, geocoding, blob uploads, search, live location/map. |
| 13 | [Crons](./13-crons.md) | Every scheduled route: schedule, purpose, side effects. |
| 14 | [Conventions & UI System](./14-conventions-and-ui.md) | Dates/money, activity attribution, server-action pattern, UI primitives, a11y, testing. |
| 15 | [Deployment & Operations](./15-deployment-and-ops.md) | Build pipeline, env vars, migrations, bootstrap, seeding, runbook. |
| 16 | [Officer Compliance & Vetting](./16-officer-compliance.md) | SIA/RTW/DBS + training certs, the `/compliance` register, expiry status, the weekly alert cron. |
| 17 | [Claude Connector (MCP)](./17-claude-connector.md) | Connecting Claude to the system: the MCP server at `/api/mcp` (read-only, plus two opt-in admin scopes: FastField shift links, and who did a job, patrol or shift), the built-in OAuth server (Claude-only, PKCE, hashed tokens), the tools, `/admin/claude`. |
| 18 | [FastField Reports](./18-fastfield.md) | The FastField robot: officers' FastField reports matched by their typed times to their site (postcode, name, GPS) and to the static shift or activity they're about, attached (billed, paid), Shurgard jobs created; the 5-minute shift check and put-back; linking and unlinking by hand on `/admin/fastfield`. |
| 19 | [Daily Check](./19-daily-check.md) | The morning check: duplicates (e.g. our patrol + the Nexus stub for it), work with no report, FastField reports that don't fit, incidents Claude finds in the reports, late syncs, callouts on the wrong officer (filling in the officer when the report or rota says who) — emailed, history on `/admin/daily-check`. |
| 20 | [Client Dashboard](./20-client-dashboard.md) | The customer's own read-only `/client` view — activities with charges and officer reports, daily report and invoice downloads — signed in with a one-time emailed link for their email domain (Shurgard first); admin domains, people, block and preview. |

## Suggested reading order for a rebuild

1. **[00 Overview](./00-overview.md)** → **[01 Data Model](./01-data-model.md)** → **[08 Partners](./08-partners.md)** — the load-bearing structure and the subtle business logic.
2. **[14 Conventions](./14-conventions-and-ui.md)** — the rules that keep the rebuild from drifting (timezones, attribution, money).
3. The domain you're touching: [06 Jobs](./06-dispatch-jobs-alarms.md), [05 Scheduling](./05-patrols-shifts-rota.md), [09 Finance](./09-finance-billing-pay.md), [07 Forms](./07-officer-reports-forms.md), …
4. The plumbing: [02 Auth](./02-access-auth-roles.md), [10 Notifications](./10-notifications.md), [13 Crons](./13-crons.md), [15 Deployment](./15-deployment-and-ops.md).

> **Tip:** `src/lib/*.test.ts` are the executable specification of the business rules — read them alongside these docs. Where a doc and the code disagree, the code (and its tests) win; please fix the doc.
