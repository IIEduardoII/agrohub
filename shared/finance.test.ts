import { describe, expect, it } from "vitest";
import { calculateFinanceSummary } from "./finance";

describe("calculateFinanceSummary", () => {
  it("sums revenue, expenses, net, receivables and payables in cents", () => {
    expect(calculateFinanceSummary([
      { kind: "revenue", amountCents: 125_075, settledAt: "2026-11-01T12:00:00.000Z" },
      { kind: "revenue", amountCents: 20_000, settledAt: null },
      { kind: "expense", amountCents: 45_099, settledAt: "2026-11-03T12:00:00.000Z" },
      { kind: "expense", amountCents: 8_500, settledAt: null },
    ])).toEqual({
      revenueCents: 145_075,
      expenseCents: 53_599,
      netCents: 91_476,
      receivablesCents: 20_000,
      payablesCents: 8_500,
    });
  });

  it("returns zero totals for an empty list", () => {
    expect(calculateFinanceSummary([])).toEqual({ revenueCents: 0, expenseCents: 0, netCents: 0, receivablesCents: 0, payablesCents: 0 });
  });

  it("excludes voided entries from balances without removing their history", () => {
    expect(calculateFinanceSummary([
      { kind: "revenue", amountCents: 99_999, settledAt: null, voidedAt: "2026-11-11T12:00:00.000Z" },
      { kind: "expense", amountCents: 5_000, settledAt: null },
    ])).toEqual({ revenueCents: 0, expenseCents: 5_000, netCents: -5_000, receivablesCents: 0, payablesCents: 5_000 });
  });

  it("rejects negative, fractional and unsafe amounts", () => {
    for (const amountCents of [-1, 1.2, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => calculateFinanceSummary([{ kind: "expense", amountCents, settledAt: null }])).toThrow(RangeError);
    }
  });
});
