import type { AgroState } from "./agrohub-data";
import type { AgroCapability } from "@shared/permissions";
import type { TrashEntityType } from "@shared/trash";

export type FarmAccessScope = {
  userId: string;
  workspaceId: string;
  farmId: string;
  role: "owner" | "admin" | "user";
};

export type FarmAccessSnapshot = {
  scope: FarmAccessScope;
  capabilities: readonly AgroCapability[];
  fieldIds?: readonly string[] | null;
};

export function cachedFarmAccess(scope: FarmAccessScope | undefined, snapshot: FarmAccessSnapshot | null | undefined) {
  if (!scope || !snapshot || !Array.isArray(snapshot.capabilities)) return undefined;
  const saved = snapshot.scope;
  if (saved?.userId !== scope.userId || saved.workspaceId !== scope.workspaceId || saved.farmId !== scope.farmId || saved.role !== scope.role) return undefined;
  if (scope.role === "user" && !Array.isArray(snapshot.fieldIds)) return undefined;
  return snapshot;
}

export type WorkerFieldScope = { userId: string; fieldIds: ReadonlySet<string> };

export function restrictToAssignedFields(state: AgroState, worker: WorkerFieldScope | null, canCreateField: boolean): AgroState {
  if (!worker) return state;
  const assigned = (fieldId: string | null) => fieldId !== null && worker.fieldIds.has(fieldId);
  return {
    ...state,
    fields: state.fields.filter(field => assigned(field.id) ||
      (canCreateField && field.syncStatus === "pending" && field.syncOperation !== "update")),
    observations: state.observations.filter(item => assigned(item.fieldId)),
    treatments: state.treatments.filter(item => assigned(item.fieldId)),
    financeEntries: state.financeEntries.filter(item => assigned(item.fieldId)),
    seasons: state.seasons.filter(item => assigned(item.fieldId)),
    harvests: state.harvests.filter(item => assigned(item.fieldId)),
    tasks: state.tasks.filter(item => assigned(item.fieldId)),
    localTrash: [],
    trashOperations: [],
  };
}

const readTrashCapability: Record<TrashEntityType, AgroCapability> = {
  field: "fields.read", occurrence: "occurrences.read", photo: "occurrences.read", document: "occurrences.read",
  reference: "library.read", treatment: "treatments.read", finance: "finance.read",
  season: "seasons.read", harvest: "harvests.read", task: "tasks.read",
};

export function canReadFarmTrash(type: TrashEntityType, capabilities: ReadonlySet<AgroCapability>) {
  return capabilities.has("farms.read") && capabilities.has("team.manage") && capabilities.has(readTrashCapability[type]);
}

export function readableFarmState(
  state: AgroState,
  capabilities: ReadonlySet<AgroCapability>,
  assignedTaskUserId?: string,
): AgroState {
  const can = (capability: AgroCapability) => capabilities.has("farms.read") && capabilities.has(capability);
  return {
    ...state,
    fields: can("fields.read") ? state.fields : [],
    observations: can("occurrences.read") ? state.observations : [],
    treatments: can("treatments.read") ? state.treatments : [],
    references: can("library.read") ? state.references : [],
    financeEntries: can("finance.read") ? state.financeEntries : [],
    seasons: can("seasons.read") ? state.seasons : [],
    harvests: can("harvests.read") ? state.harvests : [],
    tasks: can("tasks.read") ? state.tasks.filter(task => !assignedTaskUserId || task.assignedTo === assignedTaskUserId) : [],
    localTrash: state.localTrash.filter(entry => canReadFarmTrash(entry.type, capabilities)),
    trashOperations: state.trashOperations.filter(entry => canReadFarmTrash(entry.type, capabilities)),
  };
}
