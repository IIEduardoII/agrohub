export type SeasonPeriod = { startedAt: Date | string; endedAt: Date | string | null };

function dayKey(value: Date | string): string | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null;
}

/** Compares calendar days inclusively so date inputs do not shift across time zones. */
export function isDateWithinSeasonPeriod(value: Date | string, season: SeasonPeriod): boolean {
  const day = dayKey(value);
  const started = dayKey(season.startedAt);
  const ended = season.endedAt === null ? null : dayKey(season.endedAt);
  return day !== null && started !== null && (season.endedAt === null || ended !== null)
    && day >= started && (ended === null || day <= ended);
}
