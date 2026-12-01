import { describe, expect, it } from "vitest";
import { serializeCsvRows } from "./csv";
import { buildOccurrenceReportCsvRows, buildOperationsReportCsvRows, buildProductionReportCsvRows, describeReportSource } from "./report-csv";
import type { OperationsReport } from "./operations-report";
import type { ProductionReport } from "./production-report";

const source = "Registros locais do servidor e alterações deste dispositivo";

describe("report CSV provenance, period semantics, and units", () => {
  it("identifies demo data before connectivity and labels authenticated offline data as a local copy", () => {
    expect(describeReportSource({ demo: true, online: false, cloud: false })).toContain("dados sintéticos");
    expect(describeReportSource({ demo: false, online: false, cloud: true })).toContain("Sem consulta ao servidor");
    expect(describeReportSource({ demo: false, online: true, cloud: false })).toContain("alterações ainda não sincronizadas");
    expect(describeReportSource({ demo: false, online: true, cloud: true })).toContain("espaço atual");
  });

  it("labels occurrence source, observed-date criterion, sync status, and coordinate units", () => {
    const rows = buildOccurrenceReportCsvRows([{
      id: "occ-1", fieldName: "Ipê", severity: "Alta", phenology: "V4", symptoms: ["manchas"],
      observedAt: "2026-11-02", latitude: -15.25, longitude: -47.5, syncStatus: "pending",
    }], "2026-11-01", "2026-11-30", source);

    expect(rows[0]).toEqual([
      "periodo_de", "periodo_ate", "origem_dos_dados", "criterio_de_data", "id", "talhao", "severidade",
      "fenologia", "sintomas", "observado_em", "latitude_graus_decimais", "longitude_graus_decimais", "status_sync",
    ]);
    expect(rows[1]).toContain(source);
    expect(rows[1]).toContain("data observada");
    expect(rows[1]).toContain(-15.25);
    expect(serializeCsvRows(rows)).toContain("latitude_graus_decimais");
  });

  it("labels production units and leaves measured productivity blank when unavailable", () => {
    const report: ProductionReport = {
      rows: [{ key: "field:f1", fieldId: "f1", fieldName: "Ipê", scopeLabel: "Safra não vinculada", harvestCount: 2,
        quantityKg: 800, areaHectares: null, productivityKgPerHectare: null }],
      unlinkedCount: 0, invalidAmountCount: 0, invalidAreaCount: 0, invalidDateCount: 0, mismatchedSeasonCount: 0, invalidRange: false,
    };
    const rows = buildProductionReportCsvRows(report, "2026-11-01", "2026-11-30", source);

    expect(rows[0]).toContain("producao_kg");
    expect(rows[0]).toContain("area_colhida_ha");
    expect(rows[0]).toContain("produtividade_kg_ha");
    expect(rows[1]).toContain(source);
    expect(rows[1]).toContain("data registrada da colheita");
    expect(rows[1]?.slice(-3)).toEqual([800, "", ""]);
  });

  it("distinguishes operation date rules for task deadlines, completion, and treatment execution", () => {
    const report: OperationsReport = {
      rows: [
        { type: "task", id: "task-1", fieldName: "Ipê", description: "Vistoriar", status: "open", eventDate: "2026-11-02" },
        { type: "task_completion", id: "task-2", fieldName: "Ipê", description: "Concluída", status: "completed", eventDate: "2026-11-03" },
        { type: "treatment", id: "treatment-1", fieldName: "Ipê", description: "Manejo", status: "executed", eventDate: "2026-11-04" },
      ], taskCounts: { open: 1, inProgress: 0, completed: 0 }, taskCompletionCount: 1, legacyCompletedWithoutDateCount: 0,
      treatmentCounts: { planned: 0, executed: 1 }, undatedTaskCount: 0, invalidDateCount: 0, unlinkedFieldCount: 0, invalidRange: false,
    };
    const rows = buildOperationsReportCsvRows(report, "2026-11-01", "2026-11-30", source);

    expect(rows[0]).toContain("origem_dos_dados");
    expect(rows[0]).toContain("criterio_de_data");
    expect(rows.slice(1).map(row => row?.[4])).toEqual([
      "prazo da tarefa", "data de conclusão registrada", "data de execução do manejo",
    ]);
    expect(rows.slice(1).every(row => row?.[2] === source)).toBe(true);
  });

  it("escapes a formula-like source string when serialized", () => {
    const rows = buildOccurrenceReportCsvRows([{
      id: "occ-1", fieldName: "Ipê", severity: "Baixa", phenology: "", symptoms: [],
      observedAt: "2026-11-02", latitude: null, longitude: null, syncStatus: "synced",
    }], "", "", "=origem local");
    expect(serializeCsvRows(rows)).toContain("'=origem local");
  });
});
