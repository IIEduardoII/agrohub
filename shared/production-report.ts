import { isReportRangeValid, reportDayKey } from "./finance-report";

export type ProductionReportHarvest = {
  quantityKg: number;
  areaHectares: number | null;
  harvestedAt: string;
  fieldId: string;
  seasonId: string;
};

export type ProductionReportField = { id: string; name: string };
export type ProductionReportSeason = { id: string; fieldId: string; name: string; crop: string };
export type ProductionReportRow = {
  key: string;
  fieldId: string;
  fieldName: string;
  scopeLabel: string;
  harvestCount: number;
  quantityKg: number;
  areaHectares: number | null;
  productivityKgPerHectare: number | null;
};
export type ProductionReport = {
  rows: ProductionReportRow[];
  unlinkedCount: number;
  invalidAmountCount: number;
  invalidAreaCount: number;
  invalidDateCount: number;
  mismatchedSeasonCount: number;
  invalidRange: boolean;
};

/** Aggregates recorded harvests; productivity uses only measured harvested area. */
export function calculateProductionReport(
  harvests: readonly ProductionReportHarvest[],
  fields: readonly ProductionReportField[],
  seasons: readonly ProductionReportSeason[],
  from: string,
  to: string,
): ProductionReport {
  const invalidRange = !isReportRangeValid(from, to);
  const rows = new Map<string, ProductionReportRow & { measuredAreaTotal: number; measuredAreaCount: number }>();
  let unlinkedCount = 0;
  let invalidAmountCount = 0;
  let invalidAreaCount = 0;
  let invalidDateCount = 0;
  let mismatchedSeasonCount = 0;
  if (invalidRange) return { rows: [], unlinkedCount, invalidAmountCount, invalidAreaCount, invalidDateCount, mismatchedSeasonCount, invalidRange };

  for (const harvest of harvests) {
    const day = reportDayKey(harvest.harvestedAt);
    if (!day) {
      invalidDateCount += 1;
      continue;
    }
    if ((from && day < from) || (to && day > to)) continue;
    if (!Number.isFinite(harvest.quantityKg) || harvest.quantityKg < 0) {
      invalidAmountCount += 1;
      continue;
    }
    if (harvest.areaHectares !== null && (!Number.isFinite(harvest.areaHectares) || harvest.areaHectares <= 0)) {
      invalidAreaCount += 1;
      continue;
    }

    const field = fields.find(item => item.id === harvest.fieldId);
    if (!field) {
      unlinkedCount += 1;
      continue;
    }
    const linkedSeason = seasons.find(item => item.id === harvest.seasonId);
    const season = linkedSeason?.fieldId === field.id ? linkedSeason : undefined;
    if (harvest.seasonId && !season) mismatchedSeasonCount += 1;

    const key = season ? `season:${season.id}` : `field:${field.id}`;
    const row = rows.get(key) ?? {
      key,
      fieldId: field.id,
      fieldName: field.name,
      scopeLabel: season ? `${season.name} · ${season.crop}` : "Safra não vinculada",
      harvestCount: 0,
      quantityKg: 0,
      areaHectares: null,
      productivityKgPerHectare: null,
      measuredAreaTotal: 0,
      measuredAreaCount: 0,
    };
    const quantityKg = row.quantityKg + harvest.quantityKg;
    const measuredAreaTotal = row.measuredAreaTotal + (harvest.areaHectares ?? 0);
    if (!Number.isFinite(quantityKg)) {
      invalidAmountCount += 1;
      continue;
    }
    if (!Number.isFinite(measuredAreaTotal)) {
      invalidAreaCount += 1;
      continue;
    }
    row.harvestCount += 1;
    row.quantityKg = quantityKg;
    row.measuredAreaTotal = measuredAreaTotal;
    if (harvest.areaHectares !== null) row.measuredAreaCount += 1;
    row.areaHectares = row.measuredAreaCount === row.harvestCount ? row.measuredAreaTotal : null;
    row.productivityKgPerHectare = row.areaHectares ? row.quantityKg / row.areaHectares : null;
    rows.set(key, row);
  }

  return {
    rows: [...rows.values()].map(({ measuredAreaTotal: _area, measuredAreaCount: _count, ...row }) => row),
    unlinkedCount,
    invalidAmountCount,
    invalidAreaCount,
    invalidDateCount,
    mismatchedSeasonCount,
    invalidRange,
  };
}
