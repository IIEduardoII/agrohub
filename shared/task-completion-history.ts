type TaskAuditEntry = {
  action: string;
  createdAt: Date | string;
  details: Record<string, unknown> | null;
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function validIsoDate(value: unknown): string | null {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** Rebuilds task completion cycles from audit transitions, falling back to the stored latest date. */
export function taskCompletionHistory(events: readonly TaskAuditEntry[], currentCompletedAt?: Date | string | null): string[] {
  const completions: string[] = [];
  let latestCompletionWithoutStoredDate = -1;
  const orderedEvents = [...events].sort((a, b) => {
    const aDate = validIsoDate(a.createdAt) ?? "";
    const bDate = validIsoDate(b.createdAt) ?? "";
    return aDate.localeCompare(bDate);
  });
  for (const event of orderedEvents) {
    const eventDate = validIsoDate(event.createdAt);
    if (!eventDate || !event.details) continue;
    if (event.action === "created" && event.details.status === "completed") {
      completions.push(eventDate);
      continue;
    }
    if (event.action !== "updated") continue;
    const before = record(event.details.before);
    const after = record(event.details.after);
    if (before?.status === "completed" || after?.status !== "completed") continue;
    const storedDate = validIsoDate(after.completedAt);
    completions.push(storedDate ?? eventDate);
    latestCompletionWithoutStoredDate = storedDate ? -1 : completions.length - 1;
  }
  const currentDate = validIsoDate(currentCompletedAt);
  if (latestCompletionWithoutStoredDate >= 0 && currentDate) completions[latestCompletionWithoutStoredDate] = currentDate;
  if (completions.length === 0) {
    if (currentDate) completions.push(currentDate);
  }
  return completions.sort((a, b) => a.localeCompare(b));
}
