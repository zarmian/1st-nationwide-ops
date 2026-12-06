import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { accrueMonthly } from "./standingPay";

const at = (s: string) => new Date(s);

describe("accrueMonthly", () => {
  it("is the whole amount for a whole past month", () => {
    expect(accrueMonthly(1500, at("2026-11-01T00:00:00Z"), at("2026-11-30T23:59:59Z"), at("2026-12-06T12:00:00Z"))).toEqual({
      amount: 1500,
      days: 30,
    });
  });

  it("adds day by day up to today in the current month", () => {
    // 6 of December's 31 days.
    expect(accrueMonthly(3100, at("2026-12-01T00:00:00Z"), at("2026-12-31T23:59:59Z"), at("2026-12-06T12:00:00Z"))).toEqual({
      amount: 600,
      days: 6,
    });
  });

  it("splits a window across months by each month's own days", () => {
    // 1 day of November (30 days) + 2 of December (31 days).
    const r = accrueMonthly(3000, at("2026-11-30T00:00:00Z"), at("2026-12-02T23:59:59Z"), at("2027-01-10T00:00:00Z"));
    expect(r.days).toBe(3);
    expect(r.amount).toBe(Math.round((3000 / 30 + (2 * 3000) / 31) * 100) / 100);
  });

  it("uses UK days, so a BST evening counts on its own day", () => {
    // 23:30 UK on 31 May (BST) is 22:30 UTC — still 31 May.
    expect(accrueMonthly(3100, at("2026-05-31T00:00:00+01:00"), at("2026-05-31T23:30:00+01:00"), at("2026-06-10T00:00:00Z"))).toEqual({
      amount: 100,
      days: 1,
    });
  });

  it("is nothing for a window that hasn't started, or no retainer", () => {
    expect(accrueMonthly(1500, at("2026-12-10T00:00:00Z"), at("2026-12-31T23:59:59Z"), at("2026-12-06T12:00:00Z"))).toEqual({
      amount: 0,
      days: 0,
    });
    expect(accrueMonthly(0, at("2026-11-01T00:00:00Z"), at("2026-11-30T23:59:59Z"), at("2026-12-06T12:00:00Z")).amount).toBe(0);
  });
});
