export const TASK_REPEAT_RULES = ["daily", "weekly", "biweekly", "monthly"] as const;
export type TaskRepeatRule = typeof TASK_REPEAT_RULES[number];

const MAX_OCCURRENCES = 52;
const MAX_HORIZON_DAYS = 365;

function advance(start: Date, rule: TaskRepeatRule, occurrence: number) {
  if (rule === "daily") return new Date(start.getTime() + occurrence * 86_400_000);
  if (rule === "weekly") return new Date(start.getTime() + occurrence * 7 * 86_400_000);
  if (rule === "biweekly") return new Date(start.getTime() + occurrence * 14 * 86_400_000);
  const targetMonth = start.getUTCMonth() + occurrence;
  const firstOfMonth = new Date(Date.UTC(start.getUTCFullYear(), targetMonth, 1, start.getUTCHours(), start.getUTCMinutes(), start.getUTCSeconds(), start.getUTCMilliseconds()));
  const lastDay = new Date(Date.UTC(firstOfMonth.getUTCFullYear(), firstOfMonth.getUTCMonth() + 1, 0)).getUTCDate();
  firstOfMonth.setUTCDate(Math.min(start.getUTCDate(), lastDay));
  return firstOfMonth;
}

/** Creates a bounded, stable set of calendar occurrences for an offline-safe task series. */
export function generateTaskDueDates(startAt: string, rule: TaskRepeatRule, count: number): string[] {
  const start = new Date(startAt);
  if (!Number.isFinite(start.getTime())) throw new Error("Informe uma data inicial válida para a recorrência.");
  if (!Number.isInteger(count) || count < 2 || count > MAX_OCCURRENCES) throw new Error("A recorrência deve ter entre 2 e 52 tarefas.");
  const dates = Array.from({ length: count }, (_, index) => advance(start, rule, index));
  if (dates.some(date => !Number.isFinite(date.getTime()) || date.getTime() < start.getTime() || date.getTime() - start.getTime() > MAX_HORIZON_DAYS * 86_400_000)) {
    throw new Error("A recorrência não pode ultrapassar 365 dias a partir da primeira tarefa.");
  }
  return dates.map(date => date.toISOString());
}
