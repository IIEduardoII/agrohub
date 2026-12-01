import { describe, expect, it } from "vitest";
import { serializeCsvRows } from "./csv";
import { calculateFinanceReport } from "./finance-report";
import { buildFinanceReportCsvRows } from "./finance-report-csv";

const fields = [{ id: "field-1", name: "=Talhão Ipê", areaHectares: 10 }];
const seasons = [{ id: "season-1", fieldId: "field-1", name: "Safra 2026", crop: "Milho" }];

describe("financial report CSV", () => {
  it("exports the selected period, units, active source, and exact BRL values", () => {
    const report = calculateFinanceReport([
      { kind: "revenue", amountCents: 123456, occurredAt: "2026-11-02", fieldId: "field-1", seasonId: "season-1" },
      { kind: "expense", amountCents: 23456, occurredAt: "2026-11-02", fieldId: "field-1", seasonId: "season-1" },
      { kind: "expense", amountCents: 500, occurredAt: "2026-11-02", fieldId: "field-1", seasonId: "season-1", voidedAt: "2026-11-03" },
    ], fields, seasons, "2026-11-01", "2026-11-30");

    const rows = buildFinanceReportCsvRows(report, "2026-11-01", "2026-11-30", "Demonstração local.");

    expect(rows[0]).toContain("receitas_brl");
    expect(rows[0]).toContain("custo_brl_ha");
    expect(rows[0].slice(-3)).toEqual(["receita_brl_ha", "origem_dos_dados", "criterio_de_data"]);
    expect(rows[1].map(String)).toEqual([
      "2026-11-01", "2026-11-30", "Lançamentos ativos do período; Despesas gerais excluídas",
      "=Talhão Ipê", "Safra 2026 · Milho", "10", "1234.56", "234.56", "0.00", "234.56",
      "1000.00", "23.4560", "100.0000", "123.4560", "Demonstração local.", "data do lançamento",
    ]);
    expect(serializeCsvRows(rows)).toContain("\"'=Talhão Ipê\"");
  });

  it("labels the area allocation and retains the exact distributed total", () => {
    const report = calculateFinanceReport([
      { kind: "expense", amountCents: 101, occurredAt: "2026-11-02", fieldId: null },
    ], [
      { id: "field-1", name: "A", areaHectares: 1 },
      { id: "field-2", name: "B", areaHectares: 2 },
    ], [], "2026-11-01", "2026-11-30", "area");

    const rows = buildFinanceReportCsvRows(report, "2026-11-01", "2026-11-30", "Cópia local.");

    expect(rows.slice(1).map(row => String(row[8]))).toEqual(["0.34", "0.67"]);
    expect(rows.slice(1).map(row => row.slice(-3).map(String))).toEqual([
      ["0.0000", "Cópia local.", "data do lançamento"],
      ["0.0000", "Cópia local.", "data do lançamento"],
    ]);
    expect(rows.slice(1).map(row => row[2])).toEqual([
      "Lançamentos ativos do período; Rateio de despesas gerais por área cadastral selecionado",
      "Lançamentos ativos do período; Rateio de despesas gerais por área cadastral selecionado",
    ]);
  });

  it("serializes a loss and its value per hectare as numeric cells while escaping text", () => {
    const report = calculateFinanceReport([
      { kind: "expense", amountCents: 123456, occurredAt: "2026-11-02", fieldId: "field-1" },
    ], fields, seasons, "2026-11-01", "2026-11-30");
    const [, row] = serializeCsvRows(buildFinanceReportCsvRows(report, "", "", "Cópia local.")).split("\n");

    expect(row).toContain('"\'=Talhão Ipê"');
    expect(row).toContain(",-1234.56,123.4560,-123.4560,");
  });

  it("preserves the exact cents of a large negative total in the file", () => {
    const report = calculateFinanceReport([
      { kind: "expense", amountCents: Number.MAX_SAFE_INTEGER, occurredAt: "2026-11-02", fieldId: "field-1" },
    ], fields, seasons, "2026-11-01", "2026-11-30");
    const csv = serializeCsvRows(buildFinanceReportCsvRows(report, "", "", "Cópia local."));

    expect(csv).toContain(",-90071992547409.91,");
  });
});
