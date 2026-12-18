/**
 * The Claude connector's MCP server: read-only tools over the ops data, built
 * per request for the signed-in principal. Admin-only tools (finance,
 * compliance, customer/partner directory) aren't even listed for office
 * staff. The one exception to read-only: an admin who ticked "Also let
 * Claude change FastField shift links" when connecting (scope
 * `fastfield:link`) also gets the two FastField shift-link tools — nothing
 * else writes. Every call is written to McpToolCall (who, which tool, which
 * filters, ok/error, time) for the admin audit view.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { loadHiddenScope } from "@/lib/hiddenAccounts";
import { CONNECTOR_NAME, MCP_ADD_SCOPE, MCP_FASTFIELD_LINK_SCOPE, MCP_OFFICER_SCOPE } from "./config";
import { reviewCalloutOfficersTool, setActivityOfficerTool } from "./tools/officers";
import { addCalloutTool, addStaticShiftTool, reviewStaticShiftsTool } from "./tools/add";
import type { McpPrincipal } from "./oauth";
import {
  ACTIVITY_KINDS,
  getActivity,
  loadActivities,
} from "./tools/activities";
import { listAlarms } from "./tools/alarms";
import { reviewFastFieldReports } from "./tools/fastfield";
import { linkReportToShiftTool, reviewShiftRoundsTool, unlinkReportFromShiftTool } from "./tools/fastfieldShifts";
import { listAccounts } from "./tools/accounts";
import { getFinanceSummary, listInvoices } from "./tools/finance";
import { KEY_STATUSES, findKeys } from "./tools/keys";
import { getOperationsOverview } from "./tools/overview";
import { getCompliance, listOfficers } from "./tools/people";
import { SERVICE_TAGS, getSite, searchSites } from "./tools/sites";
import {
  STATUS_GROUP_KEYS,
  ToolInputError,
  clampLimit,
  matchCustomers,
  matchPartners,
  matchPeople,
  matchRegions,
  matchSites,
  resolveDayRange,
  ukToday,
  type ToolContext,
} from "./tools/common";

const VERSION = "1.0.0";

function instructions(isAdmin: boolean, canLink: boolean, canSetOfficer: boolean, canAdd: boolean): string {
  return [
    "Read-only access to the operations system of 1st Nationwide Security Services (UK): sites, scheduled patrols and VPIs, lock/unlocks, alarm responses, callouts, static guarding shifts, keys and officers" +
      (isAdmin ? ", plus officer compliance, customers/partners and finance." : "."),
    "Dates are UK calendar dates (YYYY-MM-DD, Europe/London); times are UK local with their UTC offset.",
    "Activity date filters always mean the date the work was SCHEDULED for, not when it was done.",
    "Records: 'job' = callout, alarm response, lock/unlock or other one-off work; 'patrol_visit' = a visit generated from a site's patrol/VPI schedule; 'shift' = a static guarding or dog handling shift.",
    "Name filters match part of a name; results say which names were matched. Alarm, padlock and lockbox codes, entry steps, passwords and duty links are never available here.",
    ...(canLink
      ? [
          "This connection may also change which shift a FastField report is on (link_fastfield_report_to_shift, unlink_fastfield_report_from_shift). Only do it when the user asks; check with review_shift_rounds first and say what you'll change. Each change is a hand link the robot leaves alone, recorded in the shift's history with the user's name and your reason.",
        ]
      : []),
    ...(canSetOfficer
      ? [
          "This connection may also change who did a job, patrol visit or shift (set_activity_officer) — put one of our officers on it or take them off. Only do it when the user asks; check with review_callout_officers or get_activity first and say what you'll change. The officer's pay for finished work is worked out again from their rates, and each change is recorded in the activity's history with the user's name and your reason.",
        ]
      : []),
    ...(canAdd
      ? [
          "This connection may also add a static guarding / dog handling shift that has ended (add_static_shift) or a callout (add_callout). Only do it when the user asks. For shifts, check review_static_shifts first (each site's usual pattern, and missing shifts with FastField rounds waiting); for callouts, check list_activities for one already there. Say what you'll add before adding it. Every morning at 9am the app itself adds the static shifts it's sure of (review_static_shifts says which), so add a shift only when the user confirms one the check left. What you add is marked \"Auto-added — check it\" in the app until someone checks it, nobody is notified, and each add is recorded in its history with the user's name and your reason. Never add a shift that hasn't ended.",
        ]
      : []),
    ...(canLink || canSetOfficer || canAdd ? ["Nothing else can be changed through this connection."] : []),
  ].join("\n");
}

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** The write tools (FastField shift links, who did a job): they change data
 *  (reversibly — a link can be moved or taken off, an officer changed back),
 *  only in this app. */
const CHANGES_RECORDS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

function textResult(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 1) }] };
}

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

const dateArg = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .describe("UK date, YYYY-MM-DD");

export async function buildMcpServer(principal: McpPrincipal): Promise<McpServer> {
  const isAdmin = principal.role === "ADMIN";
  // The write scopes, for admins who ticked them on the consent screen:
  // FastField shift links, and who did a job.
  const canLink = isAdmin && principal.scopes.includes(MCP_FASTFIELD_LINK_SCOPE);
  const canSetOfficer = isAdmin && principal.scopes.includes(MCP_OFFICER_SCOPE);
  const canAdd = isAdmin && principal.scopes.includes(MCP_ADD_SCOPE);
  const ctx: ToolContext = {
    principal,
    isAdmin,
    hidden: await loadHiddenScope(isAdmin),
    now: new Date(),
  };

  const server = new McpServer(
    { name: CONNECTOR_NAME, version: VERSION },
    { instructions: instructions(isAdmin, canLink, canSetOfficer, canAdd) },
  );

  /** Register a tool with audit logging and friendly errors. Read-only
   *  unless `writes` names its write scope: "fastfield_link" (the FastField
   *  shift-link tools, scope `fastfield:link`), "officer" (who did a job,
   *  scope `activity:officer`) or "add" (static shifts and callouts, scope
   *  `activity:add`) — then only registered for an admin whose connection
   *  has that scope. */
  function tool<Shape extends z.ZodRawShape>(
    name: string,
    meta: {
      title: string;
      description: string;
      input: Shape;
      adminOnly?: boolean;
      writes?: "fastfield_link" | "officer" | "add";
    },
    run: (args: z.objectOutputType<Shape, z.ZodTypeAny>) => Promise<unknown>,
  ) {
    if (meta.adminOnly && !isAdmin) return;
    if (meta.writes === "fastfield_link" && !canLink) return;
    if (meta.writes === "officer" && !canSetOfficer) return;
    if (meta.writes === "add" && !canAdd) return;
    server.registerTool(
      name,
      {
        title: meta.title,
        description: meta.description,
        inputSchema: meta.input,
        annotations: { title: meta.title, ...(meta.writes ? CHANGES_RECORDS : READ_ONLY) },
      },
      (async (args: z.objectOutputType<Shape, z.ZodTypeAny>) => {
        const started = Date.now();
        let ok = true;
        let error: string | undefined;
        try {
          return textResult(await run(args));
        } catch (e) {
          ok = false;
          if (e instanceof ToolInputError) {
            error = e.message;
            return errorResult(e.message);
          }
          error = e instanceof Error ? e.message.slice(0, 500) : "unknown error";
          console.error(`mcp tool ${name} failed`, error);
          return errorResult(
            "Something went wrong looking that up. Try again, or narrow the filters.",
          );
        } finally {
          await prisma.mcpToolCall
            .create({
              data: {
                grantId: principal.grantId,
                userId: principal.userId,
                tool: name,
                args: JSON.parse(JSON.stringify(args ?? {})),
                ok,
                error: error ?? null,
                durationMs: Date.now() - started,
              },
            })
            .catch((e) => console.error("mcp audit write failed", e instanceof Error ? e.message : e));
        }
      }) as never,
    );
  }

  // ── Operations ───────────────────────────────────────────────────────────

  tool(
    "get_operations_overview",
    {
      title: "Operations overview",
      description:
        "Snapshot of one UK day's work (default today): jobs, patrol visits and shifts scheduled that day by status. For today it also lists what's in progress now, unassigned jobs, overdue open jobs, reports awaiting review, open alarms from the last 24 hours with their response-time status, and officers on duty.",
      input: { date: dateArg.optional() },
    },
    (a) => getOperationsOverview(ctx, a),
  );

  tool(
    "list_activities",
    {
      title: "List activities",
      description:
        "Jobs, patrol visits and shifts scheduled within a UK date window (default today; up to 93 days), earliest first, with totals by status. Filter by site, customer, partner, officer or region (part of a name works), by kind and by status group. Each row says how many FastField reports are attached to it (fastfieldReports). Same data and rules as the Activities log in the app.",
      input: {
        from: dateArg.optional().describe("First UK day (YYYY-MM-DD). Default today."),
        to: dateArg.optional().describe("Last UK day, inclusive. Default = from."),
        site: z.string().optional().describe("Site code, name, postcode or id"),
        customer: z.string().optional().describe("Customer name (part is fine)"),
        partner: z.string().optional().describe("Partner name (part is fine)"),
        officer: z.string().optional().describe("Officer name (part is fine)"),
        region: z.string().optional().describe("Region name"),
        kinds: z
          .array(z.enum(ACTIVITY_KINDS))
          .optional()
          .describe(
            "Job kinds (ALARM_RESPONSE, PATROL, LOCK, UNLOCK, KEY_COLLECTION, KEY_DROPOFF, SURVEY, VPI, ADHOC), scheduled visits (VISIT_PATROL, VISIT_VPI) or shifts (STATIC_GUARDING_SHIFT, DOG_HANDLER_SHIFT)",
          ),
        status: z
          .array(z.enum(STATUS_GROUP_KEYS))
          .optional()
          .describe("Status groups: scheduled, in_progress, completed, missed, cancelled"),
        limit: z.number().int().min(1).max(200).optional().describe("Max rows (default 100)"),
      },
    },
    async (a) => {
      const today = ukToday(ctx.now);
      const range = resolveDayRange(a, { from: today, to: today }, 93);
      const [sites, customers, partners, officers, regions] = await Promise.all([
        a.site ? matchSites(a.site) : null,
        a.customer ? matchCustomers(a.customer) : null,
        a.partner ? matchPartners(a.partner) : null,
        a.officer ? matchPeople(a.officer) : null,
        a.region ? matchRegions(a.region) : null,
      ]);
      const res = await loadActivities(ctx, {
        from: range.fromDate,
        to: range.toDate,
        siteIds: sites?.ids,
        customerIds: customers?.ids,
        partnerIds: partners?.ids,
        officerIds: officers?.ids,
        regionIds: regions?.ids,
        kinds: a.kinds,
        statusGroups: a.status,
        limit: clampLimit(a.limit, 100, 200),
      });
      return {
        from: range.from,
        to: range.to,
        matched: {
          sites: sites?.names,
          customers: customers?.names,
          partners: partners?.names,
          officers: officers?.names,
          regions: regions?.names,
        },
        totals: res.totals,
        shown: res.rows.length,
        truncated: res.truncated,
        activities: res.rows,
      };
    },
  );

  tool(
    "get_activity",
    {
      title: "Get activity details",
      description:
        "Full details of one job, patrol visit or shift: times, officer, partner, notes, alarm details with response-time status, and GPS proof of presence against the site. Look it up by id (from list_activities / get_operations_overview, or an alarm id) or by a partner reference such as a Nexus LINK-… or Keyholding J… number.",
      input: {
        id: z.string().optional().describe("Activity or alarm id"),
        reference: z.string().optional().describe("Partner reference, e.g. LINK-123456 or J21634508"),
      },
    },
    (a) => getActivity(ctx, a),
  );

  tool(
    "list_alarms",
    {
      title: "List alarms",
      description:
        "Alarm activations received within a UK date window (default the last 7 days), newest first, with response-time performance: how many met the target (High 20, Medium 45, Low 90 minutes from receipt to officer on site), average response and breaches. Filter by site, customer, priority and open/closed.",
      input: {
        from: dateArg.optional(),
        to: dateArg.optional(),
        site: z.string().optional().describe("Site code, name, postcode or id"),
        customer: z.string().optional().describe("Customer name (part is fine)"),
        priority: z.enum(["HIGH", "MEDIUM", "LOW"]).optional(),
        state: z.enum(["open", "closed", "all"]).optional().describe("Default all"),
        limit: z.number().int().min(1).max(200).optional().describe("Max rows (default 50)"),
      },
    },
    (a) => listAlarms(ctx, { ...a, limit: clampLimit(a.limit, 50, 200) }),
  );

  // ── Sites & keys ─────────────────────────────────────────────────────────

  tool(
    "search_sites",
    {
      title: "Search sites",
      description:
        "Find sites by name, code, postcode, address, customer or partner name, and filter by customer, partner, region, service and active status. The query matches word by word in any order (\"Shurgard Harrow\" finds Shurgard's Harrow site). Returns address, services, risk level and DO NOT ENGAGE / health & safety flags.",
      input: {
        query: z
          .string()
          .optional()
          .describe("Words to match, any order: name, code, postcode, address, customer or partner name"),
        customer: z.string().optional(),
        partner: z.string().optional(),
        region: z.string().optional().describe("Exact region name"),
        service: z.enum(SERVICE_TAGS).optional(),
        status: z.enum(["active", "inactive", "all"]).optional().describe("Default active"),
        limit: z.number().int().min(1).max(200).optional().describe("Max rows (default 50)"),
      },
    },
    (a) => searchSites(ctx, { ...a, limit: clampLimit(a.limit, 50, 200) }),
  );

  tool(
    "get_site",
    {
      title: "Get site profile",
      description:
        "One site's profile: address, customer and contacts, partner, services, flags, patrol/VPI and lock/unlock schedules, key sets and who holds each key, the last 14 days' activity and the next 7 days' scheduled work. Never includes alarm, padlock or lockbox codes or entry steps.",
      input: {
        site: z.string().min(1).describe("Site code, name, postcode or id"),
      },
    },
    (a) => getSite(ctx, a),
  );

  tool(
    "find_keys",
    {
      title: "Find keys",
      description:
        "Search the key register: keys, fobs and padlocks by site, current holder (an officer's name, or 'office' for keys held by 1NW), status or label, with each key's latest handover. Key notes are never shown, so codes kept with a key stay out.",
      input: {
        site: z.string().optional().describe("Site code, name, postcode or id"),
        holder: z.string().optional().describe("Officer name, or 'office'"),
        status: z.enum(KEY_STATUSES).optional(),
        query: z.string().optional().describe("Key label, key number or site name"),
        limit: z.number().int().min(1).max(200).optional().describe("Max rows (default 50)"),
      },
    },
    (a) => findKeys(ctx, { ...a, limit: clampLimit(a.limit, 50, 200) }),
  );

  // ── People ───────────────────────────────────────────────────────────────

  tool(
    "list_officers",
    {
      title: "List officers",
      description:
        "Officers (or office staff) with region, phone, on-duty status, last seen time and SIA licence expiry status. Filter by name, region, status and role.",
      input: {
        name: z.string().optional(),
        region: z.string().optional(),
        status: z.enum(["active", "on_duty", "inactive", "all"]).optional().describe("Default active"),
        role: z.enum(["officer", "office", "all"]).optional().describe("Default officer"),
        limit: z.number().int().min(1).max(300).optional().describe("Max rows (default 100)"),
      },
    },
    (a) => listOfficers(ctx, { ...a, limit: clampLimit(a.limit, 100, 300) }),
  );

  tool(
    "get_compliance",
    {
      title: "Officer compliance",
      description:
        "The compliance register: SIA licence, right to work, DBS and training certificates for each officer and office user, marked expired, expiring within 30 days, missing or valid. Defaults to people needing attention.",
      adminOnly: true,
      input: {
        show: z
          .enum(["needs_attention", "expired", "expiring", "missing", "all"])
          .optional()
          .describe("Default needs_attention"),
        name: z.string().optional(),
      },
    },
    (a) => getCompliance(ctx, a),
  );

  tool(
    "list_accounts",
    {
      title: "Customers and partners",
      description:
        "The customer and partner directory: contacts (name, role, phone, email), number of sites, contract dates, and for partners whether they work for us, we work for them, or both.",
      adminOnly: true,
      input: {
        kind: z.enum(["customers", "partners", "both"]).optional().describe("Default both"),
        name: z.string().optional().describe("Part of the account name"),
        includeInactive: z.boolean().optional(),
      },
    },
    (a) => listAccounts(ctx, a),
  );

  // ── FastField (admin) ────────────────────────────────────────────────────

  tool(
    "review_fastfield",
    {
      title: "Review FastField matching",
      description:
        "FastField reports filed in a UK date window (default the last 30 days): how many the robot linked or created, how many were linked or created by hand, set aside, and still waiting. For each waiting report the robot still tries by itself (form set to On, not taken off its activity; newest first): what the robot would do with it now under the current rules (a dry run — nothing changes), the site the officer typed and the site matched, and the work recorded at that site within 24 hours (or, with no site, the nearest site to the phone's GPS). No report answers.",
      adminOnly: true,
      input: {
        from: dateArg.optional(),
        to: dateArg.optional(),
        limit: z.number().int().min(1).max(150).optional().describe("Waiting reports to check (default 60)"),
      },
    },
    (a) => reviewFastFieldReports(ctx, { ...a, limit: clampLimit(a.limit, 60, 150) }),
  );

  tool(
    "review_shift_rounds",
    {
      title: "Review FastField reports on shifts",
      description:
        "Static / dog-handler shifts that started in a UK date window (default the last 7 days; up to 31), each with the FastField reports linked to it, checked against the rules: does the report's TYPED time fit the shift (with the 30-minute allowance either side), is it at the shift's site, does it name the shift's officer, and what would the robot's rules do with it (keep / move to another shift there it fits / take off; the robot itself never touches a hand link). Also lists waiting reports at the site whose typed time fits the shift. By default only shifts with something to look at; onlyProblems=false lists all. Ids are full, for the link tools. No report answers.",
      adminOnly: true,
      input: {
        from: dateArg.optional().describe("First UK day the shifts start on (YYYY-MM-DD). Default 6 days ago."),
        to: dateArg.optional().describe("Last UK day (YYYY-MM-DD). Default today."),
        site: z.string().max(120).optional().describe("Part of a site's name, its code or postcode."),
        onlyProblems: z.boolean().optional().describe("Only shifts with something to look at (default true)."),
        limit: z.number().int().min(1).max(200).optional().describe("Shifts to list (default 60)"),
      },
    },
    (a) => reviewShiftRoundsTool(ctx, { ...a, limit: clampLimit(a.limit, 60, 200) }),
  );

  tool(
    "link_fastfield_report_to_shift",
    {
      title: "Put a FastField report on a shift",
      description:
        "Put a FastField report on a static / dog-handler shift — moving it off the shift it's on, if any. It's a hand link: the robot leaves it there, even outside the shift's time. Recorded in the shift's history with the user's name and the reason. Not for a report on a job or patrol visit (change those in the app). Only when the user asks; check with review_shift_rounds first.",
      adminOnly: true,
      writes: "fastfield_link",
      input: {
        reportId: z.string().describe("The report's full id (review_shift_rounds reportId)."),
        shiftId: z.string().describe("The shift's full id (review_shift_rounds shiftId)."),
        reason: z.string().min(3).max(300).describe("Why, in a few words — kept in the shift's history."),
      },
    },
    (a) => linkReportToShiftTool(ctx, a),
  );

  tool(
    "unlink_fastfield_report_from_shift",
    {
      title: "Take a FastField report off its shift",
      description:
        "Take a FastField report off the shift it's on. Its patrol round on the shift goes, and the report waits in Needs linking (Admin → FastField); the robot won't link it again — a person (or link_fastfield_report_to_shift) does. Recorded in the shift's history with the user's name and the reason. Only when the user asks.",
      adminOnly: true,
      writes: "fastfield_link",
      input: {
        reportId: z.string().describe("The report's full id (review_shift_rounds reportId)."),
        reason: z.string().min(3).max(300).describe("Why, in a few words — kept in the shift's history."),
      },
    },
    (a) => unlinkReportFromShiftTool(ctx, a),
  );

  // ── Who did what ─────────────────────────────────────────────────────────

  tool(
    "review_callout_officers",
    {
      title: "Check callouts are on the right officer",
      description:
        "Jobs (callouts, alarm responses, lock-ups, unlocks…) scheduled in a UK date window (default the last 7 days; up to 31) and done or under way, each checked the way the daily check does: the officer's own report on it first; else whoever usually does the site (its jobs over the last 120 days, or its postcode area's when it has few) and was on the rota (North / South Mobile) then; else the one officer who does most of it. A job on the company account (1st Nationwide Security) counts as having no officer — it isn't a person. Says the officer it's on, the one expected and why, who was on the rota, and who usually does the site. By default only jobs with no officer or one that looks wrong; onlyProblems=false lists all. Work a partner handled isn't included. No money.",
      input: {
        from: dateArg.optional().describe("First UK day the jobs are scheduled on (YYYY-MM-DD). Default 6 days ago."),
        to: dateArg.optional().describe("Last UK day (YYYY-MM-DD). Default today."),
        site: z.string().max(120).optional().describe("Part of a site's name, its code or postcode."),
        onlyProblems: z.boolean().optional().describe("Only jobs with no officer or one that looks wrong (default true)."),
        limit: z.number().int().min(1).max(300).optional().describe("Jobs to list (default 80)"),
      },
    },
    (a) => reviewCalloutOfficersTool(ctx, { ...a, limit: clampLimit(a.limit, 80, 300) }),
  );

  tool(
    "set_activity_officer",
    {
      title: "Change who did a job, patrol or shift",
      description:
        "Put one of our officers on a job, patrol visit or shift as the one who did it — replacing whoever is on it — or take them off (officer: \"none\"). For finished work their pay for it is worked out again from their rates (the customer's bill isn't touched). Recorded in its history with the user's name and the reason. Not for work a partner handled, or cancelled work. Only when the user asks; check with review_callout_officers or get_activity first.",
      adminOnly: true,
      writes: "officer",
      input: {
        id: z.string().optional().describe("The job's, patrol visit's or shift's full id."),
        reference: z.string().max(60).optional().describe("Or a partner reference: LINK-123456, J21634508."),
        officer: z.string().min(2).max(120).describe("The officer's name (or part of it, if it fits only one), their id, or \"none\"."),
        reason: z.string().min(3).max(300).describe("Why, in a few words — kept in the history."),
      },
    },
    (a) => setActivityOfficerTool(ctx, a),
  );

  // ── Static shifts and callouts: review (read) and add (scope activity:add) ──

  const ukDateTimeArg = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Use YYYY-MM-DDTHH:MM (UK time)")
    .describe("UK local date and time, YYYY-MM-DDTHH:MM");

  tool(
    "review_static_shifts",
    {
      title: "Static shifts: usual pattern and missing ones",
      description:
        "Static guarding nights in a UK date window (default the last 7 days, at most 31) that the guard's FastField rounds show were worked but that have no shift: for each, the shift to add (the site's usual times for that day, stretched to cover the rounds), the rounds waiting, the guard names typed on them and the officer the site's shifts are usually on — and whether the app's own 9am check adds it by itself (it adds the ones it's sure of every morning, marked \"Auto-added — check it\") or why not. Also each site's usual pattern and the nights it expects with no shift and no rounds (probably not guarded). Only sites with something missing are listed unless you name a site. No money.",
      input: {
        from: dateArg.optional().describe("First UK day (YYYY-MM-DD). Default 6 days ago."),
        to: dateArg.optional().describe("Last UK day (YYYY-MM-DD). Default today."),
        site: z.string().max(120).optional().describe("Part of a site's name, its code or postcode."),
      },
    },
    (a) => reviewStaticShiftsTool(ctx, a),
  );

  tool(
    "add_static_shift",
    {
      title: "Add a static shift that has ended",
      description:
        "Record a static guarding (or dog handling) shift that has ended, as the office does with \"Record a completed shift\": worked from start to end, billed and its officer paid. It's marked \"Auto-added — check it\" in the app until someone checks it (or records the shift by hand, which replaces it), nobody is notified, and it's recorded in its history with the user's name and your reason. Refused if it hasn't ended, is over 24 hours, is more than 31 days ago, or another shift at the site overlaps it (unless the user confirms a second shift alongside: alongsideExisting). Waiting FastField rounds at the site in that time link to it within about 5 minutes. Only when the user asks; check review_static_shifts first and say what you'll add.",
      adminOnly: true,
      writes: "add",
      input: {
        site: z.string().min(2).max(120).describe("The site: its name, code or postcode — it must point to one site."),
        start: ukDateTimeArg.describe("When the shift started, UK local: YYYY-MM-DDTHH:MM"),
        end: ukDateTimeArg.describe("When it ended, UK local: YYYY-MM-DDTHH:MM"),
        officer: z.string().min(2).max(120).describe("The officer's name (or part of it, if it fits only one), their id, or \"none\"."),
        type: z.enum(["static_guarding", "dog_handling"]).optional().describe("Default static_guarding."),
        reason: z.string().min(3).max(300).describe("Why, in a few words — kept in the history."),
        alongsideExisting: z
          .boolean()
          .optional()
          .describe("Only when the user confirms it's a second shift alongside one already there."),
      },
    },
    (a) => addStaticShiftTool(ctx, a),
  );

  tool(
    "add_callout",
    {
      title: "Add a callout",
      description:
        "Add a callout at a site: an alarm response, lock-up, unlock, patrol, VPI or ad hoc job. done=true (the default): recorded as the office does with \"Record a callout\" — attended from `when` to `finished` (or just `when`), billed and its officer paid. done=false: left open for `when` (assigned when an officer is given). It's marked \"Auto-added — check it\" in the app until someone checks it, nobody is notified (no alarm alerts or texts), and it's recorded in its history with the user's name and your reason. Refused when something like it is already at the site around then — the reply lists it — unless the user confirms it's a different one (evenIfSimilar). Only when the user asks; say what you'll add first.",
      adminOnly: true,
      writes: "add",
      input: {
        site: z.string().min(2).max(120).describe("The site: its name, code or postcode — it must point to one site."),
        type: z.enum(["alarm_response", "lock", "unlock", "patrol", "vpi", "ad_hoc"]),
        label: z.string().max(120).optional().describe("The kind as the office names it, e.g. \"Intruder alarm\" or \"Customer unable to exit\"."),
        when: ukDateTimeArg.describe("When it started / was attended (or is due, if not done), UK local: YYYY-MM-DDTHH:MM"),
        finished: ukDateTimeArg.optional().describe("When it finished, if done (UK local)."),
        done: z.boolean().optional().describe("Default true: it has been done."),
        officer: z.string().min(2).max(120).describe("The officer's name (or part of it, if it fits only one), their id, or \"none\"."),
        notes: z.string().max(2000).optional().describe("What happened, in plain words."),
        reason: z.string().min(3).max(300).describe("Why it's being added, in a few words — kept in the history."),
        evenIfSimilar: z
          .boolean()
          .optional()
          .describe("Only when the user confirms it isn't the similar one already there."),
      },
    },
    (a) => addCalloutTool(ctx, a),
  );

  // ── Finance (admin) ──────────────────────────────────────────────────────

  tool(
    "get_finance_summary",
    {
      title: "Finance summary",
      description:
        "Management P&L for a UK date window (default this month to date) against the previous period of the same length: revenue, officer pay (pay for work done, standing pay — rota shifts and retainers — and pay adjustments, each shown), subcontractor charges, gross profit, overheads and net profit (ex VAT, by scheduled date), revenue by service, and money owed to us with ageing and the biggest balances.",
      adminOnly: true,
      input: {
        from: dateArg.optional(),
        to: dateArg.optional(),
      },
    },
    (a) => getFinanceSummary(ctx, a),
  );

  tool(
    "list_invoices",
    {
      title: "List invoices",
      description:
        "Invoices by status: outstanding (sent, not fully paid, after credit notes), overdue, draft, sent, paid, void or all — with balances and days overdue for outstanding ones. Filter by customer.",
      adminOnly: true,
      input: {
        status: z
          .enum(["outstanding", "overdue", "draft", "sent", "paid", "void", "all"])
          .optional()
          .describe("Default outstanding"),
        customer: z.string().optional(),
        limit: z.number().int().min(1).max(200).optional().describe("Max rows (default 50)"),
      },
    },
    (a) => listInvoices(ctx, { ...a, limit: clampLimit(a.limit, 50, 200) }),
  );

  return server;
}
