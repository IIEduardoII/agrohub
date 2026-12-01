import { describe, expect, it } from "vitest";
import { calculateOperationsReport } from "./operations-report";

const fields = [{ id: "field-a", name: "Ipê" }];

describe("calculateOperationsReport", () => {
  it("filters tasks by due date, counts current statuses, and reports tasks without a deadline separately", () => {
    const report = calculateOperationsReport([
      { id: "t1", fieldId: "field-a", title: "Inspecionar", dueAt: "2026-11-01", status: "open" },
      { id: "t2", fieldId: "field-a", title: "Aplicar", dueAt: "2026-11-03", status: "in_progress" },
      { id: "t3", fieldId: "field-a", title: "Registrar", dueAt: "2026-11-02", status: "completed" },
      { id: "t4", fieldId: "field-a", title: "Sem prazo", dueAt: null, status: "open" },
      { id: "t5", fieldId: "field-a", title: "Fora do período", dueAt: "2026-11-04", status: "open" },
    ], [], fields, "2026-11-01", "2026-11-03");

    expect(report.taskCounts).toEqual({ open: 1, inProgress: 1, completed: 1 });
    expect(report.undatedTaskCount).toBe(1);
    expect(report.rows.map(row => row.id)).toEqual(["t1", "t3", "t2"]);
  });

  it("uses deadline for planned treatments and execution date for applied treatments", () => {
    const report = calculateOperationsReport([], [
      { id: "p1", fieldId: "field-a", product: "Produto A", deadline: "2026-11-01", status: "planned" },
      { id: "e1", fieldId: "field-a", product: "Produto B", deadline: "2026-10-01", executedAt: "2026-11-03T12:00:00.000Z", status: "executed" },
      { id: "e2", fieldId: "field-a", product: "Produto C", deadline: "2026-11-02", executedAt: "2026-11-04", status: "executed" },
    ], fields, "2026-11-01", "2026-11-03");

    expect(report.treatmentCounts).toEqual({ planned: 1, executed: 1 });
    expect(report.rows.map(row => [row.id, row.eventDate])).toEqual([["p1", "2026-11-01"], ["e1", "2026-11-03"]]);
  });

  it("reports task completion by its recorded completion date, independently of deadline and current state", () => {
    const report = calculateOperationsReport([
      { id: "completed-outside-deadline", fieldId: "field-a", title: "Concluída no período", dueAt: "2026-10-30", status: "completed", completedAt: "2026-11-03T15:00:00.000Z" },
      { id: "reopened", fieldId: "field-a", title: "Reaberta após concluir", dueAt: null, status: "open", completedAt: "2026-11-02T15:00:00.000Z" },
      { id: "legacy", fieldId: "field-a", title: "Sem data de conclusão", dueAt: "2026-11-02", status: "completed", completedAt: null },
    ], [], fields, "2026-11-01", "2026-11-03");

    expect(report.taskCompletionCount).toBe(2);
    expect(report.rows.filter(row => row.type === "task_completion").map(row => [row.id, row.eventDate])).toEqual([
      ["reopened", "2026-11-02"], ["completed-outside-deadline", "2026-11-03"],
    ]);
    expect(report.legacyCompletedWithoutDateCount).toBe(1);
  });

  it("includes every available completion cycle for a reopened task", () => {
    const report = calculateOperationsReport([
      { id: "recompleted", fieldId: "field-a", title: "Reaberta e concluída de novo", dueAt: null, status: "completed",
        completedAt: "2026-11-04T12:00:00.000Z", completionHistory: ["2026-11-02T12:00:00.000Z", "2026-11-04T12:00:00.000Z"] },
    ], [], fields, "2026-11-01", "2026-11-05");

    expect(report.taskCompletionCount).toBe(2);
    expect(report.rows.filter(row => row.type === "task_completion").map(row => row.eventDate))
      .toEqual(["2026-11-02", "2026-11-04"]);
  });

  it("combines task deadlines, completion cycles, and treatment events in one period", () => {
    const report = calculateOperationsReport([
      { id: "task-current", fieldId: "field-a", title: "Vistoriar", dueAt: "2026-11-03", status: "completed",
        completionHistory: ["2026-11-02T12:00:00.000Z", "2026-11-04T12:00:00.000Z"] },
      { id: "task-reopened", fieldId: "field-a", title: "Reaplicar", dueAt: "2026-11-04", status: "open",
        completionHistory: ["2026-11-01T12:00:00.000Z"] },
    ], [
      { id: "treatment-planned", fieldId: "field-a", product: "Produto planejado", deadline: "2026-11-01", status: "planned" },
      { id: "treatment-executed", fieldId: "field-a", product: "Produto aplicado", deadline: "2026-10-30", executedAt: "2026-11-03T12:00:00.000Z", status: "executed" },
    ], fields, "2026-11-01", "2026-11-03");

    expect(report).toMatchObject({
      taskCounts: { open: 0, inProgress: 0, completed: 1 },
      taskCompletionCount: 2,
      treatmentCounts: { planned: 1, executed: 1 },
      invalidDateCount: 0,
      unlinkedFieldCount: 0,
      invalidRange: false,
    });
    expect(report.rows.map(({ type, id, eventDate }) => [type, id, eventDate])).toEqual([
      ["task_completion", "task-reopened", "2026-11-01"],
      ["treatment", "treatment-planned", "2026-11-01"],
      ["task_completion", "task-current", "2026-11-02"],
      ["task", "task-current", "2026-11-03"],
      ["treatment", "treatment-executed", "2026-11-03"],
    ]);
  });

  it("counts invalid dates and missing field links without hiding report rows", () => {
    const report = calculateOperationsReport([
      { id: "t1", fieldId: "missing", title: "Tarefa", dueAt: "2026-11-02", status: "open" },
      { id: "t2", fieldId: "field-a", title: "Data inválida", dueAt: "2026-02-30", status: "open" },
    ], [
      { id: "p1", fieldId: "field-a", product: "Manejo", deadline: "2026-11-02", status: "planned" },
      { id: "e1", fieldId: "field-a", product: "Sem execução", deadline: "2026-11-02", status: "executed" },
    ], fields, "", "");

    expect(report).toMatchObject({ invalidDateCount: 2, unlinkedFieldCount: 1, rows: [{ id: "t1", fieldName: "Talhão não vinculado" }, { id: "p1" }] });
  });

  it("returns an empty report for an inverted date range", () => {
    const report = calculateOperationsReport([
      { id: "t1", fieldId: "field-a", title: "Tarefa", dueAt: "2026-11-02", status: "open" },
    ], [], fields, "2026-11-03", "2026-11-01");
    expect(report).toMatchObject({ invalidRange: true, rows: [], taskCounts: { open: 0, inProgress: 0, completed: 0 } });
  });
});
