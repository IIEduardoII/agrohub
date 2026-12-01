import type { OperationsReport, OperationsReportRow } from "./operations-report";
import type { ProductionReport } from "./production-report";

export function describeReportSource({ demo, online, cloud }: { demo: boolean; online: boolean; cloud: boolean }): string {
  if (demo) return "Demonstração local: dados sintéticos de exemplo, sem sincronização.";
  if (!online) return "Cópia local deste dispositivo, que pode incluir alterações ainda não sincronizadas. Sem consulta ao servidor.";
  if (cloud) return "Registros disponíveis neste dispositivo para o espaço atual, incluindo dados recebidos do provedor quando disponíveis.";
  return "Registros da fazenda selecionada disponíveis neste dispositivo, que podem incluir alterações ainda não sincronizadas.";
}

type OccurrenceReportCsvRecord = {
  id: string;
  fieldName: string;
  severity: string;
  phenology: string;
  symptoms: readonly string[];
  observedAt: string;
  latitude: number | null;
  longitude: number | null;
  syncStatus: string;
};

const operationStatusLabels: Record<OperationsReportRow["status"], string> = {
  open: "Em aberto",
  in_progress: "Em andamento",
  completed: "Concluída",
  planned: "Planejado",
  executed: "Aplicado",
};

function operationDateCriterion(row: OperationsReportRow): string {
  if (row.type === "task") return "prazo da tarefa";
  if (row.type === "task_completion") return "data de conclusão registrada";
  return row.status === "planned" ? "prazo do manejo" : "data de execução do manejo";
}

export function buildOccurrenceReportCsvRows(
  occurrences: readonly OccurrenceReportCsvRecord[],
  from: string,
  to: string,
  sourceDescription: string,
): unknown[][] {
  return [
    ["periodo_de", "periodo_ate", "origem_dos_dados", "criterio_de_data", "id", "talhao", "severidade", "fenologia", "sintomas", "observado_em", "latitude_graus_decimais", "longitude_graus_decimais", "status_sync"],
    ...occurrences.map(item => [
      from, to, sourceDescription, "data observada", item.id, item.fieldName, item.severity,
      item.phenology, item.symptoms.join(";"), item.observedAt, item.latitude ?? "", item.longitude ?? "", item.syncStatus,
    ]),
  ];
}

export function buildProductionReportCsvRows(
  report: ProductionReport,
  from: string,
  to: string,
  sourceDescription: string,
): unknown[][] {
  return [
    ["periodo_de", "periodo_ate", "origem_dos_dados", "criterio_de_data", "talhao", "safra_cultura", "colheitas_contagem", "producao_kg", "area_colhida_ha", "produtividade_kg_ha"],
    ...report.rows.map(row => [
      from, to, sourceDescription, "data registrada da colheita", row.fieldName, row.scopeLabel,
      row.harvestCount, row.quantityKg, row.areaHectares ?? "", row.productivityKgPerHectare ?? "",
    ]),
  ];
}

export function buildOperationsReportCsvRows(
  report: OperationsReport,
  from: string,
  to: string,
  sourceDescription: string,
): unknown[][] {
  return [
    ["periodo_de", "periodo_ate", "origem_dos_dados", "tipo", "criterio_de_data", "data_referencia", "talhao", "descricao", "status_ou_evento"],
    ...report.rows.map(row => [
      from, to, sourceDescription,
      row.type === "task" ? "Tarefa" : row.type === "task_completion" ? "Conclusão de tarefa" : "Manejo",
      operationDateCriterion(row), row.eventDate, row.fieldName, row.description, operationStatusLabels[row.status],
    ]),
  ];
}
