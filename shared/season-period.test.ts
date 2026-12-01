import { describe, expect, it } from "vitest";
import { isDateWithinSeasonPeriod } from "./season-period";

describe("isDateWithinSeasonPeriod", () => {
  const season = { startedAt: "2026-09-01T12:00:00.000Z", endedAt: "2027-04-30T12:00:00.000Z" };

  it("includes the start and end calendar days", () => {
    expect(isDateWithinSeasonPeriod("2026-09-01", season)).toBe(true);
    expect(isDateWithinSeasonPeriod("2027-04-30T00:01:00.000Z", season)).toBe(true);
  });

  it("rejects days outside a closed season", () => {
    expect(isDateWithinSeasonPeriod("2026-08-31", season)).toBe(false);
    expect(isDateWithinSeasonPeriod("2027-05-01", season)).toBe(false);
  });

  it("allows dates after the start for an open season", () => {
    expect(isDateWithinSeasonPeriod("2028-01-01", { ...season, endedAt: null })).toBe(true);
  });

  it("rejects invalid date values", () => {
    expect(isDateWithinSeasonPeriod("not-a-date", season)).toBe(false);
  });
});
