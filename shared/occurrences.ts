export type OccurrenceReplaySnapshot = {
  fieldId: string;
  severity: string;
  phenology: string;
  symptoms: string[];
  latitude: number | null;
  longitude: number | null;
  notes: string | null;
  capturedAt: Date | string;
};

export function occurrenceReplayMatches(existing: OccurrenceReplaySnapshot, incoming: OccurrenceReplaySnapshot): boolean {
  return existing.fieldId === incoming.fieldId
    && existing.severity === incoming.severity
    && existing.phenology === incoming.phenology
    && JSON.stringify(existing.symptoms) === JSON.stringify(incoming.symptoms)
    && existing.latitude === incoming.latitude
    && existing.longitude === incoming.longitude
    && existing.notes === incoming.notes
    && new Date(existing.capturedAt).getTime() === new Date(incoming.capturedAt).getTime();
}
