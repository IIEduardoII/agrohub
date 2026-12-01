import { TRASH_RETENTION_MS, type TrashEntityType } from "@shared/trash";
import { polygonCenter } from "@shared/geometry";
import type { FarmAccessSnapshot } from "@/lib/farm-access";
import {
  createOfflineVault, decryptOfflineState, encryptOfflineState, forgetOfflineVault,
  getUnlockedOfflineKey, isEncryptedOfflineState, lockOfflineVault, readOfflineVaultMetadata,
  refreshOfflineValidation, unlockOfflineVault, updateOfflineValidity,
  type OfflineVaultMetadata,
} from "@/lib/offline-vault";

export type FieldStatus = "healthy" | "attention" | "critical" | "unvisited";
export type Severity = "Baixa" | "Média" | "Alta" | "Crítica";
export type Field = {
  id: string; name: string; crop: string; area: number; status: FieldStatus;
  lastVisit: string | null; center: [number, number]; boundary: [number, number][]; syncStatus?: "synced" | "pending" | "conflict"; syncConflictReason?: string;
  syncOperation?: "create" | "update"; pendingMutationId?: string; expectedCoordinates?: [number, number][];
  serverVersion?: Pick<Field, "name" | "crop" | "area" | "status" | "lastVisit" | "center" | "boundary">;
};
export type Observation = {
  id: string; fieldId: string; title: string; severity: Severity; phenology: string;
  symptoms: string[]; date: string; author: string; latitude: number | null; longitude: number | null;
  notes: string; syncStatus: "synced" | "pending" | "conflict"; syncConflictReason?: string; photos: string[]; offlinePhotoCache?: Record<string, string>; documents?: OccurrenceDocument[]; resolved?: boolean;
};
export type OccurrenceDocument = { id?: string; displayName: string; sizeBytes?: number; sha256?: string; url?: string; dataUrl?: string };
export type Treatment = {
  id: string; fieldId: string; occurrenceId: string | null; product: string; dose: string;
  sprayVolume: string; deadline: string; status: "planned" | "executed";
  plannedBy: string; executedAt?: string; weather?: string; quantity?: string;
  syncStatus?: "synced" | "pending"; pendingPlan?: boolean;
  pendingExecution?: { weather: string; quantityUsed: number; executedAt: string };
};
export type ReferenceItem = {
  id: string; title: string; scientificName: string; culture: string;
  description: string; photo: string | null; createdAt: string;
};
export type FinanceEntry = {
  id: string; kind: "revenue" | "expense"; category: string; description: string;
  amountCents: number; occurredAt: string; dueAt: string | null; settledAt: string | null;
  fieldId: string | null; seasonId?: string | null; updatedAt?: string | null;
  voidedAt?: string | null; voidReason?: string | null; pendingOperation?: "create" | "update" | "void";
  pendingMutationId?: string; serverVersion?: Pick<FinanceEntry, "kind" | "category" | "description" | "amountCents" | "occurredAt" | "dueAt" | "settledAt" | "fieldId" | "seasonId" | "updatedAt" | "voidedAt" | "voidReason">;
  pendingPriorUpdate?: { mutationId: string; expectedUpdatedAt: string; kind: FinanceEntry["kind"]; category: string; description: string; amountCents: number; occurredAt: string; dueAt: string | null; settledAt: string | null; fieldId: string | null; seasonId: string | null };
  syncStatus: "synced" | "pending" | "conflict";
};
export type Season = { id: string; fieldId: string; crop: string; name: string; startedAt: string; endedAt: string | null; updatedAt?: string | null; pendingOperation?: "create" | "update"; pendingMutationId?: string; serverVersion?: Pick<Season, "crop" | "name" | "startedAt" | "endedAt" | "updatedAt">; syncStatus: "synced" | "pending" | "conflict"; syncConflictReason?: string };
export type Harvest = { id: string; seasonId: string; fieldId: string; quantityKg: number; areaHectares: number | null; harvestedAt: string; notes: string | null; updatedAt?: string | null; pendingOperation?: "create" | "update"; pendingMutationId?: string; serverVersion?: Pick<Harvest, "quantityKg" | "areaHectares" | "harvestedAt" | "notes" | "updatedAt">; syncStatus: "synced" | "pending" | "conflict" };
export type TaskRepeatRule = "daily" | "weekly" | "biweekly" | "monthly";
export type Task = {
  id: string; fieldId: string; assignedTo: string | null; title: string; description: string | null; dueAt: string | null;
  status: "open" | "in_progress" | "completed"; createdAt: string; completedAt?: string | null; updatedAt?: string | null;
  completionHistory?: string[];
  repeatGroupId?: string | null; repeatRule?: TaskRepeatRule | null; repeatStartAt?: string | null; repeatIndex?: number | null; repeatCount?: number | null;
  pendingMutationId?: string; serverVersion?: Pick<Task, "fieldId" | "assignedTo" | "title" | "description" | "dueAt" | "status" | "completedAt" | "updatedAt">;
  syncStatus: "synced" | "pending_create" | "pending_update" | "conflict";
};
type LocalTrashType = TrashEntityType;
export type LocalTrashRecord =
  | { type: "field"; record: Field }
  | { type: "occurrence"; record: Observation }
  | { type: "photo"; record: { id: string; occurrenceId: string; src: string; offlineSrc?: string } }
  | { type: "document"; record: OccurrenceDocument & { id: string; occurrenceId: string } }
  | { type: "treatment"; record: Treatment }
  | { type: "reference"; record: ReferenceItem }
  | { type: "finance"; record: FinanceEntry }
  | { type: "season"; record: Season }
  | { type: "harvest"; record: Harvest }
  | { type: "task"; record: Task };
export type LocalTrashEntry = LocalTrashRecord & {
  deletedAt: string; expiresAt: string; mutationId: string | null;
  serverBacked: boolean; serverState: "active" | "deleted"; pendingAction: "delete" | "restore" | null;
};
export type TrashSyncOperation = { type: TrashEntityType; id: string; action: "restore"; mutationId: string };
export type AgroState = {
  fields: Field[]; observations: Observation[]; treatments: Treatment[];
  references: ReferenceItem[]; financeEntries: FinanceEntry[]; seasons: Season[]; harvests: Harvest[]; tasks: Task[];
  localTrash: LocalTrashEntry[]; trashOperations: TrashSyncOperation[]; updatedAt: string; lastSyncAt: string | null;
};

export function photoIdFromSource(src: string): string | null {
  const match = /^\/api\/media\/(?:([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})|([0-9a-f]{64}))$/i.exec(src);
  return match?.[1] ?? match?.[2] ?? null;
}

/** Mirrors the local media identifier generated by persistOccurrencePhotoFiles. */
export async function cacheOccurrencePhotosOffline(occurrenceId: string, photos: string[]): Promise<Record<string, string>> {
  const cache: Record<string, string> = {};
  for (const src of photos) {
    const match = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]*={0,2})$/.exec(src);
    if (!match) continue;
    const bytes = Uint8Array.from(atob(match[1]!), char => char.charCodeAt(0));
    const imageHash = [...new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes))]
      .map(byte => byte.toString(16).padStart(2, "0")).join("");
    const mediaId = [...new Uint8Array(await globalThis.crypto.subtle.digest(
      "SHA-256", new TextEncoder().encode(`${occurrenceId}:${imageHash}`),
    ))].map(byte => byte.toString(16).padStart(2, "0")).join("");
    cache[mediaId] = src;
  }
  return cache;
}

export function offlinePhotoSource(observation: Observation, src: string): string | null {
  if (src.startsWith("data:image/")) return src;
  const id = photoIdFromSource(src);
  return id ? observation.offlinePhotoCache?.[id] ?? null : null;
}

/** Applies queued/deleted photo tombstones after server records are refreshed. */
export function applyLocalPhotoTrash(state: AgroState): AgroState {
  const photoEntries = state.localTrash.filter((entry): entry is Extract<LocalTrashEntry, { type: "photo" }> => entry.type === "photo");
  if (!photoEntries.length) return state;
  const observations = state.observations.map(observation => {
    let photos = observation.photos;
    let offlinePhotoCache = observation.offlinePhotoCache;
    for (const entry of photoEntries) {
      if (entry.record.occurrenceId !== observation.id) continue;
      if (entry.pendingAction === "restore") {
        if (!photos.some(src => photoIdFromSource(src) === entry.record.id)) photos = [...photos, entry.record.src];
        if (entry.record.offlineSrc) offlinePhotoCache = { ...offlinePhotoCache, [entry.record.id]: entry.record.offlineSrc };
      } else {
        photos = photos.filter(src => photoIdFromSource(src) !== entry.record.id);
        if (offlinePhotoCache?.[entry.record.id]) {
          offlinePhotoCache = { ...offlinePhotoCache };
          delete offlinePhotoCache[entry.record.id];
        }
      }
    }
    return photos === observation.photos && offlinePhotoCache === observation.offlinePhotoCache
      ? observation : { ...observation, photos, offlinePhotoCache };
  });
  return observations.every((observation, index) => observation === state.observations[index]) ? state : { ...state, observations };
}

export function applyLocalDocumentTrash(state: AgroState): AgroState {
  const entries = state.localTrash.filter((entry): entry is Extract<LocalTrashEntry, { type: "document" }> => entry.type === "document");
  if (!entries.length) return state;
  const observations = state.observations.map(observation => {
    let documents = observation.documents;
    for (const entry of entries) {
      if (entry.record.occurrenceId !== observation.id) continue;
      const exists = documents?.some(document => document.id === entry.record.id) ?? false;
      if (entry.pendingAction === "restore") {
        if (!exists) {
          const { occurrenceId: _occurrenceId, ...document } = entry.record;
          documents = [...(documents ?? []), document];
        }
      } else if (exists) documents = documents!.filter(document => document.id !== entry.record.id);
    }
    return documents === observation.documents ? observation : { ...observation, documents };
  });
  return observations.every((observation, index) => observation === state.observations[index]) ? state : { ...state, observations };
}

/** Re-key a locally-created field after its UUID collides on the server.
 * Only unsent dependent creates are remapped; already-synced records keep
 * their server identity and associations untouched.
 */
export function retryConflictedFieldWithNewId(state: AgroState, fieldId: string, newFieldId: string): AgroState {
  const conflicted = state.fields.find(field => field.id === fieldId && field.syncStatus === "conflict");
  if (!conflicted) return state;
  if (!newFieldId || newFieldId === fieldId || state.fields.some(field => field.id === newFieldId)) {
    throw new Error("O novo identificador do talhão é inválido ou já está em uso neste dispositivo.");
  }
  const isNewOccurrence = (item: Observation) => item.syncStatus !== "synced";
  const isNewSeason = (item: Season) => item.syncStatus === "pending" && (item.pendingOperation ?? "create") === "create";
  const isNewHarvest = (item: Harvest) => item.syncStatus === "pending" && (item.pendingOperation ?? "create") === "create";
  const isNewFinanceEntry = (item: FinanceEntry) => item.syncStatus === "pending" && (item.pendingOperation ?? "create") === "create";
  const isNewTask = (item: Task) => item.syncStatus === "pending_create";
  const isNewTreatment = (item: Treatment) => Boolean(item.pendingPlan);
  const remap = <T extends { fieldId: string | null }>(item: T, shouldRemap: (value: T) => boolean): T =>
    item.fieldId === fieldId && shouldRemap(item) ? { ...item, fieldId: newFieldId } : item;
  const remapTrashRecord = (entry: LocalTrashEntry): LocalTrashEntry => {
    if (entry.serverBacked) return entry;
    switch (entry.type) {
      case "occurrence": return { ...entry, record: remap(entry.record, isNewOccurrence) };
      case "season": return { ...entry, record: remap(entry.record, isNewSeason) };
      case "harvest": return { ...entry, record: remap(entry.record, isNewHarvest) };
      case "finance": return { ...entry, record: remap(entry.record, isNewFinanceEntry) };
      case "task": return { ...entry, record: remap(entry.record, isNewTask) };
      case "treatment": return { ...entry, record: remap(entry.record, isNewTreatment) };
      default: return entry;
    }
  };
  return {
    ...state,
    fields: state.fields.map(field => field.id !== fieldId ? field : {
      ...field, id: newFieldId, syncStatus: "pending", syncOperation: "create", pendingMutationId: undefined,
      expectedCoordinates: undefined, serverVersion: undefined, syncConflictReason: undefined,
    }),
    observations: state.observations.map(item => remap(item, isNewOccurrence)),
    seasons: state.seasons.map(item => remap(item, isNewSeason)),
    harvests: state.harvests.map(item => remap(item, isNewHarvest)),
    financeEntries: state.financeEntries.map(item => remap(item, isNewFinanceEntry)),
    tasks: state.tasks.map(item => remap(item, isNewTask)),
    treatments: state.treatments.map(item => remap(item, isNewTreatment)),
    localTrash: state.localTrash.map(remapTrashRecord),
  };
}

/** Reassign a pending occurrence after its saved field reference is invalid. */
export function reassignConflictedOccurrenceField(state: AgroState, occurrenceId: string, fieldId: string): AgroState {
  if (!state.fields.some(field => field.id === fieldId)) return state;
  const occurrence = state.observations.find(item => item.id === occurrenceId);
  if (!occurrence || occurrence.syncStatus !== "conflict") return state;
  return {
    ...state,
    observations: state.observations.map(item => item.id !== occurrenceId ? item : {
      ...item, fieldId, syncStatus: "pending", syncConflictReason: undefined,
    }),
  };
}

export function stageFieldBoundaryUpdate(field: Field, coordinates: [number, number][], mutationId: string): Field {
  if (field.syncStatus !== "synced") throw new Error("Sincronize ou resolva o talhão antes de editar outro perímetro.");
  return {
    ...field,
    boundary: coordinates.map(([latitude, longitude]) => [latitude, longitude]),
    center: polygonCenter(coordinates),
    syncStatus: "pending",
    syncOperation: "update",
    pendingMutationId: mutationId,
    expectedCoordinates: field.boundary.map(([latitude, longitude]) => [latitude, longitude]),
    serverVersion: undefined,
    syncConflictReason: undefined,
  };
}

export function resolveFieldBoundaryConflict(
  state: AgroState,
  fieldId: string,
  resolution: "server" | "reapply",
  mutationId?: string,
): AgroState {
  const conflicted = state.fields.find(field => field.id === fieldId && field.syncStatus === "conflict" && field.syncOperation === "update");
  if (!conflicted?.serverVersion) throw new Error("A versão mais recente do talhão não está disponível.");
  if (resolution === "server") {
    return {
      ...state,
      fields: state.fields.map(field => field.id !== fieldId ? field : {
        ...conflicted.serverVersion!, id: fieldId, syncStatus: "synced", syncConflictReason: undefined,
        syncOperation: undefined, pendingMutationId: undefined, expectedCoordinates: undefined, serverVersion: undefined,
      }),
    };
  }
  if (!mutationId) throw new Error("A nova tentativa precisa de um identificador único.");
  return {
    ...state,
    fields: state.fields.map(field => field.id !== fieldId ? field : {
      ...conflicted,
      name: conflicted.serverVersion!.name,
      crop: conflicted.serverVersion!.crop,
      area: conflicted.serverVersion!.area,
      status: conflicted.serverVersion!.status,
      lastVisit: conflicted.serverVersion!.lastVisit,
      boundary: conflicted.boundary,
      center: conflicted.center,
      syncStatus: "pending",
      syncOperation: "update",
      pendingMutationId: mutationId,
      expectedCoordinates: conflicted.serverVersion!.boundary.map(([latitude, longitude]) => [latitude, longitude]),
      serverVersion: undefined,
      syncConflictReason: undefined,
    }),
  };
}

export function moveToLocalTrash(state: AgroState, type: LocalTrashType, id: string, options: { deletedAt: string; mutationId: string | null; serverBacked: boolean }): { state: AgroState; entry: LocalTrashEntry | null } {
  let entry: LocalTrashEntry | null = null;
  const deletedAt = new Date(options.deletedAt);
  if (!Number.isFinite(deletedAt.getTime())) throw new Error("Data de exclusão inválida.");
  const expiresAt = new Date(deletedAt.getTime() + TRASH_RETENTION_MS).toISOString();
  const save = (record: LocalTrashRecord["record"]) => {
    entry = { type, record, deletedAt: deletedAt.toISOString(), expiresAt, mutationId: options.mutationId, serverBacked: options.serverBacked, serverState: "active", pendingAction: options.serverBacked ? "delete" : null } as LocalTrashEntry;
  };
  switch (type) {
    case "field": { const record = state.fields.find(item => item.id === id); if (record) save(record); if (record) state = { ...state, fields: state.fields.filter(item => item.id !== id) }; break; }
    case "occurrence": { const record = state.observations.find(item => item.id === id); if (record) save(record); if (record) state = { ...state, observations: state.observations.filter(item => item.id !== id) }; break; }
    case "photo": {
      const occurrence = state.observations.find(item => item.photos.some(src => photoIdFromSource(src) === id));
      const src = occurrence?.photos.find(value => photoIdFromSource(value) === id);
      if (occurrence && src) {
        save({ id, occurrenceId: occurrence.id, src, offlineSrc: occurrence.offlinePhotoCache?.[id] });
        state = { ...state, observations: state.observations.map(item => {
          if (item.id !== occurrence.id) return item;
          const offlinePhotoCache = { ...item.offlinePhotoCache };
          delete offlinePhotoCache[id];
          return { ...item, photos: item.photos.filter(value => photoIdFromSource(value) !== id), offlinePhotoCache };
        }) };
      }
      break;
    }
    case "document": {
      const occurrence = state.observations.find(item => item.documents?.some(document => document.id === id));
      const document = occurrence?.documents?.find(item => item.id === id);
      if (occurrence && document) {
        save({ ...document, id, occurrenceId: occurrence.id });
        state = { ...state, observations: state.observations.map(item => item.id !== occurrence.id ? item : { ...item, documents: item.documents?.filter(value => value.id !== id) }) };
      }
      break;
    }
    case "treatment": { const record = state.treatments.find(item => item.id === id); if (record) save(record); if (record) state = { ...state, treatments: state.treatments.filter(item => item.id !== id) }; break; }
    case "reference": { const record = state.references.find(item => item.id === id); if (record) save(record); if (record) state = { ...state, references: state.references.filter(item => item.id !== id) }; break; }
    case "finance": { const record = state.financeEntries.find(item => item.id === id); if (record) save(record); if (record) state = { ...state, financeEntries: state.financeEntries.filter(item => item.id !== id) }; break; }
    case "season": { const record = state.seasons.find(item => item.id === id); if (record) save(record); if (record) state = { ...state, seasons: state.seasons.filter(item => item.id !== id) }; break; }
    case "harvest": { const record = state.harvests.find(item => item.id === id); if (record) save(record); if (record) state = { ...state, harvests: state.harvests.filter(item => item.id !== id) }; break; }
    case "task": { const record = state.tasks.find(item => item.id === id); if (record) save(record); if (record) state = { ...state, tasks: state.tasks.filter(item => item.id !== id) }; break; }
  }
  if (!entry) return { state, entry: null };
  return { state: { ...state, localTrash: [...state.localTrash.filter(item => !(item.type === type && item.record.id === id)), entry] }, entry };
}

export function applyOccurrenceDocumentReplacement(state: AgroState, occurrenceId: string, oldDocumentId: string, replacement: OccurrenceDocument & { id: string }, deletedAtValue: string): AgroState {
  const occurrence = state.observations.find(item => item.id === occurrenceId);
  const oldDocument = occurrence?.documents?.find(document => document.id === oldDocumentId);
  const deletedAt = new Date(deletedAtValue);
  if (!occurrence || !oldDocument || !Number.isFinite(deletedAt.getTime())) return state;
  const deletedAtIso = deletedAt.toISOString();
  const trashEntry: LocalTrashEntry = {
    type: "document", record: { ...oldDocument, id: oldDocumentId, occurrenceId },
    deletedAt: deletedAtIso, expiresAt: new Date(deletedAt.getTime() + TRASH_RETENTION_MS).toISOString(),
    mutationId: null, serverBacked: true, serverState: "deleted", pendingAction: null,
  };
  return {
    ...state,
    observations: state.observations.map(item => item.id !== occurrenceId ? item : {
      ...item, documents: [...(item.documents ?? []).filter(document => document.id !== oldDocumentId), replacement],
    }),
    localTrash: [...state.localTrash.filter(item => !(item.type === "document" && item.record.id === oldDocumentId)), trashEntry],
  };
}

export function restoreFromLocalTrash(state: AgroState, entry: LocalTrashEntry): AgroState {
  const exists = (items: { id: string }[]) => items.some(item => item.id === entry.record.id);
  const removeEntry = () => state.localTrash.filter(item => !(item.type === entry.type && item.record.id === entry.record.id));
  switch (entry.type) {
    case "field": return { ...state, fields: exists(state.fields) ? state.fields : [...state.fields, entry.record], localTrash: removeEntry() };
    case "occurrence": return { ...state, observations: exists(state.observations) ? state.observations : [...state.observations, entry.record], localTrash: removeEntry() };
    case "photo": {
      const occurrence = state.observations.find(item => item.id === entry.record.occurrenceId);
      if (!occurrence) return state;
      const observations = state.observations.map(item => item.id !== occurrence.id || item.photos.some(src => photoIdFromSource(src) === entry.record.id)
        ? item : {
          ...item, photos: [...item.photos, entry.record.src],
          offlinePhotoCache: entry.record.offlineSrc ? { ...item.offlinePhotoCache, [entry.record.id]: entry.record.offlineSrc } : item.offlinePhotoCache,
        });
      return { ...state, observations, localTrash: removeEntry() };
    }
    case "document": {
      const occurrence = state.observations.find(item => item.id === entry.record.occurrenceId);
      if (!occurrence) return state;
      const { occurrenceId: _occurrenceId, ...document } = entry.record;
      const observations = state.observations.map(item => item.id !== occurrence.id || item.documents?.some(document => document.id === entry.record.id)
        ? item : { ...item, documents: [...(item.documents ?? []), document] });
      return { ...state, observations, localTrash: removeEntry() };
    }
    case "treatment": return { ...state, treatments: exists(state.treatments) ? state.treatments : [...state.treatments, entry.record], localTrash: removeEntry() };
    case "reference": return { ...state, references: exists(state.references) ? state.references : [...state.references, entry.record], localTrash: removeEntry() };
    case "finance": return { ...state, financeEntries: exists(state.financeEntries) ? state.financeEntries : [...state.financeEntries, entry.record], localTrash: removeEntry() };
    case "season": return { ...state, seasons: exists(state.seasons) ? state.seasons : [...state.seasons, entry.record], localTrash: removeEntry() };
    case "harvest": return { ...state, harvests: exists(state.harvests) ? state.harvests : [...state.harvests, entry.record], localTrash: removeEntry() };
    case "task": return { ...state, tasks: exists(state.tasks) ? state.tasks : [...state.tasks, entry.record], localTrash: removeEntry() };
  }
}

export function purgeExpiredLocalTrash(state: AgroState, now = new Date()): AgroState {
  const retained = state.localTrash.filter(entry => entry.serverBacked && entry.pendingAction !== null || now.getTime() < new Date(entry.expiresAt).getTime());
  return retained.length === state.localTrash.length ? state : { ...state, localTrash: retained };
}

export function mergeServerRecords<T extends { id: string }>(incoming: T[], local: T[], preserveIds: Set<string>, isPending: (item: T) => boolean): T[] {
  const incomingIds = new Set(incoming.map(item => item.id));
  const pendingById = new Map(local.filter(isPending).map(item => [item.id, item]));
  return [
    ...incoming.map(item => pendingById.get(item.id) ?? item),
    ...local.filter(item => !incomingIds.has(item.id) && (preserveIds.has(item.id) || isPending(item))),
  ];
}

const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString();
const farmCenter: [number, number] = [-12.542, -55.721];
const polygon = (lat: number, lng: number, d = 0.0035): [number, number][] => [
  [lat - d, lng - d * 1.2], [lat - d * 0.85, lng + d], [lat + d * 0.9, lng + d * 1.1],
  [lat + d, lng - d * 0.8], [lat - d, lng - d * 1.2],
];

export const DEMO_STATE: AgroState = {
  fields: [
    { id: "field-1", name: "Talhão Ipê", crop: "Soja · R6", area: 42.8, status: "healthy", lastVisit: day(-2), center: [-12.539, -55.724], boundary: polygon(-12.539, -55.724) },
    { id: "field-2", name: "Talhão Cerrado", crop: "Soja · R5.5", area: 36.4, status: "attention", lastVisit: day(-1), center: [-12.545, -55.718], boundary: polygon(-12.545, -55.718) },
    { id: "field-3", name: "Talhão Vereda", crop: "Milho · V8", area: 28.1, status: "critical", lastVisit: day(0), center: [-12.537, -55.714], boundary: polygon(-12.537, -55.714, 0.0028) },
    { id: "field-4", name: "Talhão Capim", crop: "Milho safrinha · V4", area: 31.7, status: "unvisited", lastVisit: day(-12), center: [-12.549, -55.726], boundary: polygon(-12.549, -55.726, 0.0027) },
  ],
  observations: [
    { id: "occ-1", fieldId: "field-3", title: "Pontos de necrose nas folhas", severity: "Alta", phenology: "V8", symptoms: ["Necrose", "Clorose"], date: day(-0.12), author: "Marina Costa", latitude: -12.5374, longitude: -55.7142, notes: "Amostra ilustrativa; requer validação em campo.", syncStatus: "pending", photos: [] },
    { id: "occ-2", fieldId: "field-2", title: "Sinais iniciais na bordadura", severity: "Média", phenology: "R5.5", symptoms: ["Clorose", "Pústulas"], date: day(-1), author: "Rafael Lima", latitude: -12.5454, longitude: -55.7184, notes: "Amostra ilustrativa.", syncStatus: "synced", photos: [] },
    { id: "occ-3", fieldId: "field-1", title: "Vistoria de rotina", severity: "Baixa", phenology: "R6", symptoms: ["Defoliamento"], date: day(-2), author: "Marina Costa", latitude: -12.5389, longitude: -55.7241, notes: "Amostra ilustrativa.", syncStatus: "synced", photos: [] },
  ],
  treatments: [
    { id: "treat-1", fieldId: "field-3", occurrenceId: "occ-1", product: "Recomendação a validar pelo agrônomo", dose: "conforme rótulo", sprayVolume: "120 L/ha", deadline: day(1).slice(0, 10), status: "planned", plannedBy: "Eng. Marina Costa" },
    { id: "treat-2", fieldId: "field-2", occurrenceId: "occ-2", product: "Monitoramento e manejo integrado", dose: "—", sprayVolume: "—", deadline: day(3).slice(0, 10), status: "planned", plannedBy: "Eng. Marina Costa" },
    { id: "treat-3", fieldId: "field-1", occurrenceId: "occ-3", product: "Aplicação registrada", dose: "conforme receituário", sprayVolume: "110 L/ha", deadline: day(-3).slice(0, 10), status: "executed", plannedBy: "Eng. Marina Costa", executedAt: day(-2), weather: "22 °C · vento leve", quantity: "4,7 L" },
  ],
  references: [
    { id: "ref-1", title: "Ferrugem asiática", scientificName: "Phakopsora pachyrhizi", culture: "Soja", description: "Pústulas pequenas e castanho-claras na face inferior da folha. Comparação visual ilustrativa; confirme com profissional.", photo: null, createdAt: day(-11) },
    { id: "ref-2", title: "Mancha-alvo", scientificName: "Corynespora cassiicola", culture: "Soja", description: "Lesões circulares com anéis concêntricos; observar distribuição e evolução.", photo: null, createdAt: day(-6) },
    { id: "ref-3", title: "Cigarrinha-do-milho", scientificName: "Dalbulus maidis", culture: "Milho", description: "Adultos pequenos na face inferior; registre incidência e estádio da lavoura.", photo: null, createdAt: day(-3) },
  ],
  financeEntries: [
    { id: "finance-demo-1", kind: "revenue", category: "Colheita", description: "Venda demonstrativa de soja", amountCents: 4860000, occurredAt: day(-4), dueAt: day(-1), settledAt: day(-1), fieldId: "field-1", syncStatus: "synced" },
    { id: "finance-demo-2", kind: "expense", category: "Insumos", description: "Insumos de manejo (amostra)", amountCents: 1275000, occurredAt: day(-6), dueAt: day(3), settledAt: null, fieldId: "field-3", syncStatus: "synced" },
    { id: "finance-demo-3", kind: "expense", category: "Operação", description: "Serviço operacional (amostra)", amountCents: 385000, occurredAt: day(-9), dueAt: day(-2), settledAt: day(-2), fieldId: null, syncStatus: "synced" },
  ],
  seasons: [
    { id: "season-demo-1", fieldId: "field-1", crop: "Soja", name: "Safra 2025/26", startedAt: day(-450), endedAt: null, syncStatus: "synced" },
  ],
  harvests: [
    { id: "harvest-demo-1", seasonId: "season-demo-1", fieldId: "field-1", quantityKg: 128400, areaHectares: 42.8, harvestedAt: day(-220), notes: "Colheita demonstrativa sintética", syncStatus: "synced" },
  ],
  tasks: [
    { id: "task-demo-1", fieldId: "field-3", assignedTo: "worker-demo-1", title: "Revisar pontos de necrose", description: "Exemplo local; conferir a evolução antes de qualquer manejo.", dueAt: day(1), status: "open", createdAt: day(-1), syncStatus: "synced" },
    { id: "task-demo-2", fieldId: "field-2", assignedTo: null, title: "Atualizar registro da vistoria", description: null, dueAt: day(2), status: "in_progress", createdAt: day(-2), syncStatus: "synced" },
  ],
  localTrash: [], trashOperations: [], updatedAt: day(0), lastSyncAt: day(-0.04),
};
export const EMPTY_STATE: AgroState = { fields: [], observations: [], treatments: [], references: [], financeEntries: [], seasons: [], harvests: [], tasks: [], localTrash: [], trashOperations: [], updatedAt: new Date().toISOString(), lastSyncAt: null };

export function normalizeStoredAgroState(stored: Partial<AgroState> | undefined, fallback: AgroState): AgroState {
  if (!stored) return fallback;
  const financeEntries = stored.financeEntries?.length ? stored.financeEntries : fallback.financeEntries;
  return {
    ...fallback, ...stored, financeEntries, localTrash: stored.localTrash ?? fallback.localTrash ?? [], trashOperations: stored.trashOperations ?? fallback.trashOperations ?? [],
    seasons: stored.seasons?.length ? stored.seasons : fallback.seasons,
    harvests: stored.harvests?.length ? stored.harvests : fallback.harvests,
    tasks: stored.tasks?.length ? stored.tasks : fallback.tasks,
  };
}

const STORE = "farm-state";
const STATE_KEY = "current";
const ACCESS_KEY = "confirmed-access";
const dbPromises = new Map<string, Promise<IDBDatabase | null>>();
function openDb(scopeKey: string) {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  const name = `agrohub-field-v1-${scopeKey.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  if (!dbPromises.has(name)) dbPromises.set(name, new Promise(resolve => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  }));
  return dbPromises.get(name)!;
}

export async function loadFarmState(scopeKey: string, useDemo: boolean): Promise<AgroState> {
  const fallback = useDemo ? DEMO_STATE : EMPTY_STATE;
  const db = await openDb(scopeKey);
  if (!db) throw new Error("IndexedDB indisponível neste navegador/dispositivo.");
  return new Promise<AgroState>((resolve, reject) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).get(STATE_KEY);
    request.onsuccess = async () => {
      try {
        const value = request.result as unknown;
        if (!value) { resolve(fallback); return; }
        if (useDemo) { resolve(normalizeStoredAgroState(value as Partial<AgroState>, fallback)); return; }
        if (!getUnlockedOfflineKey(scopeKey)) throw new Error("Desbloqueie os dados locais com seu PIN.");
        const stored = isEncryptedOfflineState(value)
          ? await decryptOfflineState(scopeKey, value)
          : value;
        if (!isEncryptedOfflineState(value)) {
          const encrypted = await encryptOfflineState(scopeKey, stored);
          const write = db.transaction(STORE, "readwrite");
          write.objectStore(STORE).put(encrypted, STATE_KEY);
          await new Promise<void>((done, fail) => { write.oncomplete = () => done(); write.onerror = () => fail(write.error); write.onabort = () => fail(write.error); });
        }
        resolve(normalizeStoredAgroState(stored as Partial<AgroState>, fallback));
      } catch (error) { reject(error); }
    };
    request.onerror = () => reject(request.error ?? new Error("Não foi possível ler os registros locais."));
  });
}
export async function saveFarmState(scopeKey: string, state: AgroState): Promise<void> {
  const db = await openDb(scopeKey);
  if (!db) throw new Error("IndexedDB indisponível; os dados não foram persistidos neste dispositivo.");
  const value = { ...state, updatedAt: new Date().toISOString() };
  const encrypted = scopeKey === "demo" ? value : await encryptOfflineState(scopeKey, value);
  await writeFarmRecord(db, STATE_KEY, encrypted);
}

function writeFarmRecord(db: IDBDatabase, record: string, value: unknown): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(value, record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Falha ao gravar no IndexedDB."));
    tx.onabort = () => reject(tx.error ?? new Error("A gravação local foi cancelada."));
  });
}

export async function loadFarmAccess(scopeKey: string): Promise<FarmAccessSnapshot | null> {
  const db = await openDb(scopeKey);
  if (!db) throw new Error("Não foi possível ler as permissões locais.");
  const value = await new Promise<unknown>((resolve, reject) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).get(ACCESS_KEY);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Não foi possível ler as permissões locais."));
  });
  if (!isEncryptedOfflineState(value)) return null;
  return await decryptOfflineState(scopeKey, value) as FarmAccessSnapshot;
}

const accessWrites = new Map<string, Promise<void>>();
export function saveFarmAccess(scopeKey: string, snapshot: FarmAccessSnapshot): Promise<void> {
  const previous = accessWrites.get(scopeKey) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(async () => {
    const db = await openDb(scopeKey);
    if (!db) throw new Error("Não foi possível guardar as permissões locais.");
    await writeFarmRecord(db, ACCESS_KEY, await encryptOfflineState(scopeKey, snapshot));
  });
  accessWrites.set(scopeKey, next);
  const release = () => { if (accessWrites.get(scopeKey) === next) accessWrites.delete(scopeKey); };
  void next.then(release, release);
  return next;
}

export async function clearFarmState(scopeKey: string): Promise<void> {
  await accessWrites.get(scopeKey)?.catch(() => undefined);
  const db = await openDb(scopeKey);
  if (!db) return;
  await new Promise<void>(resolve => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(STATE_KEY);
    tx.objectStore(STORE).delete(ACCESS_KEY);
    tx.oncomplete = () => resolve(); tx.onerror = () => resolve();
  });
}

export async function setupOfflineFarmAccess(scopeKey: string, pin: string, validityDays: number): Promise<OfflineVaultMetadata> {
  const db = await openDb(scopeKey);
  if (!db) throw new Error("IndexedDB indisponível neste navegador/dispositivo.");
  const stored = await new Promise<unknown>((resolve, reject) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).get(STATE_KEY);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Não foi possível ler o cache existente."));
  });
  if (isEncryptedOfflineState(stored) && !readOfflineVaultMetadata(scopeKey)) {
    throw new Error("O cache local já está criptografado, mas faltam os metadados de desbloqueio; não foi alterado.");
  }
  const metadata = await createOfflineVault(scopeKey, pin, validityDays);
  if (stored && !isEncryptedOfflineState(stored)) {
    const encrypted = await encryptOfflineState(scopeKey, stored);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(encrypted, STATE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Não foi possível criptografar o cache existente."));
      tx.onabort = () => reject(tx.error ?? new Error("A migração do cache local foi cancelada."));
    });
  }
  return metadata;
}

export async function unlockOfflineFarmAccess(scopeKey: string, pin: string, offline: boolean): Promise<OfflineVaultMetadata> {
  return unlockOfflineVault(scopeKey, pin, { offline });
}

export function getOfflineFarmAccess(scopeKey: string): OfflineVaultMetadata | null { return readOfflineVaultMetadata(scopeKey); }
export function lockOfflineFarmAccess(scopeKey: string): void { lockOfflineVault(scopeKey); }
export function validateOfflineFarmAccess(scopeKey: string): Promise<void> { return refreshOfflineValidation(scopeKey); }
export function setOfflineFarmValidity(scopeKey: string, days: number): Promise<OfflineVaultMetadata> { return updateOfflineValidity(scopeKey, days); }
export function forgetOfflineFarmAccess(scopeKey: string): void { forgetOfflineVault(scopeKey); }
export async function clearOfflineFarmCache(scopeKey: string): Promise<void> {
  await clearFarmState(scopeKey);
  forgetOfflineVault(scopeKey);
}
export const STATUS_LABEL: Record<FieldStatus, string> = { healthy: "Saudável", attention: "Atenção", critical: "Alerta crítico", unvisited: "Sem vistoria" };
export const STATUS_COLOR: Record<FieldStatus, string> = { healthy: "#3d8b5f", attention: "#c58b25", critical: "#c7463d", unvisited: "#89918a" };
export const severityColor = (severity: Severity) => ({ Baixa: "#508a66", Média: "#c58b25", Alta: "#c7463d", Crítica: "#a92d30" })[severity];
export const fieldById = (state: AgroState, id: string) => state.fields.find(field => field.id === id);
export const farmCenterDefault = farmCenter;

export function deriveAgroState(state: AgroState): AgroState {
  const now = Date.now();
  return { ...state, fields: state.fields.map(field => {
    const related = state.observations.filter(item => item.fieldId === field.id);
    const open = related.filter(item => !item.resolved);
    const status: FieldStatus = open.some(item => item.severity === "Alta" || item.severity === "Crítica") ? "critical"
      : open.some(item => item.severity === "Baixa" || item.severity === "Média") ? "attention"
      : field.lastVisit && now - new Date(field.lastVisit).getTime() <= 7 * 24 * 60 * 60 * 1000 ? "healthy" : "unvisited";
    return { ...field, status };
  }) };
}

