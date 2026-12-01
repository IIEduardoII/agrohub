import type { AgroState } from "./agrohub-data";
import { listOccurrenceDocuments } from "./occurrence-document-library";

export type FieldDetailTab = "summary" | "cultures" | "history" | "treatments" | "finance" | "documents";
export type FieldDetailAccess = {
  seasons: boolean;
  harvests: boolean;
  occurrences: boolean;
  tasks: boolean;
  treatments: boolean;
  finance: boolean;
  farms: boolean;
};

export function getFieldDetailTabs(access: FieldDetailAccess): FieldDetailTab[] {
  return [
    "summary",
    ...(access.seasons || access.harvests ? ["cultures" as const] : []),
    ...(access.occurrences || access.tasks ? ["history" as const] : []),
    ...(access.treatments ? ["treatments" as const] : []),
    ...(access.finance ? ["finance" as const] : []),
    ...(access.occurrences && access.farms ? ["documents" as const] : []),
  ];
}

export function getFieldDetailRecords(state: AgroState, fieldId: string) {
  return {
    seasons: state.seasons.filter(item => item.fieldId === fieldId),
    harvests: state.harvests.filter(item => item.fieldId === fieldId),
    observations: state.observations.filter(item => item.fieldId === fieldId),
    tasks: state.tasks.filter(item => item.fieldId === fieldId),
    treatments: state.treatments.filter(item => item.fieldId === fieldId),
    financeEntries: state.financeEntries.filter(item => item.fieldId === fieldId),
    documents: listOccurrenceDocuments(state).filter(item => item.fieldId === fieldId),
  };
}
