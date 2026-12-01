import { CsvDecimal } from "./csv";
import type { FinanceReport } from "./finance-report";

function centsAsBrl(cents: number): CsvDecimal {
  const amount = BigInt(cents);
  const absolute = amount < 0n ? -amount : amount;
  return new CsvDecimal(`${amount < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`);
}

function centsPerHectareAsBrl(value: number | null): CsvDecimal | "" {
  return value === null || !Number.isFinite(value) ? "" : new CsvDecimal((value / 100).toFixed(4));
}

/** Produces machine-readable financial report rows with explicit units and calculation source. */
export function buildFinanceReportCsvRows(report: FinanceReport, from: string, to: string, sourceDescription: string): (string | CsvDecimal)[][] {
  const allocationSource = report.allocationMode === "area"
    ? "Rateio de despesas gerais por área cadastral selecionado"
    : "Despesas gerais excluídas";
  return [
    [
      "periodo_de", "periodo_ate", "fonte", "talhao", "safra_cultura", "area_cadastrada_ha",
      "receitas_brl", "despesas_vinculadas_brl", "despesas_rateadas_brl", "despesas_totais_brl",
      "saldo_brl", "custo_brl_ha", "saldo_brl_ha",
      "receita_brl_ha", "origem_dos_dados", "criterio_de_data",
    ],
    ...report.rows.map(row => [
      from,
      to,
      `Lançamentos ativos do período; ${allocationSource}`,
      row.fieldName,
      row.scopeLabel,
      Number.isFinite(row.areaHectares) ? new CsvDecimal(String(row.areaHectares)) : "",
      centsAsBrl(row.revenueCents),
      centsAsBrl(row.directExpenseCents),
      centsAsBrl(row.allocatedExpenseCents),
      centsAsBrl(row.expenseCents),
      centsAsBrl(row.balanceCents),
      centsPerHectareAsBrl(row.expenseCentsPerHectare),
      centsPerHectareAsBrl(row.balanceCentsPerHectare),
      centsPerHectareAsBrl(row.revenueCentsPerHectare),
      sourceDescription,
      "data do lançamento",
    ]),
  ];
}
