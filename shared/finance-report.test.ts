import { describe, expect, it } from "vitest";
import { calculateFinanceReport, isWithinReportPeriod, reportDayKey } from "./finance-report";

const fields = [
  { id: "field-a", name: "Ipê", areaHectares: 4 },
  { id: "field-b", name: "Vereda", areaHectares: 0 },
];
const seasons = [
  { id: "season-a", fieldId: "field-a", name: "Safra 26/27", crop: "Soja" },
  { id: "season-b", fieldId: "field-b", name: "Safra 26/27", crop: "Milho" },
];

describe("report period filtering", () => {
  it("includes both boundary dates and accepts date-only values", () => {
    expect(isWithinReportPeriod("2026-11-01", "2026-11-01", "2026-11-03")).toBe(true);
    expect(isWithinReportPeriod("2026-11-03", "2026-11-01", "2026-11-03")).toBe(true);
    expect(isWithinReportPeriod("2026-11-04", "2026-11-01", "2026-11-03")).toBe(false);
    expect(isWithinReportPeriod(undefined, "2026-11-01", "2026-11-03")).toBe(false);
  });

  it("normalizes valid timestamps and rejects malformed dates", () => {
    expect(reportDayKey("2026-11-11")).toBe("2026-11-11");
    expect(reportDayKey("not-a-date")).toBe("");
    expect(reportDayKey("2026-02-30")).toBe("");
  });

  it("rejects an inverted date range", () => {
    expect(isWithinReportPeriod("2026-11-02", "2026-11-03", "2026-11-01")).toBe(false);
    expect(calculateFinanceReport([], fields, seasons, "2026-11-03", "2026-11-01")).toMatchObject({ invalidRange: true, rows: [] });
  });
});

describe("calculateFinanceReport", () => {
  it("groups linked entries by matching season and falls back to field when season does not belong", () => {
    const report = calculateFinanceReport([
      { kind: "revenue", amountCents: 100_000, occurredAt: "2026-11-01", fieldId: "field-a", seasonId: "season-a" },
      { kind: "expense", amountCents: 25_000, occurredAt: "2026-11-03", fieldId: "field-a", seasonId: "season-a" },
      { kind: "revenue", amountCents: 10_000, occurredAt: "2026-11-02", fieldId: "field-a", seasonId: "season-b" },
      { kind: "expense", amountCents: 99_000, occurredAt: "2026-10-31", fieldId: "field-a", seasonId: "season-a" },
      { kind: "expense", amountCents: 7_000, occurredAt: "2026-11-02", fieldId: "field-a", seasonId: null, voidedAt: "2026-11-04" },
    ], fields, seasons, "2026-11-01", "2026-11-03");

    expect(report.invalidRange).toBe(false);
    expect(report.mismatchedSeasonCount).toBe(1);
    expect(report.rows.find(row => row.key === "field:field-a")).toMatchObject({
        key: "field:field-a",
        scopeLabel: "Sem safra vinculada",
        revenueCents: 10_000,
        revenueCentsPerHectare: 2_500,
        expenseCents: 0,
        balanceCents: 10_000,
        balanceCentsPerHectare: 2_500,
      });
    expect(report.rows.find(row => row.key === "season:season-a")).toMatchObject({
        key: "season:season-a",
        scopeLabel: "Safra 26/27 · Soja",
        revenueCents: 100_000,
        revenueCentsPerHectare: 25_000,
        expenseCents: 25_000,
        expenseCentsPerHectare: 6_250,
        balanceCents: 75_000,
        balanceCentsPerHectare: 18_750,
      });
  });

  it("keeps zero-area totals but does not invent per-hectare values", () => {
    const report = calculateFinanceReport([
      { kind: "expense", amountCents: 5_000, occurredAt: "2026-11-02", fieldId: "field-b" },
    ], fields, seasons, "2026-11-01", "2026-11-03");

    expect(report.rows[0]).toMatchObject({
      expenseCents: 5_000,
      revenueCentsPerHectare: null,
      expenseCentsPerHectare: null,
      balanceCentsPerHectare: null,
    });
  });

  it("counts farm-level entries separately and excludes invalid cent amounts and dates", () => {
    const report = calculateFinanceReport([
      { kind: "expense", amountCents: 1_000, occurredAt: "2026-11-02", fieldId: null },
      { kind: "revenue", amountCents: 0, occurredAt: "2026-11-02", fieldId: "field-a" },
      { kind: "expense", amountCents: Number.MAX_SAFE_INTEGER + 1, occurredAt: "2026-11-02", fieldId: "field-a" },
      { kind: "expense", amountCents: 100, occurredAt: "2026-02-30", fieldId: "field-a" },
    ], fields, seasons, "2026-11-01", "2026-11-03");

    expect(report).toMatchObject({ unlinkedCount: 1, invalidAmountCount: 2, invalidDateCount: 1, rows: [] });
  });

  it("does not overflow integer cents when combining a report row", () => {
    const report = calculateFinanceReport([
      { kind: "revenue", amountCents: Number.MAX_SAFE_INTEGER, occurredAt: "2026-11-02", fieldId: "field-a" },
      { kind: "revenue", amountCents: 1, occurredAt: "2026-11-02", fieldId: "field-a" },
    ], fields, seasons, "2026-11-01", "2026-11-03");

    expect(report).toMatchObject({ invalidAmountCount: 1 });
    expect(report.rows[0]?.revenueCents).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("returns an empty report for an empty period", () => {
    expect(calculateFinanceReport([], fields, seasons, "2026-11-01", "2026-11-03")).toMatchObject({
      rows: [], allocationMode: "exclude", unlinkedCount: 0, allocatedExpenseCount: 0,
      allocatedExpenseCents: 0, unallocatedExpenseCount: 0, unallocatedExpenseCents: 0,
      invalidAmountCount: 0, invalidDateCount: 0, mismatchedSeasonCount: 0, invalidRange: false,
    });
  });

  it("keeps unlinked expenses excluded by default and never allocates unlinked revenue", () => {
    const report = calculateFinanceReport([
      { kind: "expense", amountCents: 101, occurredAt: "2026-11-02", fieldId: null },
      { kind: "revenue", amountCents: 900, occurredAt: "2026-11-02", fieldId: null },
    ], fields, seasons, "2026-11-01", "2026-11-03");

    expect(report).toMatchObject({
      allocationMode: "exclude", unlinkedCount: 2, allocatedExpenseCount: 0,
      allocatedExpenseCents: 0, unallocatedExpenseCount: 1, unallocatedExpenseCents: 101,
    });
    expect(report.rows).toEqual([]);
  });

  it("allocates farm-level expenses by area and preserves every cent", () => {
    const report = calculateFinanceReport([
      { kind: "expense", amountCents: 101, occurredAt: "2026-11-02", fieldId: null },
      { kind: "expense", amountCents: 1, occurredAt: "2026-11-02", fieldId: null },
      { kind: "revenue", amountCents: 900, occurredAt: "2026-11-02", fieldId: null },
    ], [
      { id: "field-a", name: "Ipê", areaHectares: 1 },
      { id: "field-b", name: "Vereda", areaHectares: 3 },
    ], [], "2026-11-01", "2026-11-03", "area");

    expect(report).toMatchObject({
      allocationMode: "area", unlinkedCount: 3, allocatedExpenseCount: 2,
      allocatedExpenseCents: 102, unallocatedExpenseCount: 0, unallocatedExpenseCents: 0,
    });
    expect(report.rows.map(row => [row.fieldId, row.allocatedExpenseCents])).toEqual([
      ["field-a", 25], ["field-b", 77],
    ]);
    expect(report.rows.reduce((sum, row) => sum + row.expenseCents, 0)).toBe(102);
  });

  it("breaks equal remainder ties by field ID, independent of field order", () => {
    const entry = [{ kind: "expense" as const, amountCents: 1, occurredAt: "2026-11-02", fieldId: null }];
    const first = calculateFinanceReport(entry, [
      { id: "b", name: "B", areaHectares: 1 }, { id: "a", name: "A", areaHectares: 1 },
    ], [], "2026-11-01", "2026-11-03", "area");

    expect(first.rows).toHaveLength(1);
    expect(first.rows[0]).toMatchObject({ fieldId: "a", allocatedExpenseCents: 1 });
  });

  it("does not allocate when any cadastral area is missing or invalid", () => {
    const entry = [{ kind: "expense" as const, amountCents: 200, occurredAt: "2026-11-02", fieldId: null }];
    const report = calculateFinanceReport(entry, fields, seasons, "2026-11-01", "2026-11-03", "area");

    expect(report).toMatchObject({
      allocatedExpenseCount: 0, allocatedExpenseCents: 0,
      unallocatedExpenseCount: 1, unallocatedExpenseCents: 200,
    });
    expect(report.rows).toEqual([]);
  });

  it("does not spread an entry that has a stale field reference", () => {
    const report = calculateFinanceReport([
      { kind: "expense", amountCents: 200, occurredAt: "2026-11-02", fieldId: "deleted-field" },
    ], [{ id: "field-a", name: "Ipê", areaHectares: 2 }], [], "2026-11-01", "2026-11-03", "area");

    expect(report).toMatchObject({
      unlinkedCount: 1, allocatedExpenseCount: 0, allocatedExpenseCents: 0,
      unallocatedExpenseCount: 1, unallocatedExpenseCents: 200,
    });
  });

  it("does not allocate voided or out-of-period indirect expenses", () => {
    const report = calculateFinanceReport([
      { kind: "expense", amountCents: 100, occurredAt: "2026-11-02", fieldId: null, voidedAt: "2026-11-03" },
      { kind: "expense", amountCents: 200, occurredAt: "2026-10-31", fieldId: null },
      { kind: "expense", amountCents: 300, occurredAt: "2026-11-02", fieldId: null },
    ], [{ id: "field-a", name: "Ipê", areaHectares: 2 }], [], "2026-11-01", "2026-11-03", "area");

    expect(report).toMatchObject({ allocatedExpenseCount: 1, allocatedExpenseCents: 300 });
    expect(report.rows[0]).toMatchObject({ allocatedExpenseCents: 300, expenseCents: 300 });
  });

  it("leaves a whole farm expense unallocated when the report total would exceed safe cents", () => {
    const report = calculateFinanceReport([
      { kind: "expense", amountCents: Number.MAX_SAFE_INTEGER, occurredAt: "2026-11-02", fieldId: null },
      { kind: "expense", amountCents: Number.MAX_SAFE_INTEGER, occurredAt: "2026-11-02", fieldId: null },
    ], [
      { id: "field-a", name: "Ipê", areaHectares: 1 },
      { id: "field-b", name: "Vereda", areaHectares: 1 },
    ], [], "2026-11-01", "2026-11-03", "area");

    expect(report).toMatchObject({
      allocatedExpenseCount: 1,
      allocatedExpenseCents: Number.MAX_SAFE_INTEGER,
      unallocatedExpenseCount: 1,
      unallocatedExpenseCents: Number.MAX_SAFE_INTEGER,
      invalidAmountCount: 1,
    });
    expect(report.rows.reduce((sum, row) => sum + row.expenseCents, 0)).toBe(Number.MAX_SAFE_INTEGER);
    expect(report.rows.every(row => Number.isSafeInteger(row.expenseCents))).toBe(true);
  });

  it("does not partially apply an area expense that would overflow a field total", () => {
    const report = calculateFinanceReport([
      { kind: "expense", amountCents: Number.MAX_SAFE_INTEGER - 1, occurredAt: "2026-11-02", fieldId: "field-a" },
      { kind: "expense", amountCents: 4, occurredAt: "2026-11-02", fieldId: null },
    ], [
      { id: "field-a", name: "Ipê", areaHectares: 1 },
      { id: "field-b", name: "Vereda", areaHectares: 1 },
    ], [], "2026-11-01", "2026-11-03", "area");

    expect(report).toMatchObject({
      allocatedExpenseCount: 0,
      allocatedExpenseCents: 0,
      unallocatedExpenseCount: 1,
      unallocatedExpenseCents: 4,
      invalidAmountCount: 1,
    });
    expect(report.rows.find(row => row.fieldId === "field-a")).toMatchObject({
      directExpenseCents: Number.MAX_SAFE_INTEGER - 1,
      allocatedExpenseCents: 0,
      expenseCents: Number.MAX_SAFE_INTEGER - 1,
    });
    expect(report.rows.every(row => Number.isSafeInteger(row.expenseCents))).toBe(true);
  });
});
