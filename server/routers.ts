import { TRPCError } from "@trpc/server";
import { occurrenceReplayMatches } from "../shared/occurrences";
import { isDateWithinSeasonPeriod } from "../shared/season-period";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, inArray, isNotNull, isNull, ne, sum } from "drizzle-orm";
import { z } from "zod";
import {
  agrohubAssignments,
  agrohubAudit,
  agrohubFarms,
  agrohubFields,
  agrohubInvitations,
  agrohubFinanceEntries,
  agrohubHarvests,
  agrohubOccurrences,
  agrohubOccurrenceDocuments,
  agrohubPhotos,
  agrohubReferences,
  agrohubTreatments,
  agrohubSeasons,
  agrohubTasks,
  agrohubUserPermissions,
  agrohubMemberships,
  agrohubWorkspaceOwnership,
  agrohubSessions,
  agrohubWorkspaces,
  agrohubUsers,
} from "../drizzle/schema";
import { getDb } from "./db";
import { hasAgroCapability } from "./agrohub-authorization";
import { persistOccurrencePhotoFiles, removeLocalMediaFiles } from "./local-media";
import { describeOccurrenceDocument, getOccurrenceDocumentStorageBytesOnDisk, getOccurrenceDocumentStorageLimitBytes, InvalidOccurrenceDocumentError, MAX_OCCURRENCE_DOCUMENTS, persistOccurrenceDocuments, removeOccurrenceDocumentFiles, withOccurrenceDocumentStorageLock } from "./local-documents";
import { acceptAgroInvitation, accountCount, clearAgroCookie, emailVerificationReady, getAgroToken, hashAgroToken, loginWithPassword, logoutAgroUser, registerFirstOwner, requestAgroPasswordReset, resetAgroPassword, resendAgroEmailVerification, sendAgroInvitation, verifyAgroEmail } from "./agrohub-auth";
import { LoginRateLimitError, reservePublicTokenAttempt, reserveRegistrationAttempt, reserveVerificationResendAttempt, VerificationResendRateLimitError } from "./auth-rate-limit";
import { AiUnavailableError, askAgroAssistant, diagnoseAgroImage, getAgroAiStatus } from "./agrohub-ai";
import { systemRouter } from "./_core/systemRouter";
import { agroCapabilityProcedure, agroInstanceOwnerProcedure, agroManagerProcedure, agroOwnerProcedure, agroProtectedProcedure, publicProcedure, router } from "./_core/trpc";
import { getSessionCookieOptions } from "./_core/cookies";
import { COOKIE_NAME } from "@shared/const";
import { AGRO_CAPABILITIES, DEFAULT_USER_CAPABILITIES } from "@shared/permissions";
import { generateTaskDueDates, TASK_REPEAT_RULES } from "@shared/tasks";
import { trashRouter } from "./trash";
import { createLocalBackup, getLocalBackupRoot, isInstanceOwner, listLocalBackups, revalidateLocalBackupOwner } from "./local-backups";
import { isSimplePolygon, polygonAreaHectares, type GeoPoint } from "@shared/geometry";
import { taskCompletionHistory } from "@shared/task-completion-history";
import { TRASH_RETENTION_MS } from "@shared/trash";
import type { TrpcContext } from "./_core/context";

const geoPointSchema = z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)]);
const polygonCoordinatesSchema = z.array(geoPointSchema).min(3).max(500)
  .refine(isSimplePolygon, "O perímetro não pode se cruzar e precisa ter vértices distintos.");

const fail = (error: unknown): never => {
  if (error instanceof TRPCError) throw error;
  const message = error instanceof Error ? error.message : "Falha inesperada.";
  throw new TRPCError({ code: "BAD_REQUEST", message });
};

type AgroDatabase = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type AgroTransaction = Parameters<Parameters<AgroDatabase["transaction"]>[0]>[0];

function assertActiveAgroSession(
  tx: AgroTransaction,
  ctx: { req: TrpcContext["req"]; agroUser: NonNullable<TrpcContext["agroUser"]> },
) {
  const token = getAgroToken(ctx.req);
  if (!token) return;
  const { workspaceId, farmId } = ctx.agroUser;
  if (!workspaceId || !farmId) throw new TRPCError({ code: "UNAUTHORIZED", message: "Sessão local expirada ou revogada." });
  const [session] = tx.select({ tokenHash: agrohubSessions.tokenHash }).from(agrohubSessions).where(and(
    eq(agrohubSessions.tokenHash, hashAgroToken(token)), eq(agrohubSessions.userId, ctx.agroUser.id),
    eq(agrohubSessions.workspaceId, workspaceId), eq(agrohubSessions.farmId, farmId),
    gt(agrohubSessions.expiresAt, new Date()),
  )).limit(1).all();
  if (!session) throw new TRPCError({ code: "UNAUTHORIZED", message: "Sessão local expirada ou revogada." });
}

type PermissionSnapshot = { capability: string; allowed: boolean };
function capabilityAllowedForRole(role: string, overrides: PermissionSnapshot[], capability: typeof AGRO_CAPABILITIES[number]) {
  if (role === "owner") return true;
  const override = overrides.find(row => row.capability === capability);
  return override ? override.allowed : role === "admin" || DEFAULT_USER_CAPABILITIES.includes(capability);
}

// Account IDs are opaque text keys; older local installations may contain non-UUID IDs.
const agroUserIdSchema = z.string().min(1).max(200);

const farmAccessScopeSchema = z.object({
  userId: agroUserIdSchema, workspaceId: z.string().uuid(), farmId: z.string().uuid(),
  role: z.enum(["owner", "admin", "user"]),
});

async function readFarmAccess(
  ctx: { req: TrpcContext["req"]; agroUser: NonNullable<TrpcContext["agroUser"]> },
  input: z.infer<typeof farmAccessScopeSchema> | undefined,
  includeAssignments: boolean,
) {
  const db = await getDb();
  const { id: userId, workspaceId, farmId, role } = ctx.agroUser;
  if (!db || !workspaceId || !farmId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Banco, workspace ou fazenda indisponível." });
  if (input && (input.userId !== userId || input.workspaceId !== workspaceId || input.farmId !== farmId || input.role !== role)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "A conta ou a fazenda selecionada mudou. Valide as permissões novamente." });
  }

  return db.transaction(tx => {
    assertActiveAgroSession(tx, ctx);
    const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
      .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
      .where(and(eq(agrohubMemberships.userId, userId), eq(agrohubMemberships.workspaceId, workspaceId),
        eq(agrohubUsers.active, true))).limit(1).all();
    if (!membership || membership.role !== role) {
      throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
    }
    const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
      eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
    )).limit(1).all();
    if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
    if (role === "owner") return { capabilities: [...AGRO_CAPABILITIES], fieldIds: null };

    const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
      .from(agrohubUserPermissions).where(and(
        eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
        eq(agrohubUserPermissions.userId, userId),
      )).all();
    const capabilities = AGRO_CAPABILITIES.filter(capability => capabilityAllowedForRole(role, overrides, capability));
    if (role !== "user" || !includeAssignments) return { capabilities, fieldIds: null };
    if (!capabilities.includes("farms.read")) return { capabilities, fieldIds: [] };

    const assignments = tx.select({ fieldId: agrohubAssignments.fieldId }).from(agrohubAssignments)
      .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id)).where(and(
        eq(agrohubAssignments.userId, userId), eq(agrohubAssignments.workspaceId, workspaceId),
        eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
      )).all();
    return { capabilities, fieldIds: assignments.map(item => item.fieldId) };
  });
}

async function allowedFieldIds(userId: string, farmId: string, role: string) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Banco indisponível." });
  const [farm] = await db.select({ workspaceId: agrohubFarms.workspaceId }).from(agrohubFarms)
    .where(eq(agrohubFarms.id, farmId)).limit(1);
  if (!farm?.workspaceId) return [];
  if (role === "owner" || role === "admin") {
    const fields = await db.select({ id: agrohubFields.id }).from(agrohubFields).where(and(
      eq(agrohubFields.workspaceId, farm.workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
    ));
    return fields.map(field => field.id);
  }
  const assigned = await db.select({ fieldId: agrohubAssignments.fieldId }).from(agrohubAssignments)
    .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id)).where(and(
      eq(agrohubAssignments.userId, userId), eq(agrohubAssignments.workspaceId, farm.workspaceId),
      eq(agrohubFields.workspaceId, farm.workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
    ));
  return assigned.map(item => item.fieldId);
}

async function requireReadableReplay(
  actor: Parameters<typeof hasAgroCapability>[0],
  creatorId: string,
  capability: Parameters<typeof hasAgroCapability>[1],
) {
  if (creatorId !== actor.id && !(await hasAgroCapability(actor, capability))) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Registro não encontrado ou sem acesso." });
  }
}

async function assertCurrentBackupOwner(req: Parameters<typeof revalidateLocalBackupOwner>[0], expectedUserId: string) {
  const status = await revalidateLocalBackupOwner(req, expectedUserId);
  if (status) throw new TRPCError({
    code: status === 401 ? "UNAUTHORIZED" : "FORBIDDEN",
    message: "A autorização do titular da instalação não está mais ativa.",
  });
}

export const appRouter = router({
  localBackups: router({
    canManage: agroProtectedProcedure.query(({ ctx }) => isInstanceOwner(ctx.agroUser.id)),
    list: agroInstanceOwnerProcedure.query(async ({ ctx }) => {
      const { backupRoot } = getLocalBackupRoot();
      const backups = await listLocalBackups(backupRoot);
      await assertCurrentBackupOwner(ctx.req, ctx.agroUser.id);
      return backups;
    }),
    create: agroInstanceOwnerProcedure.mutation(async ({ ctx }) => {
      const { databasePath, backupRoot, uploadsDir, verifierPath } = getLocalBackupRoot();
      const backup = await createLocalBackup({
        databasePath, backupRoot, uploadsDir, verifierPath, kind: "manual",
        beforePublish: () => assertCurrentBackupOwner(ctx.req, ctx.agroUser.id),
      });
      await assertCurrentBackupOwner(ctx.req, ctx.agroUser.id);
      const db = await getDb();
      if (!db || !ctx.agroUser.workspaceId || !ctx.agroUser.farmId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Não foi possível registrar a auditoria do backup." });
      await db.insert(agrohubAudit).values({
        id: crypto.randomUUID(), workspaceId: ctx.agroUser.workspaceId, farmId: ctx.agroUser.farmId,
        userId: ctx.agroUser.id, entityType: "backup", entityId: backup.id, action: "created_manual", details: { kind: backup.kind },
      });
      return backup;
    }),
  }),
  trash: trashRouter,
  workspace: router({
    list: agroProtectedProcedure.query(async ({ ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Banco indisponível." });
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const memberships = tx.select({ id: agrohubMemberships.workspaceId, name: agrohubWorkspaces.name, role: agrohubMemberships.role, defaultFarmId: agrohubMemberships.defaultFarmId })
          .from(agrohubMemberships)
          .innerJoin(agrohubWorkspaces, eq(agrohubMemberships.workspaceId, agrohubWorkspaces.id))
          .innerJoin(agrohubUsers, eq(agrohubMemberships.userId, agrohubUsers.id))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubUsers.active, true))).all();
        return memberships.filter(membership => {
          const activeFarms = membership.role === "user"
            ? tx.select({ id: agrohubFarms.id }).from(agrohubAssignments)
              .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
              .innerJoin(agrohubFarms, and(eq(agrohubFarms.id, agrohubFields.farmId), eq(agrohubFarms.workspaceId, membership.id), isNull(agrohubFarms.archivedAt)))
              .where(and(eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, membership.id),
                eq(agrohubFields.workspaceId, membership.id), isNull(agrohubFields.deletedAt))).all()
            : tx.select({ id: agrohubFarms.id }).from(agrohubFarms)
              .where(and(eq(agrohubFarms.workspaceId, membership.id), isNull(agrohubFarms.archivedAt))).all();
          return activeFarms.some(farm => {
            if (membership.role === "owner") return true;
            const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
              .from(agrohubUserPermissions).where(and(
                eq(agrohubUserPermissions.workspaceId, membership.id), eq(agrohubUserPermissions.farmId, farm.id),
                eq(agrohubUserPermissions.userId, ctx.agroUser.id),
              )).all();
            return capabilityAllowedForRole(membership.role, overrides, "farms.read");
          });
        });
      });
    }),
    current: agroProtectedProcedure.query(async ({ ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Espaço de trabalho indisponível." });
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId),
            eq(agrohubUsers.active, true))).limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo com este espaço mudou durante a solicitação." });
        }
        const [workspace] = tx.select({ id: agrohubWorkspaces.id, name: agrohubWorkspaces.name }).from(agrohubWorkspaces)
          .where(eq(agrohubWorkspaces.id, workspaceId)).limit(1).all();
        if (!workspace) throw new TRPCError({ code: "NOT_FOUND", message: "Espaço de trabalho não encontrado." });
        const [ownership] = tx.select({ primaryOwnerId: agrohubWorkspaceOwnership.primaryOwnerId }).from(agrohubWorkspaceOwnership)
          .where(eq(agrohubWorkspaceOwnership.workspaceId, workspaceId)).limit(1).all();
        let farms = tx.select({ id: agrohubFarms.id, name: agrohubFarms.name, region: agrohubFarms.region, coordinates: agrohubFarms.coordinates })
          .from(agrohubFarms).where(and(eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt))).all();
        let archivedFarms = membership.role !== "user"
          ? tx.select({ id: agrohubFarms.id, name: agrohubFarms.name, region: agrohubFarms.region, coordinates: agrohubFarms.coordinates, archivedAt: agrohubFarms.archivedAt })
            .from(agrohubFarms).where(and(eq(agrohubFarms.workspaceId, workspaceId), isNotNull(agrohubFarms.archivedAt))).all()
          : [];
        if (membership.role !== "owner") {
          const visibleFarmIds = new Set(farms.filter(farm => {
            const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
              .from(agrohubUserPermissions).where(and(
                eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farm.id),
                eq(agrohubUserPermissions.userId, ctx.agroUser.id),
              )).all();
            return capabilityAllowedForRole(membership.role, overrides, "farms.read");
          }).map(farm => farm.id));
          farms = farms.filter(farm => visibleFarmIds.has(farm.id));
          const restorableFarmIds = new Set(archivedFarms.filter(farm => {
            const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
              .from(agrohubUserPermissions).where(and(
                eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farm.id),
                eq(agrohubUserPermissions.userId, ctx.agroUser.id),
              )).all();
            return capabilityAllowedForRole(membership.role, overrides, "farms.read")
              && capabilityAllowedForRole(membership.role, overrides, "farms.update");
          }).map(farm => farm.id));
          archivedFarms = archivedFarms.filter(farm => restorableFarmIds.has(farm.id));
        }
        if (membership.role === "user") {
          const assigned = tx.select({ farmId: agrohubFields.farmId }).from(agrohubAssignments)
            .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
            .where(and(eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId),
              eq(agrohubFields.workspaceId, workspaceId), isNull(agrohubFields.deletedAt))).all();
          const allowedFarms = new Set(assigned.map(row => row.farmId));
          farms = farms.filter(farm => allowedFarms.has(farm.id));
        }
        if (membership.role !== "owner" && farms.length === 0) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Não há fazenda ativa com leitura autorizada neste espaço." });
        }
        return { ...workspace, primaryOwnerId: ownership?.primaryOwnerId ?? null, farms, archivedFarms };
      });
    }),
    create: agroOwnerProcedure.input(z.object({ name: z.string().trim().min(2).max(180), farmName: z.string().trim().min(2).max(180) }))
      .mutation(async ({ input, ctx }) => {
        const db = await getDb();
        const token = getAgroToken(ctx.req);
        if (!db || !token || !ctx.agroUser.workspaceId || !ctx.agroUser.farmId) throw new TRPCError({ code: "UNAUTHORIZED", message: "Sessão local inválida." });
        const sourceWorkspaceId = ctx.agroUser.workspaceId;
        const sourceFarmId = ctx.agroUser.farmId;
        const workspaceId = crypto.randomUUID(); const farmId = crypto.randomUUID(); const tokenHash = hashAgroToken(token);
        db.transaction(tx => {
          assertActiveAgroSession(tx, ctx);
          const [currentMembership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, sourceWorkspaceId),
              eq(agrohubUsers.active, true))).limit(1).all();
          const [currentSession] = tx.select({ tokenHash: agrohubSessions.tokenHash }).from(agrohubSessions)
            .where(and(eq(agrohubSessions.tokenHash, tokenHash), eq(agrohubSessions.userId, ctx.agroUser.id),
              eq(agrohubSessions.workspaceId, sourceWorkspaceId), eq(agrohubSessions.farmId, sourceFarmId),
              gt(agrohubSessions.expiresAt, new Date()))).limit(1).all();
          if (currentMembership?.role !== "owner" || !currentSession) {
            throw new TRPCError({ code: "FORBIDDEN", message: "Somente um proprietário ativo neste espaço pode criar outro." });
          }
          tx.insert(agrohubWorkspaces).values({ id: workspaceId, name: input.name, createdBy: ctx.agroUser.id }).run();
          tx.insert(agrohubFarms).values({ id: farmId, name: input.farmName, region: null, workspaceId, createdBy: ctx.agroUser.id }).run();
          tx.insert(agrohubMemberships).values({ userId: ctx.agroUser.id, workspaceId, role: "owner", defaultFarmId: farmId, joinedBy: ctx.agroUser.id }).run();
          tx.insert(agrohubWorkspaceOwnership).values({ workspaceId, primaryOwnerId: ctx.agroUser.id }).run();
          const session = tx.update(agrohubSessions).set({ workspaceId, farmId }).where(and(
            eq(agrohubSessions.tokenHash, tokenHash), eq(agrohubSessions.userId, ctx.agroUser.id),
            eq(agrohubSessions.workspaceId, sourceWorkspaceId), eq(agrohubSessions.farmId, sourceFarmId),
            gt(agrohubSessions.expiresAt, new Date()),
          )).run();
          if (!session.changes) throw new TRPCError({ code: "UNAUTHORIZED", message: "Sessão local expirada." });
          const profile = tx.update(agrohubUsers).set({ workspaceId, farmId, role: "owner" })
            .where(and(eq(agrohubUsers.id, ctx.agroUser.id), eq(agrohubUsers.active, true))).run();
          if (!profile.changes) throw new TRPCError({ code: "UNAUTHORIZED", message: "Conta local inativa." });
          tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "workspace", entityId: workspaceId, action: "created", details: { name: input.name } }).run();
        });
        return { workspaceId, farmId };
      }),
    select: agroProtectedProcedure.input(z.object({ workspaceId: z.string().uuid() })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const token = getAgroToken(ctx.req);
      if (!db || !token) throw new TRPCError({ code: "UNAUTHORIZED", message: "Sessão local inválida." });
      const [membership] = await db.select().from(agrohubMemberships).where(and(
        eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, input.workspaceId),
      )).limit(1);
      if (!membership) throw new TRPCError({ code: "FORBIDDEN", message: "Esta conta não pertence ao espaço solicitado." });
      let candidateFarmIds: string[];
      if (membership.role === "user") {
        const assignedFarms = await db.select({ farmId: agrohubFields.farmId }).from(agrohubAssignments)
          .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
          .innerJoin(agrohubFarms, and(eq(agrohubFarms.id, agrohubFields.farmId), isNull(agrohubFarms.archivedAt)))
          .where(and(eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, input.workspaceId),
            eq(agrohubFields.workspaceId, input.workspaceId), isNull(agrohubFields.deletedAt)));
        candidateFarmIds = [...new Set(assignedFarms.map(row => row.farmId))];
        if (!candidateFarmIds.length) throw new TRPCError({ code: "FORBIDDEN", message: "Você não tem talhões atribuídos nesse espaço." });
      } else {
        const activeFarms = await db.select({ id: agrohubFarms.id }).from(agrohubFarms)
          .where(and(eq(agrohubFarms.workspaceId, input.workspaceId), isNull(agrohubFarms.archivedAt)));
        candidateFarmIds = activeFarms.map(farm => farm.id);
      }
      const readableFarmIds: string[] = [];
      for (const candidateFarmId of candidateFarmIds) {
        if (await hasAgroCapability({ ...ctx.agroUser, role: membership.role, workspaceId: input.workspaceId, farmId: candidateFarmId }, "farms.read")) {
          readableFarmIds.push(candidateFarmId);
        }
      }
      const farmId = membership.defaultFarmId && readableFarmIds.includes(membership.defaultFarmId)
        ? membership.defaultFarmId : readableFarmIds[0] ?? null;
      if (!farmId) throw new TRPCError({ code: "FORBIDDEN", message: "Não há fazenda com leitura autorizada neste espaço." });
      const tokenHash = hashAgroToken(token);
      db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [currentMembership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, input.workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!currentMembership || currentMembership.role !== membership.role) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A associação ao espaço mudou durante esta solicitação." });
        }
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, input.workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda foi arquivada durante esta solicitação." });
        if (currentMembership.role !== "owner") {
          const overrides = tx.select({ allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, input.workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id), eq(agrohubUserPermissions.capability, "farms.read"),
          )).limit(1).all();
          const canReadFarm = overrides[0]?.allowed ?? (currentMembership.role === "admin" || DEFAULT_USER_CAPABILITIES.includes("farms.read"));
          if (!canReadFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A permissão de leitura desta fazenda foi revogada." });
        }
        if (currentMembership.role === "user") {
          const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments)
            .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
            .where(and(eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, input.workspaceId),
              eq(agrohubFields.workspaceId, input.workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt))).limit(1).all();
          if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "A atribuição a esta fazenda mudou durante esta solicitação." });
        }
        const session = tx.update(agrohubSessions).set({ workspaceId: input.workspaceId, farmId }).where(and(
          eq(agrohubSessions.tokenHash, tokenHash), eq(agrohubSessions.userId, ctx.agroUser.id),
          gt(agrohubSessions.expiresAt, new Date()),
        )).run();
        if (!session.changes) throw new TRPCError({ code: "UNAUTHORIZED", message: "Sessão local expirada." });
        const profile = tx.update(agrohubUsers).set({ workspaceId: input.workspaceId, farmId, role: currentMembership.role })
          .where(and(eq(agrohubUsers.id, ctx.agroUser.id), eq(agrohubUsers.active, true))).run();
        if (!profile.changes) throw new TRPCError({ code: "UNAUTHORIZED", message: "Conta inativa ou removida." });
      });
      return { success: true as const, workspaceId: input.workspaceId, farmId };
    }),
    addMember: agroManagerProcedure.input(z.object({ email: z.string().trim().email().max(254), role: z.enum(["admin", "user"]), farmId: z.string().uuid(), sector: z.string().trim().min(1).max(120) }))
      .mutation(async ({ input, ctx }) => {
        if (!(await hasAgroCapability(ctx.agroUser, "team.manage"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode administrar membros." });
        if (ctx.agroUser.role !== "owner" && input.farmId !== ctx.agroUser.farmId) throw new TRPCError({ code: "FORBIDDEN", message: "Você só pode adicionar membros à fazenda autorizada nesta sessão." });
        const db = await getDb(); const workspaceId = ctx.agroUser.workspaceId;
        if (!db || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Espaço de trabalho indisponível." });
        const [target] = await db.select().from(agrohubUsers).where(eq(agrohubUsers.email, input.email.toLowerCase())).limit(1);
        if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "Não existe uma conta local com esse e-mail." });
        if (!target.active || !target.emailVerifiedAt) throw new TRPCError({ code: "CONFLICT", message: "A conta existente precisa estar ativa e ter o e-mail confirmado." });
        if (ctx.agroUser.role === "admin" && input.role !== "user") throw new TRPCError({ code: "FORBIDDEN", message: "Administradores só podem associar usuários operacionais." });
        const [farm] = await db.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(eq(agrohubFarms.id, input.farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt))).limit(1);
        if (!farm) throw new TRPCError({ code: "NOT_FOUND", message: "A fazenda não pertence a este espaço." });
        db.transaction(tx => {
          assertActiveAgroSession(tx, ctx);
          const [actorMembership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1).all();
          if (!actorMembership || actorMembership.role !== ctx.agroUser.role || !["owner", "admin"].includes(actorMembership.role)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "O acesso administrativo mudou durante esta solicitação." });
          }
          if (actorMembership.role === "admin") {
            if (input.role !== "user" || input.farmId !== ctx.agroUser.farmId) throw new TRPCError({ code: "FORBIDDEN", message: "Administradores só podem associar usuários à fazenda autorizada." });
            const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
              eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, input.farmId),
              eq(agrohubUserPermissions.userId, ctx.agroUser.id), inArray(agrohubUserPermissions.capability, ["farms.read", "team.manage"]),
            )).all();
            const canManage = (capability: "farms.read" | "team.manage") => overrides.find(row => row.capability === capability)?.allowed ?? true;
            if (!canManage("farms.read") || !canManage("team.manage")) throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para administrar membros foi revogada." });
          }
          const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
            eq(agrohubFarms.id, input.farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
          )).limit(1).all();
          const [activeTarget] = tx.select({ id: agrohubUsers.id }).from(agrohubUsers).where(and(
            eq(agrohubUsers.id, target.id), eq(agrohubUsers.active, true), isNotNull(agrohubUsers.emailVerifiedAt),
          )).limit(1).all();
          if (!activeFarm) throw new TRPCError({ code: "NOT_FOUND", message: "A fazenda não pertence mais a este espaço ativo." });
          if (!activeTarget) throw new TRPCError({ code: "CONFLICT", message: "A conta não está mais ativa e confirmada." });
          const [currentMembership] = tx.select({ role: agrohubMemberships.role, defaultFarmId: agrohubMemberships.defaultFarmId, sector: agrohubMemberships.sector })
            .from(agrohubMemberships).where(and(eq(agrohubMemberships.userId, target.id), eq(agrohubMemberships.workspaceId, workspaceId))).limit(1).all();
          if (currentMembership) {
            if (currentMembership.role !== input.role || currentMembership.defaultFarmId !== input.farmId) throw new TRPCError({ code: "CONFLICT", message: "A conta já pertence ao espaço com configuração diferente." });
            if (currentMembership.sector && currentMembership.sector !== input.sector) throw new TRPCError({ code: "CONFLICT", message: "O setor deste vínculo já está preenchido com outro valor." });
            if (!currentMembership.sector) tx.update(agrohubMemberships).set({ sector: input.sector }).where(and(
              eq(agrohubMemberships.userId, target.id), eq(agrohubMemberships.workspaceId, workspaceId), isNull(agrohubMemberships.sector),
            )).run();
            return;
          }
          tx.insert(agrohubMemberships).values({ userId: target.id, workspaceId, role: input.role, defaultFarmId: input.farmId, sector: input.sector, joinedBy: ctx.agroUser.id }).run();
          tx.update(agrohubUsers).set({ workspaceId, farmId: input.farmId, role: input.role }).where(eq(agrohubUsers.id, target.id)).run();
          tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId: input.farmId, userId: ctx.agroUser.id, entityType: "membership", entityId: target.id, action: "added", details: { role: input.role } }).run();
        });
        return { id: target.id, name: target.name, role: input.role, workspaceId };
      }),
    createFarm: agroManagerProcedure.input(z.object({ name: z.string().trim().min(2).max(180), region: z.string().trim().max(180).nullable(), coordinates: polygonCoordinatesSchema.nullable().optional() }))
      .mutation(async ({ input, ctx }) => {
        if (!(await hasAgroCapability(ctx.agroUser, "farms.create"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode cadastrar fazendas." });
        const db = await getDb(); const workspaceId = ctx.agroUser.workspaceId;
        if (!db || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Espaço de trabalho indisponível." });
        const id = crypto.randomUUID();
        db.transaction(tx => {
          assertActiveAgroSession(tx, ctx);
          const [actorMembership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1).all();
          if (!actorMembership || actorMembership.role !== ctx.agroUser.role || !["owner", "admin"].includes(actorMembership.role)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "O acesso administrativo mudou durante esta solicitação." });
          }
          if (actorMembership.role === "admin") {
            const [activeSessionFarm] = ctx.agroUser.farmId ? tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
              eq(agrohubFarms.id, ctx.agroUser.farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
            )).limit(1).all() : [];
            if (!activeSessionFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda autorizada não está mais ativa." });
            const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
              eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, activeSessionFarm.id),
              eq(agrohubUserPermissions.userId, ctx.agroUser.id), inArray(agrohubUserPermissions.capability, ["farms.read", "farms.create"]),
            )).all();
            const can = (capability: "farms.read" | "farms.create") => overrides.find(row => row.capability === capability)?.allowed ?? true;
            if (!can("farms.read") || !can("farms.create")) {
              throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar fazendas ou cadastrar fazendas foi revogada." });
            }
          }
          tx.insert(agrohubFarms).values({ id, name: input.name, region: input.region, coordinates: input.coordinates ?? null, workspaceId, createdBy: ctx.agroUser.id }).run();
          tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId: id, userId: ctx.agroUser.id, entityType: "farm", entityId: id, action: "created", details: { name: input.name, boundaryVertices: input.coordinates?.length ?? 0, boundaryAreaHectares: input.coordinates ? polygonAreaHectares(input.coordinates) : null } }).run();
        });
        return { id, name: input.name, region: input.region, coordinates: input.coordinates ?? null, workspaceId };
      }),
    updateFarm: agroManagerProcedure.input(z.object({ farmId: z.string().uuid(), name: z.string().trim().min(2).max(180), region: z.string().trim().max(180).nullable(), coordinates: polygonCoordinatesSchema.nullable().optional() }))
      .mutation(async ({ input, ctx }) => {
        const db = await getDb(); const workspaceId = ctx.agroUser.workspaceId;
        if (!db || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Espaço de trabalho indisponível." });
        const [farm] = await db.select({ id: agrohubFarms.id, name: agrohubFarms.name, region: agrohubFarms.region, coordinates: agrohubFarms.coordinates }).from(agrohubFarms)
          .where(and(eq(agrohubFarms.id, input.farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt))).limit(1);
        if (!farm) throw new TRPCError({ code: "NOT_FOUND", message: "Fazenda não encontrada neste espaço." });
        if (!(await hasAgroCapability({ ...ctx.agroUser, farmId: farm.id }, "farms.read")) || !(await hasAgroCapability({ ...ctx.agroUser, farmId: farm.id }, "farms.update"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode acessar e editar esta fazenda." });
        const coordinates = input.coordinates === undefined ? farm.coordinates : input.coordinates;
        const unchangedSnapshot = [
          eq(agrohubFarms.name, farm.name),
          farm.region === null ? isNull(agrohubFarms.region) : eq(agrohubFarms.region, farm.region),
          farm.coordinates === null ? isNull(agrohubFarms.coordinates) : eq(agrohubFarms.coordinates, farm.coordinates),
        ];
        db.transaction(tx => {
          assertActiveAgroSession(tx, ctx);
          const [actorMembership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1).all();
          if (!actorMembership || actorMembership.role !== ctx.agroUser.role || !["owner", "admin"].includes(actorMembership.role)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "O acesso administrativo mudou durante esta solicitação." });
          }
          const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
            eq(agrohubFarms.id, farm.id), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
          )).limit(1).all();
          if (!activeFarm) throw new TRPCError({ code: "NOT_FOUND", message: "A fazenda foi arquivada durante esta solicitação." });
          if (actorMembership.role !== "owner") {
            const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
              .from(agrohubUserPermissions).where(and(
                eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farm.id),
                eq(agrohubUserPermissions.userId, ctx.agroUser.id),
              )).all();
            const can = (capability: "farms.read" | "farms.update") => overrides.find(row => row.capability === capability)?.allowed ?? true;
            if (!can("farms.read") || !can("farms.update")) throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para editar esta fazenda foi revogada." });
          }
          const updated = tx.update(agrohubFarms).set({ name: input.name, region: input.region, coordinates }).where(and(
            eq(agrohubFarms.id, farm.id), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt), ...unchangedSnapshot,
          )).run();
          if (updated.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "A fazenda mudou durante esta solicitação." });
          tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId: farm.id, userId: ctx.agroUser.id, entityType: "farm", entityId: farm.id, action: "updated", details: { before: { name: farm.name, region: farm.region, boundaryVertices: farm.coordinates?.length ?? 0 }, after: { name: input.name, region: input.region, boundaryVertices: coordinates?.length ?? 0, boundaryAreaHectares: coordinates ? polygonAreaHectares(coordinates as GeoPoint[]) : null } } }).run();
        });
        return { id: farm.id, name: input.name, region: input.region, coordinates };
      }),
    archiveFarm: agroManagerProcedure.input(z.object({ farmId: z.string().uuid() }))
      .mutation(async ({ input, ctx }) => {
        const db = await getDb(); const workspaceId = ctx.agroUser.workspaceId;
        if (!db || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Espaço de trabalho indisponível." });
        const [farm] = await db.select({ id: agrohubFarms.id, name: agrohubFarms.name, archivedAt: agrohubFarms.archivedAt })
          .from(agrohubFarms).where(and(eq(agrohubFarms.id, input.farmId), eq(agrohubFarms.workspaceId, workspaceId))).limit(1);
        if (!farm) throw new TRPCError({ code: "NOT_FOUND", message: "Fazenda não encontrada neste espaço." });
        if (!(await hasAgroCapability({ ...ctx.agroUser, farmId: farm.id }, "farms.read")) || !(await hasAgroCapability({ ...ctx.agroUser, farmId: farm.id }, "farms.update"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode acessar e arquivar esta fazenda." });
        if (farm.archivedAt) return { success: true as const, alreadyArchived: true as const };
        const activeFarms = await db.select({ id: agrohubFarms.id }).from(agrohubFarms)
          .where(and(eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt)));
        const destinationIds = activeFarms.map(item => item.id).filter(id => id !== farm.id);
        if (!destinationIds.length) throw new TRPCError({ code: "CONFLICT", message: "O espaço precisa manter ao menos uma fazenda ativa." });
        const memberships = await db.select().from(agrohubMemberships).where(eq(agrohubMemberships.workspaceId, workspaceId));
        const assignments = await db.select({ userId: agrohubAssignments.userId, farmId: agrohubFields.farmId })
          .from(agrohubAssignments).innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
          .where(and(eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubFields.workspaceId, workspaceId), isNull(agrohubFields.deletedAt)));
        const assignedFarms = new Map<string, Set<string>>();
        for (const assignment of assignments) {
          const farms = assignedFarms.get(assignment.userId) ?? new Set<string>();
          farms.add(assignment.farmId); assignedFarms.set(assignment.userId, farms);
        }
        const replacementByUser = new Map<string, string>();
        const chooseFarm = (membership: typeof memberships[number]) => {
          const eligible = membership.role === "user"
            ? destinationIds.filter(id => assignedFarms.get(membership.userId)?.has(id))
            : destinationIds;
          const replacement = membership.defaultFarmId && eligible.includes(membership.defaultFarmId)
            ? membership.defaultFarmId : eligible[0];
          if (!replacement) throw new TRPCError({ code: "CONFLICT", message: "Antes de arquivar, associe cada membro afetado a um talhão de outra fazenda ativa." });
          replacementByUser.set(membership.userId, replacement);
          return replacement;
        };
        for (const membership of memberships) if (membership.defaultFarmId === farm.id) chooseFarm(membership);
        const requestTime = new Date();
        const affectedSessions = await db.select({ userId: agrohubSessions.userId }).from(agrohubSessions)
          .where(and(eq(agrohubSessions.workspaceId, workspaceId), eq(agrohubSessions.farmId, farm.id), gt(agrohubSessions.expiresAt, requestTime)));
        for (const session of affectedSessions) {
          if (replacementByUser.has(session.userId)) continue;
          const membership = memberships.find(item => item.userId === session.userId);
          if (!membership) throw new TRPCError({ code: "CONFLICT", message: "Há uma sessão sem membership válido nesta fazenda; regularize o acesso antes de arquivar." });
          chooseFarm(membership);
        }
        const archivedAt = new Date();
        db.transaction(tx => {
          assertActiveAgroSession(tx, ctx);
          const [actorMembership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1).all();
          if (!actorMembership || actorMembership.role !== ctx.agroUser.role || !["owner", "admin"].includes(actorMembership.role)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "O acesso administrativo mudou durante esta solicitação." });
          }
          const [activeTargetFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
            eq(agrohubFarms.id, farm.id), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
          )).limit(1).all();
          if (!activeTargetFarm) throw new TRPCError({ code: "CONFLICT", message: "A fazenda já mudou de estado." });
          if (actorMembership.role !== "owner") {
            const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
              .from(agrohubUserPermissions).where(and(
                eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farm.id),
                eq(agrohubUserPermissions.userId, ctx.agroUser.id),
              )).all();
            const can = (capability: "farms.read" | "farms.update") => overrides.find(row => row.capability === capability)?.allowed ?? true;
            if (!can("farms.read") || !can("farms.update")) throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para arquivar esta fazenda foi revogada." });
          }
          const txDestinationIds = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
            eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt), ne(agrohubFarms.id, farm.id),
          )).all().map(item => item.id);
          if (!txDestinationIds.length) throw new TRPCError({ code: "CONFLICT", message: "O espaço precisa manter ao menos uma fazenda ativa." });
          const txMemberships = tx.select().from(agrohubMemberships).where(eq(agrohubMemberships.workspaceId, workspaceId)).all();
          const transactionTime = new Date();
          const txAffectedSessions = tx.select({ userId: agrohubSessions.userId }).from(agrohubSessions).where(and(
            eq(agrohubSessions.workspaceId, workspaceId), eq(agrohubSessions.farmId, farm.id),
            gt(agrohubSessions.expiresAt, transactionTime),
          )).all();
          const currentlyAffectedUsers = new Set([
            ...txMemberships.filter(item => item.defaultFarmId === farm.id).map(item => item.userId),
            ...txAffectedSessions.map(item => item.userId),
          ]);
          if (currentlyAffectedUsers.size !== replacementByUser.size || [...currentlyAffectedUsers].some(userId => !replacementByUser.has(userId))) {
            throw new TRPCError({ code: "CONFLICT", message: "Os membros ou sessões mudaram durante esta solicitação. Atualize e tente novamente." });
          }
          const txAssignments = tx.select({ userId: agrohubAssignments.userId, farmId: agrohubFields.farmId })
            .from(agrohubAssignments).innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
            .where(and(eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubFields.workspaceId, workspaceId), isNull(agrohubFields.deletedAt))).all();
          const txAssignedFarms = new Map<string, Set<string>>();
          for (const assignment of txAssignments) {
            const farms = txAssignedFarms.get(assignment.userId) ?? new Set<string>();
            farms.add(assignment.farmId); txAssignedFarms.set(assignment.userId, farms);
          }
          for (const [userId, replacementFarmId] of replacementByUser) {
            if (!txDestinationIds.includes(replacementFarmId)) throw new TRPCError({ code: "CONFLICT", message: "A fazenda de destino deixou de estar ativa." });
            const membership = txMemberships.find(item => item.userId === userId);
            if (!membership) throw new TRPCError({ code: "CONFLICT", message: "Uma associação de membro mudou durante esta solicitação." });
            if (membership.role === "user" && !txAssignedFarms.get(userId)?.has(replacementFarmId)) {
              throw new TRPCError({ code: "CONFLICT", message: "O membro perdeu sua atribuição na fazenda de destino." });
            }
          }
          for (const [userId, replacementFarmId] of replacementByUser) {
            const membership = txMemberships.find(item => item.userId === userId)!;
            if (membership.defaultFarmId === farm.id) {
              const changed = tx.update(agrohubMemberships).set({ defaultFarmId: replacementFarmId }).where(and(eq(agrohubMemberships.userId, userId), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubMemberships.defaultFarmId, farm.id))).run();
              if (changed.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "A associação mudou durante o arquivamento." });
            }
            tx.update(agrohubSessions).set({ farmId: replacementFarmId }).where(and(
              eq(agrohubSessions.userId, userId), eq(agrohubSessions.workspaceId, workspaceId),
              eq(agrohubSessions.farmId, farm.id), gt(agrohubSessions.expiresAt, transactionTime),
            )).run();
            tx.update(agrohubUsers).set({ farmId: replacementFarmId }).where(and(eq(agrohubUsers.id, userId), eq(agrohubUsers.workspaceId, workspaceId), eq(agrohubUsers.farmId, farm.id))).run();
          }
          const archived = tx.update(agrohubFarms).set({ archivedAt }).where(and(eq(agrohubFarms.id, farm.id), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt))).run();
          if (archived.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "A fazenda mudou durante o arquivamento." });
          tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId: farm.id, userId: ctx.agroUser.id, entityType: "farm", entityId: farm.id, action: "archived", details: { name: farm.name, sessionsReassigned: affectedSessions.length } }).run();
        });
        return { success: true as const, alreadyArchived: false as const };
      }),
    restoreFarm: agroManagerProcedure.input(z.object({ farmId: z.string().uuid() }))
      .mutation(async ({ input, ctx }) => {
        const db = await getDb(); const workspaceId = ctx.agroUser.workspaceId;
        if (!db || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Espaço de trabalho indisponível." });
        const [farm] = await db.select({ id: agrohubFarms.id, name: agrohubFarms.name, archivedAt: agrohubFarms.archivedAt }).from(agrohubFarms)
          .where(and(eq(agrohubFarms.id, input.farmId), eq(agrohubFarms.workspaceId, workspaceId), isNotNull(agrohubFarms.archivedAt))).limit(1);
        if (!farm) throw new TRPCError({ code: "NOT_FOUND", message: "Fazenda arquivada não encontrada neste espaço." });
        if (!(await hasAgroCapability({ ...ctx.agroUser, farmId: farm.id }, "farms.read")) || !(await hasAgroCapability({ ...ctx.agroUser, farmId: farm.id }, "farms.update"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode acessar e restaurar esta fazenda." });
        db.transaction(tx => {
          assertActiveAgroSession(tx, ctx);
          const [actorMembership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1).all();
          if (!actorMembership || actorMembership.role !== ctx.agroUser.role || !["owner", "admin"].includes(actorMembership.role)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "O acesso administrativo mudou durante esta solicitação." });
          }
          const [archivedFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
            eq(agrohubFarms.id, farm.id), eq(agrohubFarms.workspaceId, workspaceId), isNotNull(agrohubFarms.archivedAt),
          )).limit(1).all();
          if (!archivedFarm) throw new TRPCError({ code: "CONFLICT", message: "A fazenda mudou de estado durante esta solicitação." });
          if (actorMembership.role !== "owner") {
            const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
              .from(agrohubUserPermissions).where(and(
                eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farm.id),
                eq(agrohubUserPermissions.userId, ctx.agroUser.id),
              )).all();
            const can = (capability: "farms.read" | "farms.update") => overrides.find(row => row.capability === capability)?.allowed ?? true;
            if (!can("farms.read") || !can("farms.update")) throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para restaurar esta fazenda foi revogada." });
          }
          const restored = tx.update(agrohubFarms).set({ archivedAt: null }).where(and(
            eq(agrohubFarms.id, farm.id), eq(agrohubFarms.workspaceId, workspaceId), isNotNull(agrohubFarms.archivedAt),
          )).run();
          if (restored.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "A fazenda mudou de estado durante esta solicitação." });
          tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId: farm.id, userId: ctx.agroUser.id, entityType: "farm", entityId: farm.id, action: "restored", details: { name: farm.name } }).run();
        });
        return { success: true as const, farmId: farm.id };
      }),
    selectFarm: agroProtectedProcedure.input(z.object({ farmId: z.string().uuid() })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Espaço de trabalho indisponível." });
      const [farm] = await db.select({ id: agrohubFarms.id }).from(agrohubFarms)
        .where(and(eq(agrohubFarms.id, input.farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt))).limit(1);
      if (!farm) throw new TRPCError({ code: "NOT_FOUND", message: "Fazenda não encontrada neste espaço." });
      if (!(await hasAgroCapability({ ...ctx.agroUser, farmId: farm.id }, "farms.read"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode acessar esta fazenda." });
      if (ctx.agroUser.role === "user") {
        const [assignment] = await db.select({ id: agrohubAssignments.id }).from(agrohubAssignments)
          .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
          .where(and(eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId),
            eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farm.id), isNull(agrohubFields.deletedAt))).limit(1);
        if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "Você não tem talhões atribuídos nesta fazenda." });
      }
      const token = getAgroToken(ctx.req);
      db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "A associação ao espaço mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farm.id), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda foi arquivada durante esta solicitação." });
        if (membership.role !== "owner") {
          const overrides = tx.select({ allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farm.id),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id), eq(agrohubUserPermissions.capability, "farms.read"),
          )).limit(1).all();
          const canReadFarm = overrides[0]?.allowed ?? (membership.role === "admin" || DEFAULT_USER_CAPABILITIES.includes("farms.read"));
          if (!canReadFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A permissão de leitura desta fazenda foi revogada." });
        }
        if (membership.role === "user") {
          const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments)
            .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
            .where(and(eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId),
              eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farm.id), isNull(agrohubFields.deletedAt))).limit(1).all();
          if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "A atribuição a esta fazenda mudou durante esta solicitação." });
        }
        const membershipUpdate = tx.update(agrohubMemberships).set({ defaultFarmId: farm.id }).where(and(
          eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubMemberships.role, membership.role),
        )).run();
        if (membershipUpdate.changes !== 1) throw new TRPCError({ code: "FORBIDDEN", message: "A associação ao espaço mudou durante esta solicitação." });
        if (token) {
          const sessionUpdate = tx.update(agrohubSessions).set({ farmId: farm.id }).where(and(
            eq(agrohubSessions.tokenHash, hashAgroToken(token)), eq(agrohubSessions.userId, ctx.agroUser.id),
            eq(agrohubSessions.workspaceId, workspaceId), gt(agrohubSessions.expiresAt, new Date()),
          )).run();
          if (sessionUpdate.changes !== 1) throw new TRPCError({ code: "UNAUTHORIZED", message: "Sessão local expirada." });
        }
        const profileUpdate = tx.update(agrohubUsers).set({ farmId: farm.id }).where(and(eq(agrohubUsers.id, ctx.agroUser.id), eq(agrohubUsers.active, true))).run();
        if (profileUpdate.changes !== 1) throw new TRPCError({ code: "UNAUTHORIZED", message: "Conta inativa ou removida." });
      });
      return { success: true as const, farmId: farm.id };
    }),
  }),
  access: router({
    myCapabilities: agroProtectedProcedure.input(farmAccessScopeSchema.optional())
      .query(async ({ ctx, input }) => (await readFarmAccess(ctx, input, false)).capabilities),
    myFarmAccess: agroProtectedProcedure.input(farmAccessScopeSchema)
      .query(({ ctx, input }) => readFarmAccess(ctx, input, true)),
  }),
  system: systemRouter,
  // The starter OAuth endpoints remain available for its compatibility layer; AgroHub uses email/password below.
  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),

  agroAuth: router({
    status: publicProcedure.query(async () => {
      try {
        return { ready: true, ownerExists: (await accountCount()) > 0, emailReady: emailVerificationReady() };
      } catch {
        return { ready: false, ownerExists: true, emailReady: emailVerificationReady(), message: "Banco indisponível." };
      }
    }),
    me: publicProcedure.query(({ ctx }) => ctx.agroUser),
    acceptInvite: publicProcedure.input(z.object({
      token: z.string().min(32).max(128), name: z.string().trim().min(2).max(160), sector: z.string().trim().min(1).max(120), password: z.string().min(12).max(200),
    })).mutation(async ({ input, ctx }) => {
      if (!(await reservePublicTokenAttempt(ctx.req.ip || ctx.req.socket?.remoteAddress || "unknown", "invite-acceptance"))) {
        throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Muitas tentativas. Aguarde 15 minutos e tente novamente." });
      }
      try { return await acceptAgroInvitation(input, ctx.req, ctx.res); } catch (error) { return fail(error); }
    }),
    registerOwner: publicProcedure.input(z.object({
      name: z.string().trim().min(2).max(160),
      email: z.string().trim().email().max(320),
      password: z.string().min(12).max(200),
      farmName: z.string().trim().min(2).max(180),
    })).mutation(async ({ input, ctx }) => {
      const allowed = await reserveRegistrationAttempt(ctx.req.ip || ctx.req.socket?.remoteAddress || "unknown", input.email);
      if (!allowed) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Muitas tentativas de cadastro. Aguarde 15 minutos antes de tentar novamente." });
      try { return await registerFirstOwner(input); } catch (error) { return fail(error); }
    }),
    verifyEmail: publicProcedure.input(z.object({ token: z.string().min(32).max(128) }))
      .mutation(async ({ input, ctx }) => {
        if (!(await reservePublicTokenAttempt(ctx.req.ip || ctx.req.socket?.remoteAddress || "unknown", "email-verification"))) {
          throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Muitas tentativas. Aguarde 15 minutos e tente novamente." });
        }
        try { return await verifyAgroEmail(input.token, ctx.req, ctx.res); } catch (error) { return fail(error); }
      }),
    resendVerification: publicProcedure.input(z.object({ email: z.string().trim().email().max(320) }))
      .mutation(async ({ input, ctx }) => {
        try {
          await reserveVerificationResendAttempt(ctx.req.ip || ctx.req.socket?.remoteAddress || "unknown", input.email);
        } catch (error) {
          if (error instanceof VerificationResendRateLimitError) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: error.message });
          throw error;
        }
        try { return await resendAgroEmailVerification(input.email); } catch (error) { return fail(error); }
      }),
    requestPasswordReset: publicProcedure.input(z.object({ email: z.string().trim().email().max(320) }))
      .mutation(async ({ input, ctx }) => {
        try { return await requestAgroPasswordReset(input.email, ctx.req.ip || ctx.req.socket?.remoteAddress || "unknown"); }
        catch (error) {
          if (error instanceof LoginRateLimitError) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: error.message });
          return fail(error);
        }
      }),
    resetPassword: publicProcedure.input(z.object({ token: z.string().min(32).max(128), password: z.string().min(12).max(200) }))
      .mutation(async ({ input, ctx }) => {
        if (!(await reservePublicTokenAttempt(ctx.req.ip || ctx.req.socket?.remoteAddress || "unknown", "password-reset"))) {
          throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Muitas tentativas. Aguarde 15 minutos e tente novamente." });
        }
        try { return await resetAgroPassword(input); } catch (error) { return fail(error); }
      }),
    login: publicProcedure.input(z.object({ email: z.string().trim().email(), password: z.string().min(1).max(200) }))
      .mutation(async ({ input, ctx }) => {
        try { return await loginWithPassword(input, ctx.req, ctx.res); }
        catch (error) {
          if (error instanceof LoginRateLimitError) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: error.message });
          return fail(error);
        }
      }),
    logout: publicProcedure.mutation(async ({ ctx }) => logoutAgroUser(ctx.req, ctx.res)),
  }),

  fields: router({
    list: agroCapabilityProcedure("fields.read").query(async ({ ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId;
      const farmId = ctx.agroUser.farmId;
      if (!db || !workspaceId || !farmId) return [];
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId),
            eq(agrohubUsers.active, true))).limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        }
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read")
          || !capabilityAllowedForRole(membership.role, overrides, "fields.read")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou seus talhões foi revogada." });
        }
        const rows = tx.select().from(agrohubFields).where(and(
          eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
        )).all();
        if (membership.role !== "user") return rows;
        const assignments = tx.select({ fieldId: agrohubAssignments.fieldId }).from(agrohubAssignments).where(and(
          eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId),
        )).all();
        const assignedIds = new Set(assignments.map(assignment => assignment.fieldId));
        return rows.filter(row => assignedIds.has(row.id));
      });
    }),
    create: agroCapabilityProcedure("fields.create").input(z.object({
      id: z.string().uuid().optional(),
      name: z.string().trim().min(1).max(160),
      areaHectares: z.number().positive().max(1_000_000),
      crop: z.string().trim().min(1).max(100),
      coordinates: polygonCoordinatesSchema,
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId;
      const farmId = ctx.agroUser.farmId;
      if (!db || !workspaceId || !farmId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configure uma fazenda antes de cadastrar talhões." });
      const id = input.id ?? crypto.randomUUID();
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "fields.create")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou cadastrar talhões foi revogada." });
        }

        const [existing] = tx.select().from(agrohubFields).where(eq(agrohubFields.id, id)).limit(1).all();
        if (existing) {
          if (existing.workspaceId !== workspaceId || existing.farmId !== farmId) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado ou sem acesso." });
          }
          if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "fields.read")) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado ou sem acesso." });
          }
          if (membership.role === "user") {
            const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
              eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.fieldId, existing.id),
            )).limit(1).all();
            if (!assignment) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado ou sem acesso." });
          }
          if (existing.deletedAt) throw new TRPCError({ code: "CONFLICT", message: "Este talhão está na lixeira e não pode ser reutilizado." });
          if (existing.name !== input.name || existing.crop !== input.crop || existing.areaHectares !== input.areaHectares || JSON.stringify(existing.coordinates) !== JSON.stringify(input.coordinates)) throw new TRPCError({ code: "CONFLICT", message: "O UUID já está associado a outro conteúdo." });
          return existing;
        }
        tx.insert(agrohubFields).values({ ...input, id, workspaceId, farmId, status: "unvisited" }).run();
        return { ...input, id, farmId, status: "unvisited" as const };
      });
    }),
    updateBoundary: agroCapabilityProcedure("fields.update").input(z.object({
      id: z.string().uuid(),
      mutationId: z.string().uuid(),
      expectedCoordinates: polygonCoordinatesSchema,
      coordinates: polygonCoordinatesSchema,
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const { agroUser } = ctx;
      if (!db || !agroUser.farmId || !agroUser.workspaceId) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Selecione uma fazenda acessível antes de editar o talhão." });
      }
      const workspaceId = agroUser.workspaceId;
      const farmId = agroUser.farmId;
      const requestHash = createHash("sha256").update(JSON.stringify({
        id: input.id,
        expectedCoordinates: input.expectedCoordinates,
        coordinates: input.coordinates,
      })).digest("hex");

      return db.transaction(async tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = await tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1);
        if (!membership || membership.role !== agroUser.role) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        }
        const [activeFarm] = await tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1);
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = await tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, agroUser.id),
          ));
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "fields.update")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar ou editar talhões foi revogada." });
        }

        const [field] = await tx.select().from(agrohubFields).where(and(
          eq(agrohubFields.id, input.id),
          eq(agrohubFields.workspaceId, workspaceId),
          eq(agrohubFields.farmId, farmId),
          isNull(agrohubFields.deletedAt),
        )).limit(1);
        if (!field) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado ou sem acesso." });
        if (membership.role === "user") {
          const [assignment] = await tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
            eq(agrohubAssignments.workspaceId, workspaceId),
            eq(agrohubAssignments.userId, agroUser.id),
            eq(agrohubAssignments.fieldId, field.id),
          )).limit(1);
          if (!assignment) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado ou sem atribuição." });
        }

        const [replay] = await tx.select().from(agrohubAudit).where(eq(agrohubAudit.id, input.mutationId)).limit(1);
        if (replay) {
          const details = replay.details as Record<string, unknown> | null;
          if (
            replay.workspaceId === workspaceId && replay.farmId === farmId &&
            replay.userId === agroUser.id && replay.entityType === "field" && replay.entityId === input.id &&
            replay.action === "geometry-updated" && details?.requestHash === requestHash
          ) return { id: input.id };
          throw new TRPCError({ code: "CONFLICT", message: "A chave desta edição já foi usada por outra operação." });
        }

        if (JSON.stringify(field.coordinates) !== JSON.stringify(input.expectedCoordinates)) {
          throw new TRPCError({ code: "CONFLICT", message: "O perímetro foi alterado em outro dispositivo. Escolha qual versão manter." });
        }

        const updated = await tx.update(agrohubFields).set({ coordinates: input.coordinates }).where(and(
          eq(agrohubFields.id, field.id),
          eq(agrohubFields.workspaceId, workspaceId),
          eq(agrohubFields.farmId, farmId),
          eq(agrohubFields.coordinates, input.expectedCoordinates),
          isNull(agrohubFields.deletedAt),
        )).returning({ id: agrohubFields.id });
        if (!updated.length) {
          throw new TRPCError({ code: "CONFLICT", message: "O perímetro mudou durante a gravação. Atualize e resolva o conflito." });
        }

        await tx.insert(agrohubAudit).values({
          id: input.mutationId,
          workspaceId,
          farmId,
          userId: agroUser.id,
          entityType: "field",
          entityId: field.id,
          action: "geometry-updated",
          details: { requestHash, previousVertices: field.coordinates.length, nextVertices: input.coordinates.length },
        });
        return { id: field.id };
      });
    }),
  }),

  occurrences: router({
    list: agroCapabilityProcedure("occurrences.read").query(async ({ ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId;
      const farmId = ctx.agroUser.farmId;
      if (!db || !workspaceId || !farmId) return [];
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId),
            eq(agrohubUsers.active, true))).limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        }
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read")
          || !capabilityAllowedForRole(membership.role, overrides, "occurrences.read")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou as ocorrências foi revogada." });
        }
        let fields = tx.select({ id: agrohubFields.id }).from(agrohubFields).where(and(
          eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
        )).all();
        if (membership.role === "user") {
          const assignments = tx.select({ fieldId: agrohubAssignments.fieldId }).from(agrohubAssignments)
            .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id)).where(and(
              eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId),
              eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
            )).all();
          const assignedIds = new Set(assignments.map(assignment => assignment.fieldId));
          fields = fields.filter(field => assignedIds.has(field.id));
        }
        if (!fields.length) return [];
        const rows = tx.select().from(agrohubOccurrences).where(and(
          eq(agrohubOccurrences.workspaceId, workspaceId), eq(agrohubOccurrences.farmId, farmId),
          inArray(agrohubOccurrences.fieldId, fields.map(field => field.id)), isNull(agrohubOccurrences.deletedAt),
        )).all();
        if (!rows.length) return [];
        const photos = tx.select({ id: agrohubPhotos.id, occurrenceId: agrohubPhotos.occurrenceId })
          .from(agrohubPhotos).where(and(
            inArray(agrohubPhotos.occurrenceId, rows.map(row => row.id)), isNull(agrohubPhotos.deletedAt),
          )).all();
        const documents = tx.select({
          id: agrohubOccurrenceDocuments.id, occurrenceId: agrohubOccurrenceDocuments.occurrenceId,
          displayName: agrohubOccurrenceDocuments.displayName, sizeBytes: agrohubOccurrenceDocuments.sizeBytes,
          sha256: agrohubOccurrenceDocuments.sha256,
        }).from(agrohubOccurrenceDocuments).where(and(inArray(agrohubOccurrenceDocuments.occurrenceId, rows.map(row => row.id)), isNull(agrohubOccurrenceDocuments.deletedAt))).all();
        return rows.map(row => ({
          ...row,
          photos: photos.filter(photo => photo.occurrenceId === row.id).map(photo => `/api/media/${photo.id}`),
          documents: documents.filter(document => document.occurrenceId === row.id).map(document => ({
            id: document.id, displayName: document.displayName, sizeBytes: document.sizeBytes,
            sha256: document.sha256, url: `/api/documents/${document.id}`,
          })),
        }));
      });
    }),
    create: agroCapabilityProcedure("occurrences.create").input(z.object({
      id: z.string().uuid(),
      fieldId: z.string().uuid(),
      severity: z.enum(["low", "medium", "high", "critical"]),
      phenology: z.string().min(1).max(100),
      symptoms: z.array(z.string().max(60)).max(20),
      latitude: z.number().min(-90).max(90).nullable(),
      longitude: z.number().min(-180).max(180).nullable(),
      notes: z.string().max(2000).optional(),
      capturedAt: z.string().datetime(),
      photos: z.array(z.string().max(960_000)).max(5).default([]),
      documents: z.array(z.object({ displayName: z.string().min(1).max(160), dataUrl: z.string().max(1_400_000) }))
        .max(MAX_OCCURRENCE_DOCUMENTS).default([]),
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId;
      const farmId = ctx.agroUser.farmId;
      if (!db || !workspaceId || !farmId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Banco ou fazenda indisponível." });
      const { photos, documents, ...occurrenceInput } = input;
      let describedDocuments;
      try { describedDocuments = documents.map(document => describeOccurrenceDocument(input.id, document)); }
      catch (error) {
        if (error instanceof InvalidOccurrenceDocumentError) throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        throw error;
      }
      const createdObjectKeys: string[] = [];
      const createdDocumentKeys: string[] = [];
      try {
        return await db.transaction(async tx => {
          assertActiveAgroSession(tx, ctx);
          const [membership] = await tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1);
          if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
          const [activeFarm] = await tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
            eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
          )).limit(1);
          if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
          const overrides = await tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
            .from(agrohubUserPermissions).where(and(
              eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
              eq(agrohubUserPermissions.userId, ctx.agroUser.id),
            ));
          if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "occurrences.create")) {
            throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou registrar ocorrências foi revogada." });
          }

          const [field] = await tx.select().from(agrohubFields).where(and(
            eq(agrohubFields.id, input.fieldId), eq(agrohubFields.workspaceId, workspaceId),
            eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
          )).limit(1);
          if (!field) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado nesta fazenda." });
          if (membership.role === "user") {
            const [assignment] = await tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
              eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, field.id),
            )).limit(1);
            if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "Este talhão não está atribuído à sua conta." });
          }

          const [existing] = await tx.select().from(agrohubOccurrences).where(eq(agrohubOccurrences.id, input.id)).limit(1);
          if (existing) {
            if (existing.workspaceId !== workspaceId || existing.farmId !== farmId || existing.userId !== ctx.agroUser.id) {
              throw new TRPCError({ code: "NOT_FOUND", message: "Ocorrência não encontrada ou sem acesso." });
            }
            if (existing.deletedAt) throw new TRPCError({ code: "CONFLICT", message: "Esta ocorrência está na lixeira e não pode ser reutilizada." });
            if (!occurrenceReplayMatches(existing, {
              fieldId: input.fieldId, severity: input.severity, phenology: input.phenology, symptoms: input.symptoms,
              latitude: input.latitude, longitude: input.longitude, notes: input.notes ?? null, capturedAt: input.capturedAt,
            })) throw new TRPCError({ code: "CONFLICT", message: "O UUID já está associado a outra ocorrência com dados diferentes." });
          }

          const documentMetadata = await withOccurrenceDocumentStorageLock(async () => {
            const existingDocuments = await tx.select({ id: agrohubOccurrenceDocuments.id }).from(agrohubOccurrenceDocuments)
              .where(eq(agrohubOccurrenceDocuments.occurrenceId, input.id));
            const existingDocumentIds = new Set(existingDocuments.map(document => document.id));
            const uniqueNewDocuments = [...new Map(describedDocuments.map(document => {
              const { bytes: _bytes, ...row } = document;
              return [document.id, row] as const;
            })).values()].filter(document => !existingDocumentIds.has(document.id));
            if (existingDocuments.length + uniqueNewDocuments.length > MAX_OCCURRENCE_DOCUMENTS) {
              throw new TRPCError({ code: "BAD_REQUEST", message: `Uma vistoria pode ter no máximo ${MAX_OCCURRENCE_DOCUMENTS} PDFs.` });
            }
            if (uniqueNewDocuments.length) {
              let storageLimitBytes: number;
              try { storageLimitBytes = getOccurrenceDocumentStorageLimitBytes(); }
              catch (error) {
                throw new TRPCError({ code: "PRECONDITION_FAILED", message: error instanceof Error ? error.message : "Limite local de PDFs inválido." });
              }
              const [storageUsage] = await tx.select({ bytes: sum(agrohubOccurrenceDocuments.sizeBytes) }).from(agrohubOccurrenceDocuments);
              const metadataBytes = Number(storageUsage?.bytes ?? 0);
              let usedBytes: number;
              try { usedBytes = Math.max(metadataBytes, await getOccurrenceDocumentStorageBytesOnDisk()); }
              catch (error) {
                throw new TRPCError({ code: "PRECONDITION_FAILED", message: error instanceof Error ? error.message : "Não foi possível conferir o armazenamento local de PDFs." });
              }
              const requestedBytes = uniqueNewDocuments.reduce((total, document) => total + document.sizeBytes, 0);
              if (!Number.isSafeInteger(usedBytes) || usedBytes < 0 || usedBytes + requestedBytes > storageLimitBytes) {
                throw new TRPCError({ code: "BAD_REQUEST", message: `O limite agregado de PDFs locais (${storageLimitBytes} bytes) seria ultrapassado.` });
              }
            }

            if (!existing) await tx.insert(agrohubOccurrences).values({
              ...occurrenceInput, workspaceId, userId: ctx.agroUser.id, farmId, capturedAt: new Date(input.capturedAt), syncStatus: "synced",
            });
            let storedDocuments;
            try { storedDocuments = await persistOccurrenceDocuments(input.id, documents); }
            catch (error) {
              if (error instanceof InvalidOccurrenceDocumentError) throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
              throw error;
            }
            createdDocumentKeys.push(...storedDocuments.filter(document => document.created).map(document => document.objectKey));
            if (uniqueNewDocuments.length) await tx.insert(agrohubOccurrenceDocuments)
              .values(uniqueNewDocuments.map(document => ({ ...document, workspaceId }))).onConflictDoNothing();
            const documentRows = await tx.select({
              id: agrohubOccurrenceDocuments.id, displayName: agrohubOccurrenceDocuments.displayName,
              sizeBytes: agrohubOccurrenceDocuments.sizeBytes, sha256: agrohubOccurrenceDocuments.sha256,
            }).from(agrohubOccurrenceDocuments).where(eq(agrohubOccurrenceDocuments.occurrenceId, input.id));
            return documentRows.map(document => ({ ...document, url: `/api/documents/${document.id}` }));
          });

          const stored = await persistOccurrencePhotoFiles(input.id, photos);
          createdObjectKeys.push(...stored.filter(photo => photo.created).map(photo => photo.objectKey));
          if (stored.length) {
            const existingPhotos = await tx.select({ id: agrohubPhotos.id }).from(agrohubPhotos).where(eq(agrohubPhotos.occurrenceId, input.id));
            const existingIds = new Set(existingPhotos.map(photo => photo.id));
            const uniqueNewPhotos = [...new Map(stored.map(photo => {
              const { created: _created, ...row } = photo;
              return [photo.id, row] as const;
            })).values()].filter(photo => !existingIds.has(photo.id));
            if (existingPhotos.length + uniqueNewPhotos.length > 5) throw new TRPCError({ code: "BAD_REQUEST", message: "Uma ocorrência pode ter no máximo cinco fotos." });
            if (uniqueNewPhotos.length) await tx.insert(agrohubPhotos).values(uniqueNewPhotos.map(photo => ({ ...photo, workspaceId }))).onConflictDoNothing();
          }

          if (!existing) {
            const capturedAt = new Date(input.capturedAt);
            const nextStatus = input.severity === "high" || input.severity === "critical" ? "critical" : input.severity === "low" || input.severity === "medium" ? "attention" : "healthy";
            await tx.update(agrohubFields).set({ lastVisitAt: capturedAt, status: nextStatus }).where(and(
              eq(agrohubFields.id, field.id), eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
            ));
            await tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "occurrence", entityId: input.id, action: "created", details: { fieldId: field.id, capturedAt: input.capturedAt } });
            return { ...occurrenceInput, documents: documentMetadata, workspaceId, userId: ctx.agroUser.id, farmId, syncStatus: "synced" as const, resolved: false };
          }
          return { ...existing, documents: documentMetadata, syncStatus: "synced" as const };
        });
      } catch (error) {
        await removeLocalMediaFiles(createdObjectKeys);
        await removeOccurrenceDocumentFiles(createdDocumentKeys);
        throw error;
      }
    }),
    replaceDocument: agroManagerProcedure.input(z.object({
      occurrenceId: z.string().uuid(),
      documentId: z.string().regex(/^[0-9a-f]{64}$/i),
      mutationId: z.string().uuid(),
      document: z.object({ displayName: z.string().min(1).max(160), dataUrl: z.string().max(1_400_000) }),
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId;
      const farmId = ctx.agroUser.farmId;
      if (!db || !workspaceId || !farmId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Banco ou fazenda indisponível." });
      const createdKeys: string[] = [];
      try {
        return await withOccurrenceDocumentStorageLock(async () => db.transaction(async tx => {
          assertActiveAgroSession(tx, ctx);
          const [membership] = await tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1);
          if (!membership || membership.role !== ctx.agroUser.role || !["owner", "admin"].includes(membership.role)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo administrativo mudou durante esta solicitação." });
          }
          const [activeFarm] = await tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
            eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
          )).limit(1);
          if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
          const overrides = await tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
            .from(agrohubUserPermissions).where(and(
              eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
              eq(agrohubUserPermissions.userId, ctx.agroUser.id),
            ));
          if (!capabilityAllowedForRole(membership.role, overrides, "team.manage")
            || !capabilityAllowedForRole(membership.role, overrides, "occurrences.create")) {
            throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para substituir documentos foi revogada." });
          }
          const [occurrence] = await tx.select({ id: agrohubOccurrences.id }).from(agrohubOccurrences).where(and(
            eq(agrohubOccurrences.id, input.occurrenceId), eq(agrohubOccurrences.workspaceId, workspaceId),
            eq(agrohubOccurrences.farmId, farmId), isNull(agrohubOccurrences.deletedAt),
          )).limit(1);
          if (!occurrence) throw new TRPCError({ code: "NOT_FOUND", message: "Vistoria não encontrada ou sem acesso." });
          const priorAudits = await tx.select({ details: agrohubAudit.details }).from(agrohubAudit).where(and(
            eq(agrohubAudit.workspaceId, workspaceId), eq(agrohubAudit.farmId, farmId),
            eq(agrohubAudit.userId, ctx.agroUser.id), eq(agrohubAudit.entityType, "occurrence_document"),
            eq(agrohubAudit.entityId, input.documentId), eq(agrohubAudit.action, "replaced"),
          ));
          const replay = priorAudits.find(event => event.details && typeof event.details === "object"
            && "mutationId" in event.details && event.details.mutationId === input.mutationId);
          if (replay?.details && typeof replay.details === "object" && "replacementDocumentId" in replay.details
            && typeof replay.details.replacementDocumentId === "string") {
            const [replacement] = await tx.select({
              id: agrohubOccurrenceDocuments.id, displayName: agrohubOccurrenceDocuments.displayName,
              sizeBytes: agrohubOccurrenceDocuments.sizeBytes, sha256: agrohubOccurrenceDocuments.sha256,
            }).from(agrohubOccurrenceDocuments).where(and(
              eq(agrohubOccurrenceDocuments.id, replay.details.replacementDocumentId),
              eq(agrohubOccurrenceDocuments.occurrenceId, input.occurrenceId),
              isNull(agrohubOccurrenceDocuments.deletedAt),
            )).limit(1);
            const replayDeletedAt = "deletedAt" in replay.details && typeof replay.details.deletedAt === "string"
              ? new Date(replay.details.deletedAt) : null;
            if (!replacement || !replayDeletedAt || !Number.isFinite(replayDeletedAt.getTime())) {
              throw new TRPCError({ code: "CONFLICT", message: "A substituição mudou desde a operação anterior." });
            }
            return { replacedDocumentId: input.documentId, deletedAt: replayDeletedAt,
              expiresAt: new Date(replayDeletedAt.getTime() + TRASH_RETENTION_MS),
              document: { ...replacement, url: `/api/documents/${replacement.id}` } };
          }

          const [oldDocument] = await tx.select({
            id: agrohubOccurrenceDocuments.id, occurrenceId: agrohubOccurrenceDocuments.occurrenceId,
            displayName: agrohubOccurrenceDocuments.displayName, sizeBytes: agrohubOccurrenceDocuments.sizeBytes,
            sha256: agrohubOccurrenceDocuments.sha256,
          }).from(agrohubOccurrenceDocuments).where(and(
            eq(agrohubOccurrenceDocuments.id, input.documentId), eq(agrohubOccurrenceDocuments.workspaceId, workspaceId),
            eq(agrohubOccurrenceDocuments.occurrenceId, input.occurrenceId), isNull(agrohubOccurrenceDocuments.deletedAt),
          )).limit(1);
          if (!oldDocument) throw new TRPCError({ code: "NOT_FOUND", message: "Documento não encontrado nesta vistoria." });

          let described;
          try { described = describeOccurrenceDocument(input.occurrenceId, input.document); }
          catch (error) {
            if (error instanceof InvalidOccurrenceDocumentError) throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
            throw error;
          }
          if (described.id === oldDocument.id) {
            return { replacedDocumentId: input.documentId, unchanged: true as const,
              document: { ...oldDocument, url: `/api/documents/${oldDocument.id}` } };
          }
          const [duplicate] = await tx.select({ deletedAt: agrohubOccurrenceDocuments.deletedAt }).from(agrohubOccurrenceDocuments).where(and(
            eq(agrohubOccurrenceDocuments.id, described.id), eq(agrohubOccurrenceDocuments.workspaceId, workspaceId),
          )).limit(1);
          if (duplicate) throw new TRPCError({ code: "CONFLICT", message: "Este PDF já está registrado; restaure-o pela lixeira se necessário." });

          let limitBytes: number;
          try { limitBytes = getOccurrenceDocumentStorageLimitBytes(); }
          catch (error) { throw new TRPCError({ code: "PRECONDITION_FAILED", message: error instanceof Error ? error.message : "Limite de PDFs inválido." }); }
          const [usage] = await tx.select({ bytes: sum(agrohubOccurrenceDocuments.sizeBytes) }).from(agrohubOccurrenceDocuments);
          let usedBytes: number;
          try { usedBytes = Math.max(Number(usage?.bytes ?? 0), await getOccurrenceDocumentStorageBytesOnDisk()); }
          catch (error) { throw new TRPCError({ code: "PRECONDITION_FAILED", message: error instanceof Error ? error.message : "Não foi possível conferir o armazenamento de PDFs." }); }
          if (!Number.isSafeInteger(usedBytes) || usedBytes < 0 || usedBytes + described.sizeBytes > limitBytes) {
            throw new TRPCError({ code: "BAD_REQUEST", message: `O limite agregado de PDFs locais (${limitBytes} bytes) seria ultrapassado.` });
          }
          let stored;
          try { [stored] = await persistOccurrenceDocuments(input.occurrenceId, [input.document]); }
          catch (error) {
            if (error instanceof InvalidOccurrenceDocumentError) throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
            throw error;
          }
          if (!stored) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "O PDF substituto não foi armazenado." });
          if (stored.created) createdKeys.push(stored.objectKey);
          const replacedAt = new Date();
          const changed = await tx.update(agrohubOccurrenceDocuments).set({ deletedAt: replacedAt }).where(and(
            eq(agrohubOccurrenceDocuments.id, input.documentId), eq(agrohubOccurrenceDocuments.workspaceId, workspaceId),
            eq(agrohubOccurrenceDocuments.occurrenceId, input.occurrenceId), isNull(agrohubOccurrenceDocuments.deletedAt),
          ));
          if (changed.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "O documento mudou em outra sessão." });
          await tx.insert(agrohubOccurrenceDocuments).values({
            id: stored.id, workspaceId, occurrenceId: stored.occurrenceId, objectKey: stored.objectKey,
            displayName: stored.displayName, sizeBytes: stored.sizeBytes, sha256: stored.sha256,
          });
          const expiresAt = new Date(replacedAt.getTime() + TRASH_RETENTION_MS);
          await tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id,
            entityType: "occurrence_document", entityId: input.documentId, action: "replaced", details: {
              mutationId: input.mutationId, replacementDocumentId: stored.id, deletedAt: replacedAt.toISOString(), expiresAt: expiresAt.toISOString(),
            } });
          return { replacedDocumentId: input.documentId, deletedAt: replacedAt, expiresAt, document: {
            id: stored.id, displayName: stored.displayName, sizeBytes: stored.sizeBytes,
            sha256: stored.sha256, url: `/api/documents/${stored.id}`,
          } };
        }));
      } catch (error) {
        await removeOccurrenceDocumentFiles(createdKeys);
        throw error;
      }
    }),
    resolve: agroCapabilityProcedure("occurrences.resolve").input(z.object({ id: z.string().uuid() })).mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId;
      const farmId = ctx.agroUser.farmId;
      if (!db || !workspaceId || !farmId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Banco ou fazenda indisponível." });
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "occurrences.resolve")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou resolver ocorrências foi revogada." });
        }

        const [item] = tx.select().from(agrohubOccurrences).where(and(
          eq(agrohubOccurrences.id, input.id), eq(agrohubOccurrences.workspaceId, workspaceId),
          eq(agrohubOccurrences.farmId, farmId), isNull(agrohubOccurrences.deletedAt),
        )).limit(1).all();
        if (!item) throw new TRPCError({ code: "NOT_FOUND", message: "Ocorrência não encontrada nesta fazenda." });
        if (membership.role === "user") {
          const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, item.fieldId),
          )).limit(1).all();
          if (!assignment) throw new TRPCError({ code: "NOT_FOUND", message: "Ocorrência não encontrada nesta fazenda." });
        }
        const changed = tx.update(agrohubOccurrences).set({ resolved: true }).where(and(
          eq(agrohubOccurrences.id, item.id), eq(agrohubOccurrences.workspaceId, workspaceId),
          eq(agrohubOccurrences.farmId, farmId), eq(agrohubOccurrences.resolved, false), isNull(agrohubOccurrences.deletedAt),
        )).run().changes;
        const open = tx.select({ severity: agrohubOccurrences.severity }).from(agrohubOccurrences).where(and(
          eq(agrohubOccurrences.fieldId, item.fieldId), eq(agrohubOccurrences.farmId, farmId),
          eq(agrohubOccurrences.resolved, false), isNull(agrohubOccurrences.deletedAt),
        )).all();
        const [field] = tx.select().from(agrohubFields).where(and(
          eq(agrohubFields.id, item.fieldId), eq(agrohubFields.workspaceId, workspaceId),
          eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
        )).limit(1).all();
        if (field) {
          const fresh = field.lastVisitAt && Date.now() - field.lastVisitAt.getTime() <= 7 * 86400000;
          const status = open.some(value => value.severity === "high" || value.severity === "critical") ? "critical" : open.length ? "attention" : fresh ? "healthy" : "unvisited";
          tx.update(agrohubFields).set({ status }).where(and(
            eq(agrohubFields.id, field.id), eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
          )).run();
        }
        if (changed) tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "occurrence", entityId: item.id, action: "resolved" }).run();
        return { success: true as const, resolved: true as const };
      });
    }),
  }),

  team: router({
    list: agroManagerProcedure.query(async ({ ctx }) => {
      const db = await getDb();
      const farmId = ctx.agroUser.farmId; const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !farmId || !workspaceId) return [];
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const actorOverrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
        if (!capabilityAllowedForRole(membership.role, actorOverrides, "farms.read")
          || !capabilityAllowedForRole(membership.role, actorOverrides, "team.manage")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode administrar membros." });
        }
        const accounts = tx.select({ id: agrohubUsers.id, name: agrohubUsers.name, email: agrohubUsers.email, role: agrohubMemberships.role, sector: agrohubMemberships.sector, defaultFarmId: agrohubMemberships.defaultFarmId, active: agrohubUsers.active, emailVerifiedAt: agrohubUsers.emailVerifiedAt, createdAt: agrohubUsers.createdAt })
          .from(agrohubUsers).innerJoin(agrohubMemberships, and(eq(agrohubMemberships.userId, agrohubUsers.id), eq(agrohubMemberships.workspaceId, workspaceId))).all();
        const overrides = tx.select().from(agrohubUserPermissions).where(and(eq(agrohubUserPermissions.farmId, farmId), eq(agrohubUserPermissions.workspaceId, workspaceId))).all();
        const scopedAccounts = accounts.map(account => {
          const assigned = tx.select({ fieldId: agrohubAssignments.fieldId }).from(agrohubAssignments)
          .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
          .where(and(eq(agrohubAssignments.userId, account.id), eq(agrohubAssignments.workspaceId, workspaceId),
            eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt))).all();
        const effective = AGRO_CAPABILITIES.filter(capability => {
          const override = overrides.find(row => row.userId === account.id && row.capability === capability);
          return override ? override.allowed : account.role === "admin" || (account.role === "user" && DEFAULT_USER_CAPABILITIES.includes(capability));
        });
        const { defaultFarmId, ...publicAccount } = account;
        return { ...publicAccount, defaultFarmId, fieldIds: [...new Set(assigned.map(value => value.fieldId))], capabilities: effective };
        });
        return ctx.agroUser.role === "owner" ? scopedAccounts : scopedAccounts.filter(account =>
          account.role === "owner" || account.defaultFarmId === farmId || account.fieldIds.length > 0,
        );
      });
    }),
    setSector: agroManagerProcedure.input(z.object({ userId: agroUserIdSchema, sector: z.string().trim().min(1).max(120) }))
      .mutation(async ({ input, ctx }) => {
        if (!(await hasAgroCapability(ctx.agroUser, "team.manage"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode administrar membros." });
        const db = await getDb(); const workspaceId = ctx.agroUser.workspaceId; const farmId = ctx.agroUser.farmId;
        if (!db || !workspaceId || !farmId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Espaço e fazenda indisponíveis." });
        db.transaction(tx => {
          assertActiveAgroSession(tx, ctx);
          const [actor] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1).all();
          if (!actor || actor.role !== ctx.agroUser.role || !["owner", "admin"].includes(actor.role)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "O acesso administrativo mudou durante esta solicitação." });
          }
          const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
            eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
          )).limit(1).all();
          if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
          if (actor.role === "admin") {
            const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
              .from(agrohubUserPermissions).where(and(
                eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
                eq(agrohubUserPermissions.userId, ctx.agroUser.id), inArray(agrohubUserPermissions.capability, ["farms.read", "team.manage"]),
              )).all();
            const allowed = (capability: "farms.read" | "team.manage") => overrides.find(row => row.capability === capability)?.allowed ?? true;
            if (!allowed("farms.read") || !allowed("team.manage")) throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para administrar membros foi revogada." });
          }
          const [member] = tx.select({ role: agrohubMemberships.role, defaultFarmId: agrohubMemberships.defaultFarmId })
            .from(agrohubMemberships).innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, input.userId), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1).all();
          if (!member || member.role !== "user") throw new TRPCError({ code: "NOT_FOUND", message: "Funcionário ativo não encontrado neste espaço." });
          if (actor.role === "admin") {
            const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments)
              .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
              .where(and(eq(agrohubAssignments.userId, input.userId), eq(agrohubAssignments.workspaceId, workspaceId),
                eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt))).limit(1).all();
            if (member.defaultFarmId !== farmId && !assignment) throw new TRPCError({ code: "FORBIDDEN", message: "Você só pode atualizar o setor de funcionários da fazenda autorizada." });
          }
          tx.update(agrohubMemberships).set({ sector: input.sector }).where(and(
            eq(agrohubMemberships.userId, input.userId), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubMemberships.role, "user"),
          )).run();
          tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id,
            entityType: "membership", entityId: input.userId, action: "sector_updated" }).run();
        });
        return { success: true as const };
      }),
    transferOwnership: agroManagerProcedure.input(z.object({ userId: agroUserIdSchema, confirmationEmail: z.string().trim().email().max(254) }))
      .mutation(async ({ input, ctx }) => {
        const db = await getDb(); const workspaceId = ctx.agroUser.workspaceId; const farmId = ctx.agroUser.farmId;
        if (!db || !workspaceId || !farmId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Espaço e fazenda indisponíveis." });
        const [ownership] = await db.select({ primaryOwnerId: agrohubWorkspaceOwnership.primaryOwnerId }).from(agrohubWorkspaceOwnership)
          .where(eq(agrohubWorkspaceOwnership.workspaceId, workspaceId)).limit(1);
        if (!ownership || ownership.primaryOwnerId !== ctx.agroUser.id) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Somente o titular principal atual pode transferir a titularidade." });
        }
        if (input.userId === ctx.agroUser.id) throw new TRPCError({ code: "BAD_REQUEST", message: "Escolha outra pessoa para receber a titularidade." });
        const [target] = await db.select({ id: agrohubUsers.id, email: agrohubUsers.email, active: agrohubUsers.active, emailVerifiedAt: agrohubUsers.emailVerifiedAt })
          .from(agrohubUsers).innerJoin(agrohubMemberships, and(
            eq(agrohubMemberships.userId, agrohubUsers.id), eq(agrohubMemberships.workspaceId, workspaceId),
          )).where(eq(agrohubUsers.id, input.userId)).limit(1);
        if (!target || !target.active || !target.emailVerifiedAt) throw new TRPCError({ code: "NOT_FOUND", message: "Membro ativo e confirmado não encontrado neste espaço." });
        if (target.email.trim().toLowerCase() !== input.confirmationEmail.trim().toLowerCase()) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "O e-mail digitado não corresponde à conta que receberá a titularidade." });
        }
        db.transaction(tx => {
          assertActiveAgroSession(tx, ctx);
          const [currentActor] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1).all();
          if (!currentActor || currentActor.role !== "owner") throw new TRPCError({ code: "FORBIDDEN", message: "O titular ativo deste espaço mudou durante a solicitação." });
          const [currentTarget] = tx.select({ email: agrohubUsers.email, membershipRole: agrohubMemberships.role })
            .from(agrohubUsers).innerJoin(agrohubMemberships, and(
              eq(agrohubMemberships.userId, agrohubUsers.id), eq(agrohubMemberships.workspaceId, workspaceId),
            )).where(and(eq(agrohubUsers.id, target.id), eq(agrohubUsers.active, true), isNotNull(agrohubUsers.emailVerifiedAt)))
            .limit(1).all();
          if (!currentTarget) throw new TRPCError({ code: "NOT_FOUND", message: "O membro não está mais ativo e confirmado neste espaço." });
          if (currentTarget.email.trim().toLowerCase() !== input.confirmationEmail.trim().toLowerCase()) {
            throw new TRPCError({ code: "CONFLICT", message: "O e-mail do membro mudou durante a solicitação." });
          }
          const moved = tx.update(agrohubWorkspaceOwnership).set({ primaryOwnerId: target.id, updatedAt: new Date() })
            .where(and(eq(agrohubWorkspaceOwnership.workspaceId, workspaceId), eq(agrohubWorkspaceOwnership.primaryOwnerId, ctx.agroUser.id))).run();
          if (!moved.changes) throw new TRPCError({ code: "CONFLICT", message: "A titularidade mudou durante esta solicitação. Atualize a página." });
          const promoted = tx.update(agrohubMemberships).set({ role: "owner" }).where(and(
            eq(agrohubMemberships.userId, target.id), eq(agrohubMemberships.workspaceId, workspaceId),
          )).run();
          if (!promoted.changes) throw new TRPCError({ code: "CONFLICT", message: "A associação do membro mudou durante esta solicitação." });
          tx.insert(agrohubAudit).values({
            id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id,
            entityType: "workspace", entityId: workspaceId, action: "ownership_transferred",
            details: { previousPrimaryOwnerId: ctx.agroUser.id, newPrimaryOwnerId: target.id },
          }).run();
        });
        return { success: true as const, primaryOwnerId: target.id };
      }),
    setPermissions: agroManagerProcedure.input(z.object({
      userId: agroUserIdSchema,
      expectedCapabilities: z.array(z.enum(AGRO_CAPABILITIES)).max(AGRO_CAPABILITIES.length),
      permissions: z.array(z.object({ capability: z.enum(AGRO_CAPABILITIES), allowed: z.boolean() })).length(AGRO_CAPABILITIES.length),
    }).superRefine((input, ctx) => {
      if (new Set(input.permissions.map(item => item.capability)).size !== AGRO_CAPABILITIES.length) {
        ctx.addIssue({ code: "custom", path: ["permissions"], message: "Informe cada permissão uma única vez." });
      }
      if (new Set(input.expectedCapabilities).size !== input.expectedCapabilities.length) {
        ctx.addIssue({ code: "custom", path: ["expectedCapabilities"], message: "A lista de permissões esperada não pode conter duplicatas." });
      }
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const farmId = ctx.agroUser.farmId; const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !farmId || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Fazenda indisponível." });
      if (!(await hasAgroCapability(ctx.agroUser, "team.manage"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode administrar permissões." });
      const [target] = await db.select({ id: agrohubUsers.id, role: agrohubMemberships.role, defaultFarmId: agrohubMemberships.defaultFarmId }).from(agrohubUsers)
        .innerJoin(agrohubMemberships, and(eq(agrohubMemberships.userId, agrohubUsers.id), eq(agrohubMemberships.workspaceId, workspaceId)))
        .where(eq(agrohubUsers.id, input.userId)).limit(1);
      if (!target || target.role === "owner") throw new TRPCError({ code: "NOT_FOUND", message: "Conta não gerenciável nesta fazenda." });
      if (target.id === ctx.agroUser.id || (ctx.agroUser.role === "admin" && target.role !== "user")) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Não é permitido alterar suas próprias permissões ou as de outro administrador." });
      }
      if (ctx.agroUser.role !== "owner" && target.defaultFarmId !== farmId) {
        const [assignment] = await db.select({ id: agrohubAssignments.id }).from(agrohubAssignments)
          .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
          .where(and(
            eq(agrohubAssignments.userId, target.id), eq(agrohubAssignments.workspaceId, workspaceId),
            eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId),
            isNull(agrohubFields.deletedAt),
          )).limit(1);
        if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "Você só pode alterar permissões de membros vinculados à fazenda autorizada nesta sessão." });
      }
      db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [actorMembership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!actorMembership || actorMembership.role !== ctx.agroUser.role || !["owner", "admin"].includes(actorMembership.role)) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O acesso administrativo mudou durante esta solicitação." });
        }
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa neste espaço." });
        if (actorMembership.role !== "owner") {
          const actorPermissions = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
            .from(agrohubUserPermissions).where(and(
              eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
              eq(agrohubUserPermissions.userId, ctx.agroUser.id),
            )).all();
          const canManage = (capability: "farms.read" | "team.manage") => actorPermissions.find(row => row.capability === capability)?.allowed
            ?? (actorMembership.role === "admin" || DEFAULT_USER_CAPABILITIES.includes(capability));
          if (!canManage("farms.read") || !canManage("team.manage")) {
            throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para administrar membros foi revogada." });
          }
        }
        const [currentTarget] = tx.select({ role: agrohubMemberships.role, defaultFarmId: agrohubMemberships.defaultFarmId })
          .from(agrohubMemberships).innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, target.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!currentTarget || currentTarget.role === "owner") {
          throw new TRPCError({ code: "NOT_FOUND", message: "A associação gerenciável foi removida durante esta solicitação." });
        }
        if (target.id === ctx.agroUser.id || (actorMembership.role === "admin" && currentTarget.role !== "user")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O papel do membro mudou durante esta solicitação." });
        }
        if (actorMembership.role !== "owner" && currentTarget.defaultFarmId !== farmId) {
          const [visibleAssignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments)
            .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
            .where(and(
              eq(agrohubAssignments.userId, target.id), eq(agrohubAssignments.workspaceId, workspaceId),
              eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId),
              isNull(agrohubFields.deletedAt),
            )).limit(1).all();
          if (!visibleAssignment) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo do membro com esta fazenda mudou durante esta solicitação." });
        }
        const currentOverrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, target.id),
          )).all();
        const currentCapabilities = AGRO_CAPABILITIES.filter(capability => {
          const override = currentOverrides.find(item => item.capability === capability);
          return override ? override.allowed : currentTarget.role === "admin" || DEFAULT_USER_CAPABILITIES.includes(capability);
        });
        const expectedCapabilities = new Set(input.expectedCapabilities);
        if (currentCapabilities.length !== expectedCapabilities.size || currentCapabilities.some(capability => !expectedCapabilities.has(capability))) {
          throw new TRPCError({ code: "CONFLICT", message: "As permissões mudaram desde que você carregou o formulário. Atualize a página e revise antes de salvar." });
        }
        tx.delete(agrohubUserPermissions).where(and(
          eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
          eq(agrohubUserPermissions.userId, target.id),
        )).run();
        tx.insert(agrohubUserPermissions).values(input.permissions.map(item => ({
          id: crypto.randomUUID(), workspaceId, farmId, userId: target.id, capability: item.capability, allowed: item.allowed, changedBy: ctx.agroUser.id,
        }))).run();
        tx.insert(agrohubAudit).values({
          id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "user_permissions", entityId: target.id,
          action: "replaced", details: { permissions: input.permissions.map(item => ({ capability: item.capability, allowed: item.allowed })) },
        }).run();
      });
      return { success: true as const, userId: target.id, capabilities: input.permissions.filter(item => item.allowed).map(item => item.capability) };
    }),
    invitations: agroManagerProcedure.query(async ({ ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId; const farmId = ctx.agroUser.farmId;
      if (!db || !workspaceId || !farmId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Espaço e fazenda indisponíveis." });
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const actorOverrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
        if (!capabilityAllowedForRole(membership.role, actorOverrides, "farms.read")
          || !capabilityAllowedForRole(membership.role, actorOverrides, "team.manage")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode administrar membros." });
        }
        const rows = tx.select({
          id: agrohubInvitations.id, email: agrohubInvitations.email, role: agrohubInvitations.role,
          farmId: agrohubInvitations.farmId, createdAt: agrohubInvitations.createdAt, expiresAt: agrohubInvitations.expiresAt,
          acceptedAt: agrohubInvitations.acceptedAt, revokedAt: agrohubInvitations.revokedAt,
        }).from(agrohubInvitations).where(membership.role === "owner"
          ? eq(agrohubInvitations.workspaceId, workspaceId)
          : and(eq(agrohubInvitations.workspaceId, workspaceId), eq(agrohubInvitations.farmId, farmId))).all();
        const now = Date.now();
        return rows.map(row => ({ ...row, status: row.acceptedAt ? "accepted" as const : row.revokedAt ? "revoked" as const : row.expiresAt.getTime() <= now ? "expired" as const : "pending" as const }));
      });
    }),
    invite: agroManagerProcedure.input(z.object({ email: z.string().trim().email().max(320), farmId: z.string().uuid(), role: z.enum(["admin", "user"]) })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Espaço indisponível." });
      if (!(await hasAgroCapability(ctx.agroUser, "team.manage"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode administrar membros." });
      if (ctx.agroUser.role !== "owner" && input.farmId !== ctx.agroUser.farmId) throw new TRPCError({ code: "FORBIDDEN", message: "Você só pode convidar pessoas para a fazenda autorizada nesta sessão." });
      if (ctx.agroUser.role === "admin" && input.role !== "user") throw new TRPCError({ code: "FORBIDDEN", message: "Administradores só podem convidar usuários operacionais." });
      const email = input.email.trim().toLowerCase();
      const id = crypto.randomUUID(); const token = randomBytes(32).toString("base64url"); const now = new Date();
      const created = db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [actorMembership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!actorMembership || actorMembership.role !== ctx.agroUser.role || !["owner", "admin"].includes(actorMembership.role)) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O acesso administrativo mudou durante esta solicitação." });
        }
        if (actorMembership.role === "admin") {
          const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, input.farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id), inArray(agrohubUserPermissions.capability, ["farms.read", "team.manage"]),
          )).all();
          const canManage = (capability: "farms.read" | "team.manage") => overrides.find(row => row.capability === capability)?.allowed ?? true;
          if (!canManage("farms.read") || !canManage("team.manage")) throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para administrar convites foi revogada." });
        }
        if (actorMembership.role === "admin" && input.role !== "user") throw new TRPCError({ code: "FORBIDDEN", message: "Administradores só podem convidar usuários operacionais." });
        const [farm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, input.farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!farm) throw new TRPCError({ code: "NOT_FOUND", message: "Fazenda ativa não encontrada neste espaço." });
        const [existingUser] = tx.select({ id: agrohubUsers.id }).from(agrohubUsers).where(eq(agrohubUsers.email, email)).limit(1).all();
        if (existingUser) throw new TRPCError({ code: "CONFLICT", message: "Já existe uma conta com este e-mail. Use o vínculo de conta existente." });
        const [existingInvite] = tx.select().from(agrohubInvitations).where(and(
          eq(agrohubInvitations.workspaceId, workspaceId), eq(agrohubInvitations.email, email),
          isNull(agrohubInvitations.acceptedAt), isNull(agrohubInvitations.revokedAt),
        )).limit(1).all();
        if (existingInvite && existingInvite.expiresAt.getTime() > now.getTime()) {
          throw new TRPCError({ code: "CONFLICT", message: "Já há um convite ativo para este e-mail. Reenvie o convite existente." });
        }
        if (existingInvite) tx.update(agrohubInvitations).set({ revokedAt: now, tokenHash: null })
          .where(and(eq(agrohubInvitations.id, existingInvite.id), isNull(agrohubInvitations.acceptedAt), isNull(agrohubInvitations.revokedAt))).run();
        const [workspace] = tx.select({ name: agrohubWorkspaces.name }).from(agrohubWorkspaces)
          .where(eq(agrohubWorkspaces.id, workspaceId)).limit(1).all();
        if (!workspace) throw new TRPCError({ code: "NOT_FOUND", message: "Espaço não encontrado." });
        tx.insert(agrohubInvitations).values({
          id, workspaceId, farmId: farm.id, email, role: input.role, tokenHash: hashAgroToken(token),
          expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000), createdBy: ctx.agroUser.id, lastSentAt: now,
        }).run();
        tx.insert(agrohubAudit).values({
          id: crypto.randomUUID(), workspaceId, farmId: farm.id, userId: ctx.agroUser.id,
          entityType: "invitation", entityId: id, action: "created", details: { role: input.role },
        }).run();
        return { workspaceName: workspace.name };
      });
      let emailSent = false;
      if (emailVerificationReady()) { try { await sendAgroInvitation(email, token, created.workspaceName); emailSent = true; } catch { /* Resend rotates the undisclosed bearer token. */ } }
      return { id, email, role: input.role, emailSent };
    }),
    resendInvitation: agroManagerProcedure.input(z.object({ invitationId: z.string().uuid() })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Espaço indisponível." });
      if (!(await hasAgroCapability(ctx.agroUser, "team.manage"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode administrar membros." });
      const token = randomBytes(32).toString("base64url"); const now = new Date();
      const resend = db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [invite] = tx.select().from(agrohubInvitations).where(and(
          eq(agrohubInvitations.id, input.invitationId), eq(agrohubInvitations.workspaceId, workspaceId),
          isNull(agrohubInvitations.acceptedAt), isNull(agrohubInvitations.revokedAt),
        )).limit(1).all();
        if (!invite) throw new TRPCError({ code: "NOT_FOUND", message: "Convite pendente não encontrado neste espaço." });
        const [actorMembership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!actorMembership || actorMembership.role !== ctx.agroUser.role || !["owner", "admin"].includes(actorMembership.role)) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O acesso administrativo mudou durante esta solicitação." });
        }
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, invite.farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "NOT_FOUND", message: "A fazenda do convite não está mais ativa neste espaço." });
        if (actorMembership.role !== "owner") {
          if (invite.farmId !== ctx.agroUser.farmId || (actorMembership.role === "admin" && invite.role !== "user")) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Convite pendente não encontrado neste espaço." });
          }
          const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, invite.farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id), inArray(agrohubUserPermissions.capability, ["farms.read", "team.manage"]),
          )).all();
          const canManage = (capability: "farms.read" | "team.manage") => overrides.find(row => row.capability === capability)?.allowed ?? true;
          if (!canManage("farms.read") || !canManage("team.manage")) throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para administrar convites foi revogada." });
        }
        if (invite.lastSentAt && now.getTime() - invite.lastSentAt.getTime() < 60_000) {
          throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Aguarde um minuto antes de reenviar o convite." });
        }
        if (!emailVerificationReady()) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Inicie o Mailpit local antes de reenviar convites." });
        const [workspace] = tx.select({ name: agrohubWorkspaces.name }).from(agrohubWorkspaces)
          .where(eq(agrohubWorkspaces.id, workspaceId)).limit(1).all();
        if (!workspace) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Espaço indisponível." });
        const updated = tx.update(agrohubInvitations).set({
          tokenHash: hashAgroToken(token), expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000), lastSentAt: now,
        }).where(and(
          eq(agrohubInvitations.id, invite.id), eq(agrohubInvitations.workspaceId, workspaceId),
          isNull(agrohubInvitations.acceptedAt), isNull(agrohubInvitations.revokedAt),
        )).run();
        if (updated.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "O convite mudou durante esta solicitação. Atualize a página." });
        tx.insert(agrohubAudit).values({
          id: crypto.randomUUID(), workspaceId, farmId: invite.farmId, userId: ctx.agroUser.id,
          entityType: "invitation", entityId: invite.id, action: "resent",
        }).run();
        return { email: invite.email, workspaceName: workspace.name };
      });
      try { await sendAgroInvitation(resend.email, token, resend.workspaceName); }
      catch { await db.update(agrohubInvitations).set({ tokenHash: null }).where(and(eq(agrohubInvitations.id, input.invitationId), eq(agrohubInvitations.tokenHash, hashAgroToken(token)))); throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Não foi possível enviar pelo Mailpit. Tente novamente após um minuto." }); }
      return { success: true as const };
    }),
    revokeInvitation: agroManagerProcedure.input(z.object({ invitationId: z.string().uuid() })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Espaço indisponível." });
      if (!(await hasAgroCapability(ctx.agroUser, "team.manage"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode administrar membros." });
      const [invite] = await db.select().from(agrohubInvitations).where(and(eq(agrohubInvitations.id, input.invitationId), eq(agrohubInvitations.workspaceId, workspaceId))).limit(1);
      if (!invite || invite.acceptedAt || invite.revokedAt) throw new TRPCError({ code: "NOT_FOUND", message: "Convite pendente não encontrado neste espaço." });
      if (ctx.agroUser.role !== "owner" && invite.farmId !== ctx.agroUser.farmId) throw new TRPCError({ code: "NOT_FOUND", message: "Convite pendente não encontrado neste espaço." });
      const now = new Date();
      db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [actorMembership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!actorMembership || actorMembership.role !== ctx.agroUser.role || !["owner", "admin"].includes(actorMembership.role)) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O acesso administrativo mudou durante esta solicitação." });
        }
        if (actorMembership.role === "admin") {
          const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, invite.farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id), inArray(agrohubUserPermissions.capability, ["farms.read", "team.manage"]),
          )).all();
          const canManage = (capability: "farms.read" | "team.manage") => overrides.find(row => row.capability === capability)?.allowed ?? true;
          if (!canManage("farms.read") || !canManage("team.manage")) throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para administrar convites foi revogada." });
        }
        if (actorMembership.role !== "owner" && invite.farmId !== ctx.agroUser.farmId) throw new TRPCError({ code: "NOT_FOUND", message: "Convite pendente não encontrado neste espaço." });
        const revoked = tx.update(agrohubInvitations).set({ revokedAt: now, tokenHash: null }).where(and(eq(agrohubInvitations.id, invite.id), eq(agrohubInvitations.workspaceId, workspaceId), isNull(agrohubInvitations.acceptedAt), isNull(agrohubInvitations.revokedAt))).run();
        if (revoked.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "O convite mudou durante esta solicitação." });
        tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId: invite.farmId, userId: ctx.agroUser.id, entityType: "invitation", entityId: invite.id, action: "revoked" }).run();
      });
      return { success: true as const };
    }),
    assignFields: agroManagerProcedure.input(z.object({
      userId: agroUserIdSchema, fieldIds: z.array(z.string().uuid()).max(500), expectedFieldIds: z.array(z.string().uuid()).max(500),
    }).superRefine((input, issue) => {
      if (new Set(input.fieldIds).size !== input.fieldIds.length) issue.addIssue({ code: "custom", path: ["fieldIds"], message: "A lista de talhões não pode conter duplicatas." });
      if (new Set(input.expectedFieldIds).size !== input.expectedFieldIds.length) issue.addIssue({ code: "custom", path: ["expectedFieldIds"], message: "A lista de atribuições esperada não pode conter duplicatas." });
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !ctx.agroUser.farmId || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Fazenda indisponível." });
      if (!(await hasAgroCapability(ctx.agroUser, "team.manage"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode administrar atribuições." });
      const [target] = await db.select({ id: agrohubUsers.id, role: agrohubMemberships.role, defaultFarmId: agrohubMemberships.defaultFarmId }).from(agrohubUsers)
        .innerJoin(agrohubMemberships, and(eq(agrohubMemberships.userId, agrohubUsers.id), eq(agrohubMemberships.workspaceId, workspaceId)))
        .where(eq(agrohubUsers.id, input.userId)).limit(1);
      if (!target || target.role !== "user") throw new TRPCError({ code: "NOT_FOUND", message: "Usuário operacional não encontrado nesta fazenda." });
      if (ctx.agroUser.role !== "owner" && target.defaultFarmId !== ctx.agroUser.farmId) {
        const [visibleAssignment] = await db.select({ id: agrohubAssignments.id }).from(agrohubAssignments)
          .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
          .where(and(
            eq(agrohubAssignments.userId, target.id), eq(agrohubAssignments.workspaceId, workspaceId),
            eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, ctx.agroUser.farmId),
            isNull(agrohubFields.deletedAt),
          )).limit(1);
        if (!visibleAssignment) throw new TRPCError({ code: "FORBIDDEN", message: "Você só pode alterar atribuições de membros vinculados à fazenda autorizada nesta sessão." });
      }
      const fields = input.fieldIds.length ? await db.select({ id: agrohubFields.id }).from(agrohubFields).where(and(
        eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, ctx.agroUser.farmId),
        inArray(agrohubFields.id, input.fieldIds), isNull(agrohubFields.deletedAt),
      )) : [];
      if (fields.length !== input.fieldIds.length) throw new TRPCError({ code: "FORBIDDEN", message: "Uma ou mais áreas não pertencem a esta fazenda." });
      db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [actorMembership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!actorMembership || actorMembership.role !== ctx.agroUser.role || !["owner", "admin"].includes(actorMembership.role)) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O acesso administrativo mudou durante esta solicitação." });
        }
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, ctx.agroUser.farmId!), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa neste espaço." });
        if (actorMembership.role !== "owner") {
          const permissionRows = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
            .from(agrohubUserPermissions).where(and(
              eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, ctx.agroUser.farmId!),
              eq(agrohubUserPermissions.userId, ctx.agroUser.id),
            )).all();
          const can = (capability: "farms.read" | "team.manage") => permissionRows.find(row => row.capability === capability)?.allowed ?? true;
          if (!can("farms.read") || !can("team.manage")) throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para administrar atribuições foi revogada." });
        }
        const [currentTarget] = tx.select({ role: agrohubMemberships.role, defaultFarmId: agrohubMemberships.defaultFarmId })
          .from(agrohubMemberships).innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, target.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!currentTarget || currentTarget.role !== "user") throw new TRPCError({ code: "NOT_FOUND", message: "O usuário operacional foi removido ou alterado durante esta solicitação." });
        if (actorMembership.role !== "owner" && currentTarget.defaultFarmId !== ctx.agroUser.farmId) {
          const [visibleAssignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments)
            .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
            .where(and(
              eq(agrohubAssignments.userId, target.id), eq(agrohubAssignments.workspaceId, workspaceId),
              eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, ctx.agroUser.farmId!),
              isNull(agrohubFields.deletedAt),
            )).limit(1).all();
          if (!visibleAssignment) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo do membro com esta fazenda mudou durante esta solicitação." });
        }
        const currentFields = input.fieldIds.length ? tx.select({ id: agrohubFields.id }).from(agrohubFields).where(and(
          eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, ctx.agroUser.farmId!),
          inArray(agrohubFields.id, input.fieldIds), isNull(agrohubFields.deletedAt),
        )).all() : [];
        if (currentFields.length !== input.fieldIds.length) throw new TRPCError({ code: "FORBIDDEN", message: "Uma ou mais áreas mudaram de escopo durante esta solicitação." });
        const currentAssignments = new Set(tx.select({ fieldId: agrohubAssignments.fieldId }).from(agrohubAssignments)
          .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id)).where(and(
            eq(agrohubAssignments.userId, target.id), eq(agrohubAssignments.workspaceId, workspaceId),
            eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, ctx.agroUser.farmId!),
            isNull(agrohubFields.deletedAt),
          )).all().map(item => item.fieldId));
        const expectedFieldIds = new Set(input.expectedFieldIds);
        if (currentAssignments.size !== expectedFieldIds.size || [...currentAssignments].some(fieldId => !expectedFieldIds.has(fieldId))) {
          throw new TRPCError({ code: "CONFLICT", message: "As atribuições mudaram desde que você abriu a equipe. Atualize a página e revise antes de salvar." });
        }
        const currentFarmFieldIds = tx.select({ id: agrohubFields.id }).from(agrohubFields).where(and(
          eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, ctx.agroUser.farmId!),
        )).all();
        if (currentFarmFieldIds.length) tx.delete(agrohubAssignments).where(and(
          eq(agrohubAssignments.userId, target.id), eq(agrohubAssignments.workspaceId, workspaceId),
          inArray(agrohubAssignments.fieldId, currentFarmFieldIds.map(field => field.id)),
        )).run();
        if (input.fieldIds.length) tx.insert(agrohubAssignments).values(input.fieldIds.map(fieldId => ({ id: crypto.randomUUID(), workspaceId, userId: target.id, fieldId, assignedBy: ctx.agroUser.id }))).run();
        tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId: ctx.agroUser.farmId!, userId: ctx.agroUser.id, entityType: "assignment", entityId: target.id, action: "replaced", details: { fieldIds: input.fieldIds } }).run();
      });
      return { success: true as const, assigned: input.fieldIds.length };
    }),
    removeMembership: agroManagerProcedure.input(z.object({ userId: agroUserIdSchema })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const workspaceId = ctx.agroUser.workspaceId; const farmId = ctx.agroUser.farmId;
      if (!db || !farmId || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Fazenda indisponível." });
      if (!(await hasAgroCapability(ctx.agroUser, "team.manage"))) throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode administrar membros." });
      if (input.userId === ctx.agroUser.id) throw new TRPCError({ code: "FORBIDDEN", message: "Não é possível remover seu próprio acesso." });
      const [target] = await db.select({ id: agrohubUsers.id, role: agrohubMemberships.role, defaultFarmId: agrohubMemberships.defaultFarmId }).from(agrohubUsers)
        .innerJoin(agrohubMemberships, and(eq(agrohubMemberships.userId, agrohubUsers.id), eq(agrohubMemberships.workspaceId, workspaceId)))
        .where(eq(agrohubUsers.id, input.userId)).limit(1);
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "Usuário não encontrado neste espaço." });
      if (ctx.agroUser.role !== "owner") {
        if (target.defaultFarmId && target.defaultFarmId !== farmId) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A remoção do vínculo afetaria a fazenda padrão de outra administração." });
        }
        const assignmentsOutsideFarm = await db.select({ id: agrohubAssignments.id }).from(agrohubAssignments)
          .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
          .innerJoin(agrohubFarms, eq(agrohubFarms.id, agrohubFields.farmId))
          .where(and(eq(agrohubAssignments.userId, target.id), eq(agrohubAssignments.workspaceId, workspaceId),
            eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFarms.workspaceId, workspaceId),
            ne(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt), isNull(agrohubFarms.archivedAt))).limit(1);
        if (assignmentsOutsideFarm.length) throw new TRPCError({ code: "FORBIDDEN", message: "A remoção do vínculo afetaria acessos a outras fazendas que você não administra." });
      }
      if (target.role === "owner") {
        const [ownership] = await db.select({ primaryOwnerId: agrohubWorkspaceOwnership.primaryOwnerId }).from(agrohubWorkspaceOwnership)
          .where(eq(agrohubWorkspaceOwnership.workspaceId, workspaceId)).limit(1);
        if (!ownership || ownership.primaryOwnerId !== ctx.agroUser.id) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Somente o titular principal pode remover outro proprietário." });
        }
      }
      if (ctx.agroUser.role === "admin" && target.role !== "user") throw new TRPCError({ code: "FORBIDDEN", message: "Administradores só podem remover usuários operacionais." });
      const memberships = await db.select({ workspaceId: agrohubMemberships.workspaceId, role: agrohubMemberships.role, defaultFarmId: agrohubMemberships.defaultFarmId })
        .from(agrohubMemberships).where(eq(agrohubMemberships.userId, target.id));
      const remaining = memberships.filter(membership => membership.workspaceId !== workspaceId);
      let fallback: { workspaceId: string; role: "owner" | "admin" | "user"; farmId: string } | undefined;
      for (const membership of remaining) {
        const farms = await db.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(eq(agrohubFarms.workspaceId, membership.workspaceId), isNull(agrohubFarms.archivedAt)));
        if (!farms.length) continue;
        let availableFarms = farms;
        if (membership.role === "user") {
          const assignments = await db.select({ farmId: agrohubFields.farmId }).from(agrohubAssignments)
            .innerJoin(agrohubFields, eq(agrohubFields.id, agrohubAssignments.fieldId))
            .where(and(eq(agrohubAssignments.userId, target.id), eq(agrohubAssignments.workspaceId, membership.workspaceId),
              eq(agrohubFields.workspaceId, membership.workspaceId), isNull(agrohubFields.deletedAt)));
          const assignedFarmIds = new Set(assignments.map(assignment => assignment.farmId));
          availableFarms = farms.filter(farm => assignedFarmIds.has(farm.id));
        }
        const preferred = availableFarms.find(farm => farm.id === membership.defaultFarmId) ?? availableFarms[0];
        if (!preferred) continue;
        fallback = { workspaceId: membership.workspaceId, role: membership.role, farmId: preferred.id }; break;
      }
      if (remaining.length && !fallback) throw new TRPCError({ code: "CONFLICT", message: "A conta não tem outra fazenda ativa acessível; ajuste o acesso antes de remover esta associação." });
      db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [actorMembership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!actorMembership || actorMembership.role !== ctx.agroUser.role || !["owner", "admin"].includes(actorMembership.role)) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O acesso administrativo mudou durante esta solicitação." });
        }
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa neste espaço." });
        if (actorMembership.role !== "owner") {
          const actorPermissions = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
            .from(agrohubUserPermissions).where(and(
              eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
              eq(agrohubUserPermissions.userId, ctx.agroUser.id),
            )).all();
          const canManage = (capability: "farms.read" | "team.manage") => actorPermissions.find(row => row.capability === capability)?.allowed ?? true;
          if (!canManage("farms.read") || !canManage("team.manage")) {
            throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para administrar membros foi revogada." });
          }
        }
        const [currentTarget] = tx.select({ role: agrohubMemberships.role, defaultFarmId: agrohubMemberships.defaultFarmId })
          .from(agrohubMemberships).innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, target.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!currentTarget) throw new TRPCError({ code: "NOT_FOUND", message: "A associação foi removida durante esta solicitação." });
        if (currentTarget.role !== target.role) throw new TRPCError({ code: "CONFLICT", message: "O papel do membro mudou durante esta solicitação." });
        if (actorMembership.role === "admin" && currentTarget.role !== "user") throw new TRPCError({ code: "FORBIDDEN", message: "Administradores só podem remover usuários operacionais." });
        if (currentTarget.role === "owner") {
          const [ownership] = tx.select({ primaryOwnerId: agrohubWorkspaceOwnership.primaryOwnerId }).from(agrohubWorkspaceOwnership)
            .where(eq(agrohubWorkspaceOwnership.workspaceId, workspaceId)).limit(1).all();
          if (!ownership || ownership.primaryOwnerId !== ctx.agroUser.id) throw new TRPCError({ code: "FORBIDDEN", message: "Somente o titular principal pode remover outro proprietário." });
        }
        if (actorMembership.role !== "owner") {
          if (currentTarget.defaultFarmId && currentTarget.defaultFarmId !== farmId) throw new TRPCError({ code: "FORBIDDEN", message: "A remoção do vínculo afetaria a fazenda padrão de outra administração." });
          const assignmentsOutsideFarm = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments)
            .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id))
            .innerJoin(agrohubFarms, eq(agrohubFarms.id, agrohubFields.farmId))
            .where(and(eq(agrohubAssignments.userId, target.id), eq(agrohubAssignments.workspaceId, workspaceId),
              eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFarms.workspaceId, workspaceId),
              ne(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt), isNull(agrohubFarms.archivedAt))).limit(1).all();
          if (assignmentsOutsideFarm.length) throw new TRPCError({ code: "FORBIDDEN", message: "A remoção do vínculo afetaria acessos a outras fazendas que você não administra." });
        }
        const currentMemberships = tx.select({ workspaceId: agrohubMemberships.workspaceId, role: agrohubMemberships.role, defaultFarmId: agrohubMemberships.defaultFarmId })
          .from(agrohubMemberships).where(eq(agrohubMemberships.userId, target.id)).all();
        const currentRemaining = currentMemberships.filter(membership => membership.workspaceId !== workspaceId);
        let currentFallback: typeof fallback;
        for (const membership of currentRemaining) {
          const activeFarms = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
            eq(agrohubFarms.workspaceId, membership.workspaceId), isNull(agrohubFarms.archivedAt),
          )).all();
          const availableFarms = membership.role === "user"
            ? activeFarms.filter(candidate => tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments)
              .innerJoin(agrohubFields, eq(agrohubFields.id, agrohubAssignments.fieldId))
              .where(and(eq(agrohubAssignments.userId, target.id), eq(agrohubAssignments.workspaceId, membership.workspaceId),
                eq(agrohubFields.workspaceId, membership.workspaceId), eq(agrohubFields.farmId, candidate.id), isNull(agrohubFields.deletedAt)))
              .limit(1).all().length > 0)
            : activeFarms;
          const preferred = availableFarms.find(candidate => candidate.id === membership.defaultFarmId) ?? availableFarms[0];
          if (preferred) { currentFallback = { workspaceId: membership.workspaceId, role: membership.role, farmId: preferred.id }; break; }
        }
        if (currentRemaining.length && !currentFallback) throw new TRPCError({ code: "CONFLICT", message: "A conta não tem outra fazenda ativa acessível; ajuste o acesso antes de remover esta associação." });
        fallback = currentFallback;
        tx.delete(agrohubAssignments).where(and(eq(agrohubAssignments.userId, target.id), eq(agrohubAssignments.workspaceId, workspaceId))).run();
        tx.delete(agrohubUserPermissions).where(and(eq(agrohubUserPermissions.userId, target.id), eq(agrohubUserPermissions.workspaceId, workspaceId))).run();
        tx.delete(agrohubSessions).where(and(eq(agrohubSessions.userId, target.id), eq(agrohubSessions.workspaceId, workspaceId))).run();
        const removed = tx.delete(agrohubMemberships).where(and(eq(agrohubMemberships.userId, target.id), eq(agrohubMemberships.workspaceId, workspaceId))).run();
        if (removed.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "A associação mudou durante esta solicitação." });
        if (fallback) {
          tx.update(agrohubMemberships).set({ defaultFarmId: fallback.farmId }).where(and(eq(agrohubMemberships.userId, target.id), eq(agrohubMemberships.workspaceId, fallback.workspaceId))).run();
          tx.update(agrohubUsers).set({ workspaceId: fallback.workspaceId, farmId: fallback.farmId, role: fallback.role }).where(eq(agrohubUsers.id, target.id)).run();
        } else {
          tx.delete(agrohubSessions).where(eq(agrohubSessions.userId, target.id)).run();
          tx.update(agrohubUsers).set({ active: false, workspaceId: null, farmId: null }).where(eq(agrohubUsers.id, target.id)).run();
        }
        tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "membership", entityId: target.id, action: "removed", details: { role: target.role, hasOtherMemberships: Boolean(fallback) } }).run();
      });
      return { success: true as const, deactivated: !fallback };
    }),
  }),

  treatments: router({
    list: agroCapabilityProcedure("treatments.read").query(async ({ ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId;
      const farmId = ctx.agroUser.farmId;
      if (!db || !workspaceId || !farmId) return [];
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId),
            eq(agrohubUsers.active, true))).limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        }
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read")
          || !capabilityAllowedForRole(membership.role, overrides, "treatments.read")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou os manejos foi revogada." });
        }
        let fields = tx.select({ id: agrohubFields.id }).from(agrohubFields).where(and(
          eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
        )).all();
        if (membership.role === "user") {
          const assignments = tx.select({ fieldId: agrohubAssignments.fieldId }).from(agrohubAssignments)
            .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id)).where(and(
              eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId),
              eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
            )).all();
          const assignedIds = new Set(assignments.map(assignment => assignment.fieldId));
          fields = fields.filter(field => assignedIds.has(field.id));
        }
        if (!fields.length) return [];
        return tx.select().from(agrohubTreatments).where(and(
          eq(agrohubTreatments.workspaceId, workspaceId), eq(agrohubTreatments.farmId, farmId),
          inArray(agrohubTreatments.fieldId, fields.map(field => field.id)), isNull(agrohubTreatments.deletedAt),
        )).all();
      });
    }),
    plan: agroCapabilityProcedure("treatments.plan").input(z.object({
      id: z.string().uuid(), fieldId: z.string().uuid(), occurrenceId: z.string().uuid().nullable().optional(),
      product: z.string().trim().min(1).max(180), dosePerHectare: z.number().positive(), volumeSpray: z.number().positive(), deadline: z.string().datetime(),
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db || !ctx.agroUser.farmId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Fazenda indisponível." });
      const allowed = await allowedFieldIds(ctx.agroUser.id, ctx.agroUser.farmId, ctx.agroUser.role);
      if (!allowed.includes(input.fieldId)) throw new TRPCError({ code: ctx.agroUser.role === "user" ? "FORBIDDEN" : "NOT_FOUND", message: "Talhão não encontrado ou não atribuído à sua conta." });
      const deadline = new Date(input.deadline);
      const occurrenceId = input.occurrenceId ?? null;
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const workspaceId = ctx.agroUser.workspaceId;
        const farmId = ctx.agroUser.farmId!;
        if (!workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Workspace indisponível." });
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "treatments.plan")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou planejar manejos foi revogada." });
        }
        const [activeField] = tx.select({ id: agrohubFields.id }).from(agrohubFields).where(and(
          eq(agrohubFields.id, input.fieldId), eq(agrohubFields.workspaceId, workspaceId),
          eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
        )).limit(1).all();
        if (!activeField) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado nesta fazenda." });
        if (membership.role === "user") {
          const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, activeField.id),
          )).limit(1).all();
          if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "Este talhão não está atribuído à sua conta." });
        }
        if (occurrenceId) {
          const [occurrence] = tx.select({ id: agrohubOccurrences.id }).from(agrohubOccurrences).where(and(
            eq(agrohubOccurrences.id, occurrenceId), eq(agrohubOccurrences.farmId, ctx.agroUser.farmId!),
            eq(agrohubOccurrences.fieldId, input.fieldId), isNull(agrohubOccurrences.deletedAt),
          )).limit(1).all();
          if (!occurrence) throw new TRPCError({ code: "NOT_FOUND", message: "A ocorrência não pertence ao talhão selecionado." });
        }
        const [existing] = tx.select().from(agrohubTreatments).where(eq(agrohubTreatments.id, input.id)).limit(1).all();
        if (existing) {
          if (existing.workspaceId !== workspaceId || existing.farmId !== farmId) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Manejo não encontrado ou sem acesso." });
          }
          const samePlan = existing.farmId === ctx.agroUser.farmId && existing.fieldId === input.fieldId &&
            existing.occurrenceId === occurrenceId && existing.product === input.product &&
            existing.dosePerHectare === input.dosePerHectare && existing.volumeSpray === input.volumeSpray &&
            existing.deadline?.getTime() === deadline.getTime() && existing.status === "planned" && existing.deletedAt === null;
          if (samePlan) {
            if (existing.plannedBy !== ctx.agroUser.id) {
              const [readOverride] = tx.select({ allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
                eq(agrohubUserPermissions.farmId, ctx.agroUser.farmId!),
                eq(agrohubUserPermissions.userId, ctx.agroUser.id),
                eq(agrohubUserPermissions.capability, "treatments.read"),
              )).limit(1).all();
              const canRead = capabilityAllowedForRole(ctx.agroUser.role, readOverride ? [{ capability: "treatments.read", allowed: readOverride.allowed }] : [], "treatments.read");
              if (!canRead) throw new TRPCError({ code: "NOT_FOUND", message: "Manejo não encontrado ou sem acesso." });
            }
            return { id: existing.id };
          }
          throw new TRPCError({ code: "CONFLICT", message: "O identificador deste planejamento já foi usado com outros dados." });
        }
        const inserted = tx.insert(agrohubTreatments).values({
          id: input.id, workspaceId: ctx.agroUser.workspaceId, farmId: ctx.agroUser.farmId!, fieldId: input.fieldId,
          occurrenceId, product: input.product, dosePerHectare: input.dosePerHectare, volumeSpray: input.volumeSpray,
          deadline, status: "planned", plannedBy: ctx.agroUser.id,
        }).onConflictDoNothing().run();
        const [saved] = tx.select().from(agrohubTreatments).where(eq(agrohubTreatments.id, input.id)).limit(1).all();
        if (!saved) throw new TRPCError({ code: "CONFLICT", message: "Não foi possível salvar o planejamento." });
        const samePlan = saved.farmId === ctx.agroUser.farmId && saved.fieldId === input.fieldId && saved.occurrenceId === occurrenceId && saved.product === input.product && saved.dosePerHectare === input.dosePerHectare && saved.volumeSpray === input.volumeSpray && saved.deadline?.getTime() === deadline.getTime() && saved.status === "planned" && saved.deletedAt === null;
        if (!samePlan) throw new TRPCError({ code: "CONFLICT", message: "O identificador deste planejamento já foi usado com outros dados." });
        if (inserted.changes === 1) tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "treatment", entityId: input.id, action: "planned" }).run();
        return { id: saved.id };
      });
    }),
    execute: agroCapabilityProcedure("treatments.execute").input(z.object({ id: z.string().uuid(), weather: z.string().trim().min(1).max(500), quantityUsed: z.number().positive(), executedAt: z.string().datetime() })).mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db || !ctx.agroUser.farmId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Fazenda indisponível." });
      if (ctx.agroUser.role === "admin") throw new TRPCError({ code: "FORBIDDEN", message: "Administradores planejam manejos; a baixa cabe ao operador atribuído ou ao proprietário." });
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const workspaceId = ctx.agroUser.workspaceId;
        const farmId = ctx.agroUser.farmId!;
        if (!workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Workspace indisponível." });
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role || membership.role === "admin") {
          throw new TRPCError({ code: "FORBIDDEN", message: "O acesso para baixar manejos mudou durante esta solicitação." });
        }
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const capabilityOverrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
          eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
          eq(agrohubUserPermissions.userId, ctx.agroUser.id),
        )).all();
        if (!capabilityAllowedForRole(membership.role, capabilityOverrides, "farms.read") || !capabilityAllowedForRole(membership.role, capabilityOverrides, "treatments.execute")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou baixar manejos foi revogada." });
        }
        const [item] = tx.select().from(agrohubTreatments).where(and(eq(agrohubTreatments.id, input.id), eq(agrohubTreatments.farmId, ctx.agroUser.farmId!), isNull(agrohubTreatments.deletedAt))).limit(1).all();
        if (!item) throw new TRPCError({ code: "NOT_FOUND", message: "Manejo não encontrado." });
        if (ctx.agroUser.role === "user") {
          const assigned = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, ctx.agroUser.workspaceId!),
            eq(agrohubAssignments.fieldId, item.fieldId),
          )).limit(1).all().length > 0;
          if (!assigned) throw new TRPCError({ code: "FORBIDDEN", message: "Este manejo não pertence a um talhão atribuído à sua conta." });
        }
        const executedAt = new Date(input.executedAt);
        if (item.status === "executed") {
          const sameExecution = item.executedBy === ctx.agroUser.id && item.executedAt?.getTime() === executedAt.getTime() && item.weather === input.weather && item.quantityUsed === input.quantityUsed;
          if (sameExecution) return { success: true as const, status: "executed" as const };
          throw new TRPCError({ code: "CONFLICT", message: "Este manejo já foi baixado com outros dados." });
        }
        const updated = tx.update(agrohubTreatments).set({ status: "executed", executedBy: ctx.agroUser.id, executedAt, weather: input.weather, quantityUsed: input.quantityUsed })
          .where(and(eq(agrohubTreatments.id, item.id), eq(agrohubTreatments.status, "planned"), isNull(agrohubTreatments.deletedAt))).run();
        if (updated.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "Este manejo mudou durante a baixa." });
        tx.update(agrohubFields).set({ lastVisitAt: executedAt }).where(and(
          eq(agrohubFields.id, item.fieldId), eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
        )).run();
        tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "treatment", entityId: item.id, action: "executed", details: { weather: input.weather, quantityUsed: input.quantityUsed } }).run();
        return { success: true as const, status: "executed" as const };
      });
    }),
  }),

  finance: router({
    list: agroCapabilityProcedure("finance.read").query(async ({ ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId;
      const farmId = ctx.agroUser.farmId;
      if (!db || !workspaceId || !farmId) return [];
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId),
            eq(agrohubUsers.active, true))).limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        }
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read")
          || !capabilityAllowedForRole(membership.role, overrides, "finance.read")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou o financeiro foi revogada." });
        }
        const rows = tx.select().from(agrohubFinanceEntries).where(and(
          eq(agrohubFinanceEntries.workspaceId, workspaceId), eq(agrohubFinanceEntries.farmId, farmId),
          isNull(agrohubFinanceEntries.deletedAt),
        )).all();
        if (membership.role !== "user") return rows;
        const assignments = tx.select({ fieldId: agrohubAssignments.fieldId }).from(agrohubAssignments)
          .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id)).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId),
            eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
          )).all();
        const assignedIds = new Set(assignments.map(assignment => assignment.fieldId));
        return rows.filter(row => row.fieldId !== null && assignedIds.has(row.fieldId));
      });
    }),
    create: agroCapabilityProcedure("finance.create").input(z.object({
      id: z.string().uuid(),
      kind: z.enum(["revenue", "expense"]),
      category: z.string().trim().min(1).max(80),
      description: z.string().trim().min(1).max(240),
      amountCents: z.number().int().safe().min(1).max(9_000_000_000_000),
      occurredAt: z.string().datetime(),
      dueAt: z.string().datetime().nullable(),
      settledAt: z.string().datetime().nullable(),
      fieldId: z.string().uuid().nullable(),
      seasonId: z.string().uuid().nullable().optional(),
    }).superRefine((input, ctx) => {
      if (input.dueAt && input.dueAt < input.occurredAt.slice(0, 10)) {
        ctx.addIssue({ code: "custom", path: ["dueAt"], message: "O vencimento não pode anteceder a data do lançamento." });
      }
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const farmId = ctx.agroUser.farmId;
      const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !farmId || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configure uma fazenda antes de lançar movimentações." });
      const occurredAt = new Date(input.occurredAt);
      const dueAt = input.dueAt ? new Date(input.dueAt) : null;
      const settledAt = input.settledAt ? new Date(input.settledAt) : null;
      const createdAt = new Date();
      const entry = { ...input, workspaceId, seasonId: input.seasonId ?? null, farmId, createdBy: ctx.agroUser.id, occurredAt, dueAt, settledAt, createdAt, updatedAt: createdAt, voidedAt: null, voidReason: null };
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "finance.create")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou lançar movimentações foi revogada." });
        }

        if (input.fieldId) {
          const [field] = tx.select({ id: agrohubFields.id }).from(agrohubFields).where(and(
            eq(agrohubFields.id, input.fieldId), eq(agrohubFields.workspaceId, workspaceId),
            eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
          )).limit(1).all();
          if (!field) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado nesta fazenda." });
        }
        if (membership.role === "user") {
          if (!input.fieldId) throw new TRPCError({ code: "FORBIDDEN", message: "Usuários de campo só podem lançar movimentações em talhões atribuídos." });
          const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, input.fieldId),
          )).limit(1).all();
          if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "Usuários de campo só podem lançar movimentações em talhões atribuídos." });
        }
        const same = (saved: typeof agrohubFinanceEntries.$inferSelect) => saved.farmId === farmId && saved.kind === input.kind && saved.category === input.category &&
          saved.description === input.description && saved.amountCents === input.amountCents && saved.occurredAt.getTime() === occurredAt.getTime() &&
          saved.dueAt?.getTime() === dueAt?.getTime() && saved.settledAt?.getTime() === settledAt?.getTime() && saved.fieldId === input.fieldId &&
          saved.seasonId === (input.seasonId ?? null) && saved.deletedAt === null;
        const readable = (creatorId: string) => {
          if (creatorId === ctx.agroUser.id) return true;
          return capabilityAllowedForRole(membership.role, overrides, "finance.read");
        };
        const [existing] = tx.select().from(agrohubFinanceEntries).where(eq(agrohubFinanceEntries.id, input.id)).limit(1).all();
        if (existing) {
          if (existing.workspaceId !== workspaceId || existing.farmId !== farmId || !readable(existing.createdBy)) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Lançamento não encontrado ou sem acesso." });
          }
          if (existing.deletedAt) throw new TRPCError({ code: "CONFLICT", message: "Este lançamento está na lixeira e não pode ser reutilizado." });
          if (!same(existing)) throw new TRPCError({ code: "CONFLICT", message: "A chave deste lançamento já foi usada com outro conteúdo." });
          if (!readable(existing.createdBy)) throw new TRPCError({ code: "NOT_FOUND", message: "Lançamento não encontrado ou sem acesso." });
          return { id: existing.id, updatedAt: existing.updatedAt ?? existing.createdAt };
        }
        if (input.seasonId) {
          const [season] = tx.select().from(agrohubSeasons).where(and(
            eq(agrohubSeasons.id, input.seasonId), eq(agrohubSeasons.workspaceId, workspaceId),
            eq(agrohubSeasons.farmId, farmId), isNull(agrohubSeasons.deletedAt),
          )).limit(1).all();
          if (!season || season.fieldId !== input.fieldId) throw new TRPCError({ code: "NOT_FOUND", message: "Safra não encontrada neste talhão e fazenda." });
          if (!isDateWithinSeasonPeriod(occurredAt, season)) throw new TRPCError({ code: "BAD_REQUEST", message: "A data do lançamento deve estar dentro do período da safra vinculada." });
        }
        const inserted = tx.insert(agrohubFinanceEntries).values(entry).onConflictDoNothing().run();
        const [saved] = tx.select().from(agrohubFinanceEntries).where(eq(agrohubFinanceEntries.id, input.id)).limit(1).all();
        if (!saved || !same(saved)) throw new TRPCError({ code: "CONFLICT", message: "A chave deste lançamento já foi usada com outro conteúdo." });
        if (inserted.changes === 0) {
          if (!readable(saved.createdBy)) throw new TRPCError({ code: "NOT_FOUND", message: "Lançamento não encontrado ou sem acesso." });
          return { id: saved.id, updatedAt: saved.updatedAt ?? saved.createdAt };
        }
        tx.insert(agrohubAudit).values({
          id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id,
          entityType: "finance_entry", entityId: input.id, action: "created",
          details: { kind: input.kind, amountCents: input.amountCents, fieldId: input.fieldId },
        }).run();
        return { id: saved.id, updatedAt: saved.updatedAt ?? saved.createdAt };
      });
    }),
    update: agroCapabilityProcedure("finance.update").input(z.object({
      id: z.string().uuid(), mutationId: z.string().uuid(), expectedUpdatedAt: z.string().datetime(),
      kind: z.enum(["revenue", "expense"]), category: z.string().trim().min(1).max(80), description: z.string().trim().min(1).max(240),
      amountCents: z.number().int().safe().min(1).max(9_000_000_000_000), occurredAt: z.string().datetime(),
      dueAt: z.string().datetime().nullable(), settledAt: z.string().datetime().nullable(), fieldId: z.string().uuid().nullable(), seasonId: z.string().uuid().nullable(),
    }).superRefine((input, validation) => {
      if (input.dueAt && input.dueAt < input.occurredAt.slice(0, 10)) validation.addIssue({ code: "custom", path: ["dueAt"], message: "O vencimento não pode anteceder a data do lançamento." });
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const farmId = ctx.agroUser.farmId; const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !farmId || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configure uma fazenda antes de editar movimentações." });
      const [entry] = await db.select().from(agrohubFinanceEntries).where(and(eq(agrohubFinanceEntries.id, input.id), eq(agrohubFinanceEntries.farmId, farmId), isNull(agrohubFinanceEntries.deletedAt))).limit(1);
      if (!entry) throw new TRPCError({ code: "NOT_FOUND", message: "Lançamento não encontrado nesta fazenda." });
      if (ctx.agroUser.role === "user") {
        const assigned = await allowedFieldIds(ctx.agroUser.id, farmId, ctx.agroUser.role);
        if (!entry.fieldId || !assigned.includes(entry.fieldId)) throw new TRPCError({ code: "FORBIDDEN", message: "Usuários de campo só podem editar movimentações em talhões atribuídos." });
      }
      const after = { kind: input.kind, category: input.category, description: input.description, amountCents: input.amountCents, occurredAt: input.occurredAt, dueAt: input.dueAt, settledAt: input.settledAt, fieldId: input.fieldId, seasonId: input.seasonId };
      const audits = await db.select({ userId: agrohubAudit.userId, details: agrohubAudit.details }).from(agrohubAudit).where(and(
        eq(agrohubAudit.entityType, "finance_entry"), eq(agrohubAudit.entityId, entry.id), eq(agrohubAudit.farmId, farmId),
      ));
      const replay = audits.find(event => event.details && typeof event.details === "object" && "mutationId" in event.details && event.details.mutationId === input.mutationId);
      if (replay) {
        if (replay.userId !== ctx.agroUser.id || !replay.details || !("operation" in replay.details)
          || replay.details.operation !== "update" || !("after" in replay.details) || JSON.stringify(replay.details.after) !== JSON.stringify(after)) {
          throw new TRPCError({ code: "CONFLICT", message: "O ID desta mutação já foi usado com outro conteúdo." });
        }
        return db.transaction(tx => {
          assertActiveAgroSession(tx, ctx);
          const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1).all();
          if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
          const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
            eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
          )).limit(1).all();
          if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
          const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
            .from(agrohubUserPermissions).where(and(
              eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
              eq(agrohubUserPermissions.userId, ctx.agroUser.id),
            )).all();
          if (!capabilityAllowedForRole(membership.role, overrides, "farms.read")
            || !capabilityAllowedForRole(membership.role, overrides, "finance.update")) {
            throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar ou editar movimentações foi revogada." });
          }
          const [currentEntry] = tx.select().from(agrohubFinanceEntries).where(and(
            eq(agrohubFinanceEntries.id, entry.id), eq(agrohubFinanceEntries.workspaceId, workspaceId),
            eq(agrohubFinanceEntries.farmId, farmId), isNull(agrohubFinanceEntries.deletedAt),
          )).limit(1).all();
          if (!currentEntry) throw new TRPCError({ code: "NOT_FOUND", message: "Lançamento não encontrado nesta fazenda." });
          const replayStillCurrent = currentEntry.kind === input.kind && currentEntry.category === input.category
            && currentEntry.description === input.description && currentEntry.amountCents === input.amountCents
            && currentEntry.occurredAt.getTime() === new Date(input.occurredAt).getTime()
            && (currentEntry.dueAt?.getTime() ?? null) === (input.dueAt ? new Date(input.dueAt).getTime() : null)
            && (currentEntry.settledAt?.getTime() ?? null) === (input.settledAt ? new Date(input.settledAt).getTime() : null)
            && currentEntry.fieldId === input.fieldId && currentEntry.seasonId === input.seasonId;
          if (!replayStillCurrent) throw new TRPCError({ code: "CONFLICT", message: "O lançamento mudou depois desta edição; o replay não pode ser confirmado." });
          if (membership.role === "user") {
            const [assignment] = currentEntry.fieldId ? tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
              eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId),
              eq(agrohubAssignments.fieldId, currentEntry.fieldId),
            )).limit(1).all() : [];
            if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "O talhão deste lançamento não está mais atribuído à sua conta." });
          }
          const currentReplay = tx.select({ userId: agrohubAudit.userId, details: agrohubAudit.details }).from(agrohubAudit).where(and(
            eq(agrohubAudit.entityType, "finance_entry"), eq(agrohubAudit.entityId, entry.id), eq(agrohubAudit.farmId, farmId),
          )).all().find(event => event.details && typeof event.details === "object"
            && "mutationId" in event.details && event.details.mutationId === input.mutationId);
          if (!currentReplay || currentReplay.userId !== ctx.agroUser.id || !currentReplay.details || !("operation" in currentReplay.details)
            || currentReplay.details.operation !== "update" || !("after" in currentReplay.details)
            || JSON.stringify(currentReplay.details.after) !== JSON.stringify(after)) {
            throw new TRPCError({ code: "CONFLICT", message: "O lançamento não pode mais ser confirmado como replay." });
          }
          return { id: currentEntry.id, updatedAt: currentEntry.updatedAt };
        });
      }
      if (entry.voidedAt) throw new TRPCError({ code: "CONFLICT", message: "Lançamentos estornados não podem ser editados." });
      if (entry.updatedAt.toISOString() !== input.expectedUpdatedAt) throw new TRPCError({ code: "CONFLICT", message: "O lançamento foi alterado no servidor; a versão local foi preservada para resolução." });
      if (input.fieldId) {
        const [field] = await db.select({ id: agrohubFields.id }).from(agrohubFields).where(and(eq(agrohubFields.id, input.fieldId), eq(agrohubFields.farmId, farmId))).limit(1);
        if (!field) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado nesta fazenda." });
      }
      if (input.seasonId) {
        const [season] = await db.select().from(agrohubSeasons).where(and(eq(agrohubSeasons.id, input.seasonId), eq(agrohubSeasons.farmId, farmId), isNull(agrohubSeasons.deletedAt))).limit(1);
        if (!season || season.fieldId !== input.fieldId) throw new TRPCError({ code: "NOT_FOUND", message: "Safra não encontrada neste talhão e fazenda." });
        if (!isDateWithinSeasonPeriod(input.occurredAt, season)) throw new TRPCError({ code: "BAD_REQUEST", message: "A data do lançamento deve estar dentro do período da safra vinculada." });
      }
      if (ctx.agroUser.role === "user" && (!input.fieldId || !(await allowedFieldIds(ctx.agroUser.id, farmId, ctx.agroUser.role)).includes(input.fieldId))) throw new TRPCError({ code: "FORBIDDEN", message: "Usuários de campo só podem editar movimentações em talhões atribuídos." });
      const before = { kind: entry.kind, category: entry.category, description: entry.description, amountCents: entry.amountCents, occurredAt: entry.occurredAt.toISOString(), dueAt: entry.dueAt?.toISOString() ?? null, settledAt: entry.settledAt?.toISOString() ?? null, fieldId: entry.fieldId, seasonId: entry.seasonId };
      const nextVersion = new Date(Math.max(Date.now(), entry.updatedAt.getTime() + 1));
      db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
          eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId), eq(agrohubUserPermissions.userId, ctx.agroUser.id),
        )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "finance.update")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar ou editar movimentações foi revogada." });
        }
        if (membership.role === "user") {
          const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, entry.fieldId ?? ""),
          )).limit(1).all();
          if (!assignment || !input.fieldId) throw new TRPCError({ code: "FORBIDDEN", message: "Usuários de campo só podem editar movimentações em talhões atribuídos." });
          const [targetAssignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, input.fieldId),
          )).limit(1).all();
          if (!targetAssignment) throw new TRPCError({ code: "FORBIDDEN", message: "O talhão de destino não está atribuído à sua conta." });
        }
        if (input.fieldId) {
          const [activeField] = tx.select({ id: agrohubFields.id }).from(agrohubFields).where(and(
            eq(agrohubFields.id, input.fieldId), eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
          )).limit(1).all();
          if (!activeField) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado nesta fazenda." });
        }
        if (input.seasonId) {
          const [activeSeason] = tx.select().from(agrohubSeasons).where(and(
            eq(agrohubSeasons.id, input.seasonId), eq(agrohubSeasons.workspaceId, workspaceId),
            eq(agrohubSeasons.farmId, farmId), isNull(agrohubSeasons.deletedAt),
          )).limit(1).all();
          if (!activeSeason || activeSeason.fieldId !== input.fieldId || !isDateWithinSeasonPeriod(input.occurredAt, activeSeason)) {
            throw new TRPCError({ code: "CONFLICT", message: "A safra ou o período mudou durante esta solicitação." });
          }
        }
        const updated = tx.update(agrohubFinanceEntries).set({ ...after, occurredAt: new Date(input.occurredAt), dueAt: input.dueAt ? new Date(input.dueAt) : null, settledAt: input.settledAt ? new Date(input.settledAt) : null, updatedAt: nextVersion }).where(and(eq(agrohubFinanceEntries.id, entry.id), eq(agrohubFinanceEntries.farmId, farmId), eq(agrohubFinanceEntries.updatedAt, entry.updatedAt), isNull(agrohubFinanceEntries.deletedAt), isNull(agrohubFinanceEntries.voidedAt))).run();
        if (updated.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "O lançamento foi alterado no servidor; a versão local foi preservada para resolução." });
        tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "finance_entry", entityId: entry.id, action: "updated", details: { operation: "update", mutationId: input.mutationId, before, after } }).run();
      });
      return { id: entry.id, updatedAt: nextVersion };
    }),
    void: agroCapabilityProcedure("finance.update").input(z.object({
      id: z.string().uuid(), mutationId: z.string().uuid(), expectedUpdatedAt: z.string().datetime(), reason: z.string().trim().min(1).max(240),
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const farmId = ctx.agroUser.farmId; const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !farmId || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configure uma fazenda antes de estornar movimentações." });
      const [entry] = await db.select().from(agrohubFinanceEntries).where(and(eq(agrohubFinanceEntries.id, input.id), eq(agrohubFinanceEntries.farmId, farmId), isNull(agrohubFinanceEntries.deletedAt))).limit(1);
      if (!entry) throw new TRPCError({ code: "NOT_FOUND", message: "Lançamento não encontrado nesta fazenda." });
      if (ctx.agroUser.role === "user") {
        const assigned = await allowedFieldIds(ctx.agroUser.id, farmId, ctx.agroUser.role);
        if (!entry.fieldId || !assigned.includes(entry.fieldId)) throw new TRPCError({ code: "FORBIDDEN", message: "Usuários de campo só podem estornar movimentações em talhões atribuídos." });
      }
      const audits = await db.select({ userId: agrohubAudit.userId, details: agrohubAudit.details }).from(agrohubAudit).where(and(
        eq(agrohubAudit.entityType, "finance_entry"), eq(agrohubAudit.entityId, entry.id), eq(agrohubAudit.farmId, farmId),
      ));
      const replay = audits.find(event => event.details && typeof event.details === "object" && "mutationId" in event.details && event.details.mutationId === input.mutationId);
      if (replay) {
        if (replay.userId !== ctx.agroUser.id || !replay.details || !("operation" in replay.details)
          || replay.details.operation !== "void" || !("after" in replay.details) || !replay.details.after
          || typeof replay.details.after !== "object" || !("voidReason" in replay.details.after)
          || replay.details.after.voidReason !== input.reason) {
          throw new TRPCError({ code: "CONFLICT", message: "O ID desta mutação já foi usado com outro conteúdo." });
        }
        return db.transaction(tx => {
          assertActiveAgroSession(tx, ctx);
          const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1).all();
          if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
          const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
            eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
          )).limit(1).all();
          if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
          const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
            .from(agrohubUserPermissions).where(and(
              eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
              eq(agrohubUserPermissions.userId, ctx.agroUser.id),
            )).all();
          if (!capabilityAllowedForRole(membership.role, overrides, "farms.read")
            || !capabilityAllowedForRole(membership.role, overrides, "finance.update")) {
            throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar ou estornar movimentações foi revogada." });
          }
          const [currentEntry] = tx.select().from(agrohubFinanceEntries).where(and(
            eq(agrohubFinanceEntries.id, entry.id), eq(agrohubFinanceEntries.workspaceId, workspaceId),
            eq(agrohubFinanceEntries.farmId, farmId), isNull(agrohubFinanceEntries.deletedAt),
          )).limit(1).all();
          if (!currentEntry) throw new TRPCError({ code: "NOT_FOUND", message: "Lançamento não encontrado nesta fazenda." });
          if (!currentEntry.voidedAt || currentEntry.voidReason !== input.reason) {
            throw new TRPCError({ code: "CONFLICT", message: "O estado do lançamento mudou desde o estorno." });
          }
          if (membership.role === "user") {
            const [assignment] = currentEntry.fieldId ? tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
              eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId),
              eq(agrohubAssignments.fieldId, currentEntry.fieldId),
            )).limit(1).all() : [];
            if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "O talhão deste lançamento não está mais atribuído à sua conta." });
          }
          const currentReplay = tx.select({ userId: agrohubAudit.userId, details: agrohubAudit.details }).from(agrohubAudit).where(and(
            eq(agrohubAudit.entityType, "finance_entry"), eq(agrohubAudit.entityId, entry.id), eq(agrohubAudit.farmId, farmId),
          )).all().find(event => event.details && typeof event.details === "object"
            && "mutationId" in event.details && event.details.mutationId === input.mutationId);
          const replayDetails = currentReplay?.details;
          if (!currentReplay || currentReplay.userId !== ctx.agroUser.id || !replayDetails || !("operation" in replayDetails)
            || replayDetails.operation !== "void" || !("after" in replayDetails) || !replayDetails.after
            || typeof replayDetails.after !== "object" || !("voidReason" in replayDetails.after)
            || replayDetails.after.voidReason !== input.reason) {
            throw new TRPCError({ code: "CONFLICT", message: "O estorno não pode mais ser confirmado como replay." });
          }
          return { id: currentEntry.id, updatedAt: currentEntry.updatedAt, voidedAt: currentEntry.voidedAt, voidReason: currentEntry.voidReason };
        });
      }
      if (entry.voidedAt) throw new TRPCError({ code: "CONFLICT", message: "Este lançamento já foi estornado." });
      if (entry.updatedAt.toISOString() !== input.expectedUpdatedAt) throw new TRPCError({ code: "CONFLICT", message: "O lançamento foi alterado no servidor; a versão local foi preservada para resolução." });
      const nextVersion = new Date(Math.max(Date.now(), entry.updatedAt.getTime() + 1)); const voidedAt = new Date();
      db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
          eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId), eq(agrohubUserPermissions.userId, ctx.agroUser.id),
        )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "finance.update")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar ou estornar movimentações foi revogada." });
        }
        if (membership.role === "user") {
          const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, entry.fieldId ?? ""),
          )).limit(1).all();
          if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "Usuários de campo só podem estornar movimentações em talhões atribuídos." });
        }
        const updated = tx.update(agrohubFinanceEntries).set({ voidedAt, voidReason: input.reason, updatedAt: nextVersion }).where(and(eq(agrohubFinanceEntries.id, entry.id), eq(agrohubFinanceEntries.farmId, farmId), eq(agrohubFinanceEntries.updatedAt, entry.updatedAt), isNull(agrohubFinanceEntries.deletedAt), isNull(agrohubFinanceEntries.voidedAt))).run();
        if (updated.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "O lançamento foi alterado no servidor; a versão local foi preservada para resolução." });
        tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "finance_entry", entityId: entry.id, action: "voided", details: { operation: "void", mutationId: input.mutationId, before: { voidedAt: null, voidReason: null }, after: { voidedAt: voidedAt.toISOString(), voidReason: input.reason } } }).run();
      });
      return { id: entry.id, voidedAt, voidReason: input.reason, updatedAt: nextVersion };
    }),
  }),

  production: router({
    seasons: agroCapabilityProcedure("seasons.read").query(async ({ ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId;
      const farmId = ctx.agroUser.farmId;
      if (!db || !workspaceId || !farmId) return [];
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId),
            eq(agrohubUsers.active, true))).limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        }
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read")
          || !capabilityAllowedForRole(membership.role, overrides, "seasons.read")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou as safras foi revogada." });
        }
        const rows = tx.select().from(agrohubSeasons).where(and(
          eq(agrohubSeasons.workspaceId, workspaceId), eq(agrohubSeasons.farmId, farmId), isNull(agrohubSeasons.deletedAt),
        )).all();
        if (membership.role !== "user") return rows;
        const assignments = tx.select({ fieldId: agrohubAssignments.fieldId }).from(agrohubAssignments)
          .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id)).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId),
            eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
          )).all();
        const assignedIds = new Set(assignments.map(assignment => assignment.fieldId));
        return rows.filter(row => assignedIds.has(row.fieldId));
      });
    }),
    createSeason: agroCapabilityProcedure("seasons.create").input(z.object({
      id: z.string().uuid(), fieldId: z.string().uuid(), crop: z.string().trim().min(1).max(100),
      name: z.string().trim().min(1).max(120), startedAt: z.string().datetime(), endedAt: z.string().datetime().nullable(),
    }).superRefine((input, ctx) => {
      if (input.endedAt && new Date(input.endedAt).getTime() < new Date(input.startedAt).getTime()) ctx.addIssue({ code: "custom", path: ["endedAt"], message: "A data final não pode anteceder o início." });
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const farmId = ctx.agroUser.farmId; const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !farmId || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configure uma fazenda antes de cadastrar safras." });
      const startedAt = new Date(input.startedAt); const endedAt = input.endedAt ? new Date(input.endedAt) : null;
      const row = { ...input, workspaceId, farmId, createdBy: ctx.agroUser.id, startedAt, endedAt, updatedAt: new Date() };
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
          eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId), eq(agrohubUserPermissions.userId, ctx.agroUser.id),
        )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "seasons.create")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar ou cadastrar safras foi revogada." });
        }
        const [field] = tx.select({ id: agrohubFields.id }).from(agrohubFields).where(and(
          eq(agrohubFields.id, input.fieldId), eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
        )).limit(1).all();
        if (!field) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado nesta fazenda." });
        if (membership.role === "user") {
          const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, field.id),
          )).limit(1).all();
          if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "Este talhão não está atribuído à sua conta." });
        }
        const [existing] = tx.select().from(agrohubSeasons).where(eq(agrohubSeasons.id, input.id)).limit(1).all();
        const canRead = capabilityAllowedForRole(membership.role, overrides, "seasons.read");
        if (existing && (existing.workspaceId !== workspaceId || existing.farmId !== farmId || (existing.createdBy !== ctx.agroUser.id && !canRead))) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Safra não encontrada ou sem acesso." });
        }
        if (existing?.deletedAt) throw new TRPCError({ code: "CONFLICT", message: "Esta safra está na lixeira e não pode ser reutilizada." });
        const same = (saved: typeof agrohubSeasons.$inferSelect) => saved.farmId === farmId && saved.fieldId === input.fieldId && saved.crop === input.crop && saved.name === input.name && saved.startedAt.getTime() === startedAt.getTime() && saved.endedAt?.getTime() === endedAt?.getTime() && saved.deletedAt === null;
        if (existing) {
          if (!same(existing)) throw new TRPCError({ code: "CONFLICT", message: "A chave desta safra já foi usada com outro conteúdo." });
          if (existing.createdBy !== ctx.agroUser.id && !canRead) throw new TRPCError({ code: "NOT_FOUND", message: "Safra não encontrada ou sem acesso." });
          return { id: existing.id, updatedAt: existing.updatedAt ?? existing.createdAt };
        }
        const inserted = tx.insert(agrohubSeasons).values(row).onConflictDoNothing().run();
        const [saved] = tx.select().from(agrohubSeasons).where(eq(agrohubSeasons.id, input.id)).limit(1).all();
        if (!saved || !same(saved)) throw new TRPCError({ code: "CONFLICT", message: "A chave desta safra já foi usada com outro conteúdo." });
        if (!inserted.changes) {
          if (saved.createdBy !== ctx.agroUser.id && !canRead) throw new TRPCError({ code: "NOT_FOUND", message: "Safra não encontrada ou sem acesso." });
          return { id: saved.id, updatedAt: saved.updatedAt ?? saved.createdAt };
        }
        tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "season", entityId: input.id, action: "created", details: { fieldId: input.fieldId, crop: input.crop } }).run();
        return { id: saved.id, updatedAt: saved.updatedAt ?? saved.createdAt };
      });
    }),
    updateSeason: agroCapabilityProcedure("seasons.update").input(z.object({
      // Existing SQLite records can have legacy text IDs. The lookup still checks the farm and workspace.
      id: z.string().min(1).max(200), mutationId: z.string().uuid(), expectedUpdatedAt: z.string().datetime(),
      crop: z.string().trim().min(1).max(100), name: z.string().trim().min(1).max(120),
      startedAt: z.string().datetime(), endedAt: z.string().datetime().nullable(),
    }).superRefine((input, ctx) => {
      if (input.endedAt && new Date(input.endedAt).getTime() < new Date(input.startedAt).getTime()) ctx.addIssue({ code: "custom", path: ["endedAt"], message: "A data final não pode anteceder o início." });
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const farmId = ctx.agroUser.farmId; const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !farmId || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Fazenda indisponível." });
      const [season] = await db.select().from(agrohubSeasons).where(and(eq(agrohubSeasons.id, input.id), eq(agrohubSeasons.farmId, farmId), isNull(agrohubSeasons.deletedAt))).limit(1);
      if (!season) throw new TRPCError({ code: "NOT_FOUND", message: "Safra não encontrada nesta fazenda." });
      if (ctx.agroUser.role === "user" && !(await allowedFieldIds(ctx.agroUser.id, farmId, ctx.agroUser.role)).includes(season.fieldId)) throw new TRPCError({ code: "FORBIDDEN", message: "Este talhão não está atribuído à sua conta." });
      const startedAt = new Date(input.startedAt); const endedAt = input.endedAt ? new Date(input.endedAt) : null;
      const harvests = await db.select({ harvestedAt: agrohubHarvests.harvestedAt }).from(agrohubHarvests).where(and(eq(agrohubHarvests.seasonId, season.id), isNull(agrohubHarvests.deletedAt)));
      if (harvests.some(item => item.harvestedAt < startedAt || (endedAt && item.harvestedAt > endedAt))) throw new TRPCError({ code: "BAD_REQUEST", message: "O período da safra deve incluir as datas de todas as colheitas registradas." });
      const financeEntries = await db.select({ occurredAt: agrohubFinanceEntries.occurredAt, voidedAt: agrohubFinanceEntries.voidedAt }).from(agrohubFinanceEntries).where(and(eq(agrohubFinanceEntries.seasonId, season.id), isNull(agrohubFinanceEntries.deletedAt)));
      if (financeEntries.some(item => !item.voidedAt && !isDateWithinSeasonPeriod(item.occurredAt, { startedAt, endedAt }))) throw new TRPCError({ code: "BAD_REQUEST", message: "O período da safra deve incluir as datas de todos os lançamentos financeiros válidos vinculados." });
      const expectedUpdatedAt = new Date(input.expectedUpdatedAt); const previousVersion = season.updatedAt ?? season.createdAt;
      const after = { crop: input.crop, name: input.name, startedAt: startedAt.toISOString(), endedAt: endedAt?.toISOString() ?? null };
      const audits = await db.select({ details: agrohubAudit.details, userId: agrohubAudit.userId }).from(agrohubAudit).where(and(
        eq(agrohubAudit.farmId, farmId), eq(agrohubAudit.entityType, "season"), eq(agrohubAudit.entityId, season.id), eq(agrohubAudit.action, "updated"),
      ));
      const replay = audits.find(event => event.details && typeof event.details === "object" && "mutationId" in event.details && event.details.mutationId === input.mutationId);
      if (replay) {
        const replayAfter = replay.details && typeof replay.details === "object" && "after" in replay.details ? replay.details.after : null;
        if (replay.userId !== ctx.agroUser.id || JSON.stringify(replayAfter) !== JSON.stringify(after)) {
          throw new TRPCError({ code: "CONFLICT", message: "A chave desta edição já foi usada com outro conteúdo." });
        }
        return db.transaction(tx => {
          assertActiveAgroSession(tx, ctx);
          const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1).all();
          if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
          const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
            eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
          )).limit(1).all();
          if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
          const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId), eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
          if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "seasons.update")) {
            throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar ou editar safras foi revogada." });
          }
          const [currentSeason] = tx.select().from(agrohubSeasons).where(and(
            eq(agrohubSeasons.id, season.id), eq(agrohubSeasons.workspaceId, workspaceId),
            eq(agrohubSeasons.farmId, farmId), isNull(agrohubSeasons.deletedAt),
          )).limit(1).all();
          if (!currentSeason) throw new TRPCError({ code: "NOT_FOUND", message: "Safra não encontrada nesta fazenda." });
          if (membership.role === "user") {
            const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
              eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, currentSeason.fieldId),
            )).limit(1).all();
            if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "Este talhão não está atribuído à sua conta." });
          }
          const currentReplay = tx.select({ userId: agrohubAudit.userId, details: agrohubAudit.details }).from(agrohubAudit).where(and(
            eq(agrohubAudit.farmId, farmId), eq(agrohubAudit.entityType, "season"), eq(agrohubAudit.entityId, season.id), eq(agrohubAudit.action, "updated"),
          )).all().find(event => event.details && typeof event.details === "object" && "mutationId" in event.details && event.details.mutationId === input.mutationId);
          const currentReplayAfter = currentReplay?.details && typeof currentReplay.details === "object" && "after" in currentReplay.details ? currentReplay.details.after : null;
          if (currentReplay?.userId !== ctx.agroUser.id || JSON.stringify(currentReplayAfter) !== JSON.stringify(after)
            || currentSeason.crop !== input.crop || currentSeason.name !== input.name
            || currentSeason.startedAt.toISOString() !== after.startedAt || (currentSeason.endedAt?.toISOString() ?? null) !== after.endedAt) {
            throw new TRPCError({ code: "CONFLICT", message: "A safra não pode mais ser confirmada como replay." });
          }
          return { id: currentSeason.id, updatedAt: currentSeason.updatedAt ?? currentSeason.createdAt };
        });
      }
      if (previousVersion.getTime() !== expectedUpdatedAt.getTime()) {
        throw new TRPCError({ code: "CONFLICT", message: "Esta safra foi alterada no servidor. Atualize os dados antes de tentar novamente; a versão local continua salva neste dispositivo." });
      }
      const updatedAt = new Date(Math.max(Date.now(), previousVersion.getTime() + 1));
      db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
          eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId), eq(agrohubUserPermissions.userId, ctx.agroUser.id),
        )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "seasons.update")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar ou editar safras foi revogada." });
        }
        const [currentSeason] = tx.select().from(agrohubSeasons).where(and(
          eq(agrohubSeasons.id, season.id), eq(agrohubSeasons.workspaceId, workspaceId), eq(agrohubSeasons.farmId, farmId), isNull(agrohubSeasons.deletedAt),
        )).limit(1).all();
        if (!currentSeason) throw new TRPCError({ code: "NOT_FOUND", message: "Safra não encontrada nesta fazenda." });
        if (membership.role === "user") {
          const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, currentSeason.fieldId),
          )).limit(1).all();
          if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "Este talhão não está atribuído à sua conta." });
        }
        const currentHarvests = tx.select({ harvestedAt: agrohubHarvests.harvestedAt }).from(agrohubHarvests).where(and(
          eq(agrohubHarvests.seasonId, season.id), isNull(agrohubHarvests.deletedAt),
        )).all();
        if (currentHarvests.some(item => item.harvestedAt < startedAt || (endedAt && item.harvestedAt > endedAt))) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "O período da safra deve incluir as datas de todas as colheitas registradas." });
        }
        const currentFinanceEntries = tx.select({ occurredAt: agrohubFinanceEntries.occurredAt, voidedAt: agrohubFinanceEntries.voidedAt }).from(agrohubFinanceEntries).where(and(
          eq(agrohubFinanceEntries.seasonId, season.id), isNull(agrohubFinanceEntries.deletedAt),
        )).all();
        if (currentFinanceEntries.some(item => !item.voidedAt && !isDateWithinSeasonPeriod(item.occurredAt, { startedAt, endedAt }))) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "O período da safra deve incluir as datas de todos os lançamentos financeiros válidos vinculados." });
        }
        const result = tx.update(agrohubSeasons).set({ crop: input.crop, name: input.name, startedAt, endedAt, updatedAt })
          .where(and(eq(agrohubSeasons.id, season.id), eq(agrohubSeasons.farmId, farmId), eq(agrohubSeasons.updatedAt, previousVersion))).run();
        if (!result.changes) throw new TRPCError({ code: "CONFLICT", message: "Esta safra foi alterada no servidor; atualize os dados antes de tentar novamente." });
        tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "season", entityId: season.id, action: "updated", details: { mutationId: input.mutationId, before: { crop: season.crop, name: season.name, startedAt: season.startedAt.toISOString(), endedAt: season.endedAt?.toISOString() ?? null }, after } }).run();
      });
      return { id: season.id, updatedAt };
    }),
    harvests: agroCapabilityProcedure("harvests.read").query(async ({ ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId;
      const farmId = ctx.agroUser.farmId;
      if (!db || !workspaceId || !farmId) return [];
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId),
            eq(agrohubUsers.active, true))).limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        }
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read")
          || !capabilityAllowedForRole(membership.role, overrides, "harvests.read")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou as colheitas foi revogada." });
        }
        const rows = tx.select().from(agrohubHarvests).where(and(
          eq(agrohubHarvests.workspaceId, workspaceId), eq(agrohubHarvests.farmId, farmId), isNull(agrohubHarvests.deletedAt),
        )).all();
        if (membership.role !== "user") return rows;
        const assignments = tx.select({ fieldId: agrohubAssignments.fieldId }).from(agrohubAssignments)
          .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id)).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId),
            eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
          )).all();
        const assignedIds = new Set(assignments.map(assignment => assignment.fieldId));
        return rows.filter(row => assignedIds.has(row.fieldId));
      });
    }),
    createHarvest: agroCapabilityProcedure("harvests.create").input(z.object({
      id: z.string().uuid(), seasonId: z.string().uuid(), fieldId: z.string().uuid(), quantityKg: z.number().positive().max(1_000_000_000),
      areaHectares: z.number().positive().max(1_000_000).nullable(), harvestedAt: z.string().datetime(), notes: z.string().max(1000).nullable(),
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const farmId = ctx.agroUser.farmId; const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !farmId || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configure uma fazenda antes de registrar colheitas." });
      const harvestedAt = new Date(input.harvestedAt);
      const row = { ...input, workspaceId, farmId, createdBy: ctx.agroUser.id, harvestedAt, updatedAt: new Date() };
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
          eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId), eq(agrohubUserPermissions.userId, ctx.agroUser.id),
        )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "harvests.create")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar ou registrar colheitas foi revogada." });
        }
        const [field] = tx.select({ id: agrohubFields.id }).from(agrohubFields).where(and(
          eq(agrohubFields.id, input.fieldId), eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
        )).limit(1).all();
        if (!field) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado ou sem atribuição." });
        if (membership.role === "user") {
          const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, field.id),
          )).limit(1).all();
          if (!assignment) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado ou sem atribuição." });
        }
        const [season] = tx.select({ id: agrohubSeasons.id, fieldId: agrohubSeasons.fieldId, startedAt: agrohubSeasons.startedAt, endedAt: agrohubSeasons.endedAt }).from(agrohubSeasons).where(and(
          eq(agrohubSeasons.id, input.seasonId), eq(agrohubSeasons.workspaceId, workspaceId), eq(agrohubSeasons.farmId, farmId), isNull(agrohubSeasons.deletedAt),
        )).limit(1).all();
        if (!season || season.fieldId !== input.fieldId) throw new TRPCError({ code: "NOT_FOUND", message: "Safra não encontrada para este talhão." });
        const [existing] = tx.select().from(agrohubHarvests).where(eq(agrohubHarvests.id, input.id)).limit(1).all();
        const canRead = capabilityAllowedForRole(membership.role, overrides, "harvests.read");
        if (existing && (existing.workspaceId !== workspaceId || existing.farmId !== farmId || (existing.createdBy !== ctx.agroUser.id && !canRead))) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Colheita não encontrada ou sem acesso." });
        }
        if (existing?.deletedAt) throw new TRPCError({ code: "CONFLICT", message: "Esta colheita está na lixeira e não pode ser reutilizada." });
        const same = (saved: typeof agrohubHarvests.$inferSelect) => saved.farmId === farmId && saved.seasonId === input.seasonId && saved.fieldId === input.fieldId && saved.quantityKg === input.quantityKg && saved.areaHectares === input.areaHectares && saved.harvestedAt.getTime() === harvestedAt.getTime() && saved.notes === input.notes && saved.deletedAt === null;
        if (existing) {
          if (!same(existing)) throw new TRPCError({ code: "CONFLICT", message: "A chave desta colheita já foi usada com outro conteúdo." });
          if (existing.createdBy !== ctx.agroUser.id && !canRead) throw new TRPCError({ code: "NOT_FOUND", message: "Colheita não encontrada ou sem acesso." });
          return { id: existing.id, updatedAt: existing.updatedAt ?? existing.createdAt };
        }
        if (season.endedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Esta safra está encerrada. Reabra a safra para registrar outra colheita." });
        if (harvestedAt < season.startedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "A data da colheita deve estar dentro do período da safra." });
        const inserted = tx.insert(agrohubHarvests).values(row).onConflictDoNothing().run();
        const [saved] = tx.select().from(agrohubHarvests).where(eq(agrohubHarvests.id, input.id)).limit(1).all();
        if (!saved || !same(saved)) throw new TRPCError({ code: "CONFLICT", message: "A chave desta colheita já foi usada com outro conteúdo." });
        if (!inserted.changes) {
          if (saved.createdBy !== ctx.agroUser.id && !canRead) throw new TRPCError({ code: "NOT_FOUND", message: "Colheita não encontrada ou sem acesso." });
          return { id: saved.id, updatedAt: saved.updatedAt ?? saved.createdAt };
        }
        tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "harvest", entityId: input.id, action: "created", details: { fieldId: input.fieldId, seasonId: input.seasonId, quantityKg: input.quantityKg } }).run();
        return { id: saved.id, updatedAt: saved.updatedAt ?? saved.createdAt };
      });
    }),
    updateHarvest: agroCapabilityProcedure("harvests.update").input(z.object({
      id: z.string().uuid(), mutationId: z.string().uuid(), expectedUpdatedAt: z.string().datetime(),
      quantityKg: z.number().positive().max(1_000_000_000), areaHectares: z.number().positive().max(1_000_000).nullable(),
      harvestedAt: z.string().datetime(), notes: z.string().max(1000).nullable(),
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const farmId = ctx.agroUser.farmId; const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !farmId || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Fazenda indisponível." });
      const [harvest] = await db.select().from(agrohubHarvests).where(and(eq(agrohubHarvests.id, input.id), eq(agrohubHarvests.farmId, farmId), isNull(agrohubHarvests.deletedAt))).limit(1);
      if (!harvest) throw new TRPCError({ code: "NOT_FOUND", message: "Colheita não encontrada nesta fazenda." });
      if (ctx.agroUser.role === "user" && !(await allowedFieldIds(ctx.agroUser.id, farmId, ctx.agroUser.role)).includes(harvest.fieldId)) throw new TRPCError({ code: "FORBIDDEN", message: "Este talhão não está atribuído à sua conta." });
      const [season] = await db.select().from(agrohubSeasons).where(and(eq(agrohubSeasons.id, harvest.seasonId), eq(agrohubSeasons.farmId, farmId), isNull(agrohubSeasons.deletedAt))).limit(1);
      if (!season) throw new TRPCError({ code: "NOT_FOUND", message: "Safra da colheita não encontrada." });
      const harvestedAt = new Date(input.harvestedAt);
      if (harvestedAt < season.startedAt || (season.endedAt && harvestedAt > season.endedAt)) throw new TRPCError({ code: "BAD_REQUEST", message: "A data da colheita deve permanecer dentro do período da safra." });
      const expectedUpdatedAt = new Date(input.expectedUpdatedAt); const previousVersion = harvest.updatedAt ?? harvest.createdAt;
      const after = { quantityKg: input.quantityKg, areaHectares: input.areaHectares, harvestedAt: harvestedAt.toISOString(), notes: input.notes };
      const audits = await db.select({ details: agrohubAudit.details, userId: agrohubAudit.userId }).from(agrohubAudit).where(and(
        eq(agrohubAudit.farmId, farmId), eq(agrohubAudit.entityType, "harvest"), eq(agrohubAudit.entityId, harvest.id), eq(agrohubAudit.action, "updated"),
      ));
      const replay = audits.find(event => event.details && typeof event.details === "object" && "mutationId" in event.details && event.details.mutationId === input.mutationId);
      if (replay) {
        const replayAfter = replay.details && typeof replay.details === "object" && "after" in replay.details ? replay.details.after : null;
        if (replay.userId !== ctx.agroUser.id || JSON.stringify(replayAfter) !== JSON.stringify(after)) {
          throw new TRPCError({ code: "CONFLICT", message: "A chave desta edição já foi usada com outro conteúdo." });
        }
        return db.transaction(tx => {
          assertActiveAgroSession(tx, ctx);
          const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1).all();
          if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
          const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
            eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
          )).limit(1).all();
          if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
          const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId), eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
          if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "harvests.update")) {
            throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar ou editar colheitas foi revogada." });
          }
          const [currentHarvest] = tx.select().from(agrohubHarvests).where(and(
            eq(agrohubHarvests.id, harvest.id), eq(agrohubHarvests.workspaceId, workspaceId),
            eq(agrohubHarvests.farmId, farmId), isNull(agrohubHarvests.deletedAt),
          )).limit(1).all();
          if (!currentHarvest) throw new TRPCError({ code: "NOT_FOUND", message: "Colheita não encontrada nesta fazenda." });
          if (membership.role === "user") {
            const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
              eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, currentHarvest.fieldId),
            )).limit(1).all();
            if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "Este talhão não está atribuído à sua conta." });
          }
          const [currentSeason] = tx.select().from(agrohubSeasons).where(and(
            eq(agrohubSeasons.id, currentHarvest.seasonId), eq(agrohubSeasons.workspaceId, workspaceId),
            eq(agrohubSeasons.farmId, farmId), isNull(agrohubSeasons.deletedAt),
          )).limit(1).all();
          if (!currentSeason || currentHarvest.harvestedAt < currentSeason.startedAt || (currentSeason.endedAt && currentHarvest.harvestedAt > currentSeason.endedAt)) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "A data da colheita deve permanecer dentro do período da safra." });
          }
          const currentReplay = tx.select({ userId: agrohubAudit.userId, details: agrohubAudit.details }).from(agrohubAudit).where(and(
            eq(agrohubAudit.farmId, farmId), eq(agrohubAudit.entityType, "harvest"), eq(agrohubAudit.entityId, harvest.id), eq(agrohubAudit.action, "updated"),
          )).all().find(event => event.details && typeof event.details === "object" && "mutationId" in event.details && event.details.mutationId === input.mutationId);
          const currentReplayAfter = currentReplay?.details && typeof currentReplay.details === "object" && "after" in currentReplay.details ? currentReplay.details.after : null;
          if (currentReplay?.userId !== ctx.agroUser.id || JSON.stringify(currentReplayAfter) !== JSON.stringify(after)
            || currentHarvest.quantityKg !== input.quantityKg || currentHarvest.areaHectares !== input.areaHectares
            || currentHarvest.harvestedAt.toISOString() !== after.harvestedAt || currentHarvest.notes !== input.notes) {
            throw new TRPCError({ code: "CONFLICT", message: "A colheita não pode mais ser confirmada como replay." });
          }
          return { id: currentHarvest.id, updatedAt: currentHarvest.updatedAt ?? currentHarvest.createdAt };
        });
      }
      if (previousVersion.getTime() !== expectedUpdatedAt.getTime()) {
        throw new TRPCError({ code: "CONFLICT", message: "Esta colheita foi alterada no servidor. Atualize os dados antes de tentar novamente; a versão local continua salva neste dispositivo." });
      }
      const updatedAt = new Date(Math.max(Date.now(), previousVersion.getTime() + 1));
      db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
          eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId), eq(agrohubUserPermissions.userId, ctx.agroUser.id),
        )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "harvests.update")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar ou editar colheitas foi revogada." });
        }
        const [currentHarvest] = tx.select().from(agrohubHarvests).where(and(
          eq(agrohubHarvests.id, harvest.id), eq(agrohubHarvests.workspaceId, workspaceId),
          eq(agrohubHarvests.farmId, farmId), isNull(agrohubHarvests.deletedAt),
        )).limit(1).all();
        if (!currentHarvest) throw new TRPCError({ code: "NOT_FOUND", message: "Colheita não encontrada nesta fazenda." });
        if (membership.role === "user") {
          const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, currentHarvest.fieldId),
          )).limit(1).all();
          if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "Este talhão não está atribuído à sua conta." });
        }
        const [currentSeason] = tx.select().from(agrohubSeasons).where(and(
          eq(agrohubSeasons.id, currentHarvest.seasonId), eq(agrohubSeasons.workspaceId, workspaceId),
          eq(agrohubSeasons.farmId, farmId), isNull(agrohubSeasons.deletedAt),
        )).limit(1).all();
        if (!currentSeason || harvestedAt < currentSeason.startedAt || (currentSeason.endedAt && harvestedAt > currentSeason.endedAt)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "A data da colheita deve permanecer dentro do período da safra." });
        }
        const result = tx.update(agrohubHarvests).set({ quantityKg: input.quantityKg, areaHectares: input.areaHectares, harvestedAt, notes: input.notes, updatedAt })
          .where(and(eq(agrohubHarvests.id, harvest.id), eq(agrohubHarvests.farmId, farmId), eq(agrohubHarvests.updatedAt, previousVersion))).run();
        if (!result.changes) throw new TRPCError({ code: "CONFLICT", message: "Esta colheita foi alterada no servidor; atualize os dados antes de tentar novamente." });
        tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "harvest", entityId: harvest.id, action: "updated", details: { mutationId: input.mutationId, before: { quantityKg: harvest.quantityKg, areaHectares: harvest.areaHectares, harvestedAt: harvest.harvestedAt.toISOString(), notes: harvest.notes }, after } }).run();
      });
      return { id: harvest.id, updatedAt };
    }),
  }),

  tasks: router({
    list: agroCapabilityProcedure("tasks.read").query(async ({ ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId;
      const farmId = ctx.agroUser.farmId;
      if (!db || !workspaceId || !farmId) return [];
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId),
            eq(agrohubUsers.active, true))).limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        }
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read")
          || !capabilityAllowedForRole(membership.role, overrides, "tasks.read")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou as tarefas foi revogada." });
        }
        const rows = tx.select().from(agrohubTasks).where(and(
          eq(agrohubTasks.workspaceId, workspaceId), eq(agrohubTasks.farmId, farmId), isNull(agrohubTasks.deletedAt),
        )).all();
        let visibleRows = rows;
        if (membership.role === "user") {
          const assignments = tx.select({ fieldId: agrohubAssignments.fieldId }).from(agrohubAssignments)
            .innerJoin(agrohubFields, eq(agrohubAssignments.fieldId, agrohubFields.id)).where(and(
              eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId),
              eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
            )).all();
          const assignedIds = new Set(assignments.map(assignment => assignment.fieldId));
          visibleRows = rows.filter(row => row.assignedTo === ctx.agroUser.id && assignedIds.has(row.fieldId));
        }
        if (!visibleRows.length) return [];
        const auditRows = tx.select({
          entityId: agrohubAudit.entityId, action: agrohubAudit.action, details: agrohubAudit.details, createdAt: agrohubAudit.occurredAt,
        }).from(agrohubAudit).where(and(
          eq(agrohubAudit.workspaceId, workspaceId), eq(agrohubAudit.farmId, farmId), eq(agrohubAudit.entityType, "task"),
          inArray(agrohubAudit.entityId, visibleRows.map(row => row.id)),
        )).all();
        const eventsByTask = new Map<string, typeof auditRows>();
        for (const event of auditRows) eventsByTask.set(event.entityId, [...(eventsByTask.get(event.entityId) ?? []), event]);
        return visibleRows.map(row => ({
          ...row,
          completionHistory: taskCompletionHistory(eventsByTask.get(row.id) ?? [], row.completedAt),
        }));
      });
    }),
    create: agroCapabilityProcedure("tasks.create").input(z.object({
      id: z.string().uuid(), fieldId: z.string().uuid(), assignedTo: z.string().uuid().nullable(),
      title: z.string().trim().min(2).max(180), description: z.string().trim().max(1000).nullable(), dueAt: z.string().datetime().nullable(),
      status: z.enum(["open", "in_progress", "completed"]).optional(),
      repeatGroupId: z.string().uuid().nullable().optional(), repeatRule: z.enum(TASK_REPEAT_RULES).nullable().optional(), repeatStartAt: z.string().datetime().nullable().optional(),
      repeatIndex: z.number().int().min(1).max(52).nullable().optional(), repeatCount: z.number().int().min(2).max(52).nullable().optional(),
    }).superRefine((input, refinement) => {
      const recurrence = [input.repeatGroupId, input.repeatRule, input.repeatStartAt, input.repeatIndex, input.repeatCount];
      const hasRecurrence = recurrence.some(value => value !== undefined && value !== null);
      const completeRecurrence = recurrence.every(value => value !== undefined && value !== null);
      if (hasRecurrence && !completeRecurrence) refinement.addIssue({ code: "custom", path: ["repeatRule"], message: "Informe todos os dados da recorrência." });
      if (completeRecurrence && input.repeatIndex! > input.repeatCount!) refinement.addIssue({ code: "custom", path: ["repeatIndex"], message: "A posição da ocorrência excede o total da série." });
      if (completeRecurrence && !input.dueAt) refinement.addIssue({ code: "custom", path: ["dueAt"], message: "Tarefas recorrentes precisam de prazo inicial." });
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const farmId = ctx.agroUser.farmId;
      if (!db || !farmId || !ctx.agroUser.workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configure uma fazenda antes de criar tarefas." });
      const workspaceId = ctx.agroUser.workspaceId;
      const [field] = await db.select({ id: agrohubFields.id }).from(agrohubFields).where(and(eq(agrohubFields.id, input.fieldId), eq(agrohubFields.farmId, farmId), eq(agrohubFields.workspaceId, workspaceId ?? ""), isNull(agrohubFields.deletedAt))).limit(1);
      if (!field) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado nesta fazenda." });
      if (ctx.agroUser.role === "user" && !(await allowedFieldIds(ctx.agroUser.id, farmId, ctx.agroUser.role)).includes(field.id)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Este talhão não está atribuído à sua conta." });
      }
      if (input.assignedTo) {
        const [member] = await db.select({ id: agrohubUsers.id, role: agrohubMemberships.role }).from(agrohubUsers).innerJoin(agrohubMemberships, and(eq(agrohubMemberships.userId, agrohubUsers.id), eq(agrohubMemberships.workspaceId, workspaceId ?? ""))).where(and(eq(agrohubUsers.id, input.assignedTo), eq(agrohubUsers.active, true))).limit(1);
        if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Pessoa responsável não encontrada nesta fazenda." });
        if (member.role === "user") {
          const [assignment] = await db.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(eq(agrohubAssignments.userId, member.id), eq(agrohubAssignments.workspaceId, workspaceId ?? ""), eq(agrohubAssignments.fieldId, input.fieldId))).limit(1);
          if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "A pessoa responsável não tem acesso ao talhão desta tarefa." });
        }
        if (ctx.agroUser.role === "admin") {
          const ids = await allowedFieldIds(ctx.agroUser.id, farmId, ctx.agroUser.role);
          if (!ids.includes(input.fieldId)) throw new TRPCError({ code: "FORBIDDEN", message: "Sem acesso a este talhão." });
        }
      }
      const dueAt = input.dueAt ? new Date(input.dueAt) : null;
      const status = input.status ?? "open";
      const row = { ...input, repeatGroupId: input.repeatGroupId ?? null, repeatRule: input.repeatRule ?? null, repeatStartAt: input.repeatStartAt ? new Date(input.repeatStartAt) : null, repeatIndex: input.repeatIndex ?? null, repeatCount: input.repeatCount ?? null, farmId, workspaceId, createdBy: ctx.agroUser.id, dueAt, status, completedAt: status === "completed" ? new Date() : null };
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId!), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId!), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
          eq(agrohubUserPermissions.workspaceId, workspaceId!), eq(agrohubUserPermissions.farmId, farmId), eq(agrohubUserPermissions.userId, ctx.agroUser.id),
        )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "tasks.create")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou criar tarefas foi revogada." });
        }
        const [activeField] = tx.select({ id: agrohubFields.id }).from(agrohubFields).where(and(
          eq(agrohubFields.id, input.fieldId), eq(agrohubFields.workspaceId, workspaceId!), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
        )).limit(1).all();
        if (!activeField) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão não encontrado nesta fazenda." });
        if (membership.role === "user") {
          const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId!), eq(agrohubAssignments.fieldId, activeField.id),
          )).limit(1).all();
          if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "Este talhão não está atribuído à sua conta." });
        }
        if (input.assignedTo) {
          const [assignee] = tx.select({ id: agrohubUsers.id, role: agrohubMemberships.role }).from(agrohubUsers)
            .innerJoin(agrohubMemberships, and(eq(agrohubMemberships.userId, agrohubUsers.id), eq(agrohubMemberships.workspaceId, workspaceId!)))
            .where(and(eq(agrohubUsers.id, input.assignedTo), eq(agrohubUsers.active, true))).limit(1).all();
          if (!assignee) throw new TRPCError({ code: "NOT_FOUND", message: "Pessoa responsável não encontrada nesta fazenda." });
          if (assignee.role === "user") {
            const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
              eq(agrohubAssignments.userId, assignee.id), eq(agrohubAssignments.workspaceId, workspaceId!), eq(agrohubAssignments.fieldId, input.fieldId),
            )).limit(1).all();
            if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "A pessoa responsável não tem acesso ao talhão desta tarefa." });
          }
        }
        const [collision] = tx.select().from(agrohubTasks).where(eq(agrohubTasks.id, input.id)).limit(1).all();
        if (collision && (collision.workspaceId !== workspaceId || collision.farmId !== farmId)) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Tarefa não encontrada ou sem acesso." });
        }
        if (collision && collision.createdBy !== ctx.agroUser.id && !capabilityAllowedForRole(membership.role, overrides, "tasks.read")) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Tarefa não encontrada ou sem acesso." });
        }
        if (collision?.deletedAt) throw new TRPCError({ code: "CONFLICT", message: "Esta tarefa está na lixeira e não pode ser reutilizada." });
        const same = (saved: typeof agrohubTasks.$inferSelect) => saved.farmId === farmId && saved.fieldId === input.fieldId && saved.assignedTo === input.assignedTo && saved.title === input.title && saved.description === input.description && (saved.dueAt?.getTime() ?? null) === (dueAt?.getTime() ?? null) && saved.status === status && saved.repeatGroupId === (input.repeatGroupId ?? null) && saved.repeatRule === (input.repeatRule ?? null) && (saved.repeatStartAt?.getTime() ?? null) === (input.repeatStartAt ? new Date(input.repeatStartAt).getTime() : null) && saved.repeatIndex === (input.repeatIndex ?? null) && saved.repeatCount === (input.repeatCount ?? null) && saved.deletedAt === null;
        if (collision) {
          if (!same(collision)) throw new TRPCError({ code: "CONFLICT", message: "A chave desta tarefa já foi usada com outro conteúdo." });
          if (collision.createdBy !== ctx.agroUser.id && !capabilityAllowedForRole(membership.role, overrides, "tasks.read")) throw new TRPCError({ code: "NOT_FOUND", message: "Tarefa não encontrada ou sem acesso." });
          return { id: collision.id, updatedAt: collision.updatedAt };
        }
        if (input.repeatGroupId) {
          let seriesDates: string[];
          try { seriesDates = generateTaskDueDates(input.repeatStartAt!, input.repeatRule!, input.repeatCount!); }
          catch (error) { throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "Recorrência inválida." }); }
          if (seriesDates[input.repeatIndex! - 1] !== dueAt?.toISOString()) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "A data desta ocorrência não corresponde à frequência da série." });
          }
          const [otherOccurrence] = tx.select({ workspaceId: agrohubTasks.workspaceId, farmId: agrohubTasks.farmId, repeatRule: agrohubTasks.repeatRule, repeatStartAt: agrohubTasks.repeatStartAt, repeatCount: agrohubTasks.repeatCount }).from(agrohubTasks).where(eq(agrohubTasks.repeatGroupId, input.repeatGroupId)).limit(1).all();
          if (otherOccurrence && (otherOccurrence.workspaceId !== workspaceId || otherOccurrence.farmId !== farmId)) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Tarefa não encontrada ou sem acesso." });
          }
          if (otherOccurrence && (otherOccurrence.repeatRule !== input.repeatRule || otherOccurrence.repeatStartAt?.getTime() !== new Date(input.repeatStartAt!).getTime() || otherOccurrence.repeatCount !== input.repeatCount)) throw new TRPCError({ code: "CONFLICT", message: "O grupo de recorrência já foi usado com outra configuração." });
          const [duplicateOccurrence] = tx.select({ id: agrohubTasks.id, createdBy: agrohubTasks.createdBy }).from(agrohubTasks).where(and(eq(agrohubTasks.repeatGroupId, input.repeatGroupId), eq(agrohubTasks.repeatIndex, input.repeatIndex!))).limit(1).all();
          if (duplicateOccurrence && duplicateOccurrence.createdBy !== ctx.agroUser.id && !capabilityAllowedForRole(membership.role, overrides, "tasks.read")) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Tarefa não encontrada ou sem acesso." });
          }
          if (duplicateOccurrence) throw new TRPCError({ code: "CONFLICT", message: "Esta ocorrência da recorrência já foi criada com outra chave." });
        }
        const inserted = tx.insert(agrohubTasks).values(row).onConflictDoNothing().run();
        const [saved] = tx.select({ id: agrohubTasks.id, updatedAt: agrohubTasks.updatedAt }).from(agrohubTasks).where(eq(agrohubTasks.id, row.id)).limit(1).all();
        if (!saved) throw new TRPCError({ code: "CONFLICT", message: "Não foi possível confirmar a tarefa salva." });
        if (!inserted.changes) {
          const [collision] = tx.select({ createdBy: agrohubTasks.createdBy }).from(agrohubTasks).where(eq(agrohubTasks.id, saved.id)).limit(1).all();
          if (!collision || (collision.createdBy !== ctx.agroUser.id && !capabilityAllowedForRole(membership.role, overrides, "tasks.read"))) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Tarefa não encontrada ou sem acesso." });
          }
          return { id: saved.id, updatedAt: saved.updatedAt };
        }
        tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "task", entityId: input.id, action: "created", details: { fieldId: input.fieldId, assignedTo: input.assignedTo, status, recurrence: input.repeatRule ? { groupId: input.repeatGroupId, rule: input.repeatRule, index: input.repeatIndex, count: input.repeatCount } : null } }).run();
        return saved;
      });
    }),
    update: agroCapabilityProcedure("tasks.update").input(z.object({
      id: z.string().uuid(), mutationId: z.string().uuid(), expectedUpdatedAt: z.string().datetime(),
      fieldId: z.string().uuid(), assignedTo: z.string().uuid().nullable(), title: z.string().trim().min(2).max(180),
      description: z.string().trim().max(1000).nullable(), dueAt: z.string().datetime().nullable(),
      status: z.enum(["open", "in_progress", "completed"]), completedAt: z.string().datetime().nullable().optional(),
    })).mutation(async ({ input, ctx }) => {
      const db = await getDb(); const farmId = ctx.agroUser.farmId; const workspaceId = ctx.agroUser.workspaceId;
      if (!db || !farmId || !workspaceId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Banco, workspace ou fazenda indisponível." });
      const [task] = await db.select().from(agrohubTasks).where(and(eq(agrohubTasks.id, input.id), eq(agrohubTasks.farmId, farmId), eq(agrohubTasks.workspaceId, workspaceId), isNull(agrohubTasks.deletedAt))).limit(1);
      if (!task) throw new TRPCError({ code: "NOT_FOUND", message: "Tarefa não encontrada neste espaço e fazenda." });
      const fieldChanged = task.fieldId !== input.fieldId;
      const dueAt = input.dueAt ? new Date(input.dueAt) : null;
      const requestedCompletedAt = input.completedAt ? new Date(input.completedAt) : null;
      if (requestedCompletedAt && requestedCompletedAt.getTime() > Date.now() + 5 * 60_000) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "A data de conclusão não pode estar no futuro." });
      }
      const contentChanged = fieldChanged || task.assignedTo !== input.assignedTo || task.title !== input.title || task.description !== input.description || (task.dueAt?.getTime() ?? null) !== (dueAt?.getTime() ?? null);
      if (ctx.agroUser.role === "user") {
        const fieldIds = await allowedFieldIds(ctx.agroUser.id, farmId, ctx.agroUser.role);
        if (task.assignedTo !== ctx.agroUser.id || !fieldIds.includes(task.fieldId)) throw new TRPCError({ code: "NOT_FOUND", message: "Tarefa não encontrada ou não atribuída a você." });
        if (contentChanged) throw new TRPCError({ code: "FORBIDDEN", message: "Somente gestores podem editar o conteúdo da tarefa." });
        if (input.status === "open" || (task.status === "completed" && input.status !== "completed")) throw new TRPCError({ code: "FORBIDDEN", message: "Somente gestor pode reabrir uma tarefa concluída." });
      } else if (contentChanged && !(await hasAgroCapability(ctx.agroUser, "tasks.create"))) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode editar o conteúdo das tarefas." });
      }
      const [field] = await db.select({ id: agrohubFields.id }).from(agrohubFields).where(and(eq(agrohubFields.id, input.fieldId), eq(agrohubFields.farmId, farmId), eq(agrohubFields.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt))).innerJoin(agrohubFarms, eq(agrohubFarms.id, agrohubFields.farmId)).limit(1);
      if (!field) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão ativo não encontrado nesta fazenda." });
      if (input.assignedTo) {
        const [member] = await db.select({ id: agrohubUsers.id, role: agrohubMemberships.role }).from(agrohubUsers).innerJoin(agrohubMemberships, and(eq(agrohubMemberships.userId, agrohubUsers.id), eq(agrohubMemberships.workspaceId, workspaceId))).where(and(eq(agrohubUsers.id, input.assignedTo), eq(agrohubUsers.active, true))).limit(1);
        if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Responsável não encontrado neste workspace." });
        if (member.role === "user") {
          const [assignment] = await db.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(eq(agrohubAssignments.userId, member.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, input.fieldId))).limit(1);
          if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "A pessoa responsável não tem acesso ao talhão desta tarefa." });
        }
      }
      const previousVersion = task.updatedAt;
      const expectedVersion = new Date(input.expectedUpdatedAt);
      const completedAt = input.status === "completed"
        ? task.status === "completed" ? task.completedAt ?? requestedCompletedAt ?? new Date() : requestedCompletedAt ?? new Date()
        : requestedCompletedAt ?? task.completedAt;
      const nextState = { fieldId: input.fieldId, assignedTo: input.assignedTo, title: input.title, description: input.description, dueAt: dueAt?.toISOString() ?? null, status: input.status, completedAt: completedAt?.toISOString() ?? null };
      const priorEvents = await db.select({ userId: agrohubAudit.userId, details: agrohubAudit.details }).from(agrohubAudit).where(and(
        eq(agrohubAudit.workspaceId, workspaceId), eq(agrohubAudit.farmId, farmId), eq(agrohubAudit.entityType, "task"),
        eq(agrohubAudit.entityId, task.id), eq(agrohubAudit.action, "updated"),
      ));
      const replay = priorEvents.find(event => event.details && typeof event.details === "object" && "mutationId" in event.details && event.details.mutationId === input.mutationId);
      if (replay) {
        const replayAfter = replay.details?.after as Partial<typeof nextState> | undefined;
        const matches = replayAfter?.fieldId === nextState.fieldId && replayAfter.assignedTo === nextState.assignedTo && replayAfter.title === nextState.title && replayAfter.description === nextState.description && replayAfter.dueAt === nextState.dueAt && replayAfter.status === nextState.status
          && (!Object.hasOwn(replayAfter, "completedAt") || replayAfter.completedAt === nextState.completedAt);
        if (replay.userId !== ctx.agroUser.id || !matches) throw new TRPCError({ code: "CONFLICT", message: "A chave desta edição já foi usada por outra pessoa ou com outro conteúdo." });
        return db.transaction(tx => {
          assertActiveAgroSession(tx, ctx);
          const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
            .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
            .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
            .limit(1).all();
          if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
          const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
            eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
          )).limit(1).all();
          if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
          const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
            .from(agrohubUserPermissions).where(and(
              eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
              eq(agrohubUserPermissions.userId, ctx.agroUser.id),
            )).all();
          if (!capabilityAllowedForRole(membership.role, overrides, "farms.read")
            || !capabilityAllowedForRole(membership.role, overrides, "tasks.update")
            || (contentChanged && !capabilityAllowedForRole(membership.role, overrides, "tasks.create"))) {
            throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar ou atualizar tarefas foi revogada." });
          }
          const [currentTask] = tx.select().from(agrohubTasks).where(and(
            eq(agrohubTasks.id, task.id), eq(agrohubTasks.workspaceId, workspaceId),
            eq(agrohubTasks.farmId, farmId), isNull(agrohubTasks.deletedAt),
          )).limit(1).all();
          if (!currentTask) throw new TRPCError({ code: "NOT_FOUND", message: "Tarefa não encontrada neste espaço e fazenda." });
          const currentTaskMatchesReplay = currentTask.fieldId === nextState.fieldId && currentTask.assignedTo === nextState.assignedTo
            && currentTask.title === nextState.title && currentTask.description === nextState.description
            && (currentTask.dueAt?.toISOString() ?? null) === nextState.dueAt && currentTask.status === nextState.status;
          if (!currentTaskMatchesReplay) throw new TRPCError({ code: "CONFLICT", message: "A tarefa mudou depois desta edição; o replay não pode ser confirmado." });
          if (membership.role === "user") {
            const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
              eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId),
              eq(agrohubAssignments.fieldId, currentTask.fieldId),
            )).limit(1).all();
            if (!assignment || currentTask.assignedTo !== ctx.agroUser.id) throw new TRPCError({ code: "NOT_FOUND", message: "Tarefa não encontrada ou não atribuída a você." });
          }
          const [currentReplay] = tx.select({ userId: agrohubAudit.userId, details: agrohubAudit.details }).from(agrohubAudit).where(and(
            eq(agrohubAudit.workspaceId, workspaceId), eq(agrohubAudit.farmId, farmId),
            eq(agrohubAudit.entityType, "task"), eq(agrohubAudit.entityId, task.id), eq(agrohubAudit.action, "updated"),
          )).all().filter(event => event.details && typeof event.details === "object"
            && "mutationId" in event.details && event.details.mutationId === input.mutationId);
          const currentReplayAfter = currentReplay?.details?.after as Partial<typeof nextState> | undefined;
          const currentReplayMatches = currentReplayAfter?.fieldId === nextState.fieldId && currentReplayAfter.assignedTo === nextState.assignedTo
            && currentReplayAfter.title === nextState.title && currentReplayAfter.description === nextState.description
            && currentReplayAfter.dueAt === nextState.dueAt && currentReplayAfter.status === nextState.status
            && (!Object.hasOwn(currentReplayAfter, "completedAt") || currentReplayAfter.completedAt === nextState.completedAt);
          if (!currentReplay || currentReplay.userId !== ctx.agroUser.id || !currentReplayMatches) {
            throw new TRPCError({ code: "CONFLICT", message: "A edição não pode mais ser confirmada como replay." });
          }
          return { id: currentTask.id, updatedAt: currentTask.updatedAt };
        });
      }
      if (previousVersion.getTime() !== expectedVersion.getTime()) {
        throw new TRPCError({ code: "CONFLICT", message: "Esta tarefa foi alterada no servidor. Atualize os dados antes de tentar novamente." });
      }
      const updatedAt = new Date(Math.max(Date.now(), previousVersion.getTime() + 1));
      db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
          eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId), eq(agrohubUserPermissions.userId, ctx.agroUser.id),
        )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "tasks.update")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar ou atualizar tarefas foi revogada." });
        }
        const [currentTask] = tx.select().from(agrohubTasks).where(and(
          eq(agrohubTasks.id, task.id), eq(agrohubTasks.workspaceId, workspaceId), eq(agrohubTasks.farmId, farmId), isNull(agrohubTasks.deletedAt),
        )).limit(1).all();
        if (!currentTask) throw new TRPCError({ code: "NOT_FOUND", message: "Tarefa não encontrada neste espaço e fazenda." });
        const currentContentChanged = currentTask.fieldId !== input.fieldId || currentTask.assignedTo !== input.assignedTo || currentTask.title !== input.title || currentTask.description !== input.description || (currentTask.dueAt?.getTime() ?? null) !== (dueAt?.getTime() ?? null);
        if (membership.role === "user") {
          const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
            eq(agrohubAssignments.userId, ctx.agroUser.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, currentTask.fieldId),
          )).limit(1).all();
          if (!assignment || currentTask.assignedTo !== ctx.agroUser.id) throw new TRPCError({ code: "NOT_FOUND", message: "Tarefa não encontrada ou não atribuída a você." });
          if (currentContentChanged) throw new TRPCError({ code: "FORBIDDEN", message: "Somente gestores podem editar o conteúdo da tarefa." });
          if (input.status === "open" || (currentTask.status === "completed" && input.status !== "completed")) throw new TRPCError({ code: "FORBIDDEN", message: "Somente gestor pode reabrir uma tarefa concluída." });
        } else if (currentContentChanged && !capabilityAllowedForRole(membership.role, overrides, "tasks.create")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Seu perfil não pode editar o conteúdo das tarefas." });
        }
        const [activeField] = tx.select({ id: agrohubFields.id }).from(agrohubFields).where(and(
          eq(agrohubFields.id, input.fieldId), eq(agrohubFields.workspaceId, workspaceId), eq(agrohubFields.farmId, farmId), isNull(agrohubFields.deletedAt),
        )).limit(1).all();
        if (!activeField) throw new TRPCError({ code: "NOT_FOUND", message: "Talhão ativo não encontrado nesta fazenda." });
        if (input.assignedTo) {
          const [assignee] = tx.select({ id: agrohubUsers.id, role: agrohubMemberships.role }).from(agrohubUsers)
            .innerJoin(agrohubMemberships, and(eq(agrohubMemberships.userId, agrohubUsers.id), eq(agrohubMemberships.workspaceId, workspaceId)))
            .where(and(eq(agrohubUsers.id, input.assignedTo), eq(agrohubUsers.active, true))).limit(1).all();
          if (!assignee) throw new TRPCError({ code: "NOT_FOUND", message: "Responsável não encontrado neste workspace." });
          if (assignee.role === "user") {
            const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
              eq(agrohubAssignments.userId, assignee.id), eq(agrohubAssignments.workspaceId, workspaceId), eq(agrohubAssignments.fieldId, input.fieldId),
            )).limit(1).all();
            if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "A pessoa responsável não tem acesso ao talhão desta tarefa." });
          }
        }
        const result = tx.update(agrohubTasks).set({ fieldId: input.fieldId, assignedTo: input.assignedTo, title: input.title, description: input.description, dueAt, status: input.status, completedAt, updatedAt })
          .where(and(eq(agrohubTasks.id, task.id), eq(agrohubTasks.farmId, farmId), eq(agrohubTasks.updatedAt, previousVersion))).run();
        if (!result.changes) throw new TRPCError({ code: "CONFLICT", message: "Esta tarefa foi alterada no servidor; atualize os dados antes de tentar novamente." });
        tx.insert(agrohubAudit).values({ id: crypto.randomUUID(), workspaceId, farmId, userId: ctx.agroUser.id, entityType: "task", entityId: task.id, action: "updated", details: { mutationId: input.mutationId, before: { fieldId: task.fieldId, assignedTo: task.assignedTo, title: task.title, description: task.description, dueAt: task.dueAt?.toISOString() ?? null, status: task.status, completedAt: task.completedAt?.toISOString() ?? null }, after: nextState, repeatGroupId: task.repeatGroupId, repeatIndex: task.repeatIndex } }).run();
      });
      return { id: task.id, updatedAt };
    }),
  }),

  library: router({
    list: agroCapabilityProcedure("library.read").query(async ({ ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId;
      const farmId = ctx.agroUser.farmId;
      if (!db || !workspaceId || !farmId) return [];
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId),
            eq(agrohubUsers.active, true))).limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) {
          throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        }
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
          .from(agrohubUserPermissions).where(and(
            eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId),
            eq(agrohubUserPermissions.userId, ctx.agroUser.id),
          )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read")
          || !capabilityAllowedForRole(membership.role, overrides, "library.read")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou a biblioteca foi revogada." });
        }
        return tx.select().from(agrohubReferences).where(and(
          eq(agrohubReferences.workspaceId, workspaceId), eq(agrohubReferences.userId, ctx.agroUser.id),
          isNull(agrohubReferences.deletedAt),
        )).all();
      });
    }),
    create: agroCapabilityProcedure("library.create").input(z.object({ id: z.string().uuid(), title: z.string().trim().min(1).max(180), scientificName: z.string().max(180).optional(), culture: z.string().trim().min(1).max(100), description: z.string().trim().min(1).max(2000), objectKey: z.string().max(512).optional() })).mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const workspaceId = ctx.agroUser.workspaceId; const farmId = ctx.agroUser.farmId;
      if (!db || !workspaceId || !farmId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Banco, workspace ou fazenda indisponível." });
      return db.transaction(tx => {
        assertActiveAgroSession(tx, ctx);
        const [membership] = tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
          .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
          .where(and(eq(agrohubMemberships.userId, ctx.agroUser.id), eq(agrohubMemberships.workspaceId, workspaceId), eq(agrohubUsers.active, true)))
          .limit(1).all();
        if (!membership || membership.role !== ctx.agroUser.role) throw new TRPCError({ code: "FORBIDDEN", message: "O vínculo mudou durante esta solicitação." });
        const [activeFarm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
          eq(agrohubFarms.id, farmId), eq(agrohubFarms.workspaceId, workspaceId), isNull(agrohubFarms.archivedAt),
        )).limit(1).all();
        if (!activeFarm) throw new TRPCError({ code: "FORBIDDEN", message: "A fazenda selecionada não está mais ativa." });
        const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed }).from(agrohubUserPermissions).where(and(
          eq(agrohubUserPermissions.workspaceId, workspaceId), eq(agrohubUserPermissions.farmId, farmId), eq(agrohubUserPermissions.userId, ctx.agroUser.id),
        )).all();
        if (!capabilityAllowedForRole(membership.role, overrides, "farms.read") || !capabilityAllowedForRole(membership.role, overrides, "library.create")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "A permissão para acessar a fazenda ou salvar referências foi revogada." });
        }
        const values = { ...input, workspaceId, userId: ctx.agroUser.id, scientificName: input.scientificName ?? null, objectKey: input.objectKey ?? null };
        const [existing] = tx.select().from(agrohubReferences).where(eq(agrohubReferences.id, input.id)).limit(1).all();
        if (existing) {
          if (existing.workspaceId !== workspaceId || existing.userId !== ctx.agroUser.id) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Referência não encontrada ou sem acesso." });
          }
          const same = existing.workspaceId === workspaceId && existing.userId === ctx.agroUser.id && existing.title === values.title && existing.scientificName === values.scientificName && existing.culture === values.culture && existing.description === values.description && existing.objectKey === values.objectKey && existing.deletedAt === null;
          if (same) return { ...values };
          throw new TRPCError({ code: "CONFLICT", message: "Este identificador de referência já foi usado." });
        }
        tx.insert(agrohubReferences).values(values).onConflictDoNothing().run();
        const [saved] = tx.select().from(agrohubReferences).where(eq(agrohubReferences.id, input.id)).limit(1).all();
        if (!saved) throw new TRPCError({ code: "CONFLICT", message: "Não foi possível confirmar a referência salva." });
        if (saved.userId !== ctx.agroUser.id || saved.workspaceId !== workspaceId) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Referência não encontrada ou sem acesso." });
        }
        return { ...values };
      });
    }),
  }),

  assistant: router({
    status: agroCapabilityProcedure("assistant.use").query(() => getAgroAiStatus()),
    chat: agroCapabilityProcedure("assistant.use").input(z.object({
      messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(5000) })).min(1).max(20),
    })).mutation(async ({ input }) => {
      try { return { answer: await askAgroAssistant(input.messages) }; }
      catch (error) {
        if (error instanceof AiUnavailableError) throw new TRPCError({ code: "PRECONDITION_FAILED", message: error.message });
        throw fail(error);
      }
    }),
    diagnose: agroCapabilityProcedure("assistant.use").input(z.object({
      imageDataUrl: z.string().startsWith("data:image/").max(4_000_000),
      context: z.string().max(1000).optional(),
    })).mutation(async ({ input }) => {
      try { return { answer: await diagnoseAgroImage(input.imageDataUrl, input.context ?? "") }; }
      catch (error) {
        if (error instanceof AiUnavailableError) throw new TRPCError({ code: "PRECONDITION_FAILED", message: error.message });
        throw fail(error);
      }
    }),
  }),
});

export type AppRouter = typeof appRouter;
