export type HarvestMeasurement = { quantityKg: number; areaHectares: number | null };
export type HarvestSummary = { quantityKg: number; areaHectares: number | null; productivityKgPerHectare: number | null };

/** Computes measured totals; productivity is withheld if any record lacks its measured area. */
export function calculateHarvestSummary(records: readonly HarvestMeasurement[]): HarvestSummary {
  if (records.some(record => !Number.isFinite(record.quantityKg) || record.quantityKg < 0 ||
    (record.areaHectares !== null && (!Number.isFinite(record.areaHectares) || record.areaHectares <= 0)))) {
    throw new RangeError("Produção e área devem ser medidas positivas.");
  }
  const quantityKg = records.reduce((total, record) => total + record.quantityKg, 0);
  const area = records.every(record => record.areaHectares !== null)
    ? records.reduce((total, record) => total + (record.areaHectares ?? 0), 0)
    : null;
  return {
    quantityKg,
    areaHectares: area,
    productivityKgPerHectare: area && area > 0 ? quantityKg / area : null,
  };
}
