import { describe, expect, it } from "vitest";
import { calculateHarvestSummary } from "./harvest";

describe("harvest productivity", () => {
  it("calculates total production and productivity in kilograms per hectare", () => {
    expect(calculateHarvestSummary([
      { quantityKg: 4_200, areaHectares: 12 },
      { quantityKg: 2_800, areaHectares: 8 },
    ])).toEqual({ quantityKg: 7_000, areaHectares: 20, productivityKgPerHectare: 350 });
  });

  it("returns no productivity for records without a measured area", () => {
    expect(calculateHarvestSummary([{ quantityKg: 500, areaHectares: null }])).toEqual({
      quantityKg: 500, areaHectares: null, productivityKgPerHectare: null,
    });
  });

  it("rejects negative quantities and nonpositive measured areas", () => {
    expect(() => calculateHarvestSummary([{ quantityKg: -1, areaHectares: 1 }])).toThrow(RangeError);
    expect(() => calculateHarvestSummary([{ quantityKg: 1, areaHectares: 0 }])).toThrow(RangeError);
  });
});
