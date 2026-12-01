import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { applyLocalDocumentTrash, applyLocalPhotoTrash, applyOccurrenceDocumentReplacement, cacheOccurrencePhotosOffline, mergeServerRecords, moveToLocalTrash, offlinePhotoSource, photoIdFromSource, reassignConflictedOccurrenceField, restoreFromLocalTrash, resolveFieldBoundaryConflict, retryConflictedFieldWithNewId, stageFieldBoundaryUpdate, type AgroState, type Field } from "./agrohub-data";

describe("mergeServerRecords", () => {
  it("keeps a local pending/conflicted draft when the server already has the same id", () => {
    const server = [{ id: "same-id", value: "remote", syncStatus: "synced" }];
    const local = [{ id: "same-id", value: "local draft", syncStatus: "conflict" }];
    const merged = mergeServerRecords(server, local, new Set<string>(), item => item.syncStatus !== "synced");
    expect(merged).toEqual(local);
  });

  it("retains unmatched pending and explicitly preserved local records", () => {
    const server = [{ id: "server", value: "current" }];
    const local = [{ id: "pending", value: "queued" }, { id: "restoring", value: "restore" }];
    expect(mergeServerRecords(server, local, new Set(["restoring"]), item => item.id === "pending")).toEqual([
      { id: "server", value: "current" }, ...local,
    ]);
  });
});

describe("individual occurrence photo trash", () => {
  const photoA = "a".repeat(64);
  const photoB = "b".repeat(64);
  const sourceA = `/api/media/${photoA}`;
  const sourceB = `/api/media/${photoB}`;
  const stateWithPhotos = (): AgroState => ({
    fields: [], observations: [{ id: "occ-1", fieldId: "field-1", title: "Vistoria", severity: "Baixa", phenology: "", symptoms: [], date: "2026-11-13", author: "", latitude: null, longitude: null, notes: "", syncStatus: "synced", photos: [sourceA, sourceB] }],
    treatments: [], references: [], financeEntries: [], seasons: [], harvests: [], tasks: [], localTrash: [], trashOperations: [], updatedAt: "", lastSyncAt: null,
  });

  it("accepts only local server media paths with UUIDs", () => {
    expect(photoIdFromSource(sourceA)).toBe(photoA);
    expect(photoIdFromSource("/api/media/550e8400-e29b-41d4-a716-446655440000")).toBe("550e8400-e29b-41d4-a716-446655440000");
    expect(photoIdFromSource("https://example.test/api/media/" + photoA)).toBeNull();
    expect(photoIdFromSource("data:image/png;base64,AAAA")).toBeNull();
    expect(photoIdFromSource("/api/media/not-a-uuid")).toBeNull();
  });

  it("moves one synced photo to recoverable local trash and restores it once", () => {
    const original = stateWithPhotos();
    const moved = moveToLocalTrash(original, "photo", photoA, { deletedAt: "2026-11-13T12:00:00.000Z", mutationId: "delete-1", serverBacked: true });
    expect(moved.state.observations[0]?.photos).toEqual([sourceB]);
    expect(moved.entry).toMatchObject({ type: "photo", record: { id: photoA, occurrenceId: "occ-1", src: sourceA }, serverBacked: true, pendingAction: "delete" });
    expect(applyLocalPhotoTrash({ ...original, localTrash: [moved.entry!] }).observations[0]?.photos).toEqual([sourceB]);

    const restored = restoreFromLocalTrash(moved.state, moved.entry!);
    expect(restored.observations[0]?.photos).toEqual([sourceB, sourceA]);
    expect(restoreFromLocalTrash(restored, moved.entry!).observations[0]?.photos).toEqual([sourceB, sourceA]);
    expect(restored.localTrash).toHaveLength(0);
  });

  it("keeps a deleted server photo hidden and reapplies a queued restore after refresh", () => {
    const original = stateWithPhotos();
    const moved = moveToLocalTrash(original, "photo", photoA, { deletedAt: "2026-11-13T12:00:00.000Z", mutationId: "delete-1", serverBacked: true });
    const deletedEntry = { ...moved.entry!, serverState: "deleted" as const, pendingAction: null };
    expect(applyLocalPhotoTrash({ ...original, localTrash: [deletedEntry] }).observations[0]?.photos).toEqual([sourceB]);
    const restoringEntry = { ...deletedEntry, mutationId: "restore-1", pendingAction: "restore" as const };
    expect(applyLocalPhotoTrash({ ...original, localTrash: [restoringEntry] }).observations[0]?.photos).toEqual([sourceA, sourceB]);
  });

  it("maps compressed photo bytes to the same stable media id used by the server", async () => {
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]);
    const dataUrl = `data:image/jpeg;base64,${bytes.toString("base64")}`;
    const imageHash = createHash("sha256").update(bytes).digest("hex");
    const mediaId = createHash("sha256").update(`occ-1:${imageHash}`).digest("hex");

    await expect(cacheOccurrencePhotosOffline("occ-1", [dataUrl])).resolves.toEqual({ [mediaId]: dataUrl });
  });

  it("renders only a local copy when resolving an API photo for offline use", () => {
    const original = stateWithPhotos();
    const cached = "data:image/png;base64,AA==";
    original.observations[0]!.offlinePhotoCache = { [photoA]: cached };

    expect(offlinePhotoSource(original.observations[0]!, sourceA)).toBe(cached);
    expect(offlinePhotoSource(original.observations[0]!, sourceB)).toBeNull();
    expect(offlinePhotoSource(original.observations[0]!, cached)).toBe(cached);
  });

  it("keeps the encrypted local photo copy through an offline trash restore", () => {
    const original = stateWithPhotos();
    original.observations[0]!.offlinePhotoCache = { [photoA]: "data:image/png;base64,AA==" };
    const moved = moveToLocalTrash(original, "photo", photoA, { deletedAt: "2026-11-13T12:00:00.000Z", mutationId: "delete-1", serverBacked: true });
    expect(moved.entry).toMatchObject({ record: { offlineSrc: "data:image/png;base64,AA==" } });
    expect(moved.state.observations[0]?.offlinePhotoCache).not.toHaveProperty(photoA);

    const restored = restoreFromLocalTrash(moved.state, moved.entry!);
    expect(restored.observations[0]?.offlinePhotoCache).toEqual({ [photoA]: "data:image/png;base64,AA==" });
  });
});

describe("individual occurrence document trash", () => {
  const documentId = "c".repeat(64);
  const document = { id: documentId, displayName: "laudo.pdf", sizeBytes: 120, sha256: "d".repeat(64), dataUrl: "data:application/pdf;base64,JVBERi0=" };
  const stateWithDocument = (): AgroState => ({
    fields: [], observations: [{ id: "occ-1", fieldId: "field-1", title: "Vistoria", severity: "Baixa", phenology: "", symptoms: [], date: "2026-11-13", author: "", latitude: null, longitude: null, notes: "", syncStatus: "synced", photos: [], documents: [document] }],
    treatments: [], references: [], financeEntries: [], seasons: [], harvests: [], tasks: [], localTrash: [], trashOperations: [], updatedAt: "", lastSyncAt: null,
  });

  it("hides a removed PDF after server refresh and restores its encrypted local copy", () => {
    const original = stateWithDocument();
    const moved = moveToLocalTrash(original, "document", documentId, { deletedAt: "2026-11-13T12:00:00.000Z", mutationId: "delete-doc", serverBacked: true });
    expect(moved.entry).toMatchObject({ type: "document", record: { id: documentId, occurrenceId: "occ-1", displayName: "laudo.pdf" }, pendingAction: "delete" });
    expect(moved.state.observations[0]?.documents).toEqual([]);
    expect(applyLocalDocumentTrash({ ...original, localTrash: [moved.entry!] }).observations[0]?.documents).toEqual([]);
    const restored = restoreFromLocalTrash(moved.state, moved.entry!);
    expect(restored.observations[0]?.documents).toEqual([document]);
    expect(restored.localTrash).toHaveLength(0);
  });

  it("keeps the replaced PDF in recoverable trash and activates the replacement", () => {
    const state = stateWithDocument();
    const replacement = { id: "e".repeat(64), displayName: "laudo-atualizado.pdf", sizeBytes: 180, sha256: "f".repeat(64), dataUrl: "data:application/pdf;base64,JVBERi0y" };
    const next = applyOccurrenceDocumentReplacement(state, "occ-1", documentId, replacement, "2026-11-15T12:00:00.000Z");
    expect(next.observations[0]?.documents).toEqual([replacement]);
    expect(next.localTrash).toHaveLength(1);
    expect(next.localTrash[0]).toMatchObject({
      type: "document", record: { id: documentId, occurrenceId: "occ-1", displayName: "laudo.pdf", dataUrl: document.dataUrl },
      serverBacked: true, serverState: "deleted", pendingAction: null, mutationId: null,
      deletedAt: "2026-11-15T12:00:00.000Z", expiresAt: new Date(Date.parse("2026-11-15T12:00:00.000Z") + 30 * 24 * 60 * 60 * 1000).toISOString(),
    });
    expect(restoreFromLocalTrash(next, next.localTrash[0]!).observations[0]?.documents).toEqual([replacement, document]);
  });
});

describe("retryConflictedFieldWithNewId", () => {
  const emptyState = (): AgroState => ({ fields: [], observations: [], treatments: [], references: [], financeEntries: [], seasons: [], harvests: [], tasks: [], localTrash: [], trashOperations: [], updatedAt: "", lastSyncAt: null });

  it("re-keys the conflicted field and only unsent dependent records", () => {
    const state = emptyState();
    state.fields = [{ id: "field-old", name: "Local", crop: "Milho", area: 2, status: "unvisited", lastVisit: null, center: [0, 0], boundary: [], syncStatus: "conflict", syncConflictReason: "UUID em uso" }];
    state.observations = [
      { id: "occ-pending", fieldId: "field-old", title: "Nova", severity: "Baixa", phenology: "", symptoms: [], date: "2026-01-01", author: "", latitude: null, longitude: null, notes: "", syncStatus: "pending", photos: [] },
      { id: "occ-synced", fieldId: "field-old", title: "Salva", severity: "Baixa", phenology: "", symptoms: [], date: "2026-01-01", author: "", latitude: null, longitude: null, notes: "", syncStatus: "synced", photos: [] },
    ];
    state.seasons = [
      { id: "season-new", fieldId: "field-old", crop: "Milho", name: "Safra nova", startedAt: "2026-01-01", endedAt: null, pendingOperation: "create", syncStatus: "pending" },
      { id: "season-edit", fieldId: "field-old", crop: "Milho", name: "Safra editada", startedAt: "2026-01-01", endedAt: null, pendingOperation: "update", syncStatus: "pending" },
    ];
    state.harvests = [
      { id: "harvest-new", fieldId: "field-old", seasonId: "season-new", quantityKg: 10, areaHectares: 1, harvestedAt: "2026-02-01", notes: null, pendingOperation: "create", syncStatus: "pending" },
      { id: "harvest-edit", fieldId: "field-old", seasonId: "season-new", quantityKg: 11, areaHectares: 1, harvestedAt: "2026-02-01", notes: null, pendingOperation: "update", syncStatus: "pending" },
    ];
    state.financeEntries = [
      { id: "finance-new", fieldId: "field-old", seasonId: null, kind: "expense", category: "insumo", description: "Novo", amountCents: 100, occurredAt: "2026-01-01", dueAt: null, settledAt: null, pendingOperation: "create", syncStatus: "pending" },
      { id: "finance-edit", fieldId: "field-old", seasonId: null, kind: "expense", category: "insumo", description: "Editado", amountCents: 100, occurredAt: "2026-01-01", dueAt: null, settledAt: null, pendingOperation: "update", syncStatus: "pending" },
    ];
    state.tasks = [
      { id: "task-new", fieldId: "field-old", assignedTo: null, title: "Nova", description: null, dueAt: null, status: "open", createdAt: "2026-01-01", syncStatus: "pending_create" },
      { id: "task-edit", fieldId: "field-old", assignedTo: null, title: "Editada", description: null, dueAt: null, status: "open", createdAt: "2026-01-01", syncStatus: "pending_update" },
    ];
    state.treatments = [
      { id: "treatment-new", fieldId: "field-old", occurrenceId: null, product: "Produto", dose: "1", sprayVolume: "2", deadline: "2026-02-01", status: "planned", plannedBy: "", pendingPlan: true, syncStatus: "pending" },
      { id: "treatment-execution", fieldId: "field-old", occurrenceId: null, product: "Produto", dose: "1", sprayVolume: "2", deadline: "2026-02-01", status: "executed", plannedBy: "", pendingExecution: { weather: "", quantityUsed: 1, executedAt: "2026-02-01" }, syncStatus: "pending" },
    ];
    state.localTrash = [
      { type: "task", record: { id: "trashed-local-task", fieldId: "field-old", assignedTo: null, title: "Local", description: null, dueAt: null, status: "open", createdAt: "2026-01-01", syncStatus: "pending_create" }, deletedAt: "2026-01-01", expiresAt: "2026-02-01", mutationId: null, serverBacked: false, serverState: "active", pendingAction: null },
      { type: "task", record: { id: "trashed-server-task", fieldId: "field-old", assignedTo: null, title: "Servidor", description: null, dueAt: null, status: "open", createdAt: "2026-01-01", syncStatus: "synced" }, deletedAt: "2026-01-01", expiresAt: "2026-02-01", mutationId: "delete-1", serverBacked: true, serverState: "deleted", pendingAction: "restore" },
    ];

    const next = retryConflictedFieldWithNewId(state, "field-old", "field-new");
    expect(next.fields[0]).toMatchObject({ id: "field-new", syncStatus: "pending", syncConflictReason: undefined });
    expect(next.observations.map(item => item.fieldId)).toEqual(["field-new", "field-old"]);
    expect(next.seasons.map(item => item.fieldId)).toEqual(["field-new", "field-old"]);
    expect(next.harvests.map(item => item.fieldId)).toEqual(["field-new", "field-old"]);
    expect(next.financeEntries.map(item => item.fieldId)).toEqual(["field-new", "field-old"]);
    expect(next.tasks.map(item => item.fieldId)).toEqual(["field-new", "field-old"]);
    expect(next.treatments.map(item => item.fieldId)).toEqual(["field-new", "field-old"]);
    expect(next.localTrash[0]).toMatchObject({ record: { fieldId: "field-new" } });
    expect(next.localTrash[1]).toMatchObject({ record: { fieldId: "field-old" } });
  });

  it("leaves state unchanged for non-conflicted fields and rejects reused ids", () => {
    const state = emptyState();
    state.fields = [{ id: "field-old", name: "Local", crop: "Milho", area: 2, status: "unvisited", lastVisit: null, center: [0, 0], boundary: [], syncStatus: "pending" }];
    expect(retryConflictedFieldWithNewId(state, "field-old", "field-new")).toBe(state);
    state.fields.push({ ...state.fields[0]!, id: "taken", syncStatus: "synced" });
    state.fields[0]!.syncStatus = "conflict";
    expect(() => retryConflictedFieldWithNewId(state, "field-old", "taken")).toThrow("já está em uso");
  });
});

describe("reassignConflictedOccurrenceField", () => {
  it("changes only the pending occurrence's field and preserves its photos and payload", () => {
    const state: AgroState = {
      fields: [{ id: "550e8400-e29b-41d4-a716-446655440000", name: "Talhão certo", crop: "Soja", area: 2, status: "healthy", lastVisit: null, center: [0, 0], boundary: [], syncStatus: "synced" }],
      observations: [
        { id: "occ-pending", fieldId: "legacy-field-id", title: "Vistoria", severity: "Média", phenology: "R5", symptoms: ["Clorose"], date: "2026-11-17T12:00:00.000Z", author: "Equipe", latitude: -15, longitude: -56, notes: "Rascunho preservado", syncStatus: "conflict", syncConflictReason: "Identificador inválido", photos: ["data:image/jpeg;base64,cGhvdG8="], offlinePhotoCache: { "photo-hash": "data:image/jpeg;base64,b2ZmbGluZQ==" }, documents: [{ displayName: "laudo.pdf", dataUrl: "data:application/pdf;base64,JVBERi0=" }] },
        { id: "occ-synced", fieldId: "legacy-field-id", title: "Já salva", severity: "Baixa", phenology: "", symptoms: [], date: "2026-11-16T12:00:00.000Z", author: "Equipe", latitude: null, longitude: null, notes: "Servidor", syncStatus: "synced", photos: [] },
      ],
      treatments: [], references: [], financeEntries: [], seasons: [], harvests: [], tasks: [], localTrash: [], trashOperations: [], updatedAt: "", lastSyncAt: null,
    };

    const next = reassignConflictedOccurrenceField(state, "occ-pending", "550e8400-e29b-41d4-a716-446655440000");
    expect(next.observations[0]).toMatchObject({
      id: "occ-pending", fieldId: "550e8400-e29b-41d4-a716-446655440000", syncStatus: "pending", syncConflictReason: undefined,
      title: "Vistoria", notes: "Rascunho preservado", photos: state.observations[0]!.photos,
      offlinePhotoCache: state.observations[0]!.offlinePhotoCache, documents: state.observations[0]!.documents,
    });
    expect(next.observations[1]).toBe(state.observations[1]);
  });

  it("does nothing if the replacement field or conflicted occurrence is missing", () => {
    const state: AgroState = {
      fields: [], observations: [], treatments: [], references: [], financeEntries: [], seasons: [], harvests: [], tasks: [], localTrash: [], trashOperations: [], updatedAt: "", lastSyncAt: null,
    };
    expect(reassignConflictedOccurrenceField(state, "missing", "missing")).toBe(state);
  });
});

describe("offline field boundary edits", () => {
  const original: [number, number][] = [[-20, -50], [-20, -49], [-19, -49]];
  const localBoundary: [number, number][] = [[-20.1, -50], [-20, -49], [-19, -49]];
  const serverBoundary: [number, number][] = [[-20, -50], [-20.1, -49], [-19, -49]];
  const field: Field = { id: "field-1", name: "Talhão", crop: "Soja", area: 12, status: "healthy", lastVisit: null, center: [-19.5, -49.5], boundary: original, syncStatus: "synced" };
  const state: AgroState = { fields: [], observations: [], treatments: [], references: [], financeEntries: [], seasons: [], harvests: [], tasks: [], localTrash: [], trashOperations: [], updatedAt: "", lastSyncAt: null };

  it("stages an edit against the saved boundary as the compare-and-swap base", () => {
    const pending = stageFieldBoundaryUpdate(field, localBoundary, "mutation-1");
    expect(pending).toMatchObject({ syncStatus: "pending", syncOperation: "update", pendingMutationId: "mutation-1", expectedCoordinates: original, boundary: localBoundary });
    expect(field.boundary).toEqual(original);
  });

  it("keeps the saved map center near the antimeridian after editing geometry", () => {
    const boundary: [number, number][] = [[10, 179.8], [10, -179.8], [11, -179.8], [11, 179.8]];
    const pending = stageFieldBoundaryUpdate(field, boundary, "mutation-antimeridian");
    expect(pending.center[0]).toBeCloseTo(10.5, 10);
    expect(Math.abs(pending.center[1])).toBeCloseTo(180, 1);
  });

  it("can adopt the server version or reapply the local boundary on its new base", () => {
    const conflicted = { ...field, ...stageFieldBoundaryUpdate(field, localBoundary, "mutation-1"), syncStatus: "conflict" as const, serverVersion: { ...field, name: "Talhão atualizado", boundary: serverBoundary, center: [-19.5, -49.5] as [number, number] } };
    const conflictState = { ...state, fields: [conflicted] };
    expect(resolveFieldBoundaryConflict(conflictState, field.id, "server").fields[0]).toMatchObject({ syncStatus: "synced", name: "Talhão atualizado", boundary: serverBoundary });
    expect(resolveFieldBoundaryConflict(conflictState, field.id, "reapply", "mutation-2").fields[0]).toMatchObject({ syncStatus: "pending", syncOperation: "update", pendingMutationId: "mutation-2", expectedCoordinates: serverBoundary, boundary: localBoundary, name: "Talhão atualizado" });
  });
});
