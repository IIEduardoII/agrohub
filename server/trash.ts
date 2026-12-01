import { TRPCError } from "@trpc/server";
import { and, eq, inArray, isNotNull, isNull, lte, notExists } from "drizzle-orm";
import { z } from "zod";
import {
  agrohubAudit, agrohubFarms, agrohubFields, agrohubFinanceEntries, agrohubHarvests, agrohubMemberships, agrohubOccurrences,
  agrohubOccurrenceDocuments, agrohubPhotos, agrohubReferences, agrohubSeasons, agrohubTasks, agrohubTreatments, agrohubUserPermissions, agrohubUsers,
} from "../drizzle/schema";
import { isTrashRestorable, trashExpiresAt, TRASH_ENTITY_TYPES, TRASH_RETENTION_MS } from "../shared/trash";
import { DEFAULT_USER_CAPABILITIES } from "../shared/permissions";
import { hasAgroCapability } from "./agrohub-authorization";
import { getDb } from "./db";
import { agroManagerProcedure, router } from "./_core/trpc";
import { removeLocalMediaFiles } from "./local-media";
import { removeOccurrenceDocumentFiles } from "./local-documents";

const trashType = z.enum(TRASH_ENTITY_TYPES);
type TrashType = z.infer<typeof trashType>;
const uuidId = z.string().uuid();
const photoId = z.union([uuidId, z.string().regex(/^[0-9a-f]{64}$/i)]);
const trashMutationInput = z.object({ type: trashType, id: z.string(), mutationId: z.string().uuid() }).superRefine(({ type, id }, context) => {
  if (!(type === "photo" || type === "document" ? photoId : uuidId).safeParse(id).success) {
    context.addIssue({ code: "custom", path: ["id"], message: "Identificador inválido para esse tipo de registro." });
  }
});

async function purgeExpiredRecords(farmId: string, workspaceId: string, now = new Date()) {
  const db = await getDb();
  if (!db) return;
  const cutoff = new Date(now.getTime() - TRASH_RETENTION_MS);
  const expiredPhotos = await db.select({ id: agrohubPhotos.id, objectKey: agrohubPhotos.objectKey })
    .from(agrohubPhotos).innerJoin(agrohubOccurrences, eq(agrohubOccurrences.id, agrohubPhotos.occurrenceId))
    .where(and(eq(agrohubOccurrences.farmId, farmId), lte(agrohubPhotos.deletedAt, cutoff)));
  await removeLocalMediaFiles(expiredPhotos.map(photo => photo.objectKey));
  const expiredDocuments = await db.select({ objectKey: agrohubOccurrenceDocuments.objectKey })
    .from(agrohubOccurrenceDocuments).innerJoin(agrohubOccurrences, eq(agrohubOccurrences.id, agrohubOccurrenceDocuments.occurrenceId))
    .where(and(eq(agrohubOccurrences.farmId, farmId), lte(agrohubOccurrences.deletedAt, cutoff)));
  const expiredIndividualDocuments = await db.select({ objectKey: agrohubOccurrenceDocuments.objectKey })
    .from(agrohubOccurrenceDocuments).innerJoin(agrohubOccurrences, eq(agrohubOccurrences.id, agrohubOccurrenceDocuments.occurrenceId))
    .where(and(eq(agrohubOccurrences.farmId, farmId), lte(agrohubOccurrenceDocuments.deletedAt, cutoff)));
  await removeOccurrenceDocumentFiles(expiredDocuments.map(document => document.objectKey));
  await removeOccurrenceDocumentFiles(expiredIndividualDocuments.map(document => document.objectKey));

  db.transaction(tx => {
    if (expiredPhotos.length) tx.delete(agrohubPhotos).where(inArray(agrohubPhotos.id, expiredPhotos.map(photo => photo.id))).run();
    if (expiredIndividualDocuments.length) tx.delete(agrohubOccurrenceDocuments).where(inArray(agrohubOccurrenceDocuments.objectKey, expiredIndividualDocuments.map(document => document.objectKey))).run();
    tx.delete(agrohubHarvests).where(and(eq(agrohubHarvests.farmId, farmId), lte(agrohubHarvests.deletedAt, cutoff))).run();
    tx.delete(agrohubTreatments).where(and(eq(agrohubTreatments.farmId, farmId), lte(agrohubTreatments.deletedAt, cutoff))).run();
    tx.delete(agrohubFinanceEntries).where(and(eq(agrohubFinanceEntries.farmId, farmId), lte(agrohubFinanceEntries.deletedAt, cutoff))).run();
    tx.delete(agrohubTasks).where(and(eq(agrohubTasks.farmId, farmId), lte(agrohubTasks.deletedAt, cutoff))).run();
    tx.delete(agrohubOccurrences).where(and(
      eq(agrohubOccurrences.farmId, farmId), lte(agrohubOccurrences.deletedAt, cutoff),
      notExists(tx.select({ id: agrohubPhotos.id }).from(agrohubPhotos).where(eq(agrohubPhotos.occurrenceId, agrohubOccurrences.id))),
    )).run();
    tx.delete(agrohubSeasons).where(and(
      eq(agrohubSeasons.farmId, farmId), lte(agrohubSeasons.deletedAt, cutoff),
      notExists(tx.select({ id: agrohubHarvests.id }).from(agrohubHarvests).where(eq(agrohubHarvests.seasonId, agrohubSeasons.id))),
    )).run();
    tx.delete(agrohubFields).where(and(
      eq(agrohubFields.farmId, farmId), lte(agrohubFields.deletedAt, cutoff),
      notExists(tx.select({ id: agrohubTasks.id }).from(agrohubTasks).where(eq(agrohubTasks.fieldId, agrohubFields.id))),
      notExists(tx.select({ id: agrohubOccurrences.id }).from(agrohubOccurrences).where(eq(agrohubOccurrences.fieldId, agrohubFields.id))),
      notExists(tx.select({ id: agrohubTreatments.id }).from(agrohubTreatments).where(eq(agrohubTreatments.fieldId, agrohubFields.id))),
      notExists(tx.select({ id: agrohubSeasons.id }).from(agrohubSeasons).where(eq(agrohubSeasons.fieldId, agrohubFields.id))),
      notExists(tx.select({ id: agrohubHarvests.id }).from(agrohubHarvests).where(eq(agrohubHarvests.fieldId, agrohubFields.id))),
    )).run();
    tx.delete(agrohubReferences).where(and(eq(agrohubReferences.workspaceId, workspaceId), lte(agrohubReferences.deletedAt, cutoff))).run();
  });
}

const requiredCapability: Record<TrashType, Parameters<typeof hasAgroCapability>[1]> = {
  field: "fields.create", occurrence: "occurrences.create", photo: "occurrences.create", document: "occurrences.create",
  reference: "library.create", treatment: "treatments.plan", finance: "finance.update",
  season: "seasons.update", harvest: "harvests.update", task: "tasks.create",
};

const readableCapability: Record<TrashType, Parameters<typeof hasAgroCapability>[1]> = {
  field: "fields.read", occurrence: "occurrences.read", photo: "occurrences.read", document: "occurrences.read", reference: "library.read",
  treatment: "treatments.read", finance: "finance.read", season: "seasons.read", harvest: "harvests.read", task: "tasks.read",
};

async function setDeletedAt(type: TrashType, id: string, farmId: string, workspaceId: string, userId: string, role: string, mutationId: string, at: Date | null) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Banco indisponível." });
  const action = at ? "trashed" : "restored";
  const priorAudit = await db.select({ details: agrohubAudit.details }).from(agrohubAudit).where(and(
    eq(agrohubAudit.farmId, farmId), eq(agrohubAudit.userId, userId), eq(agrohubAudit.entityType, type), eq(agrohubAudit.entityId, id), eq(agrohubAudit.action, action),
  ));
  const replay = priorAudit.find(event => event.details && typeof event.details === "object" && "mutationId" in event.details && event.details.mutationId === mutationId);
  if (replay) {
    const recordedDate = replay.details && typeof replay.details === "object" && "deletedAt" in replay.details ? replay.details.deletedAt : null;
    if (at) {
      const current = await findDeletedTrashEntry(type, id, farmId, workspaceId, userId);
      if (typeof recordedDate !== "string" || current?.deletedAt?.toISOString() !== recordedDate) {
        throw new TRPCError({ code: "CONFLICT", message: "O registro mudou desde esta operação. Atualize a lista e tente novamente." });
      }
      return { success: true as const, deletedAt: new Date(recordedDate) };
    }
    const current = await findActiveTrashEntry(type, id, farmId, workspaceId, userId);
    if (recordedDate !== null || !current) throw new TRPCError({ code: "CONFLICT", message: "O registro mudou desde esta operação. Atualize a lista e tente novamente." });
    return { success: true as const, deletedAt: null };
  }
  const notDeleted = at ? isNull : isNotNull;
  if (at && type === "field") {
    const dependents = await Promise.all([
      db.select({ id: agrohubTasks.id }).from(agrohubTasks).where(and(eq(agrohubTasks.fieldId, id), isNull(agrohubTasks.deletedAt))),
      db.select({ id: agrohubOccurrences.id }).from(agrohubOccurrences).where(and(eq(agrohubOccurrences.fieldId, id), isNull(agrohubOccurrences.deletedAt))),
      db.select({ id: agrohubTreatments.id }).from(agrohubTreatments).where(and(eq(agrohubTreatments.fieldId, id), isNull(agrohubTreatments.deletedAt))),
      db.select({ id: agrohubSeasons.id }).from(agrohubSeasons).where(and(eq(agrohubSeasons.fieldId, id), isNull(agrohubSeasons.deletedAt))),
      db.select({ id: agrohubHarvests.id }).from(agrohubHarvests).where(and(eq(agrohubHarvests.fieldId, id), isNull(agrohubHarvests.deletedAt))),
    ]);
    if (dependents.some(rows => rows.length)) throw new TRPCError({ code: "CONFLICT", message: "Mova os registros ativos deste talhão para a lixeira antes de removê-lo." });
  }
  if (at && type === "season") {
    const harvests = await db.select({ id: agrohubHarvests.id }).from(agrohubHarvests).where(and(eq(agrohubHarvests.seasonId, id), isNull(agrohubHarvests.deletedAt)));
    if (harvests.length) throw new TRPCError({ code: "CONFLICT", message: "Mova as colheitas desta safra para a lixeira antes de removê-la." });
  }
  const [existing] = await (async () => {
    switch (type) {
      case "field": return db.select().from(agrohubFields).where(and(eq(agrohubFields.id, id), eq(agrohubFields.farmId, farmId), notDeleted(agrohubFields.deletedAt))).limit(1);
      case "occurrence": return db.select().from(agrohubOccurrences).where(and(eq(agrohubOccurrences.id, id), eq(agrohubOccurrences.farmId, farmId), notDeleted(agrohubOccurrences.deletedAt))).limit(1);
      case "photo": return db.select({ id: agrohubPhotos.id, occurrenceId: agrohubPhotos.occurrenceId, farmId: agrohubOccurrences.farmId }).from(agrohubPhotos).innerJoin(agrohubOccurrences, eq(agrohubOccurrences.id, agrohubPhotos.occurrenceId)).where(and(eq(agrohubPhotos.id, id), eq(agrohubOccurrences.farmId, farmId), notDeleted(agrohubPhotos.deletedAt))).limit(1);
      case "document": return db.select({ id: agrohubOccurrenceDocuments.id, occurrenceId: agrohubOccurrenceDocuments.occurrenceId, farmId: agrohubOccurrences.farmId }).from(agrohubOccurrenceDocuments).innerJoin(agrohubOccurrences, eq(agrohubOccurrences.id, agrohubOccurrenceDocuments.occurrenceId)).where(and(eq(agrohubOccurrenceDocuments.id, id), eq(agrohubOccurrenceDocuments.workspaceId, workspaceId), eq(agrohubOccurrences.farmId, farmId), isNull(agrohubOccurrences.deletedAt), notDeleted(agrohubOccurrenceDocuments.deletedAt))).limit(1);
      case "reference": return db.select().from(agrohubReferences).where(and(eq(agrohubReferences.id, id), eq(agrohubReferences.workspaceId, workspaceId), eq(agrohubReferences.userId, userId), notDeleted(agrohubReferences.deletedAt))).limit(1);
      case "treatment": return db.select().from(agrohubTreatments).where(and(eq(agrohubTreatments.id, id), eq(agrohubTreatments.farmId, farmId), notDeleted(agrohubTreatments.deletedAt))).limit(1);
      case "finance": return db.select().from(agrohubFinanceEntries).where(and(eq(agrohubFinanceEntries.id, id), eq(agrohubFinanceEntries.farmId, farmId), notDeleted(agrohubFinanceEntries.deletedAt))).limit(1);
      case "season": return db.select().from(agrohubSeasons).where(and(eq(agrohubSeasons.id, id), eq(agrohubSeasons.farmId, farmId), notDeleted(agrohubSeasons.deletedAt))).limit(1);
      case "harvest": return db.select().from(agrohubHarvests).where(and(eq(agrohubHarvests.id, id), eq(agrohubHarvests.farmId, farmId), notDeleted(agrohubHarvests.deletedAt))).limit(1);
      case "task": return db.select().from(agrohubTasks).where(and(eq(agrohubTasks.id, id), eq(agrohubTasks.farmId, farmId), notDeleted(agrohubTasks.deletedAt))).limit(1);
    }
  })();
  if (!existing) throw new TRPCError({ code: "NOT_FOUND", message: "Registro não encontrado ou já está nesse estado." });
  const [occurrenceBeingRestored] = type === "occurrence" && !at
    ? await db.select({ deletedAt: agrohubOccurrences.deletedAt }).from(agrohubOccurrences).where(and(
      eq(agrohubOccurrences.id, id), eq(agrohubOccurrences.farmId, farmId), isNotNull(agrohubOccurrences.deletedAt),
    )).limit(1)
    : [];
  const occurrenceDeletionTime = occurrenceBeingRestored?.deletedAt;
  const occurrenceTrashEvents = type === "occurrence" && occurrenceDeletionTime
    ? await db.select({ details: agrohubAudit.details }).from(agrohubAudit).where(and(
      eq(agrohubAudit.farmId, farmId), eq(agrohubAudit.entityType, type), eq(agrohubAudit.entityId, id), eq(agrohubAudit.action, "trashed"),
    ))
    : [];
  const cascadeEvent = occurrenceTrashEvents.find(event => event.details && typeof event.details === "object"
    && "deletedAt" in event.details && event.details.deletedAt === occurrenceDeletionTime?.toISOString()
    && "cascadedPhotoIds" in event.details && Array.isArray(event.details.cascadedPhotoIds));
  const cascadedPhotoIds = cascadeEvent && cascadeEvent.details && typeof cascadeEvent.details === "object"
    && "cascadedPhotoIds" in cascadeEvent.details && Array.isArray(cascadeEvent.details.cascadedPhotoIds)
    ? cascadeEvent.details.cascadedPhotoIds as string[]
    : null;
  let trashedPhotoIds: string[] = [];

  db.transaction(tx => {
    const [actorMembership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
      .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
      .where(and(eq(agrohubMemberships.userId, userId), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
      .limit(1).all();
    if (!actorMembership || actorMembership.role !== role || !["owner", "admin"].includes(actorMembership.role)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "O acesso à lixeira mudou durante esta solicitação." });
    }
    const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
      eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
    )).limit(1).all();
    if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa neste espaço." });
    if (actorMembership.role !== "owner") {
      const permissions = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
        .from(agrohubUserPermissions).where(and(
          eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
          eq(agrohubUserPermissions.userId, userId),
        )).all();
      const can = (capability: Parameters<typeof hasAgroCapability>[1]) => permissions.find(row => row.capability === capability)?.allowed
        ?? (actorMembership.role === "admin" || DEFAULT_USER_CAPABILITIES.includes(capability));
      if (!can("team.manage") || !can(requiredCapability[type])) {
        throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para alterar este item da lixeira foi revogada." });
      }
    }
    if (at && type === "field") {
      const activeDependents = [
        tx.select({ id: agrohubTasks.id }).from(agrohubTasks).where(and(eq(agrohubTasks.fieldId, id), isNull(agrohubTasks.deletedAt))).limit(1).all(),
        tx.select({ id: agrohubOccurrences.id }).from(agrohubOccurrences).where(and(eq(agrohubOccurrences.fieldId, id), isNull(agrohubOccurrences.deletedAt))).limit(1).all(),
        tx.select({ id: agrohubTreatments.id }).from(agrohubTreatments).where(and(eq(agrohubTreatments.fieldId, id), isNull(agrohubTreatments.deletedAt))).limit(1).all(),
        tx.select({ id: agrohubSeasons.id }).from(agrohubSeasons).where(and(eq(agrohubSeasons.fieldId, id), isNull(agrohubSeasons.deletedAt))).limit(1).all(),
        tx.select({ id: agrohubHarvests.id }).from(agrohubHarvests).where(and(eq(agrohubHarvests.fieldId, id), isNull(agrohubHarvests.deletedAt))).limit(1).all(),
      ];
      if (activeDependents.some(rows => rows.length)) throw new TRPCError({ code: "CONFLICT", message: "Mova os registros ativos deste talhão para a lixeira antes de removê-lo." });
    }
    if (at && type === "season") {
      const activeHarvests = tx.select({ id: agrohubHarvests.id }).from(agrohubHarvests)
        .where(and(eq(agrohubHarvests.seasonId, id), isNull(agrohubHarvests.deletedAt))).limit(1).all();
      if (activeHarvests.length) throw new TRPCError({ code: "CONFLICT", message: "Mova as colheitas desta safra para a lixeira antes de removê-la." });
    }
    if (type === "photo") {
      const [activeOccurrence] = tx.select({ id: agrohubOccurrences.id }).from(agrohubPhotos)
        .innerJoin(agrohubOccurrences, eq(agrohubOccurrences.id, agrohubPhotos.occurrenceId)).where(and(
          eq(agrohubPhotos.id, id), eq(agrohubPhotos.workspaceId, workspaceId),
          eq(agrohubOccurrences.farmId, farmId), eq(agrohubOccurrences.workspaceId, workspaceId),
          isNull(agrohubOccurrences.deletedAt),
        )).limit(1).all();
      if (!activeOccurrence) throw new TRPCError({ code: "NOT_FOUND", message: "A ocorrência da foto não está mais ativa nesta fazenda." });
    }
    let changed = 0;
    switch (type) {
      case "field": changed = tx.update(agrohubFields).set({ deletedAt: at }).where(and(eq(agrohubFields.id, id), eq(agrohubFields.farmId, farmId), notDeleted(agrohubFields.deletedAt))).run().changes; break;
      case "occurrence": changed = tx.update(agrohubOccurrences).set({ deletedAt: at }).where(and(eq(agrohubOccurrences.id, id), eq(agrohubOccurrences.farmId, farmId), notDeleted(agrohubOccurrences.deletedAt))).run().changes; break;
      case "photo": changed = tx.update(agrohubPhotos).set({ deletedAt: at }).where(and(eq(agrohubPhotos.id, id), notDeleted(agrohubPhotos.deletedAt))).run().changes; break;
      case "document": {
        const activeOccurrenceIds = tx.select({ id: agrohubOccurrences.id }).from(agrohubOccurrences).where(and(
          eq(agrohubOccurrences.farmId, farmId), isNull(agrohubOccurrences.deletedAt),
        ));
        changed = tx.update(agrohubOccurrenceDocuments).set({ deletedAt: at }).where(and(
          eq(agrohubOccurrenceDocuments.id, id), eq(agrohubOccurrenceDocuments.workspaceId, workspaceId),
          notDeleted(agrohubOccurrenceDocuments.deletedAt), inArray(agrohubOccurrenceDocuments.occurrenceId, activeOccurrenceIds),
        )).run().changes;
        break;
      }
      case "reference": changed = tx.update(agrohubReferences).set({ deletedAt: at }).where(and(eq(agrohubReferences.id, id), eq(agrohubReferences.workspaceId, workspaceId), eq(agrohubReferences.userId, userId), notDeleted(agrohubReferences.deletedAt))).run().changes; break;
      case "treatment": changed = tx.update(agrohubTreatments).set({ deletedAt: at }).where(and(eq(agrohubTreatments.id, id), eq(agrohubTreatments.farmId, farmId), notDeleted(agrohubTreatments.deletedAt))).run().changes; break;
      case "finance": changed = tx.update(agrohubFinanceEntries).set({ deletedAt: at }).where(and(eq(agrohubFinanceEntries.id, id), eq(agrohubFinanceEntries.farmId, farmId), notDeleted(agrohubFinanceEntries.deletedAt))).run().changes; break;
      case "season": changed = tx.update(agrohubSeasons).set({ deletedAt: at }).where(and(eq(agrohubSeasons.id, id), eq(agrohubSeasons.farmId, farmId), notDeleted(agrohubSeasons.deletedAt))).run().changes; break;
      case "harvest": changed = tx.update(agrohubHarvests).set({ deletedAt: at }).where(and(eq(agrohubHarvests.id, id), eq(agrohubHarvests.farmId, farmId), notDeleted(agrohubHarvests.deletedAt))).run().changes; break;
      case "task": changed = tx.update(agrohubTasks).set({ deletedAt: at }).where(and(eq(agrohubTasks.id, id), eq(agrohubTasks.farmId, farmId), notDeleted(agrohubTasks.deletedAt))).run().changes; break;
    }
    if (changed !== 1) throw new TRPCError({ code: "CONFLICT", message: "O registro foi alterado em outra sessão. Atualize a lista." });
    if (type === "occurrence" && at) {
      trashedPhotoIds = tx.select({ id: agrohubPhotos.id }).from(agrohubPhotos).where(and(eq(agrohubPhotos.occurrenceId, id), isNull(agrohubPhotos.deletedAt))).all().map(photo => photo.id);
      if (trashedPhotoIds.length) tx.update(agrohubPhotos).set({ deletedAt: at }).where(and(eq(agrohubPhotos.occurrenceId, id), isNull(agrohubPhotos.deletedAt))).run();
    }
    if (type === "occurrence" && occurrenceDeletionTime) {
      const photoIds = cascadedPhotoIds ?? tx.select({ id: agrohubPhotos.id }).from(agrohubPhotos).where(and(
        eq(agrohubPhotos.occurrenceId, id), eq(agrohubPhotos.deletedAt, occurrenceDeletionTime),
      )).all().map(photo => photo.id);
      if (photoIds.length) tx.update(agrohubPhotos).set({ deletedAt: null }).where(and(
        eq(agrohubPhotos.occurrenceId, id), inArray(agrohubPhotos.id, photoIds), eq(agrohubPhotos.deletedAt, occurrenceDeletionTime),
      )).run();
    }
    tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId, entityType: type, entityId: id, action, details: {
      mutationId, deletedAt: at?.toISOString() ?? null, expiresAt: at ? trashExpiresAt(at).toISOString() : null,
      ...(type === "occurrence" && at ? { cascadedPhotoIds: trashedPhotoIds } : {}),
    } }).run();
  });
  return { success: true as const, deletedAt: at };
}

async function findDeletedTrashEntry(type: TrashType, id: string, farmId: string, workspaceId: string, userId: string) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Banco indisponível." });
  const [item] = await (async () => {
    switch (type) {
      case "field": return db.select({ deletedAt: agrohubFields.deletedAt }).from(agrohubFields).where(and(eq(agrohubFields.id, id), eq(agrohubFields.farmId, farmId), isNotNull(agrohubFields.deletedAt))).limit(1);
      case "occurrence": return db.select({ deletedAt: agrohubOccurrences.deletedAt }).from(agrohubOccurrences).where(and(eq(agrohubOccurrences.id, id), eq(agrohubOccurrences.farmId, farmId), isNotNull(agrohubOccurrences.deletedAt))).limit(1);
      case "photo": return db.select({ deletedAt: agrohubPhotos.deletedAt }).from(agrohubPhotos).innerJoin(agrohubOccurrences, eq(agrohubOccurrences.id, agrohubPhotos.occurrenceId)).where(and(eq(agrohubPhotos.id, id), eq(agrohubOccurrences.farmId, farmId), isNotNull(agrohubPhotos.deletedAt))).limit(1);
      case "document": return db.select({ deletedAt: agrohubOccurrenceDocuments.deletedAt }).from(agrohubOccurrenceDocuments).innerJoin(agrohubOccurrences, eq(agrohubOccurrences.id, agrohubOccurrenceDocuments.occurrenceId)).where(and(eq(agrohubOccurrenceDocuments.id, id), eq(agrohubOccurrenceDocuments.workspaceId, workspaceId), eq(agrohubOccurrences.farmId, farmId), isNull(agrohubOccurrences.deletedAt), isNotNull(agrohubOccurrenceDocuments.deletedAt))).limit(1);
      case "reference": return db.select({ deletedAt: agrohubReferences.deletedAt }).from(agrohubReferences).where(and(eq(agrohubReferences.id, id), eq(agrohubReferences.workspaceId, workspaceId), eq(agrohubReferences.userId, userId), isNotNull(agrohubReferences.deletedAt))).limit(1);
      case "treatment": return db.select({ deletedAt: agrohubTreatments.deletedAt }).from(agrohubTreatments).where(and(eq(agrohubTreatments.id, id), eq(agrohubTreatments.farmId, farmId), isNotNull(agrohubTreatments.deletedAt))).limit(1);
      case "finance": return db.select({ deletedAt: agrohubFinanceEntries.deletedAt }).from(agrohubFinanceEntries).where(and(eq(agrohubFinanceEntries.id, id), eq(agrohubFinanceEntries.farmId, farmId), isNotNull(agrohubFinanceEntries.deletedAt))).limit(1);
      case "season": return db.select({ deletedAt: agrohubSeasons.deletedAt }).from(agrohubSeasons).where(and(eq(agrohubSeasons.id, id), eq(agrohubSeasons.farmId, farmId), isNotNull(agrohubSeasons.deletedAt))).limit(1);
      case "harvest": return db.select({ deletedAt: agrohubHarvests.deletedAt }).from(agrohubHarvests).where(and(eq(agrohubHarvests.id, id), eq(agrohubHarvests.farmId, farmId), isNotNull(agrohubHarvests.deletedAt))).limit(1);
      case "task": return db.select({ deletedAt: agrohubTasks.deletedAt }).from(agrohubTasks).where(and(eq(agrohubTasks.id, id), eq(agrohubTasks.farmId, farmId), isNotNull(agrohubTasks.deletedAt))).limit(1);
    }
  })();
  return item ?? null;
}

async function findActiveTrashEntry(type: TrashType, id: string, farmId: string, workspaceId: string, userId: string) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Banco indisponível." });
  const [item] = await (async () => {
    switch (type) {
      case "field": return db.select({ id: agrohubFields.id }).from(agrohubFields).where(and(eq(agrohubFields.id, id), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt))).limit(1);
      case "occurrence": return db.select({ id: agrohubOccurrences.id }).from(agrohubOccurrences).where(and(eq(agrohubOccurrences.id, id), eq(agrohubOccurrences.farmId, farmId), isNull(agrohubOccurrences.deletedAt))).limit(1);
      case "photo": return db.select({ id: agrohubPhotos.id }).from(agrohubPhotos).innerJoin(agrohubOccurrences, eq(agrohubOccurrences.id, agrohubPhotos.occurrenceId)).where(and(eq(agrohubPhotos.id, id), eq(agrohubOccurrences.farmId, farmId), isNull(agrohubPhotos.deletedAt))).limit(1);
      case "document": return db.select({ id: agrohubOccurrenceDocuments.id }).from(agrohubOccurrenceDocuments).innerJoin(agrohubOccurrences, eq(agrohubOccurrences.id, agrohubOccurrenceDocuments.occurrenceId)).where(and(eq(agrohubOccurrenceDocuments.id, id), eq(agrohubOccurrenceDocuments.workspaceId, workspaceId), eq(agrohubOccurrences.farmId, farmId), isNull(agrohubOccurrences.deletedAt), isNull(agrohubOccurrenceDocuments.deletedAt))).limit(1);
      case "reference": return db.select({ id: agrohubReferences.id }).from(agrohubReferences).where(and(eq(agrohubReferences.id, id), eq(agrohubReferences.workspaceId, workspaceId), eq(agrohubReferences.userId, userId), isNull(agrohubReferences.deletedAt))).limit(1);
      case "treatment": return db.select({ id: agrohubTreatments.id }).from(agrohubTreatments).where(and(eq(agrohubTreatments.id, id), eq(agrohubTreatments.farmId, farmId), isNull(agrohubTreatments.deletedAt))).limit(1);
      case "finance": return db.select({ id: agrohubFinanceEntries.id }).from(agrohubFinanceEntries).where(and(eq(agrohubFinanceEntries.id, id), eq(agrohubFinanceEntries.farmId, farmId), isNull(agrohubFinanceEntries.deletedAt))).limit(1);
      case "season": return db.select({ id: agrohubSeasons.id }).from(agrohubSeasons).where(and(eq(agrohubSeasons.id, id), eq(agrohubSeasons.farmId, farmId), isNull(agrohubSeasons.deletedAt))).limit(1);
      case "harvest": return db.select({ id: agrohubHarvests.id }).from(agrohubHarvests).where(and(eq(agrohubHarvests.id, id), eq(agrohubHarvests.farmId, farmId), isNull(agrohubHarvests.deletedAt))).limit(1);
      case "task": return db.select({ id: agrohubTasks.id }).from(agrohubTasks).where(and(eq(agrohubTasks.id, id), eq(agrohubTasks.farmId, farmId), isNull(agrohubTasks.deletedAt))).limit(1);
    }
  })();
  return item ?? null;
}

export const trashRouter = router({
  list: agroManagerProcedure.query(async ({ ctx }) => {
    const db = await getDb(); const farmId = ctx.agroUser.farmId; const workspaceId = ctx.agroUser.workspaceId;
    if (!db || !farmId || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Fazenda indisponível." });
    if (!(await hasAgroCapability(ctx.agroUser, "team.manage"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode acessar a lixeira." });
    await purgeExpiredRecords(farmId, workspaceId);
    return db.transaction(tx => {
      const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
        .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId)).where(and(
          eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId),
          eq(agrohubUsers.active, true),
        )).limit(1).all();
      if (!membership || membership.role !== ctx.agroUser.role || !["owner", "admin"].includes(membership.role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "O acesso à lixeira mudou durante esta solicitação." });
      }
      const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
        eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
      )).limit(1).all();
      if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa neste espaço." });
      const permissions = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
        .from(agrohubUserPermissions).where(and(
          eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
          eq(agrohubUserPermissions.userId, ctx.agroUser.id),
        )).all();
      const can = (capability: Parameters<typeof hasAgroCapability>[1]) => membership.role === "owner"
        || (permissions.find(row => row.capability === capability)?.allowed
          ?? (membership.role === "admin" || DEFAULT_USER_CAPABILITIES.includes(capability)));
      if (!can("team.manage")) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode acessar a lixeira." });
      const allowedTypes = new Set(TRASH_ENTITY_TYPES.filter(type => can(readableCapability[type])));
      const [fields, occurrences, photos, documents, references, treatments, finance, seasons, harvests, tasks] = [
        tx.select({ id: agrohubFields.id, label: agrohubFields.name, deletedAt: agrohubFields.deletedAt }).from(agrohubFields).where(and(eq(agrohubFields.farmId, farmId), isNotNull(agrohubFields.deletedAt))).all(),
        tx.select({ id: agrohubOccurrences.id, label: agrohubOccurrences.phenology, deletedAt: agrohubOccurrences.deletedAt }).from(agrohubOccurrences).where(and(eq(agrohubOccurrences.farmId, farmId), isNotNull(agrohubOccurrences.deletedAt))).all(),
        tx.select({ id: agrohubPhotos.id, label: agrohubPhotos.id, deletedAt: agrohubPhotos.deletedAt }).from(agrohubPhotos).innerJoin(agrohubOccurrences, eq(agrohubOccurrences.id, agrohubPhotos.occurrenceId)).where(and(eq(agrohubOccurrences.farmId, farmId), isNull(agrohubOccurrences.deletedAt), isNotNull(agrohubPhotos.deletedAt))).all(),
        tx.select({ id: agrohubOccurrenceDocuments.id, label: agrohubOccurrenceDocuments.displayName, deletedAt: agrohubOccurrenceDocuments.deletedAt }).from(agrohubOccurrenceDocuments).innerJoin(agrohubOccurrences, eq(agrohubOccurrences.id, agrohubOccurrenceDocuments.occurrenceId)).where(and(eq(agrohubOccurrenceDocuments.workspaceId, workspaceId), eq(agrohubOccurrences.farmId, farmId), isNull(agrohubOccurrences.deletedAt), isNotNull(agrohubOccurrenceDocuments.deletedAt))).all(),
        tx.select({ id: agrohubReferences.id, label: agrohubReferences.title, deletedAt: agrohubReferences.deletedAt }).from(agrohubReferences).where(and(eq(agrohubReferences.workspaceId, workspaceId), eq(agrohubReferences.userId, ctx.agroUser.id), isNotNull(agrohubReferences.deletedAt))).all(),
        tx.select({ id: agrohubTreatments.id, label: agrohubTreatments.product, deletedAt: agrohubTreatments.deletedAt }).from(agrohubTreatments).where(and(eq(agrohubTreatments.farmId, farmId), isNotNull(agrohubTreatments.deletedAt))).all(),
        tx.select({ id: agrohubFinanceEntries.id, label: agrohubFinanceEntries.description, deletedAt: agrohubFinanceEntries.deletedAt }).from(agrohubFinanceEntries).where(and(eq(agrohubFinanceEntries.farmId, farmId), isNotNull(agrohubFinanceEntries.deletedAt))).all(),
        tx.select({ id: agrohubSeasons.id, label: agrohubSeasons.name, deletedAt: agrohubSeasons.deletedAt }).from(agrohubSeasons).where(and(eq(agrohubSeasons.farmId, farmId), isNotNull(agrohubSeasons.deletedAt))).all(),
        tx.select({ id: agrohubHarvests.id, label: agrohubHarvests.notes, deletedAt: agrohubHarvests.deletedAt }).from(agrohubHarvests).where(and(eq(agrohubHarvests.farmId, farmId), isNotNull(agrohubHarvests.deletedAt))).all(),
        tx.select({ id: agrohubTasks.id, label: agrohubTasks.title, deletedAt: agrohubTasks.deletedAt }).from(agrohubTasks).where(and(eq(agrohubTasks.farmId, farmId), isNotNull(agrohubTasks.deletedAt))).all(),
      ];
      return [
        ...fields.map(item => ({ ...item, type: "field" as const })),
        ...occurrences.map(item => ({ ...item, type: "occurrence" as const })),
        ...photos.map(item => ({ ...item, label: "Foto associada à ocorrência", type: "photo" as const })),
        ...documents.map(item => ({ ...item, type: "document" as const })),
        ...references.map(item => ({ ...item, type: "reference" as const })),
        ...treatments.map(item => ({ ...item, type: "treatment" as const })),
        ...finance.map(item => ({ ...item, type: "finance" as const })),
        ...seasons.map(item => ({ ...item, type: "season" as const })),
        ...harvests.map(item => ({ ...item, type: "harvest" as const })),
        ...tasks.map(item => ({ ...item, type: "task" as const })),
      ].filter(item => item.deletedAt && allowedTypes.has(item.type)).map(item => ({
        ...item, deletedAt: item.deletedAt!, label: item.label || "Registro", expiresAt: trashExpiresAt(item.deletedAt!).toISOString(),
        restorable: isTrashRestorable(item.deletedAt!),
      })).sort((a, b) => b.deletedAt!.getTime() - a.deletedAt!.getTime());
    });
  }),
  remove: agroManagerProcedure.input(trashMutationInput).mutation(async ({ input, ctx }) => {
    if (!(await hasAgroCapability(ctx.agroUser, "team.manage"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode administrar a lixeira." });
    if (!(await hasAgroCapability(ctx.agroUser, requiredCapability[input.type]))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode excluir este tipo de registro." });
    if (!ctx.agroUser.farmId || !ctx.agroUser.workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Fazenda indisponível." });
    return setDeletedAt(input.type, input.id, ctx.agroUser.farmId, ctx.agroUser.workspaceId, ctx.agroUser.id, ctx.agroUser.role, input.mutationId, new Date());
  }),
  restore: agroManagerProcedure.input(trashMutationInput).mutation(async ({ input, ctx }) => {
    if (!(await hasAgroCapability(ctx.agroUser, "team.manage"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode acessar a lixeira." });
    if (!(await hasAgroCapability(ctx.agroUser, requiredCapability[input.type]))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode restaurar este tipo de registro." });
    if (!ctx.agroUser.farmId || !ctx.agroUser.workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Fazenda indisponível." });
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Banco indisponível." });
    const item = await findDeletedTrashEntry(input.type, input.id, ctx.agroUser.farmId, ctx.agroUser.workspaceId, ctx.agroUser.id);
    if (!item?.deletedAt) return setDeletedAt(input.type, input.id, ctx.agroUser.farmId, ctx.agroUser.workspaceId, ctx.agroUser.id, ctx.agroUser.role, input.mutationId, null);
    const deletedAt = item.deletedAt;
    if (!isTrashRestorable(deletedAt)) throw new TRPCError({ code: "CONFLICT", message: "O prazo de restauração de 30 dias terminou." });
    return setDeletedAt(input.type, input.id, ctx.agroUser.farmId, ctx.agroUser.workspaceId, ctx.agroUser.id, ctx.agroUser.role, input.mutationId, null);
  }),
});
