import { describe, expect, it } from "vitest";
import { calculateProductionReport } from "./production-report";

const fields = [{ id: "field-a", name: "Ipê" }, { id: "field-b", name: "Vereda" }];
const seasons = [
  { id: "season-a", fieldId: "field-a", name: "Safra 26/27", crop: "Soja" },
  { id: "season-b", fieldId: "field-b", name: "Safra 26/27", crop: "Milho" },
];

describe("calculateProductionReport", () => {
  it("filters inclusive dates and calculates productivity from measured harvested area", () => {
    const report = calculateProductionReport([
      { fieldId: "field-a", seasonId: "season-a", harvestedAt: "2026-11-01", quantityKg: 4_200, areaHectares: 12 },
      { fieldId: "field-a", seasonId: "season-a", harvestedAt: "2026-11-03", quantityKg: 2_800, areaHectares: 8 },
      { fieldId: "field-a", seasonId: "season-a", harvestedAt: "2026-11-04", quantityKg: 99_000, areaHectares: 10 },
    ], fields, seasons, "2026-11-01", "2026-11-03");

    expect(report.rows).toEqual([{
      key: "season:season-a",
      fieldId: "field-a",
      fieldName: "Ipê",
      scopeLabel: "Safra 26/27 · Soja",
      harvestCount: 2,
      quantityKg: 7_000,
      areaHectares: 20,
      productivityKgPerHectare: 350,
    }]);
    expect(report.invalidRange).toBe(false);
  });

  it("withholds productivity when any harvest lacks area and falls back from an incompatible season", () => {
    const report = calculateProductionReport([
      { fieldId: "field-a", seasonId: "season-b", harvestedAt: "2026-11-02", quantityKg: 500, areaHectares: null },
      { fieldId: "field-a", seasonId: "season-b", harvestedAt: "2026-11-02", quantityKg: 300, areaHectares: 2 },
    ], fields, seasons, "", "");

    expect(report.rows).toEqual([{
      key: "field:field-a",
      fieldId: "field-a",
      fieldName: "Ipê",
      scopeLabel: "Safra não vinculada",
      harvestCount: 2,
      quantityKg: 800,
      areaHectares: null,
      productivityKgPerHectare: null,
    }]);
    expect(report.mismatchedSeasonCount).toBe(2);
  });

  it("counts unlinked, invalid, and impossible-date harvests without fabricating totals", () => {
    const report = calculateProductionReport([
      { fieldId: "missing", seasonId: "season-a", harvestedAt: "2026-11-02", quantityKg: 50, areaHectares: 1 },
      { fieldId: "field-a", seasonId: "season-a", harvestedAt: "2026-11-02", quantityKg: -1, areaHectares: 1 },
      { fieldId: "field-a", seasonId: "season-a", harvestedAt: "2026-11-02", quantityKg: 50, areaHectares: 0 },
      { fieldId: "field-a", seasonId: "season-a", harvestedAt: "2026-02-30", quantityKg: 50, areaHectares: 1 },
    ], fields, seasons, "2026-11-01", "2026-11-03");

    expect(report).toMatchObject({ rows: [], unlinkedCount: 1, invalidAmountCount: 1, invalidAreaCount: 1, invalidDateCount: 1 });
  });

  it("returns no rows for an inverted range", () => {
    const report = calculateProductionReport([
      { fieldId: "field-a", seasonId: "season-a", harvestedAt: "2026-11-02", quantityKg: 100, areaHectares: 1 },
    ], fields, seasons, "2026-11-03", "2026-11-01");
    expect(report).toMatchObject({ rows: [], invalidRange: true });
  });
});
