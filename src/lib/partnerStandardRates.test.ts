import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { pickStandardRates, type RateGroup } from "./partnerStandardRates";

const g = (service: string, amount: number, count: number, unit = "PER_VISIT"): RateGroup => ({
  service: service as RateGroup["service"],
  amount,
  currency: "GBP",
  unit: unit as RateGroup["unit"],
  count,
  sampleId: `${service}-${amount}`,
});

describe("pickStandardRates", () => {
  it("takes the rate most of the partner's sites have, per service", () => {
    const r = pickStandardRates([
      g("ALARM_RESPONSE", 25.36, 40),
      g("ALARM_RESPONSE", 24.32, 9),
      g("VPI", 10.35, 12),
      g("STATIC_GUARDING", 18.5, 6, "PER_HOUR"),
    ]);
    expect(r.map((x) => [x.service, Number(x.amount), x.unit, x.sites, x.of])).toEqual([
      ["ALARM_RESPONSE", 25.36, "PER_VISIT", 40, 49],
      ["STATIC_GUARDING", 18.5, "PER_HOUR", 6, 6],
      ["VPI", 10.35, "PER_VISIT", 12, 12],
    ]);
    expect(r[0].id).toBe("ALARM_RESPONSE-25.36");
  });

  it("gives a tie to the lower amount", () => {
    const [r] = pickStandardRates([g("LOCKUP", 18, 5), g("LOCKUP", 17.08, 5)]);
    expect(Number(r.amount)).toBe(17.08);
  });

  it("has no standard for a service too few sites price", () => {
    expect(pickStandardRates([g("ADHOC", 25.36, 3), g("ADHOC", 30, 1)])).toEqual([]);
    expect(pickStandardRates([g("ADHOC", 25.36, 3)], 2)).toHaveLength(1);
  });
});
