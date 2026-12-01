import { isReportRangeValid, reportDayKey } from "./finance-report";

export type OperationsReportTask = {
  id: string;
  fieldId: string;
  title: string;
  dueAt: string | null;
  status: "open" | "in_progress" | "completed";
  completedAt?: string | null;
  completionHistory?: readonly string[];
};
export type OperationsReportTreatment = {
  id: string;
  fieldId: string;
  product: string;
  deadline: string;
  executedAt?: string;
  status: "planned" | "executed";
};
export type OperationsReportField = { id: string; name: string };
export type OperationsReportRow = {
  type: "task" | "task_completion" | "treatment";
  id: string;
  fieldName: string;
  description: string;
  status: OperationsReportTask["status"] | OperationsReportTreatment["status"];
  eventDate: string;
};
export type OperationsReport = {
  rows: OperationsReportRow[];
  taskCounts: { open: number; inProgress: number; completed: number };
  taskCompletionCount: number;
  legacyCompletedWithoutDateCount: number;
  treatmentCounts: { planned: number; executed: number };
  undatedTaskCount: number;
  invalidDateCount: number;
  unlinkedFieldCount: number;
  invalidRange: boolean;
};

/** Tasks by due date/current status and completion date; treatments by planned deadline or execution date. */
export function calculateOperationsReport(
  tasks: readonly OperationsReportTask[],
  treatments: readonly OperationsReportTreatment[],
  fields: readonly OperationsReportField[],
  from: string,
  to: string,
): OperationsReport {
  const invalidRange = !isReportRangeValid(from, to);
  const rows: OperationsReportRow[] = [];
  const taskCounts = { open: 0, inProgress: 0, completed: 0 };
  let taskCompletionCount = 0;
  let legacyCompletedWithoutDateCount = 0;
  const treatmentCounts = { planned: 0, executed: 0 };
  let undatedTaskCount = 0;
  let invalidDateCount = 0;
  let unlinkedFieldCount = 0;
  if (invalidRange) return { rows, taskCounts, taskCompletionCount, legacyCompletedWithoutDateCount, treatmentCounts, undatedTaskCount, invalidDateCount, unlinkedFieldCount, invalidRange };

  for (const task of tasks) {
    const completionDates = task.completionHistory?.length ? [...task.completionHistory] : task.completedAt ? [task.completedAt] : [];
    if (completionDates.length) {
      for (const completionDate of completionDates) {
        const completionDay = reportDayKey(completionDate);
        if (!completionDay) invalidDateCount += 1;
        else if ((!from || completionDay >= from) && (!to || completionDay <= to)) {
          const field = fields.find(item => item.id === task.fieldId);
          if (!field) unlinkedFieldCount += 1;
          taskCompletionCount += 1;
          rows.push({ type: "task_completion", id: task.id, fieldName: field?.name ?? "Talhão não vinculado", description: task.title, status: "completed", eventDate: completionDay });
        }
      }
    } else if (task.status === "completed") {
      legacyCompletedWithoutDateCount += 1;
    }
    if (!task.dueAt) {
      undatedTaskCount += 1;
      continue;
    }
    const day = reportDayKey(task.dueAt);
    if (!day) {
      invalidDateCount += 1;
      continue;
    }
    if ((from && day < from) || (to && day > to)) continue;
    taskCounts[task.status === "in_progress" ? "inProgress" : task.status] += 1;
    const field = fields.find(item => item.id === task.fieldId);
    if (!field) unlinkedFieldCount += 1;
    rows.push({ type: "task", id: task.id, fieldName: field?.name ?? "Talhão não vinculado", description: task.title, status: task.status, eventDate: day });
  }

  for (const treatment of treatments) {
    const value = treatment.status === "executed" ? treatment.executedAt : treatment.deadline;
    const day = reportDayKey(value);
    if (!day) {
      invalidDateCount += 1;
      continue;
    }
    if ((from && day < from) || (to && day > to)) continue;
    treatmentCounts[treatment.status] += 1;
    const field = fields.find(item => item.id === treatment.fieldId);
    if (!field) unlinkedFieldCount += 1;
    rows.push({ type: "treatment", id: treatment.id, fieldName: field?.name ?? "Talhão não vinculado", description: treatment.product, status: treatment.status, eventDate: day });
  }

  rows.sort((a, b) => a.eventDate.localeCompare(b.eventDate) || a.type.localeCompare(b.type) || a.id.localeCompare(b.id));
  return { rows, taskCounts, taskCompletionCount, legacyCompletedWithoutDateCount, treatmentCounts, undatedTaskCount, invalidDateCount, unlinkedFieldCount, invalidRange };
}
