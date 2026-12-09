/**
 * Backup timer for the partner syncs (the owner's choice, Dec 2026).
 *
 * GitHub runs scheduled workflows on a best-effort basis and was skipping most
 * of their start times — gaps of 10–17 hours with no sync (1–8 Dec 2026). The
 * app's own Vercel cron is reliable, so every hour (cron sync-kick) this looks
 * at GitHub's record of the runs and, when a sync is overdue, starts it the
 * way "Run workflow" does (workflow_dispatch — a run started by hand always
 * syncs):
 *
 *   - partner-syncs.yml (Nexus, Keyholding, FastField): overdue when the last
 *     run that really synced (its "Nexus callouts" step ran) started 4½+ hours
 *     ago. Normally they sync about every 4 hours.
 *   - nexus-sync.yml (the daily Nexus site and rate list): overdue 26+ hours
 *     after the last run started.
 *
 * Never while a run of it is queued or going, and never within 3 hours of a
 * run started by hand or by this timer — so a run that keeps failing early
 * isn't restarted every hour, using up Actions minutes. It only makes up runs
 * GitHub skipped, so the syncs stay about as often as planned (see the minutes
 * budget in docs/system/13-crons.md).
 *
 * Needs GITHUB_SYNC_TOKEN: a fine-grained GitHub token for this repository
 * with "Actions: Read and write". Without it the timer does nothing. The token
 * is never logged; failures are logged by status code only.
 */

export const SYNC_REPO = "zarmian/1st-nationwide-ops";
const API = "https://api.github.com";
const HOUR_MS = 60 * 60 * 1000;
/** No new start within this long of a run started by hand or by the timer. */
export const RECENT_DISPATCH_MS = 3 * HOUR_MS;

export type KickTarget = {
  workflow: string;
  /** Overdue once the last real sync is this old. */
  staleAfterMs: number;
  /** The step that shows a run really synced (backup starts can stop before
   *  it); null when every run syncs. */
  syncStep: string | null;
};

export const KICK_TARGETS: KickTarget[] = [
  { workflow: "partner-syncs.yml", staleAfterMs: 4.5 * HOUR_MS, syncStep: "Nexus callouts" },
  { workflow: "nexus-sync.yml", staleAfterMs: 26 * HOUR_MS, syncStep: null },
];

export type RunInfo = {
  id: number;
  event: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  run_started_at?: string | null;
};

const GOING = new Set(["queued", "in_progress", "waiting", "requested", "pending"]);

export type KickDecision = { kick: boolean; why: string };

/** Whether to start the workflow now. Pure. */
export function decideKick(
  runs: RunInfo[],
  lastSyncAt: Date | null,
  now: Date,
  staleAfterMs: number,
): KickDecision {
  if (runs.some((r) => GOING.has(r.status))) return { kick: false, why: "a run is going" };
  if (lastSyncAt && now.getTime() - lastSyncAt.getTime() < staleAfterMs) {
    return { kick: false, why: "synced recently" };
  }
  const recentHandStart = runs.some(
    (r) => r.event === "workflow_dispatch" && now.getTime() - new Date(r.created_at).getTime() < RECENT_DISPATCH_MS,
  );
  if (recentHandStart) return { kick: false, why: "started by hand or by the timer under 3 hours ago" };
  return { kick: true, why: lastSyncAt ? "overdue" : "no recent sync found" };
}

/** When the given step started in a run's jobs (null when it was skipped or missing). Pure. */
export function stepStartedAt(
  jobs: { steps?: { name: string; conclusion: string | null; started_at: string | null }[] }[],
  stepName: string,
): Date | null {
  for (const j of jobs) {
    for (const s of j.steps ?? []) {
      if (s.name === stepName && s.conclusion !== "skipped" && s.started_at) return new Date(s.started_at);
    }
  }
  return null;
}

type Fetch = typeof fetch;

async function gh(fetchFn: Fetch, token: string, path: string, init: RequestInit = {}): Promise<Response> {
  return fetchFn(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "1nw-ops-sync-timer",
      ...(init.headers ?? {}),
    },
    cache: "no-store",
  });
}

export type KickResult = { workflow: string; kicked: boolean; why: string; status?: number };

/** Check one workflow and start it if it's overdue. Never throws. */
export async function kickIfOverdue(
  target: KickTarget,
  token: string,
  now: Date = new Date(),
  fetchFn: Fetch = fetch,
): Promise<KickResult> {
  const base = `/repos/${SYNC_REPO}/actions/workflows/${target.workflow}`;
  try {
    const res = await gh(fetchFn, token, `${base}/runs?per_page=12`);
    if (!res.ok) return { workflow: target.workflow, kicked: false, why: "couldn't read the runs", status: res.status };
    const runs = ((await res.json()) as { workflow_runs?: RunInfo[] }).workflow_runs ?? [];

    let lastSyncAt: Date | null = null;
    if (target.syncStep) {
      // The latest finished run that really synced (a backup start can stop
      // before the syncs), as the workflow's own check does.
      const finished = runs.filter((r) => r.status === "completed" && (r.conclusion === "success" || r.conclusion === "failure"));
      for (const r of finished.slice(0, 6)) {
        const jr = await gh(fetchFn, token, `/repos/${SYNC_REPO}/actions/runs/${r.id}/jobs`);
        // Not knowing when they last synced is no reason to start them.
        if (!jr.ok) return { workflow: target.workflow, kicked: false, why: "couldn't read a run", status: jr.status };
        const jobs = ((await jr.json()) as { jobs?: Parameters<typeof stepStartedAt>[0] }).jobs ?? [];
        lastSyncAt = stepStartedAt(jobs, target.syncStep);
        if (lastSyncAt) break;
      }
    } else {
      const started = runs.map((r) => r.run_started_at ?? r.created_at).filter(Boolean);
      lastSyncAt = started.length ? new Date(started.sort().reverse()[0]!) : null;
    }

    const d = decideKick(runs, lastSyncAt, now, target.staleAfterMs);
    if (!d.kick) return { workflow: target.workflow, kicked: false, why: d.why };
    const kick = await gh(fetchFn, token, `${base}/dispatches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main" }),
    });
    if (kick.status !== 204) {
      return { workflow: target.workflow, kicked: false, why: "GitHub refused the start", status: kick.status };
    }
    return { workflow: target.workflow, kicked: true, why: d.why };
  } catch (e) {
    return { workflow: target.workflow, kicked: false, why: e instanceof Error ? e.name : "error" };
  }
}

/** Whether the backup timer is set up (the token is there — never its value). */
export function syncTimerConfigured(): boolean {
  return Boolean(process.env.GITHUB_SYNC_TOKEN?.trim());
}
