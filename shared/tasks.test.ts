import { describe, expect, it } from "vitest";
import { generateTaskDueDates } from "./tasks";

describe("task recurrence", () => {
  it("keeps a monthly series anchored at the starting day through short months", () => {
    expect(generateTaskDueDates("2026-01-31T12:00:00.000Z", "monthly", 3)).toEqual([
      "2026-01-31T12:00:00.000Z", "2026-02-28T12:00:00.000Z", "2026-03-31T12:00:00.000Z",
    ]);
  });

  it("supports leap-year dates and fixed weekly intervals", () => {
    expect(generateTaskDueDates("2024-01-31T12:00:00.000Z", "monthly", 3)).toEqual([
      "2024-01-31T12:00:00.000Z", "2024-02-29T12:00:00.000Z", "2024-03-31T12:00:00.000Z",
    ]);
    expect(generateTaskDueDates("2026-11-10T12:00:00.000Z", "weekly", 3)).toEqual([
      "2026-11-10T12:00:00.000Z", "2026-11-17T12:00:00.000Z", "2026-11-24T12:00:00.000Z",
    ]);
  });

  it("rejects invalid counts and horizons longer than a year", () => {
    expect(() => generateTaskDueDates("2026-01-01T12:00:00.000Z", "weekly", 1)).toThrow("entre 2 e 52");
    expect(() => generateTaskDueDates("2026-01-01T12:00:00.000Z", "monthly", 52)).toThrow("365 dias");
  });
});
