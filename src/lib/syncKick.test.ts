import { describe, expect, it, vi } from "vitest";
import { KICK_TARGETS, decideKick, kickIfOverdue, stepStartedAt, type RunInfo } from "./syncKick";

const now = new Date("2026-12-08T14:20:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
const run = (over: Partial<RunInfo>): RunInfo => ({
  id: 1,
  event: "schedule",
  status: "completed",
  conclusion: "success",
  created_at: hoursAgo(5),
  ...over,
});
const STALE = 4.5 * 3_600_000;

describe("decideKick", () => {
  it("starts the syncs when the last real sync is 4½ hours old or more", () => {
    expect(decideKick([run({})], new Date(hoursAgo(5)), now, STALE)).toEqual({ kick: true, why: "overdue" });
  });

  it("leaves them when they synced recently", () => {
    expect(decideKick([run({})], new Date(hoursAgo(2)), now, STALE).kick).toBe(false);
  });

  it("never starts one while a run is queued or going", () => {
    for (const status of ["queued", "in_progress", "waiting"]) {
      expect(decideKick([run({ status, conclusion: null })], new Date(hoursAgo(9)), now, STALE)).toEqual({
        kick: false,
        why: "a run is going",
      });
    }
  });

  it("waits 3 hours after a run started by hand or by the timer", () => {
    const recent = run({ event: "workflow_dispatch", created_at: hoursAgo(1), conclusion: "failure" });
    expect(decideKick([recent], new Date(hoursAgo(9)), now, STALE).kick).toBe(false);
    const older = run({ event: "workflow_dispatch", created_at: hoursAgo(4) });
    expect(decideKick([older], new Date(hoursAgo(9)), now, STALE).kick).toBe(true);
  });

  it("starts them when no sync is on record", () => {
    expect(decideKick([], null, now, STALE)).toEqual({ kick: true, why: "no recent sync found" });
  });
});

describe("stepStartedAt", () => {
  it("finds the step that really ran, not a skipped one", () => {
    const jobs = [
      {
        steps: [
          { name: "Check when the syncs last ran", conclusion: "success", started_at: hoursAgo(5) },
          { name: "Nexus callouts", conclusion: "skipped", started_at: hoursAgo(5) },
        ],
      },
    ];
    expect(stepStartedAt(jobs, "Nexus callouts")).toBeNull();
    jobs[0].steps[1].conclusion = "success";
    expect(stepStartedAt(jobs, "Nexus callouts")?.toISOString()).toBe(hoursAgo(5));
  });
});

describe("kickIfOverdue", () => {
  const partner = KICK_TARGETS.find((t) => t.workflow === "partner-syncs.yml")!;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it("reads the runs, finds the last real sync and starts the workflow on main", async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined });
      if (url.endsWith("/runs?per_page=12")) {
        return json({
          workflow_runs: [
            run({ id: 2, created_at: hoursAgo(5) }), // a backup start that stopped early
            run({ id: 1, created_at: hoursAgo(7) }),
          ],
        });
      }
      if (url.includes("/runs/2/jobs")) return json({ jobs: [{ steps: [{ name: "Nexus callouts", conclusion: "skipped", started_at: hoursAgo(5) }] }] });
      if (url.includes("/runs/1/jobs")) return json({ jobs: [{ steps: [{ name: "Nexus callouts", conclusion: "success", started_at: hoursAgo(7) }] }] });
      if (url.endsWith("/dispatches")) return new Response(null, { status: 204 });
      return json({}, 404);
    });
    const r = await kickIfOverdue(partner, "test-token", now, fetchFn as unknown as typeof fetch);
    expect(r).toEqual({ workflow: "partner-syncs.yml", kicked: true, why: "overdue" });
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url).toBe("https://api.github.com/repos/zarmian/1st-nationwide-ops/actions/workflows/partner-syncs.yml/dispatches");
    expect(JSON.parse(post.body!)).toEqual({ ref: "main" });
    const auth = (fetchFn.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(auth.Authorization).toBe("Bearer test-token");
  });

  it("doesn't start anything when GitHub can't be read", async () => {
    const methods: string[] = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      methods.push(init?.method ?? "GET");
      return url.endsWith("/runs?per_page=12") ? json({ workflow_runs: [run({ id: 3 })] }) : json({ message: "Bad credentials" }, 401);
    });
    const r = await kickIfOverdue(partner, "test-token", now, fetchFn as unknown as typeof fetch);
    expect(r).toMatchObject({ kicked: false, status: 401 });
    expect(methods).not.toContain("POST");
  });

  it("starts the Nexus site sync after 26 hours without one", async () => {
    const nexus = KICK_TARGETS.find((t) => t.workflow === "nexus-sync.yml")!;
    const fetchFn = vi.fn(async (url: string) =>
      url.endsWith("/dispatches")
        ? new Response(null, { status: 204 })
        : json({ workflow_runs: [run({ id: 9, created_at: hoursAgo(27), run_started_at: hoursAgo(27) })] }),
    );
    expect((await kickIfOverdue(nexus, "t", now, fetchFn as unknown as typeof fetch)).kicked).toBe(true);
    const fresh = vi.fn(async () => json({ workflow_runs: [run({ id: 9, created_at: hoursAgo(20), run_started_at: hoursAgo(20) })] }));
    expect((await kickIfOverdue(nexus, "t", now, fresh as unknown as typeof fetch)).kicked).toBe(false);
  });
});
