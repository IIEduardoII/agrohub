import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TRASH_RETENTION_MS } from "../shared/trash";

const require = createRequire(import.meta.url);
const sqliteAvailable = (() => { try { new (require("better-sqlite3") as new (path: string) => { close(): void })(":memory:").close(); return true; } catch { return false; } })();

(sqliteAvailable ? describe : describe.skip)("tasks router", () => {
  const oldPath = process.env.AGROHUB_DB_PATH; const oldUploadsDir = process.env.AGROHUB_UPLOADS_DIR; const dir = mkdtempSync(join(tmpdir(), "agrohub-tasks-"));
  const oldSmtpHost = process.env.AGROHUB_SMTP_HOST; const invitationTokens: string[] = [];
  const farmId = randomUUID(); const ownerId = randomUUID(); const workerId = randomUUID(); const adminId = randomUUID(); const replayAdminId = randomUUID(); const fieldId = randomUUID(); const taskId = randomUUID();
  const unassignedTaskId = randomUUID();
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;
  let appRouter: (typeof import("./routers"))["appRouter"];
  let auth: typeof import("./agrohub-auth"); let restoreMailer = () => {};
  const owner = { id: ownerId, name: "Proprietário", email: "owner@example.test", role: "owner" as const, farmId, workspaceId: farmId, active: true as const, createdAt: new Date() };
  const worker = { ...owner, id: workerId, name: "Pessoa de campo", email: "worker@example.test", role: "user" as const };
  const admin = { ...owner, id: adminId, name: "Administradora", email: "admin@example.test", role: "admin" as const };
  const replayAdmin = { ...admin, id: replayAdminId, email: "replay-admin@example.test" };
  const callerFor = (user: typeof owner | typeof worker | typeof admin) => appRouter.createCaller({ req: {} as never, res: {} as never, user: null, agroUser: user });
  beforeAll(async () => {
    process.env.AGROHUB_DB_PATH = join(dir, "tasks.sqlite"); process.env.AGROHUB_UPLOADS_DIR = join(dir, "uploads"); process.env.AGROHUB_SMTP_HOST = "smtp-test"; vi.resetModules();
    auth = await import("./agrohub-auth");
    restoreMailer = auth.overrideInvitationMailerForTests(async (_recipient, token) => { invitationTokens.push(token); });
    const schema = await import("../drizzle/schema"); db = await (await import("./db")).getDb(); appRouter = (await import("./routers")).appRouter;
    await db.insert(schema.agrohubUsers).values({ id: ownerId, name: owner.name, email: owner.email, passwordHash: "test", role: "owner" });
    await db.insert(schema.agrohubWorkspaces).values({ id: farmId, name: "Workspace", createdBy: ownerId });
    await db.insert(schema.agrohubFarms).values({ id: farmId, workspaceId: farmId, name: "Fazenda", createdBy: ownerId });
    await db.update(schema.agrohubUsers).set({ workspaceId: farmId, farmId }).where(eq(schema.agrohubUsers.id, ownerId));
    await db.insert(schema.agrohubUsers).values({ id: workerId, name: worker.name, email: worker.email, passwordHash: "test", role: "user", farmId, workspaceId: farmId });
    await db.insert(schema.agrohubUsers).values({ id: replayAdminId, name: replayAdmin.name, email: replayAdmin.email, passwordHash: "test", role: "admin", farmId, workspaceId: farmId });
    await db.insert(schema.agrohubMemberships).values({ userId: replayAdminId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId })
      .onConflictDoNothing();
    await db.insert(schema.agrohubFields).values({ id: fieldId, workspaceId: farmId, farmId, name: "Talhão 1", areaHectares: 12, crop: "Soja", coordinates: [[-20, -50], [-20, -49], [-19, -49]] });
    await db.insert(schema.agrohubAssignments).values({ id: randomUUID(), workspaceId: farmId, userId: workerId, fieldId, assignedBy: ownerId });
  });
  afterAll(() => {
    restoreMailer();
    if (oldPath === undefined) delete process.env.AGROHUB_DB_PATH; else process.env.AGROHUB_DB_PATH = oldPath;
    if (oldUploadsDir === undefined) delete process.env.AGROHUB_UPLOADS_DIR; else process.env.AGROHUB_UPLOADS_DIR = oldUploadsDir;
    if (oldSmtpHost === undefined) delete process.env.AGROHUB_SMTP_HOST; else process.env.AGROHUB_SMTP_HOST = oldSmtpHost;
    rmSync(dir, { recursive: true, force: true });
  });

  it("lets a manager assign a task and its assigned worker complete it once", async () => {
    const manager = callerFor(owner); const assigned = callerFor(worker);
    const input = { id: taskId, fieldId, assignedTo: workerId, title: "Vistoriar irrigação", description: null, dueAt: "2026-11-15T00:00:00.000Z" };
    await manager.tasks.create(input); await manager.tasks.create(input);
    await manager.tasks.create({ ...input, id: unassignedTaskId, assignedTo: null, title: "Tarefa não atribuída" });
    expect(await assigned.tasks.list()).toMatchObject([{ id: taskId, status: "open", assignedTo: workerId }]);
    const task = (await assigned.tasks.list())[0]!;
    const update = { id: taskId, mutationId: randomUUID(), expectedUpdatedAt: task.updatedAt.toISOString(), fieldId: task.fieldId, assignedTo: task.assignedTo, title: task.title, description: task.description, dueAt: task.dueAt?.toISOString() ?? null, status: "completed" as const };
    await expect(assigned.tasks.update({ ...update, title: "Conteúdo alterado pelo operador" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await assigned.tasks.update(update)).toEqual({ id: taskId, updatedAt: expect.any(Date) });
    const schema = await import("../drizzle/schema");
    const createdAudit = (await db.select().from(schema.agrohubAudit).where(eq(schema.agrohubAudit.entityId, taskId))).find(event => {
      const details = event.details as { mutationId?: string } | null;
      return details?.mutationId === update.mutationId;
    })!;
    const legacyDetails = createdAudit.details as Record<string, unknown>;
    const legacyAfter = { ...(legacyDetails.after as Record<string, unknown>) };
    delete legacyAfter.completedAt;
    await db.update(schema.agrohubAudit).set({ details: { ...legacyDetails, after: legacyAfter } }).where(eq(schema.agrohubAudit.id, createdAudit.id));
    expect(await assigned.tasks.update(update)).toEqual({ id: taskId, updatedAt: expect.any(Date) });
    const completed = (await assigned.tasks.list()).find(value => value.id === taskId)!;
    expect(completed).toMatchObject({ status: "completed", completedAt: expect.any(Date) });
    expect(completed.completionHistory).toEqual([completed.completedAt?.toISOString()]);
    await manager.tasks.update({
      id: taskId, mutationId: randomUUID(), expectedUpdatedAt: completed.updatedAt.toISOString(), fieldId: completed.fieldId,
      assignedTo: completed.assignedTo, title: completed.title, description: completed.description,
      dueAt: completed.dueAt?.toISOString() ?? null, status: "open",
    });
    expect((await assigned.tasks.list()).find(value => value.id === taskId)).toMatchObject({ status: "open", completedAt: completed.completedAt });
    const reopened = (await assigned.tasks.list()).find(value => value.id === taskId)!;
    const offlineCompletion = new Date("2026-11-14T12:00:00.000Z");
    await manager.tasks.update({
      id: taskId, mutationId: randomUUID(), expectedUpdatedAt: reopened.updatedAt.toISOString(), fieldId: reopened.fieldId,
      assignedTo: reopened.assignedTo, title: reopened.title, description: reopened.description,
      dueAt: reopened.dueAt?.toISOString() ?? null, status: "open", completedAt: offlineCompletion.toISOString(),
    });
    expect((await assigned.tasks.list()).find(value => value.id === taskId)).toMatchObject({ status: "open", completedAt: offlineCompletion });
    const beforeRecompletion = (await assigned.tasks.list()).find(value => value.id === taskId)!;
    await assigned.tasks.update({
      id: taskId, mutationId: randomUUID(), expectedUpdatedAt: beforeRecompletion.updatedAt.toISOString(), fieldId: beforeRecompletion.fieldId,
      assignedTo: beforeRecompletion.assignedTo, title: beforeRecompletion.title, description: beforeRecompletion.description,
      dueAt: beforeRecompletion.dueAt?.toISOString() ?? null, status: "completed",
    });
    const recompleted = (await assigned.tasks.list()).find(value => value.id === taskId)!;
    expect(recompleted.completedAt!.getTime()).toBeGreaterThan(offlineCompletion.getTime());
    expect(recompleted.completionHistory).toHaveLength(2);
    expect(recompleted.completionHistory?.at(-1)).toBe(recompleted.completedAt?.toISOString());
    expect(await db.select().from(schema.agrohubAudit)).toHaveLength(6);
  });

  it("does not return tasks after the owner membership is revoked before the list snapshot", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    await db.insert(schema.agrohubTasks).values({
      id, workspaceId: farmId, farmId, fieldId, assignedTo: null, createdBy: ownerId,
      title: "Tarefa após revogação", description: null, dueAt: null, status: "open",
    });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).tasks.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
      await db.delete(schema.agrohubTasks).where(eq(schema.agrohubTasks.id, id));
    }
  });

  it("does not disclose a tombstoned task ID from another farm", async () => {
    const schema = await import("../drizzle/schema");
    const otherFarmId = randomUUID(); const otherFieldId = randomUUID(); const hiddenTaskId = randomUUID();
    await db.insert(schema.agrohubFarms).values({ id: otherFarmId, workspaceId: farmId, name: "Fazenda isolada", createdBy: ownerId });
    await db.insert(schema.agrohubFields).values({
      id: otherFieldId, workspaceId: farmId, farmId: otherFarmId, name: "Talhão isolado", areaHectares: 4, crop: "Milho",
      coordinates: [[-20, -50], [-20, -49], [-19, -49]],
    });
    await db.insert(schema.agrohubTasks).values({
      id: hiddenTaskId, workspaceId: farmId, farmId: otherFarmId, fieldId: otherFieldId, assignedTo: null, createdBy: ownerId,
      title: "Tarefa privada", description: null, dueAt: null, status: "open", deletedAt: new Date(),
    });

    await expect(callerFor(owner).tasks.create({
      id: hiddenTaskId, fieldId, assignedTo: null, title: "Nova tarefa", description: null, dueAt: null,
    })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await db.delete(schema.agrohubTasks).where(eq(schema.agrohubTasks.id, hiddenTaskId));
    await db.delete(schema.agrohubFields).where(eq(schema.agrohubFields.id, otherFieldId));
    await db.delete(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, otherFarmId));
  });

  it("rejects assigning a task outside the farm and rejects unassigned workers", async () => {
    const noAssignment = { ...worker, id: randomUUID(), email: "other-worker@example.test" };
    const { agrohubUsers } = await import("../drizzle/schema");
    await db.insert(agrohubUsers).values({ id: noAssignment.id, name: noAssignment.name, email: noAssignment.email, passwordHash: "test", role: "user", farmId, workspaceId: farmId });
    await expect(callerFor(owner).tasks.create({ id: randomUUID(), fieldId: randomUUID(), assignedTo: workerId, title: "Externa", description: null, dueAt: null })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(callerFor(noAssignment).tasks.list()).resolves.toEqual([]);
    const { agrohubTasks } = await import("../drizzle/schema");
    const [task] = await db.select().from(agrohubTasks).where(eq(agrohubTasks.id, taskId));
    await expect(callerFor(noAssignment).tasks.update({ id: taskId, mutationId: randomUUID(), expectedUpdatedAt: task!.updatedAt.toISOString(), fieldId: task!.fieldId, assignedTo: task!.assignedTo, title: task!.title, description: task!.description, dueAt: task!.dueAt?.toISOString() ?? null, status: "completed" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("keeps task creation inside an operator's assigned fields when explicitly granted", async () => {
    const schema = await import("../drizzle/schema");
    const unassignedFieldId = randomUUID(); const deniedTaskId = randomUUID();
    await db.insert(schema.agrohubFields).values({
      id: unassignedFieldId, farmId, name: "Talhão não atribuído", areaHectares: 2, crop: "Milho",
      coordinates: [[-20, -50], [-20, -49], [-19, -49]],
    });
    await db.insert(schema.agrohubUserPermissions).values({
      id: randomUUID(), workspaceId: farmId, farmId, userId: workerId, capability: "tasks.create", allowed: true, changedBy: ownerId,
    });
    await expect(callerFor(worker).tasks.create({
      id: deniedTaskId, fieldId: unassignedFieldId, assignedTo: null, title: "Tarefa fora da atribuição", description: null, dueAt: null,
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await db.select().from(schema.agrohubTasks).where(eq(schema.agrohubTasks.id, deniedTaskId))).toHaveLength(0);
  });

  it("does not reveal another creator's task through an unreadable create replay", async () => {
    const schema = await import("../drizzle/schema");
    const input = { id: randomUUID(), fieldId, assignedTo: workerId, title: "Tarefa reservada", description: "detalhe sintético", dueAt: null };
    await callerFor(owner).tasks.create(input);
    await db.insert(schema.agrohubUserPermissions).values({
      id: randomUUID(), workspaceId: farmId, farmId, userId: workerId, capability: "tasks.create", allowed: true, changedBy: ownerId,
    }).onConflictDoUpdate({
      target: [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability], set: { allowed: true },
    });
    await db.insert(schema.agrohubUserPermissions).values({
      id: randomUUID(), workspaceId: farmId, farmId, userId: workerId, capability: "tasks.read", allowed: false, changedBy: ownerId,
    }).onConflictDoUpdate({
      target: [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability], set: { allowed: false },
    });
    await expect(callerFor(worker).tasks.create(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("edits manager-controlled task content with optimistic concurrency and stable replay", async () => {
    const manager = callerFor(owner);
    const id = randomUUID();
    await manager.tasks.create({ id, fieldId, assignedTo: workerId, title: "Título inicial", description: "Detalhes iniciais", dueAt: "2026-11-20T12:00:00.000Z" });
    const task = (await manager.tasks.list()).find(item => item.id === id)!;
    const input = { id, mutationId: randomUUID(), expectedUpdatedAt: task.updatedAt.toISOString(), fieldId, assignedTo: workerId, title: "Título revisado", description: "Detalhes revisados", dueAt: "2026-11-22T12:00:00.000Z", status: "open" as const };
    const updated = await manager.tasks.update(input);
    expect(updated).toEqual({ id, updatedAt: expect.any(Date) });
    await expect(manager.tasks.update(input)).resolves.toEqual(updated);
    await expect(callerFor(replayAdmin).tasks.update(input)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(manager.tasks.update({ ...input, expectedUpdatedAt: updated.updatedAt.toISOString(), title: "Reuso com versão atual" }))
      .rejects.toMatchObject({ code: "CONFLICT" });
    expect((await manager.tasks.list()).find(value => value.id === id)).toMatchObject({ title: input.title, description: input.description, dueAt: new Date(input.dueAt) });
    await expect(manager.tasks.update({ ...input, title: "Divergente" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(manager.tasks.update({ ...input, mutationId: randomUUID(), title: "Concorrente" })).rejects.toMatchObject({ code: "CONFLICT" });
    const audit = await db.select().from((await import("../drizzle/schema")).agrohubAudit).where(eq((await import("../drizzle/schema")).agrohubAudit.entityId, id));
    expect(audit).toContainEqual(expect.objectContaining({ action: "updated", details: expect.objectContaining({ mutationId: input.mutationId, before: expect.objectContaining({ title: "Título inicial" }), after: expect.objectContaining({ title: input.title }) }) }));
  });

  it("rejects an update replay after a newer mutation changes the task", async () => {
    const manager = callerFor(owner);
    const id = randomUUID();
    await manager.tasks.create({ id, fieldId, assignedTo: workerId, title: "Tarefa inicial", description: null, dueAt: null });
    const task = (await manager.tasks.list()).find(item => item.id === id)!;
    const first = {
      id, mutationId: randomUUID(), expectedUpdatedAt: task.updatedAt.toISOString(), fieldId, assignedTo: workerId,
      title: "Primeira edição", description: null, dueAt: null, status: "open" as const,
    };
    const firstAck = await manager.tasks.update(first);
    const second = { ...first, mutationId: randomUUID(), expectedUpdatedAt: firstAck.updatedAt.toISOString(), title: "Edição mais recente" };
    await manager.tasks.update(second);

    await expect(manager.tasks.update(first)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await manager.tasks.list()).find(item => item.id === id)?.title).toBe(second.title);
  });

  it("rechecks task permission before acknowledging an update replay", async () => {
    const schema = await import("../drizzle/schema");
    const manager = callerFor(replayAdmin);
    const id = randomUUID();
    await manager.tasks.create({ id, fieldId, assignedTo: workerId, title: "Tarefa antes do replay", description: null, dueAt: null });
    const [task] = await db.select().from(schema.agrohubTasks).where(eq(schema.agrohubTasks.id, id));
    const input = {
      id, mutationId: randomUUID(), expectedUpdatedAt: task!.updatedAt.toISOString(), fieldId, assignedTo: workerId,
      title: "Tarefa atualizada", description: null, dueAt: null, status: "open" as const,
    };
    await manager.tasks.update(input);
    const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "task"), eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "updated"),
    ));
    const originalSelect = db.select.bind(db);
    const originalTransaction = db.transaction.bind(db);
    const selectSpy = vi.spyOn(db, "select").mockImplementation(((fields?: Record<string, unknown>) => {
      if (fields?.userId === schema.agrohubAudit.userId && fields?.details === schema.agrohubAudit.details) {
        originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
          id: randomUUID(), workspaceId: farmId, farmId, userId: replayAdminId, capability: "tasks.update", allowed: false, changedBy: ownerId,
        }).onConflictDoUpdate({
          target: [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability],
          set: { allowed: false, changedBy: ownerId },
        }).run());
      }
      return originalSelect(fields as never);
    }) as typeof db.select);

    try {
      await expect(manager.tasks.update(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "task"), eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "updated"),
      ))).toEqual(auditBefore);
    } finally {
      selectSpy.mockRestore();
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.userId, replayAdminId), eq(schema.agrohubUserPermissions.farmId, farmId),
        eq(schema.agrohubUserPermissions.capability, "tasks.update"),
      ));
    }
  });

  it("does not update a task after either required capability is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const managerId = randomUUID();
    const managerActor = { ...admin, id: managerId, email: `task-update-${managerId}@example.test` };
    const manager = callerFor(managerActor);
    const permissionKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    const taskIds: string[] = [];
    await db.insert(schema.agrohubUsers).values({ id: managerId, name: managerActor.name, email: managerActor.email, passwordHash: "test-only-hash", role: "admin", farmId, emailVerifiedAt: new Date() });
    await db.insert(schema.agrohubMemberships).values({ userId: managerId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();

    try {
      for (const capability of ["farms.read", "tasks.update"] as const) {
        await db.insert(schema.agrohubUserPermissions).values(["farms.read", "tasks.update"].map(required => ({
          id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability: required, allowed: true, changedBy: ownerId,
        }))).onConflictDoUpdate({ target: permissionKey, set: { allowed: true, changedBy: ownerId } });

        const id = randomUUID();
        taskIds.push(id);
        await callerFor(owner).tasks.create({ id, fieldId, assignedTo: workerId, title: "Tarefa antes da revogação", description: null, dueAt: null });
        const task = (await db.select().from(schema.agrohubTasks).where(eq(schema.agrohubTasks.id, id)))[0]!;
        const originalTransaction = db.transaction.bind(db);
        const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
          originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
            id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability, allowed: false, changedBy: ownerId,
          }).onConflictDoUpdate({ target: permissionKey, set: { allowed: false, changedBy: ownerId } }).run());
          return originalTransaction(callback as never, config as never);
        }) as typeof db.transaction);

        try {
          await expect(manager.tasks.update({
            id, mutationId: randomUUID(), expectedUpdatedAt: task.updatedAt.toISOString(), fieldId,
            assignedTo: workerId, title: task.title, description: task.description, dueAt: task.dueAt?.toISOString() ?? null,
            status: "in_progress", completedAt: null,
          })).rejects.toMatchObject({ code: "FORBIDDEN" });
          const [unchanged] = await db.select().from(schema.agrohubTasks).where(eq(schema.agrohubTasks.id, id));
          expect(unchanged?.status).toBe("open");
          expect(await db.select().from(schema.agrohubAudit).where(and(
            eq(schema.agrohubAudit.entityType, "task"), eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "updated"),
          ))).toEqual([]);
        } finally {
          transactionSpy.mockRestore();
        }
      }
    } finally {
      await db.delete(schema.agrohubAudit).where(and(
        inArray(schema.agrohubAudit.entityId, taskIds), inArray(schema.agrohubAudit.action, ["created", "updated"]),
      ));
      await db.delete(schema.agrohubTasks).where(inArray(schema.agrohubTasks.id, taskIds));
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.userId, managerId), eq(schema.agrohubUserPermissions.farmId, farmId),
      ));
      await db.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, managerId), eq(schema.agrohubMemberships.workspaceId, farmId),
      ));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, managerId));
    }
  });

  it("rechecks task permission before acknowledging a create replay", async () => {
    const schema = await import("../drizzle/schema");
    const manager = callerFor(replayAdmin);
    const input = { id: randomUUID(), fieldId, assignedTo: workerId, title: "Tarefa para replay de criação", description: null, dueAt: null };
    const permissionKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    await db.insert(schema.agrohubUserPermissions).values({
      id: randomUUID(), workspaceId: farmId, farmId, userId: replayAdminId, capability: "tasks.create", allowed: true, changedBy: ownerId,
    }).onConflictDoUpdate({ target: permissionKey, set: { allowed: true, changedBy: ownerId } });
    await manager.tasks.create(input);
    const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "task"), eq(schema.agrohubAudit.entityId, input.id), eq(schema.agrohubAudit.action, "created"),
    ));
    const originalSelect = db.select.bind(db);
    const originalTransaction = db.transaction.bind(db);
    const selectSpy = vi.spyOn(db, "select").mockImplementation(((fields?: Record<string, unknown>) => {
      if (fields?.id === schema.agrohubFields.id) {
        originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
          id: randomUUID(), workspaceId: farmId, farmId, userId: replayAdminId, capability: "tasks.create", allowed: false, changedBy: ownerId,
        }).onConflictDoUpdate({ target: permissionKey, set: { allowed: false, changedBy: ownerId } }).run());
      }
      return originalSelect(fields as never);
    }) as typeof db.select);

    try {
      await expect(manager.tasks.create(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "task"), eq(schema.agrohubAudit.entityId, input.id), eq(schema.agrohubAudit.action, "created"),
      ))).toEqual(auditBefore);
    } finally {
      selectSpy.mockRestore();
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.userId, replayAdminId), eq(schema.agrohubUserPermissions.farmId, farmId),
        eq(schema.agrohubUserPermissions.capability, "tasks.create"),
      ));
    }
  });

  it("creates bounded recurring occurrences idempotently and rejects reused slots", async () => {
    const manager = callerFor(owner); const groupId = randomUUID(); const ids = [randomUUID(), randomUUID(), randomUUID()];
    const dates = ["2026-11-10T12:00:00.000Z", "2026-11-17T12:00:00.000Z", "2026-11-24T12:00:00.000Z"];
    const rows = dates.map((dueAt, index) => ({ id: ids[index]!, fieldId, assignedTo: workerId, title: "Vistoria recorrente", description: null, dueAt, repeatGroupId: groupId, repeatRule: "weekly" as const, repeatStartAt: dates[0]!, repeatIndex: index + 1, repeatCount: 3 }));
    await manager.tasks.create(rows[0]!);
    await manager.tasks.create(rows[0]!);
    await Promise.all(rows.slice(1).map(item => manager.tasks.create(item)));
    const series = (await manager.tasks.list()).filter(item => item.repeatGroupId === groupId).sort((a, b) => (a.repeatIndex ?? 0) - (b.repeatIndex ?? 0));
    expect(series.map(item => item.dueAt?.toISOString())).toEqual(dates);
    expect(series.map(item => item.repeatIndex)).toEqual([1, 2, 3]);
    await expect(manager.tasks.create({ ...rows[0]!, id: randomUUID() })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(manager.tasks.create({ ...rows[0]!, id: randomUUID(), repeatRule: "monthly", repeatIndex: 1, repeatCount: 4 })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(manager.tasks.create({ ...rows[0]!, id: randomUUID(), repeatGroupId: randomUUID(), repeatIndex: 1, repeatCount: 53 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(manager.tasks.create({ ...rows[0]!, id: randomUUID(), repeatGroupId: randomUUID(), repeatRule: "monthly", repeatStartAt: "2023-04-01T12:00:00.000Z", dueAt: "2024-04-01T12:00:00.000Z", repeatIndex: 13, repeatCount: 13 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("does not reveal recurrence groups from another farm", async () => {
    const schema = await import("../drizzle/schema");
    const otherFarmId = randomUUID(); const otherFieldId = randomUUID(); const groupId = randomUUID();
    await db.insert(schema.agrohubFarms).values({ id: otherFarmId, workspaceId: farmId, name: "Outra fazenda", createdBy: ownerId });
    await db.insert(schema.agrohubFields).values({
      id: otherFieldId, workspaceId: farmId, farmId: otherFarmId, name: "Talhão externo", areaHectares: 2, crop: "Soja",
      coordinates: [[-20, -50], [-20, -49], [-19, -49]],
    });
    await db.insert(schema.agrohubTasks).values({
      id: randomUUID(), workspaceId: farmId, farmId: otherFarmId, fieldId: otherFieldId, assignedTo: null,
      title: "Série privada", description: null, dueAt: new Date("2026-11-10T12:00:00.000Z"), status: "open",
      repeatGroupId: groupId, repeatRule: "weekly", repeatStartAt: new Date("2026-11-10T12:00:00.000Z"),
      repeatIndex: 1, repeatCount: 2, createdBy: ownerId,
    });

    try {
      await expect(callerFor(owner).tasks.create({
        id: randomUUID(), fieldId, assignedTo: workerId, title: "Série local", description: null,
        dueAt: "2026-11-10T12:00:00.000Z", repeatGroupId: groupId, repeatRule: "weekly",
        repeatStartAt: "2026-11-10T12:00:00.000Z", repeatIndex: 1, repeatCount: 2,
      })).rejects.toMatchObject({ code: "NOT_FOUND" });
    } finally {
      await db.delete(schema.agrohubTasks).where(eq(schema.agrohubTasks.repeatGroupId, groupId));
      await db.delete(schema.agrohubFields).where(eq(schema.agrohubFields.id, otherFieldId));
      await db.delete(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, otherFarmId));
    }
  });

  it("does not reveal an unreadable duplicate recurrence slot", async () => {
    const schema = await import("../drizzle/schema");
    const manager = callerFor(owner); const adminManager = callerFor(replayAdmin);
    const groupId = randomUUID();
    const input = {
      id: randomUUID(), fieldId, assignedTo: workerId, title: "Série de campo", description: null,
      dueAt: "2026-11-10T12:00:00.000Z", repeatGroupId: groupId, repeatRule: "weekly" as const,
      repeatStartAt: "2026-11-10T12:00:00.000Z", repeatIndex: 1, repeatCount: 2,
    };
    await manager.tasks.create(input);
    const permissionKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    await db.insert(schema.agrohubUserPermissions).values({
      id: randomUUID(), workspaceId: farmId, farmId, userId: replayAdminId, capability: "tasks.read", allowed: false, changedBy: ownerId,
    }).onConflictDoUpdate({ target: permissionKey, set: { allowed: false } });

    try {
      await expect(adminManager.tasks.create({ ...input, id: randomUUID() })).rejects.toMatchObject({ code: "NOT_FOUND" });
    } finally {
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.userId, replayAdminId), eq(schema.agrohubUserPermissions.farmId, farmId),
        eq(schema.agrohubUserPermissions.capability, "tasks.read"),
      ));
    }
  });

  it("moves tasks to the scoped trash, replays stable mutations, and expires restoration after 30 days", async () => {
    const manager = callerFor(owner); const assignedWorker = callerFor(worker); const id = randomUUID();
    await manager.tasks.create({ id, fieldId, assignedTo: workerId, title: "Tarefa para lixeira", description: null, dueAt: null });
    const remove = { type: "task" as const, id, mutationId: randomUUID() };
    await expect(assignedWorker.trash.remove(remove)).rejects.toMatchObject({ code: "FORBIDDEN" });
    vi.useFakeTimers();
    const deletionTime = new Date("2026-11-11T12:00:00.000Z");
    vi.setSystemTime(deletionTime);
    const firstRemoval = await manager.trash.remove(remove);
    vi.setSystemTime(new Date(deletionTime.getTime() + 5000));
    const replayRemoval = await manager.trash.remove(remove);
    vi.useRealTimers();
    expect(replayRemoval.deletedAt).toEqual(firstRemoval.deletedAt);
    expect((await manager.tasks.list()).some(task => task.id === id)).toBe(false);
    expect(await manager.trash.list()).toContainEqual(expect.objectContaining({ type: "task", id, restorable: true }));
    const restore = { ...remove, mutationId: randomUUID() };
    await manager.trash.restore(restore);
    await manager.trash.restore(restore);
    expect((await manager.tasks.list()).some(task => task.id === id)).toBe(true);

    // Reusing an old mutation ID after the resource changes state must not
    // acknowledge a stale replay while leaving the resource in the wrong state.
    await expect(manager.trash.remove(remove)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await manager.tasks.list()).some(task => task.id === id)).toBe(true);
    const secondRemoval = { ...remove, mutationId: randomUUID() };
    await manager.trash.remove(secondRemoval);
    await expect(manager.trash.restore(restore)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await manager.tasks.list()).some(task => task.id === id)).toBe(false);
    await manager.trash.restore({ ...restore, mutationId: randomUUID() });

    const expiredId = randomUUID();
    await manager.tasks.create({ id: expiredId, fieldId, assignedTo: workerId, title: "Tarefa expirada", description: null, dueAt: null });
    const { agrohubTasks } = await import("../drizzle/schema");
    await db.update(agrohubTasks).set({ deletedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) }).where(eq(agrohubTasks.id, expiredId));
    expect((await manager.trash.list()).some(item => item.id === expiredId)).toBe(false);
    expect(await db.select().from(agrohubTasks).where(eq(agrohubTasks.id, expiredId))).toHaveLength(0);
    await expect(manager.trash.restore({ type: "task", id: expiredId, mutationId: randomUUID() })).rejects.toMatchObject({ code: "NOT_FOUND" });

    const boundaryId = randomUUID(); const now = new Date("2026-12-11T12:00:00.000Z");
    vi.useFakeTimers(); vi.setSystemTime(now);
    await manager.tasks.create({ id: boundaryId, fieldId, assignedTo: workerId, title: "Tarefa no limite de retenção", description: null, dueAt: null });
    await db.update(agrohubTasks).set({ deletedAt: new Date(now.getTime() - TRASH_RETENTION_MS) }).where(eq(agrohubTasks.id, boundaryId));
    await manager.trash.list();
    vi.useRealTimers();
    expect(await db.select().from(agrohubTasks).where(eq(agrohubTasks.id, boundaryId))).toHaveLength(0);
  });

  it("restores occurrence photos deleted by its cascade but leaves separately trashed photos deleted", async () => {
    const manager = callerFor(owner);
    const { agrohubOccurrences, agrohubPhotos } = await import("../drizzle/schema");
    const occurrenceId = randomUUID(); const cascadePhotoId = randomUUID(); const separatePhotoId = randomUUID();
    await db.insert(agrohubOccurrences).values({
      id: occurrenceId, workspaceId: farmId, farmId, fieldId, userId: ownerId,
      severity: "low", phenology: "vegetativo", symptoms: [], capturedAt: new Date(),
    });
    await db.insert(agrohubPhotos).values([
      { id: cascadePhotoId, workspaceId: farmId, occurrenceId, objectKey: "fixture/cascade.jpg", sha256: "a".repeat(64) },
      { id: separatePhotoId, workspaceId: farmId, occurrenceId, objectKey: "fixture/separate.jpg", sha256: "b".repeat(64) },
    ]);
    const separateDeletionTime = new Date("2026-11-10T12:00:00.000Z");
    await db.update(agrohubPhotos).set({ deletedAt: separateDeletionTime }).where(eq(agrohubPhotos.id, separatePhotoId));

    await manager.trash.remove({ type: "occurrence", id: occurrenceId, mutationId: randomUUID() });
    const [cascadeDeleted, separateDeleted] = await Promise.all([
      db.select().from(agrohubPhotos).where(eq(agrohubPhotos.id, cascadePhotoId)),
      db.select().from(agrohubPhotos).where(eq(agrohubPhotos.id, separatePhotoId)),
    ]);
    expect(cascadeDeleted[0]?.deletedAt).toBeInstanceOf(Date);
    expect(separateDeleted[0]?.deletedAt).toEqual(separateDeletionTime);
    await db.update(agrohubPhotos).set({ deletedAt: cascadeDeleted[0]!.deletedAt }).where(eq(agrohubPhotos.id, separatePhotoId));
    expect(await manager.trash.list()).not.toContainEqual(expect.objectContaining({ type: "photo", id: separatePhotoId }));

    await manager.trash.restore({ type: "occurrence", id: occurrenceId, mutationId: randomUUID() });
    const [cascadeRestored, separateStillDeleted] = await Promise.all([
      db.select().from(agrohubPhotos).where(eq(agrohubPhotos.id, cascadePhotoId)),
      db.select().from(agrohubPhotos).where(eq(agrohubPhotos.id, separatePhotoId)),
    ]);
    expect(cascadeRestored[0]?.deletedAt).toBeNull();
    expect(separateStillDeleted[0]?.deletedAt).toEqual(cascadeDeleted[0]?.deletedAt);
    expect(await manager.trash.list()).toContainEqual(expect.objectContaining({ type: "photo", id: separatePhotoId, restorable: true }));
  });

  it("moves an individual photo to trash and restores it while its occurrence remains active", async () => {
    const manager = callerFor(owner);
    const { agrohubOccurrences, agrohubPhotos } = await import("../drizzle/schema");
    const occurrenceId = randomUUID(); const photoId = "e".repeat(64);
    await db.insert(agrohubOccurrences).values({
      id: occurrenceId, workspaceId: farmId, farmId, fieldId, userId: ownerId,
      severity: "low", phenology: "vegetativo", symptoms: [], capturedAt: new Date(),
    });
    await db.insert(agrohubPhotos).values({ id: photoId, workspaceId: farmId, occurrenceId, objectKey: `occurrences/${occurrenceId}/photo.jpg`, sha256: "e".repeat(64) });

    const remove = { type: "photo" as const, id: photoId, mutationId: randomUUID() };
    await manager.trash.remove(remove);
    expect(await manager.trash.list()).toContainEqual(expect.objectContaining({ type: "photo", id: photoId, restorable: true }));
    expect((await db.select().from(agrohubPhotos).where(eq(agrohubPhotos.id, photoId)))[0]?.deletedAt).toBeInstanceOf(Date);

    await manager.trash.restore({ ...remove, mutationId: randomUUID() });
    expect((await db.select().from(agrohubPhotos).where(eq(agrohubPhotos.id, photoId)))[0]?.deletedAt).toBeNull();
    expect(await manager.trash.list()).not.toContainEqual(expect.objectContaining({ type: "photo", id: photoId }));
    await expect(manager.trash.remove({ type: "task", id: photoId, mutationId: randomUUID() })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("moves an individual PDF to trash, hides it from occurrence reads, and restores it", async () => {
    const manager = callerFor(owner);
    const { agrohubOccurrences, agrohubOccurrenceDocuments } = await import("../drizzle/schema");
    const occurrenceId = randomUUID(); const documentId = "a".repeat(64);
    await db.insert(agrohubOccurrences).values({
      id: occurrenceId, workspaceId: farmId, farmId, fieldId, userId: ownerId,
      severity: "low", phenology: "vegetativo", symptoms: [], capturedAt: new Date(),
    });
    await db.insert(agrohubOccurrenceDocuments).values({
      id: documentId, workspaceId: farmId, occurrenceId, objectKey: `occurrence-documents/${occurrenceId}/${"a".repeat(64)}.pdf`,
      displayName: "laudo.pdf", sizeBytes: 100, sha256: "a".repeat(64),
    });

    const remove = { type: "document" as const, id: documentId, mutationId: randomUUID() };
    await manager.trash.remove(remove);
    expect(await manager.trash.list()).toContainEqual(expect.objectContaining({ type: "document", id: documentId, label: "laudo.pdf", restorable: true }));
    expect((await manager.occurrences.list()).find(item => item.id === occurrenceId)?.documents).toEqual([]);
    expect((await db.select().from(agrohubOccurrenceDocuments).where(eq(agrohubOccurrenceDocuments.id, documentId)))[0]?.deletedAt).toBeInstanceOf(Date);

    await manager.trash.restore({ ...remove, mutationId: randomUUID() });
    expect((await db.select().from(agrohubOccurrenceDocuments).where(eq(agrohubOccurrenceDocuments.id, documentId)))[0]?.deletedAt).toBeNull();
    expect((await manager.occurrences.list()).find(item => item.id === occurrenceId)?.documents).toMatchObject([{ id: documentId, displayName: "laudo.pdf" }]);
    expect(await manager.trash.list()).not.toContainEqual(expect.objectContaining({ type: "document", id: documentId }));

    const expiredId = "b".repeat(64);
    await db.insert(agrohubOccurrenceDocuments).values({
      id: expiredId, workspaceId: farmId, occurrenceId, objectKey: `occurrence-documents/${occurrenceId}/${expiredId}.pdf`,
      displayName: "expirado.pdf", sizeBytes: 100, sha256: "b".repeat(64), deletedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
    });
    await manager.trash.list();
    expect(await db.select().from(agrohubOccurrenceDocuments).where(eq(agrohubOccurrenceDocuments.id, expiredId))).toHaveLength(0);
  });

  it("does not restore an individual photo after its occurrence is trashed concurrently", async () => {
    const manager = callerFor(owner);
    const { agrohubOccurrences, agrohubPhotos, agrohubAudit } = await import("../drizzle/schema");
    const occurrenceId = randomUUID(); const photoId = randomUUID();
    await db.insert(agrohubOccurrences).values({
      id: occurrenceId, workspaceId: farmId, farmId, fieldId, userId: ownerId,
      severity: "low", phenology: "vegetativo", symptoms: [], capturedAt: new Date(),
    });
    await db.insert(agrohubPhotos).values({ id: photoId, workspaceId: farmId, occurrenceId, objectKey: "fixture/concurrent-restore.jpg", sha256: "f".repeat(64) });
    await manager.trash.remove({ type: "photo", id: photoId, mutationId: randomUUID() });
    const [trashedPhoto] = await db.select().from(agrohubPhotos).where(eq(agrohubPhotos.id, photoId));
    const originalTransaction = db.transaction.bind(db);
    const trashOccurrenceBeforeRestore = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.update(agrohubOccurrences).set({ deletedAt: new Date() }).where(eq(agrohubOccurrences.id, occurrenceId)).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(manager.trash.restore({ type: "photo", id: photoId, mutationId: randomUUID() }))
        .rejects.toMatchObject({ code: "NOT_FOUND" });
      const [persisted] = await db.select().from(agrohubPhotos).where(eq(agrohubPhotos.id, photoId));
      expect(persisted?.deletedAt).toEqual(trashedPhoto?.deletedAt);
      expect(await db.select().from(agrohubAudit).where(and(
        eq(agrohubAudit.entityType, "photo"), eq(agrohubAudit.entityId, photoId), eq(agrohubAudit.action, "restored"),
      ))).toEqual([]);
    } finally {
      trashOccurrenceBeforeRestore.mockRestore();
      await db.delete(agrohubPhotos).where(eq(agrohubPhotos.id, photoId));
      await db.delete(agrohubOccurrences).where(eq(agrohubOccurrences.id, occurrenceId));
    }
  });

  it("purges expired occurrence media files and their database records after 30 days", async () => {
    const manager = callerFor(owner);
    const { agrohubOccurrences, agrohubPhotos } = await import("../drizzle/schema");
    const occurrenceId = randomUUID(); const photoId = randomUUID();
    const objectKey = `occurrences/${occurrenceId}/fixture.jpg`;
    const mediaPath = join(dir, "uploads", objectKey);
    mkdirSync(join(dir, "uploads", "occurrences", occurrenceId), { recursive: true });
    writeFileSync(mediaPath, Buffer.from("synthetic media fixture"));
    await db.insert(agrohubOccurrences).values({
      id: occurrenceId, workspaceId: farmId, farmId, fieldId, userId: ownerId,
      severity: "low", phenology: "vegetativo", symptoms: [], capturedAt: new Date(),
    });
    await db.insert(agrohubPhotos).values({ id: photoId, workspaceId: farmId, occurrenceId, objectKey, sha256: "c".repeat(64) });
    const expired = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    await db.update(agrohubOccurrences).set({ deletedAt: expired }).where(eq(agrohubOccurrences.id, occurrenceId));
    await db.update(agrohubPhotos).set({ deletedAt: expired }).where(eq(agrohubPhotos.id, photoId));

    await manager.trash.list();
    expect(existsSync(mediaPath)).toBe(false);
    expect(await db.select().from(agrohubPhotos).where(eq(agrohubPhotos.id, photoId))).toHaveLength(0);
    expect(await db.select().from(agrohubOccurrences).where(eq(agrohubOccurrences.id, occurrenceId))).toHaveLength(0);
  });

  it("rejects a media path traversal during purge without deleting the outside file or rows", async () => {
    const manager = callerFor(owner);
    const { agrohubOccurrences, agrohubPhotos } = await import("../drizzle/schema");
    const occurrenceId = randomUUID(); const photoId = randomUUID(); const outsidePath = join(dir, "outside.jpg");
    writeFileSync(outsidePath, Buffer.from("synthetic outside fixture"));
    await db.insert(agrohubOccurrences).values({
      id: occurrenceId, workspaceId: farmId, farmId, fieldId, userId: ownerId,
      severity: "low", phenology: "vegetativo", symptoms: [], capturedAt: new Date(),
    });
    await db.insert(agrohubPhotos).values({ id: photoId, workspaceId: farmId, occurrenceId, objectKey: "../outside.jpg", sha256: "d".repeat(64) });
    const expired = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    await db.update(agrohubOccurrences).set({ deletedAt: expired }).where(eq(agrohubOccurrences.id, occurrenceId));
    await db.update(agrohubPhotos).set({ deletedAt: expired }).where(eq(agrohubPhotos.id, photoId));

    try {
      await expect(manager.trash.list()).rejects.toThrow("Caminho de mídia inválido.");
      expect(existsSync(outsidePath)).toBe(true);
      expect(await db.select().from(agrohubPhotos).where(eq(agrohubPhotos.id, photoId))).toHaveLength(1);
      expect(await db.select().from(agrohubOccurrences).where(eq(agrohubOccurrences.id, occurrenceId))).toHaveLength(1);
    } finally {
      await db.delete(agrohubPhotos).where(eq(agrohubPhotos.id, photoId));
      await db.delete(agrohubOccurrences).where(eq(agrohubOccurrences.id, occurrenceId));
      rmSync(outsidePath, { force: true });
    }
  });

  it("enforces mutation capabilities independently from trash visibility", async () => {
    const schema = await import("../drizzle/schema");
    await db.insert(schema.agrohubUsers).values({ id: adminId, name: admin.name, email: admin.email, passwordHash: "test", role: "admin", farmId });
    await db.insert(schema.agrohubMemberships).values({ userId: adminId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    const required = {
      field: "fields.create", occurrence: "occurrences.create", photo: "occurrences.create", reference: "library.create",
      treatment: "treatments.plan", finance: "finance.update", season: "seasons.update", harvest: "harvests.update", task: "tasks.create",
    } as const;
    await db.insert(schema.agrohubUserPermissions).values([
      { id: randomUUID(), farmId, userId: adminId, capability: "team.manage", allowed: true, changedBy: ownerId },
      ...Object.values(required).filter((capability, index, all) => all.indexOf(capability) === index).map(capability => ({ id: randomUUID(), farmId, userId: adminId, capability, allowed: false, changedBy: ownerId })),
    ]);
    const manager = callerFor(admin);
    for (const type of Object.keys(required) as (keyof typeof required)[]) {
      await expect(manager.trash.remove({ type, id: randomUUID(), mutationId: randomUUID() })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(manager.trash.restore({ type, id: randomUUID(), mutationId: randomUUID() })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }

    const hiddenFieldId = randomUUID();
    await db.insert(schema.agrohubFields).values({ id: hiddenFieldId, workspaceId: farmId, farmId, name: "Talhão protegido", areaHectares: 1, crop: "Soja", coordinates: [[-20, -50], [-20, -49], [-19, -49]] });
    await callerFor(owner).trash.remove({ type: "field", id: hiddenFieldId, mutationId: randomUUID() });
    expect(await manager.trash.list()).toContainEqual(expect.objectContaining({ type: "field", id: hiddenFieldId }));
  });

  it("rechecks manager membership and capabilities before trash writes", async () => {
    const schema = await import("../drizzle/schema");
    await db.insert(schema.agrohubUsers).values({ id: adminId, name: admin.name, email: admin.email, passwordHash: "test", role: "admin", farmId, workspaceId: farmId }).onConflictDoNothing();
    await db.insert(schema.agrohubMemberships).values({ userId: adminId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    const capabilityKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    for (const capability of ["team.manage", "tasks.create"] as const) {
      await db.insert(schema.agrohubUserPermissions).values({
        id: randomUUID(), workspaceId: farmId, farmId, userId: adminId, capability, allowed: true, changedBy: ownerId,
      }).onConflictDoUpdate({ target: capabilityKey, set: { allowed: true, workspaceId: farmId } });
    }
    const targetTaskId = randomUUID();
    await callerFor(owner).tasks.create({ id: targetTaskId, fieldId, assignedTo: workerId, title: "Tarefa para lixeira", description: null, dueAt: null });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, farmId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(admin).trash.remove({ type: "task", id: targetTaskId, mutationId: randomUUID() }))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
      const [task] = await db.select().from(schema.agrohubTasks).where(eq(schema.agrohubTasks.id, targetTaskId));
      expect(task?.deletedAt).toBeNull();
      expect(await db.select().from(schema.agrohubAudit).where(and(eq(schema.agrohubAudit.entityType, "task"), eq(schema.agrohubAudit.entityId, targetTaskId))))
        .toMatchObject([{ action: "created" }]);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: adminId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not return trash entries after the manager membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const targetFieldId = randomUUID();
    await db.insert(schema.agrohubFields).values({
      id: targetFieldId, workspaceId: farmId, farmId, name: "Talhão tombstonado confidencial", areaHectares: 1, crop: "Soja",
      coordinates: [[-20, -50], [-20, -49], [-19, -49]], deletedAt: new Date(),
    });
    const originalTransaction = db.transaction.bind(db);
    const revokeBeforeTrashRead = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).trash.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [field] = await db.select().from(schema.agrohubFields).where(eq(schema.agrohubFields.id, targetFieldId));
      expect(field?.deletedAt).toBeInstanceOf(Date);
    } finally {
      revokeBeforeTrashRead.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
      await db.delete(schema.agrohubFields).where(eq(schema.agrohubFields.id, targetFieldId));
    }
  });

  it("rechecks field dependents inside the trash transaction", async () => {
    const schema = await import("../drizzle/schema");
    const targetFieldId = randomUUID(); const dependentTaskId = randomUUID();
    await db.insert(schema.agrohubFields).values({
      id: targetFieldId, workspaceId: farmId, farmId, name: "Talhão com dependente concorrente", areaHectares: 1, crop: "Soja",
      coordinates: [[-20, -50], [-20, -49], [-19, -49]],
    });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.insert(schema.agrohubTasks).values({
          id: dependentTaskId, workspaceId: farmId, farmId, fieldId: targetFieldId, createdBy: ownerId,
          title: "Dependente criado na corrida",
        }).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).trash.remove({ type: "field", id: targetFieldId, mutationId: randomUUID() }))
        .rejects.toMatchObject({ code: "CONFLICT" });
      const [field] = await db.select().from(schema.agrohubFields).where(eq(schema.agrohubFields.id, targetFieldId));
      const [task] = await db.select().from(schema.agrohubTasks).where(eq(schema.agrohubTasks.id, dependentTaskId));
      expect(field?.deletedAt).toBeNull();
      expect(task?.deletedAt).toBeNull();
      expect(await db.select().from(schema.agrohubAudit).where(and(eq(schema.agrohubAudit.entityType, "field"), eq(schema.agrohubAudit.entityId, targetFieldId))))
        .toEqual([]);
    } finally {
      transactionSpy.mockRestore();
    }
  });

  it("does not create a farm after the manager membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const farmsBefore = await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.workspaceId, farmId));
    const auditsBefore = await db.select().from(schema.agrohubAudit).where(and(eq(schema.agrohubAudit.entityType, "farm"), eq(schema.agrohubAudit.action, "created")));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).workspace.createFarm({ name: "Fazenda na corrida", region: null }))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.workspaceId, farmId))).toHaveLength(farmsBefore.length);
      expect(await db.select().from(schema.agrohubAudit).where(and(eq(schema.agrohubAudit.entityType, "farm"), eq(schema.agrohubAudit.action, "created"))))
        .toEqual(auditsBefore);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not create a farm after farms.read or farms.create is revoked before commit", async () => {
    const schema = await import("../drizzle/schema");
    const syntheticAdminId = randomUUID();
    const farmName = `Fazenda após revogação ${syntheticAdminId}`;
    await db.insert(schema.agrohubUsers).values({
      id: syntheticAdminId, name: "Admin de fixture", email: `${syntheticAdminId}@example.test`,
      passwordHash: "test-only", role: "admin", active: true, workspaceId: farmId, farmId,
    });
    await db.insert(schema.agrohubMemberships).values({
      userId: syntheticAdminId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId,
    }).onConflictDoUpdate({
      target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
      set: { role: "admin", defaultFarmId: farmId },
    });
    await db.insert(schema.agrohubUserPermissions).values([
      { id: randomUUID(), workspaceId: farmId, farmId, userId: syntheticAdminId, capability: "farms.read", allowed: true, changedBy: ownerId },
      { id: randomUUID(), workspaceId: farmId, farmId, userId: syntheticAdminId, capability: "farms.create", allowed: true, changedBy: ownerId },
    ]);
    const syntheticAdmin = { ...admin, id: syntheticAdminId, email: `${syntheticAdminId}@example.test` };
    const originalTransaction = db.transaction.bind(db);
    try {
      for (const capability of ["farms.read", "farms.create"] as const) {
        for (const allowedCapability of ["farms.read", "farms.create"] as const) {
          await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
            eq(schema.agrohubUserPermissions.userId, syntheticAdminId), eq(schema.agrohubUserPermissions.farmId, farmId),
            eq(schema.agrohubUserPermissions.capability, allowedCapability),
          ));
        }
        const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
          originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
            eq(schema.agrohubUserPermissions.userId, syntheticAdminId),
            eq(schema.agrohubUserPermissions.farmId, farmId),
            eq(schema.agrohubUserPermissions.capability, capability),
          )).run());
          return originalTransaction(callback as never, config as never);
        }) as typeof db.transaction);
        try {
          const result = await callerFor(syntheticAdmin).workspace.createFarm({ name: farmName, region: null }).then(() => null, error => error);
          expect(result).toMatchObject({ code: "FORBIDDEN" });
          expect(await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.name, farmName))).toEqual([]);
          expect(await db.select().from(schema.agrohubAudit).where(and(
            eq(schema.agrohubAudit.entityType, "farm"), eq(schema.agrohubAudit.action, "created"), eq(schema.agrohubAudit.userId, syntheticAdminId),
          ))).toEqual([]);
        } finally {
          transactionSpy.mockRestore();
          await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
            eq(schema.agrohubUserPermissions.userId, syntheticAdminId), eq(schema.agrohubUserPermissions.farmId, farmId),
            eq(schema.agrohubUserPermissions.capability, capability),
          ));
        }
      }
    } finally {
      const [createdFarm] = await db.select({ id: schema.agrohubFarms.id }).from(schema.agrohubFarms).where(eq(schema.agrohubFarms.name, farmName));
      if (createdFarm) await db.delete(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, createdFarm.id));
      await db.delete(schema.agrohubAudit).where(eq(schema.agrohubAudit.userId, syntheticAdminId));
      await db.delete(schema.agrohubUserPermissions).where(eq(schema.agrohubUserPermissions.userId, syntheticAdminId));
      await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, syntheticAdminId));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, syntheticAdminId));
    }
  });

  it("does not create a field after the membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).fields.create({
        id, name: "Talhão criado após revogação", areaHectares: 2, crop: "Soja", coordinates: [[-20, -50], [-20, -49], [-19, -49]],
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubFields).where(eq(schema.agrohubFields.id, id))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not create a task after the manager membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).tasks.create({
        id, fieldId, assignedTo: null, title: "Tarefa após revogação", description: null, dueAt: null,
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubTasks).where(eq(schema.agrohubTasks.id, id))).toEqual([]);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "created"),
      ))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not create a task after farms.read or tasks.create is revoked before commit", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    const manager = callerFor(replayAdmin);

    for (const capability of ["farms.read", "tasks.create"] as const) {
      const permissionWhere = and(
        eq(schema.agrohubUserPermissions.farmId, farmId), eq(schema.agrohubUserPermissions.userId, replayAdminId),
        eq(schema.agrohubUserPermissions.capability, capability),
      );
      const previousOverrides = await db.select().from(schema.agrohubUserPermissions).where(permissionWhere);
      await db.delete(schema.agrohubUserPermissions).where(permissionWhere);
      await db.insert(schema.agrohubUserPermissions).values({
        id: randomUUID(), workspaceId: farmId, farmId, userId: replayAdminId, capability, allowed: true, changedBy: ownerId,
      });

      const originalTransaction = db.transaction.bind(db);
      const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
        originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(permissionWhere).run());
        return originalTransaction(callback as never, config as never);
      }) as typeof db.transaction);
      try {
        await expect(manager.tasks.create({
          id, fieldId, assignedTo: workerId, title: "Tarefa após revogação", description: null, dueAt: null,
        }), `${capability} revoked after preflight`).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await db.select().from(schema.agrohubTasks).where(eq(schema.agrohubTasks.id, id))).toEqual([]);
        expect(await db.select().from(schema.agrohubAudit).where(and(
          eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "created"),
        ))).toEqual([]);
      } finally {
        transactionSpy.mockRestore();
        await db.delete(schema.agrohubUserPermissions).where(permissionWhere);
        if (previousOverrides.length) await db.insert(schema.agrohubUserPermissions).values(previousOverrides);
        await db.delete(schema.agrohubAudit).where(eq(schema.agrohubAudit.entityId, id));
        await db.delete(schema.agrohubTasks).where(eq(schema.agrohubTasks.id, id));
      }
    }
  });

  it("does not update a task after the manager membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    await db.insert(schema.agrohubTasks).values({
      id, workspaceId: farmId, farmId, fieldId, assignedTo: null, createdBy: ownerId,
      title: "Tarefa original", description: null, dueAt: null, status: "open",
    });
    const [before] = await db.select().from(schema.agrohubTasks).where(eq(schema.agrohubTasks.id, id));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).tasks.update({
        id, mutationId: randomUUID(), expectedUpdatedAt: before!.updatedAt.toISOString(), fieldId, assignedTo: null,
        title: "Alteração após revogação", description: null, dueAt: null, status: "open",
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [unchanged] = await db.select().from(schema.agrohubTasks).where(eq(schema.agrohubTasks.id, id));
      expect(unchanged?.title).toBe("Tarefa original");
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "updated"),
      ))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not save a library reference after the manager membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).library.create({
        id, title: "Referência após revogação", scientificName: "Espécie sintética", culture: "Soja", description: "Conteúdo de teste",
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubReferences).where(eq(schema.agrohubReferences.id, id))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not save a library reference after either required capability is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const managerId = randomUUID();
    const manager = { ...admin, id: managerId, email: `manager-${managerId}@example.test` };
    const permissionKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    await db.insert(schema.agrohubUsers).values({
      id: managerId, name: manager.name, email: manager.email, passwordHash: "test-only-hash", role: "admin", farmId, workspaceId: farmId,
    });
    await db.insert(schema.agrohubMemberships).values({
      userId: managerId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId,
    }).onConflictDoNothing();

    try {
      for (const capability of ["farms.read", "library.create"] as const) {
        await db.insert(schema.agrohubUserPermissions).values(["farms.read", "library.create"].map(required => ({
          id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability: required, allowed: true, changedBy: ownerId,
        }))).onConflictDoUpdate({ target: permissionKey, set: { allowed: true, changedBy: ownerId } });

        const id = randomUUID();
        const originalTransaction = db.transaction.bind(db);
        const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
          originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
            id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability, allowed: false, changedBy: ownerId,
          }).onConflictDoUpdate({ target: permissionKey, set: { allowed: false, changedBy: ownerId } }).run());
          return originalTransaction(callback as never, config as never);
        }) as typeof db.transaction);

        try {
          await expect(callerFor(manager).library.create({
            id, title: "Referência após revogação", culture: "Soja", description: "Conteúdo sintético",
          })).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(await db.select().from(schema.agrohubReferences).where(eq(schema.agrohubReferences.id, id))).toEqual([]);
        } finally {
          transactionSpy.mockRestore();
        }
      }
    } finally {
      await db.delete(schema.agrohubReferences).where(eq(schema.agrohubReferences.userId, managerId));
      await db.delete(schema.agrohubUserPermissions).where(eq(schema.agrohubUserPermissions.userId, managerId));
      await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, managerId));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, managerId));
    }
  });

  it("does not return library references after the owner membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    await db.insert(schema.agrohubReferences).values({
      id, workspaceId: farmId, userId: ownerId, title: "Referência após revogação", culture: "Soja", description: "Conteúdo sintético",
    });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).library.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
      await db.delete(schema.agrohubReferences).where(eq(schema.agrohubReferences.id, id));
    }
  });

  it("does not reveal a private reference ID owned by another workspace member", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    await db.insert(schema.agrohubReferences).values({
      id, workspaceId: farmId, userId: replayAdminId, title: "Referência privada",
      culture: "Soja", description: "Conteúdo sintético privado",
    });

    await expect(callerFor(owner).library.create({
      id, title: "Referência local", culture: "Milho", description: "Conteúdo local",
    })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await callerFor(owner).library.list()).not.toContainEqual(expect.objectContaining({ id }));
  });

  it("hides unreadable trash entries while allowing separately authorized restoration", async () => {
    const schema = await import("../drizzle/schema");
    const hiddenFieldId = randomUUID();
    const deletedAt = new Date();
    const permissionKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    for (const [capability, allowed] of [["team.manage", true], ["fields.create", true], ["fields.read", false]] as const) {
      await db.insert(schema.agrohubUserPermissions).values({
        id: randomUUID(), workspaceId: farmId, farmId, userId: adminId, capability, allowed, changedBy: ownerId,
      }).onConflictDoUpdate({ target: permissionKey, set: { allowed } });
    }
    await db.insert(schema.agrohubFields).values({
      id: hiddenFieldId, workspaceId: farmId, farmId, name: "Talhão confidencial", areaHectares: 1, crop: "Soja",
      coordinates: [[-20, -50], [-20, -49], [-19, -49]], deletedAt,
    });

    const manager = callerFor(admin);
    expect(await manager.trash.list()).not.toContainEqual(expect.objectContaining({ type: "field", id: hiddenFieldId, label: "Talhão confidencial" }));
    await expect(manager.trash.restore({ type: "field", id: hiddenFieldId, mutationId: randomUUID() })).resolves.toMatchObject({ success: true });
    const [field] = await db.select().from(schema.agrohubFields).where(eq(schema.agrohubFields.id, hiddenFieldId));
    expect(field?.deletedAt).toBeNull();
  });

  it("rechecks field assignment before accepting an occurrence replay with photos", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    const occurrence = {
      id, fieldId, severity: "medium" as const, phenology: "Vegetativo", symptoms: ["Clorose"],
      latitude: null, longitude: null, notes: "vistoria sintética", capturedAt: "2026-11-12T12:00:00.000Z", photos: [],
    };
    const operator = callerFor(worker);
    await operator.occurrences.create(occurrence);
    await db.delete(schema.agrohubAssignments).where(and(
      eq(schema.agrohubAssignments.userId, workerId), eq(schema.agrohubAssignments.fieldId, fieldId),
    ));
    try {
      await expect(operator.occurrences.create({ ...occurrence, photos: ["data:image/png;base64,iVBORw0KGgo="] }))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubPhotos).where(eq(schema.agrohubPhotos.occurrenceId, id))).toHaveLength(0);
    } finally {
      await db.insert(schema.agrohubAssignments).values({ id: randomUUID(), userId: workerId, fieldId, assignedBy: ownerId });
    }
  });

  it("syncs an occurrence photo to its valid field idempotently", async () => {
    const schema = await import("../drizzle/schema");
    const media = await import("./local-media");
    const id = randomUUID();
    const imageBytes = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
    const input = {
      id, fieldId, severity: "medium" as const, phenology: "Vegetativo", symptoms: ["Clorose"],
      latitude: null, longitude: null, notes: "vistoria sintética com foto", capturedAt: "2026-11-17T12:00:00.000Z",
      photos: [`data:image/jpeg;base64,${imageBytes.toString("base64")}`], documents: [],
    };

    try {
      const saved = await callerFor(owner).occurrences.create(input);
      expect(saved).toMatchObject({ id, fieldId, syncStatus: "synced" });
      const [occurrence] = await db.select().from(schema.agrohubOccurrences).where(eq(schema.agrohubOccurrences.id, id));
      const photos = await db.select().from(schema.agrohubPhotos).where(eq(schema.agrohubPhotos.occurrenceId, id));
      expect(occurrence?.fieldId).toBe(fieldId);
      expect(photos).toHaveLength(1);
      expect(photos[0]).toMatchObject({
        occurrenceId: id,
        sha256: createHash("sha256").update(imageBytes).digest("hex"),
      });
      expect(existsSync(join(process.env.AGROHUB_UPLOADS_DIR!, photos[0]!.objectKey))).toBe(true);

      await callerFor(owner).occurrences.create(input);
      expect(await db.select().from(schema.agrohubPhotos).where(eq(schema.agrohubPhotos.occurrenceId, id))).toHaveLength(1);
    } finally {
      const photos = await db.select().from(schema.agrohubPhotos).where(eq(schema.agrohubPhotos.occurrenceId, id));
      await media.removeLocalMediaFiles(photos.map(photo => photo.objectKey));
      await db.delete(schema.agrohubPhotos).where(eq(schema.agrohubPhotos.occurrenceId, id));
      await db.delete(schema.agrohubAudit).where(and(eq(schema.agrohubAudit.entityType, "occurrence"), eq(schema.agrohubAudit.entityId, id)));
      await db.delete(schema.agrohubOccurrences).where(eq(schema.agrohubOccurrences.id, id));
    }
  });

  it("stores a validated PDF privately, keeps retries idempotent, and purges it with its expired occurrence", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    const input = {
      id, fieldId, severity: "medium" as const, phenology: "Vegetativo", symptoms: ["Clorose"],
      latitude: null, longitude: null, notes: "vistoria com documento", capturedAt: "2026-11-12T12:00:00.000Z", photos: [],
      documents: [
        { displayName: "laudo.pdf", dataUrl: `data:application/pdf;base64,${Buffer.from("%PDF-1.7\\nfixture PDF").toString("base64")}` },
        { displayName: "laudo.pdf", dataUrl: `data:application/pdf;base64,${Buffer.from("%PDF-1.7\\nfixture PDF").toString("base64")}` },
      ],
    };
    const caller = callerFor(worker);
    const saved = await caller.occurrences.create(input);
    expect(saved.documents).toHaveLength(1);
    expect(saved.documents).toEqual([expect.objectContaining({ displayName: "laudo.pdf", url: expect.stringMatching(/^\/api\/documents\/[a-f0-9]{64}$/), sizeBytes: expect.any(Number) })]);
    const [record] = await db.select().from(schema.agrohubOccurrenceDocuments).where(eq(schema.agrohubOccurrenceDocuments.occurrenceId, id));
    expect(record?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(existsSync(join(process.env.AGROHUB_UPLOADS_DIR!, record!.objectKey))).toBe(true);
    expect((await caller.occurrences.list()).find(item => item.id === id)?.documents).toEqual([expect.objectContaining({
      id: saved.documents[0]!.id, displayName: "laudo.pdf", sizeBytes: expect.any(Number), sha256: expect.any(String),
      url: saved.documents[0]!.url,
    })]);

    const replay = await caller.occurrences.create(input);
    expect(replay.documents).toEqual(saved.documents);
    expect(await db.select().from(schema.agrohubOccurrenceDocuments).where(eq(schema.agrohubOccurrenceDocuments.occurrenceId, id))).toHaveLength(1);

    await db.update(schema.agrohubOccurrences).set({ deletedAt: new Date(Date.now() - TRASH_RETENTION_MS - 1) })
      .where(eq(schema.agrohubOccurrences.id, id));
    await callerFor(owner).trash.list();
    expect(existsSync(join(process.env.AGROHUB_UPLOADS_DIR!, record!.objectKey))).toBe(false);
    expect(await db.select().from(schema.agrohubOccurrenceDocuments).where(eq(schema.agrohubOccurrenceDocuments.occurrenceId, id))).toHaveLength(0);
    expect(await db.select().from(schema.agrohubOccurrences).where(eq(schema.agrohubOccurrences.id, id))).toHaveLength(0);
  });

  it("replaces an occurrence PDF idempotently and keeps the previous version restorable", async () => {
    const schema = await import("../drizzle/schema");
    const occurrenceId = randomUUID(); const mutationId = randomUUID();
    const base = {
      id: occurrenceId, fieldId, severity: "medium" as const, phenology: "Vegetativo", symptoms: ["Clorose"],
      latitude: null, longitude: null, notes: "vistoria sintética", capturedAt: "2026-11-15T12:00:00.000Z", photos: [],
      documents: [{ displayName: "laudo.pdf", dataUrl: `data:application/pdf;base64,${Buffer.from("%PDF-1.4\nversão antiga").toString("base64")}` }],
    };
    const original = await callerFor(worker).occurrences.create(base);
    const oldId = original.documents[0]!.id!;
    const replacementInput = {
      occurrenceId, documentId: oldId, mutationId,
      document: { displayName: "laudo-atualizado.pdf", dataUrl: `data:application/pdf;base64,${Buffer.from("%PDF-1.7\nversão nova").toString("base64")}` },
    };
    const manager = callerFor(owner);
    const replaced = await manager.occurrences.replaceDocument(replacementInput);
    expect(replaced).toMatchObject({
      replacedDocumentId: oldId, deletedAt: expect.any(Date), expiresAt: expect.any(Date),
      document: { id: expect.not.stringMatching(new RegExp(`^${oldId}$`)), displayName: "laudo-atualizado.pdf", url: expect.stringMatching(/^\/api\/documents\/[a-f0-9]{64}$/) },
    });
    const rowsAfterReplace = await db.select().from(schema.agrohubOccurrenceDocuments).where(eq(schema.agrohubOccurrenceDocuments.occurrenceId, occurrenceId));
    expect(rowsAfterReplace).toHaveLength(2);
    expect(rowsAfterReplace.find(row => row.id === oldId)?.deletedAt).toEqual(replaced.deletedAt);
    expect((await callerFor(worker).occurrences.list()).find(item => item.id === occurrenceId)?.documents).toEqual([replaced.document]);
    expect(await manager.trash.list()).toContainEqual(expect.objectContaining({ type: "document", id: oldId, restorable: true }));

    const replay = await manager.occurrences.replaceDocument(replacementInput);
    expect(replay).toEqual(replaced);
    expect(await db.select().from(schema.agrohubOccurrenceDocuments).where(eq(schema.agrohubOccurrenceDocuments.occurrenceId, occurrenceId))).toHaveLength(2);
    await manager.trash.restore({ type: "document", id: oldId, mutationId: randomUUID() });
    expect(await manager.trash.list()).not.toContainEqual(expect.objectContaining({ type: "document", id: oldId }));
    expect((await callerFor(worker).occurrences.list()).find(item => item.id === occurrenceId)?.documents).toHaveLength(2);
  });

  it("preserves the current PDF when the manager membership is revoked before replacement commits", async () => {
    const schema = await import("../drizzle/schema");
    const occurrenceId = randomUUID();
    const original = await callerFor(worker).occurrences.create({
      id: occurrenceId, fieldId, severity: "medium", phenology: "Vegetativo", symptoms: ["Clorose"],
      latitude: null, longitude: null, notes: "vistoria sintética", capturedAt: "2026-11-15T12:00:00.000Z", photos: [],
      documents: [{ displayName: "laudo.pdf", dataUrl: `data:application/pdf;base64,${Buffer.from("%PDF-1.4\nversão atual").toString("base64")}` }],
    });
    const oldId = original.documents[0]!.id!;
    const [before] = await db.select().from(schema.agrohubOccurrenceDocuments).where(eq(schema.agrohubOccurrenceDocuments.id, oldId));
    expect(before?.deletedAt).toBeNull();
    const replacementInput = {
      occurrenceId, documentId: oldId, mutationId: randomUUID(),
      document: { displayName: "laudo-substituto.pdf", dataUrl: `data:application/pdf;base64,${Buffer.from("%PDF-1.7\nsubstituto").toString("base64")}` },
    };
    const originalTransaction = db.transaction.bind(db);
    const revokeBeforeReplacementCommit = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).occurrences.replaceDocument(replacementInput)).rejects.toMatchObject({ code: "FORBIDDEN" });
      const rows = await db.select().from(schema.agrohubOccurrenceDocuments).where(eq(schema.agrohubOccurrenceDocuments.occurrenceId, occurrenceId));
      expect(rows).toEqual([before]);
      expect(existsSync(join(process.env.AGROHUB_UPLOADS_DIR!, before!.objectKey))).toBe(true);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, oldId), eq(schema.agrohubAudit.action, "replaced"),
      ))).toEqual([]);
    } finally {
      revokeBeforeReplacementCommit.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("preserves the current PDF after either replacement capability is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const managerId = randomUUID();
    const managerActor = { ...admin, id: managerId, email: `document-update-${managerId}@example.test` };
    const manager = callerFor(managerActor);
    const permissionKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    const occurrenceId = randomUUID();
    const created = await callerFor(owner).occurrences.create({
      id: occurrenceId, fieldId, severity: "medium", phenology: "Vegetativo", symptoms: ["Clorose"],
      latitude: null, longitude: null, notes: "vistoria sintética", capturedAt: "2026-11-15T12:00:00.000Z", photos: [],
      documents: [{ displayName: "laudo-original.pdf", dataUrl: `data:application/pdf;base64,${Buffer.from("%PDF-1.4\nPDF sintético original").toString("base64")}` }],
    });
    const oldId = created.documents[0]!.id!;
    const [before] = await db.select().from(schema.agrohubOccurrenceDocuments).where(eq(schema.agrohubOccurrenceDocuments.id, oldId));
    expect(before?.deletedAt).toBeNull();
    await db.insert(schema.agrohubUsers).values({ id: managerId, name: managerActor.name, email: managerActor.email, passwordHash: "test-only-hash", role: "admin", farmId, emailVerifiedAt: new Date() });
    await db.insert(schema.agrohubMemberships).values({ userId: managerId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();

    try {
      for (const capability of ["team.manage", "occurrences.create"] as const) {
        await db.insert(schema.agrohubUserPermissions).values(["team.manage", "occurrences.create"].map(required => ({
          id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability: required, allowed: true, changedBy: ownerId,
        }))).onConflictDoUpdate({ target: permissionKey, set: { allowed: true, changedBy: ownerId } });
        const originalTransaction = db.transaction.bind(db);
        const transactionSpy = vi.spyOn(db, "transaction").mockImplementation((async (callback: (tx: any) => unknown, config?: unknown) => {
          await originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
            id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability, allowed: false, changedBy: ownerId,
          }).onConflictDoUpdate({ target: permissionKey, set: { allowed: false, changedBy: ownerId } }).run());
          return originalTransaction(callback as never, config as never);
        }) as typeof db.transaction);

        try {
          await expect(manager.occurrences.replaceDocument({
            occurrenceId, documentId: oldId, mutationId: randomUUID(),
            document: { displayName: "laudo-substituto.pdf", dataUrl: `data:application/pdf;base64,${Buffer.from("%PDF-1.7\nPDF sintético substituto").toString("base64")}` },
          })).rejects.toMatchObject({ code: "FORBIDDEN" });
          const rows = await db.select().from(schema.agrohubOccurrenceDocuments).where(eq(schema.agrohubOccurrenceDocuments.occurrenceId, occurrenceId));
          expect(rows).toEqual([before]);
          expect(existsSync(join(process.env.AGROHUB_UPLOADS_DIR!, before!.objectKey))).toBe(true);
          expect(await db.select().from(schema.agrohubAudit).where(and(
            eq(schema.agrohubAudit.entityId, oldId), eq(schema.agrohubAudit.action, "replaced"),
          ))).toEqual([]);
        } finally {
          transactionSpy.mockRestore();
        }
      }
    } finally {
      await db.delete(schema.agrohubAudit).where(inArray(schema.agrohubAudit.entityId, [occurrenceId, oldId]));
      await db.delete(schema.agrohubOccurrenceDocuments).where(eq(schema.agrohubOccurrenceDocuments.occurrenceId, occurrenceId));
      await db.delete(schema.agrohubOccurrences).where(eq(schema.agrohubOccurrences.id, occurrenceId));
      await db.delete(schema.agrohubUserPermissions).where(eq(schema.agrohubUserPermissions.userId, managerId));
      await db.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, managerId), eq(schema.agrohubMemberships.workspaceId, farmId),
      ));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, managerId));
    }
  });

  it("reports AI readiness through the authenticated status route without provider calls", async () => {
    const previousEnabled = process.env.AGROHUB_REMOTE_AI_ENABLED;
    const previousKey = process.env.GROQ_API_KEY;
    const previousKeyFile = process.env.GROQ_API_KEY_FILE;
    process.env.AGROHUB_REMOTE_AI_ENABLED = "true";
    process.env.GROQ_API_KEY = "synthetic-test-key";
    process.env.GROQ_API_KEY_FILE = "";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network calls are blocked in this test."));
    try {
      const status = await callerFor(owner).assistant.status();
      expect(status).toMatchObject({
        enabled: true,
        secretConfigured: true,
        textAvailable: true,
        visionAvailable: true,
        provider: "Groq",
        providerReachability: "not-checked",
      });
      expect(status).not.toHaveProperty("apiKey");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      if (previousEnabled === undefined) delete process.env.AGROHUB_REMOTE_AI_ENABLED;
      else process.env.AGROHUB_REMOTE_AI_ENABLED = previousEnabled;
      if (previousKey === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = previousKey;
      if (previousKeyFile === undefined) delete process.env.GROQ_API_KEY_FILE;
      else process.env.GROQ_API_KEY_FILE = previousKeyFile;
    }
  });

  it("does not expose AI readiness when assistant.use is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const permissionId = randomUUID();
    await db.insert(schema.agrohubUserPermissions).values({
      id: permissionId,
      workspaceId: farmId,
      farmId,
      userId: workerId,
      capability: "assistant.use",
      allowed: false,
      changedBy: ownerId,
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network calls are blocked in this test."));
    try {
      await expect(callerFor(worker).assistant.status()).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      await db.delete(schema.agrohubUserPermissions).where(eq(schema.agrohubUserPermissions.id, permissionId));
    }
  });

  it("keeps assistant tRPC routes cost-gated even when a key exists", async () => {
    const previousKey = process.env.GROQ_API_KEY;
    process.env.GROQ_API_KEY = "synthetic-test-key";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network calls are blocked in this test."));
    try {
      await expect(callerFor(worker).assistant.chat({ messages: [{ role: "user", content: "Sintoma sintético" }] }))
        .rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("R$ 0,00") });
      await expect(callerFor(worker).assistant.diagnose({
        imageDataUrl: "data:image/png;base64,aW1hZ2VtIHNpbmnDqXRpY2E=", context: "fixture sintética",
      })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("R$ 0,00") });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      if (previousKey === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = previousKey;
    }
  });

  it("enforces the installation-wide PDF budget while allowing idempotent retries", async () => {
    const schema = await import("../drizzle/schema");
    const documents = await import("./local-documents");
    const originalLimit = process.env.AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES;
    const pdfBytes = Buffer.from("%PDF-1.4\nX");
    const dataUrl = `data:application/pdf;base64,${pdfBytes.toString("base64")}`;
    const firstId = randomUUID(); const secondId = randomUUID(); const thirdId = randomUUID();
    const base = {
      fieldId, severity: "medium" as const, phenology: "Vegetativo", symptoms: ["Clorose"], latitude: null,
      longitude: null, notes: "PDF sintético", capturedAt: "2026-11-12T12:00:00.000Z", photos: [],
      documents: [{ displayName: "laudo.pdf", dataUrl }],
    };
    try {
      const existingRows = await db.select({ sizeBytes: schema.agrohubOccurrenceDocuments.sizeBytes })
        .from(schema.agrohubOccurrenceDocuments);
      const usedBytes = existingRows.reduce((total, row) => total + row.sizeBytes, 0);
      process.env.AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES = String(usedBytes + pdfBytes.length);
      const caller = callerFor(owner);
      const first = await caller.occurrences.create({ ...base, id: firstId });

      process.env.AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES = String(usedBytes + pdfBytes.length - 1);
      await expect(caller.occurrences.create({ ...base, id: firstId })).resolves.toMatchObject({ id: firstId });
      process.env.AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES = String(usedBytes + pdfBytes.length * 2);
      const concurrentResults = await Promise.allSettled([
        caller.occurrences.create({ ...base, id: secondId }), caller.occurrences.create({ ...base, id: thirdId }),
      ]);

      expect(first.documents).toHaveLength(1);
      expect(concurrentResults.filter(result => result.status === "fulfilled")).toHaveLength(1);
      expect(concurrentResults.filter(result => result.status === "rejected")).toHaveLength(1);
      const rejectedIndex = concurrentResults.findIndex(result => result.status === "rejected");
      const rejectedId = rejectedIndex === 0 ? secondId : thirdId;
      const rejected = concurrentResults[rejectedIndex];
      expect(rejected?.status === "rejected" && rejected.reason).toMatchObject({
        code: "BAD_REQUEST", message: expect.stringContaining("limite agregado"),
      });
      expect(await db.select().from(schema.agrohubOccurrenceDocuments).where(eq(schema.agrohubOccurrenceDocuments.occurrenceId, rejectedId))).toHaveLength(0);
      expect(await db.select().from(schema.agrohubOccurrences).where(eq(schema.agrohubOccurrences.id, rejectedId))).toHaveLength(0);
      const rejectedDocument = documents.describeOccurrenceDocument(rejectedId, base.documents[0]!);
      expect(existsSync(join(process.env.AGROHUB_UPLOADS_DIR!, rejectedDocument.objectKey))).toBe(false);
    } finally {
      if (originalLimit === undefined) delete process.env.AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES;
      else process.env.AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES = originalLimit;
    }
  });

  it("rejects an invalid occurrence PDF before persisting document metadata or files", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    const input = {
      id, fieldId, severity: "medium" as const, phenology: "Vegetativo", symptoms: ["Clorose"],
      latitude: null, longitude: null, notes: "documento sintético inválido", capturedAt: "2026-11-12T12:00:00.000Z", photos: [],
      documents: [{ displayName: "laudo.pdf", dataUrl: `data:application/pdf;base64,${Buffer.from("not a PDF").toString("base64")}` }],
    };
    await expect(callerFor(worker).occurrences.create(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await db.select().from(schema.agrohubOccurrenceDocuments).where(eq(schema.agrohubOccurrenceDocuments.occurrenceId, id))).toHaveLength(0);
    expect(await db.select().from(schema.agrohubOccurrences).where(eq(schema.agrohubOccurrences.id, id))).toHaveLength(0);
    expect(existsSync(join(process.env.AGROHUB_UPLOADS_DIR!, "occurrence-documents", id))).toBe(false);
  });

  it("does not reveal another member's occurrence ID during create replay", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID(); const capturedAt = new Date("2026-11-12T12:00:00.000Z");
    await db.insert(schema.agrohubOccurrences).values({
      id, workspaceId: farmId, farmId, fieldId, userId: workerId, severity: "medium", phenology: "Vegetativo",
      symptoms: ["Clorose"], latitude: null, longitude: null, notes: "vistoria privada", capturedAt, resolved: false,
    });

    try {
      await expect(callerFor(owner).occurrences.create({
        id, fieldId, severity: "medium", phenology: "Vegetativo", symptoms: ["Clorose"], latitude: null,
        longitude: null, notes: "vistoria privada", capturedAt: capturedAt.toISOString(), photos: [],
      })).rejects.toMatchObject({ code: "NOT_FOUND" });
    } finally {
      await db.delete(schema.agrohubOccurrences).where(eq(schema.agrohubOccurrences.id, id));
    }
  });

  it("does not create an occurrence or persist a photo after manager membership revocation", async () => {
    const schema = await import("../drizzle/schema");
    const occurrenceId = randomUUID();
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).occurrences.create({
        id: occurrenceId, fieldId, severity: "medium", phenology: "Vegetativo", symptoms: ["Clorose"],
        latitude: null, longitude: null, notes: "vistoria de corrida", capturedAt: "2026-11-13T12:00:00.000Z", photos: [],
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubOccurrences).where(eq(schema.agrohubOccurrences.id, occurrenceId))).toEqual([]);
      expect(await db.select().from(schema.agrohubAudit).where(eq(schema.agrohubAudit.entityId, occurrenceId))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not create an occurrence after either required capability is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const managerId = randomUUID();
    const manager = { ...admin, id: managerId, email: `manager-${managerId}@example.test` };
    const permissionKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    const occurrenceIds: string[] = [];
    await db.insert(schema.agrohubUsers).values({
      id: managerId, name: manager.name, email: manager.email, passwordHash: "test-only-hash", role: "admin", farmId, workspaceId: farmId,
    });
    await db.insert(schema.agrohubMemberships).values({
      userId: managerId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId,
    }).onConflictDoNothing();

    try {
      for (const capability of ["farms.read", "occurrences.create"] as const) {
        await db.insert(schema.agrohubUserPermissions).values(["farms.read", "occurrences.create"].map(required => ({
          id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability: required, allowed: true, changedBy: ownerId,
        }))).onConflictDoUpdate({ target: permissionKey, set: { allowed: true, changedBy: ownerId } });

        const id = randomUUID();
        occurrenceIds.push(id);
        const originalTransaction = db.transaction.bind(db);
        const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
          originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
            id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability, allowed: false, changedBy: ownerId,
          }).onConflictDoUpdate({ target: permissionKey, set: { allowed: false, changedBy: ownerId } }).run());
          return originalTransaction(callback as never, config as never);
        }) as typeof db.transaction);

        try {
          await expect(callerFor(manager).occurrences.create({
            id, fieldId, severity: "medium", phenology: "Vegetativo", symptoms: ["Clorose"], latitude: null, longitude: null,
            notes: "vistoria após revogação", capturedAt: "2026-11-13T12:00:00.000Z", photos: [], documents: [],
          })).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(await db.select().from(schema.agrohubOccurrences).where(eq(schema.agrohubOccurrences.id, id))).toEqual([]);
          expect(await db.select().from(schema.agrohubAudit).where(and(
            eq(schema.agrohubAudit.entityType, "occurrence"), eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "created"),
          ))).toEqual([]);
          expect(await db.select().from(schema.agrohubPhotos).where(eq(schema.agrohubPhotos.occurrenceId, id))).toEqual([]);
          expect(await db.select().from(schema.agrohubOccurrenceDocuments).where(eq(schema.agrohubOccurrenceDocuments.occurrenceId, id))).toEqual([]);
        } finally {
          transactionSpy.mockRestore();
        }
      }
    } finally {
      await db.delete(schema.agrohubPhotos).where(inArray(schema.agrohubPhotos.occurrenceId, occurrenceIds));
      await db.delete(schema.agrohubOccurrenceDocuments).where(inArray(schema.agrohubOccurrenceDocuments.occurrenceId, occurrenceIds));
      await db.delete(schema.agrohubAudit).where(eq(schema.agrohubAudit.userId, managerId));
      await db.delete(schema.agrohubOccurrences).where(inArray(schema.agrohubOccurrences.id, occurrenceIds));
      await db.delete(schema.agrohubUserPermissions).where(eq(schema.agrohubUserPermissions.userId, managerId));
      await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, managerId));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, managerId));
    }
  });

  it("rolls back an occurrence photo file when the database transaction rejects it", async () => {
    const schema = await import("../drizzle/schema");
    const occurrenceId = randomUUID();
    const capturedAt = "2026-11-13T12:00:00.000Z";
    await db.insert(schema.agrohubOccurrences).values({
      id: occurrenceId, workspaceId: farmId, farmId, fieldId, userId: ownerId, severity: "medium", phenology: "Vegetativo",
      symptoms: ["Clorose"], latitude: null, longitude: null, notes: "vistoria com limite de fotos", capturedAt: new Date(capturedAt), resolved: false,
    });
    await db.insert(schema.agrohubPhotos).values(Array.from({ length: 5 }, (_, index) => ({
      id: `existing-photo-${occurrenceId}-${index}`, workspaceId: farmId, occurrenceId,
      objectKey: `occurrences/${occurrenceId}/missing-${index}.png`, sha256: `sha-${index}`,
    })));

    await expect(callerFor(owner).occurrences.create({
      id: occurrenceId, fieldId, severity: "medium", phenology: "Vegetativo", symptoms: ["Clorose"],
      latitude: null, longitude: null, notes: "vistoria com limite de fotos", capturedAt,
      photos: ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/2R8AAAAASUVORK5CYII="],
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(await db.select().from(schema.agrohubPhotos).where(eq(schema.agrohubPhotos.occurrenceId, occurrenceId))).toHaveLength(5);
    const photoDirectory = join(process.env.AGROHUB_UPLOADS_DIR!, "occurrences", occurrenceId);
    expect(readdirSync(photoDirectory)).toEqual([]);
  });

  it("does not resolve an occurrence after the manager membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const occurrenceId = randomUUID();
    await db.insert(schema.agrohubOccurrences).values({
      id: occurrenceId, workspaceId: farmId, farmId, fieldId, userId: ownerId, severity: "high", phenology: "Vegetativo",
      symptoms: ["Clorose"], latitude: null, longitude: null, notes: "ocorrência sintética", capturedAt: new Date(), resolved: false,
    });
    const auditsBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityId, occurrenceId), eq(schema.agrohubAudit.action, "resolved"),
    ));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).occurrences.resolve({ id: occurrenceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [unchanged] = await db.select().from(schema.agrohubOccurrences).where(eq(schema.agrohubOccurrences.id, occurrenceId));
      expect(unchanged.resolved).toBe(false);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, occurrenceId), eq(schema.agrohubAudit.action, "resolved"),
      ))).toEqual(auditsBefore);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not resolve an occurrence after either required capability is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const managerId = randomUUID();
    const manager = { ...admin, id: managerId, email: `manager-${managerId}@example.test` };
    const permissionKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    const occurrenceIds: string[] = [];
    await db.insert(schema.agrohubUsers).values({
      id: managerId, name: manager.name, email: manager.email, passwordHash: "test-only-hash", role: "admin", farmId, workspaceId: farmId,
    });
    await db.insert(schema.agrohubMemberships).values({
      userId: managerId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId,
    }).onConflictDoNothing();

    try {
      for (const capability of ["farms.read", "occurrences.resolve"] as const) {
        await db.insert(schema.agrohubUserPermissions).values(["farms.read", "occurrences.resolve"].map(required => ({
          id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability: required, allowed: true, changedBy: ownerId,
        }))).onConflictDoUpdate({ target: permissionKey, set: { allowed: true, changedBy: ownerId } });

        const occurrenceId = randomUUID();
        occurrenceIds.push(occurrenceId);
        await db.insert(schema.agrohubOccurrences).values({
          id: occurrenceId, workspaceId: farmId, farmId, fieldId, userId: managerId, severity: "high", phenology: "Vegetativo",
          symptoms: ["Clorose"], latitude: null, longitude: null, notes: "ocorrência após revogação", capturedAt: new Date(), resolved: false,
        });
        const originalTransaction = db.transaction.bind(db);
        const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
          originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
            id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability, allowed: false, changedBy: ownerId,
          }).onConflictDoUpdate({ target: permissionKey, set: { allowed: false, changedBy: ownerId } }).run());
          return originalTransaction(callback as never, config as never);
        }) as typeof db.transaction);

        try {
          await expect(callerFor(manager).occurrences.resolve({ id: occurrenceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
          const [unchanged] = await db.select().from(schema.agrohubOccurrences).where(eq(schema.agrohubOccurrences.id, occurrenceId));
          expect(unchanged?.resolved).toBe(false);
          expect(await db.select().from(schema.agrohubAudit).where(and(
            eq(schema.agrohubAudit.entityType, "occurrence"), eq(schema.agrohubAudit.entityId, occurrenceId), eq(schema.agrohubAudit.action, "resolved"),
          ))).toEqual([]);
        } finally {
          transactionSpy.mockRestore();
        }
      }
    } finally {
      await db.delete(schema.agrohubAudit).where(eq(schema.agrohubAudit.userId, managerId));
      await db.delete(schema.agrohubOccurrences).where(inArray(schema.agrohubOccurrences.id, occurrenceIds));
      await db.delete(schema.agrohubUserPermissions).where(eq(schema.agrohubUserPermissions.userId, managerId));
      await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, managerId));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, managerId));
    }
  });

  it("does not reveal an occurrence on a field the operator cannot access", async () => {
    const schema = await import("../drizzle/schema");
    const unassignedFieldId = randomUUID();
    const occurrenceId = randomUUID();
    await db.insert(schema.agrohubFields).values({
      id: unassignedFieldId, workspaceId: farmId, farmId, name: "Talhão reservado", areaHectares: 3, crop: "Milho",
      coordinates: [[-20, -50], [-20, -49], [-19, -49]],
    });
    await db.insert(schema.agrohubOccurrences).values({
      id: occurrenceId, workspaceId: farmId, farmId, fieldId: unassignedFieldId, userId: ownerId,
      severity: "high", phenology: "Vegetativo", symptoms: ["Clorose"], latitude: null, longitude: null,
      notes: "ocorrência sintética não atribuída", capturedAt: new Date(), resolved: false,
    });
    await db.insert(schema.agrohubUserPermissions).values({
      id: randomUUID(), workspaceId: farmId, farmId, userId: workerId,
      capability: "occurrences.resolve", allowed: true, changedBy: ownerId,
    }).onConflictDoUpdate({
      target: [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability],
      set: { allowed: true },
    });

    await expect(callerFor(worker).occurrences.resolve({ id: occurrenceId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const [unchanged] = await db.select().from(schema.agrohubOccurrences).where(eq(schema.agrohubOccurrences.id, occurrenceId));
    expect(unchanged.resolved).toBe(false);
  });

  it("does not plan a treatment after the manager membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    const auditsBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "planned"),
    ));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).treatments.plan({
        id, fieldId, occurrenceId: null, product: "Produto sintético", dosePerHectare: 1, volumeSpray: 100,
        deadline: "2026-11-20T12:00:00.000Z",
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubTreatments).where(eq(schema.agrohubTreatments.id, id))).toEqual([]);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "planned"),
      ))).toEqual(auditsBefore);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not execute a treatment after the owner's membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    await db.insert(schema.agrohubTreatments).values({
      id, workspaceId: farmId, farmId, fieldId, occurrenceId: null, product: "Produto sintético", dosePerHectare: 1,
      volumeSpray: 100, deadline: new Date("2026-11-20T12:00:00.000Z"), status: "planned", plannedBy: ownerId,
    });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).treatments.execute({
        id, weather: "Ensolarado", quantityUsed: 2, executedAt: "2026-11-14T12:00:00.000Z",
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [unchanged] = await db.select().from(schema.agrohubTreatments).where(eq(schema.agrohubTreatments.id, id));
      expect(unchanged.status).toBe("planned");
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "executed"),
      ))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("keeps private library references out of another member's trash scope", async () => {
    const schema = await import("../drizzle/schema");
    const referenceId = randomUUID(); const ownerReferenceId = randomUUID(); const deletedAt = new Date();
    await db.insert(schema.agrohubReferences).values({
      id: referenceId, workspaceId: farmId, userId: workerId, title: "Referência privada",
      culture: "Soja", description: "Conteúdo privado", deletedAt,
    });
    await db.insert(schema.agrohubReferences).values({
      id: ownerReferenceId, workspaceId: farmId, userId: ownerId, title: "Referência do titular",
      culture: "Milho", description: "Conteúdo próprio", deletedAt,
    });

    const manager = callerFor(owner);
    const trash = await manager.trash.list();
    expect(trash).not.toContainEqual(expect.objectContaining({ type: "reference", id: referenceId }));
    expect(trash).toContainEqual(expect.objectContaining({ type: "reference", id: ownerReferenceId }));
    await expect(manager.trash.remove({ type: "reference", id: referenceId, mutationId: randomUUID() }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(manager.trash.restore({ type: "reference", id: referenceId, mutationId: randomUUID() }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    const [reference] = await db.select().from(schema.agrohubReferences).where(eq(schema.agrohubReferences.id, referenceId));
    expect(reference?.deletedAt).toEqual(deletedAt);
  });

  it("binds the authenticated farm to its workspace and exposes only that workspace's farms", async () => {
    const scope = await callerFor(owner).workspace.current();
    expect(scope).toMatchObject({ id: farmId, farms: [{ id: farmId, name: "Fazenda" }] });
    await expect(callerFor({ ...owner, workspaceId: randomUUID() }).workspace.current()).rejects.toMatchObject({ code: "FORBIDDEN" });
    const { agrohubFields } = await import("../drizzle/schema");
    const field = await db.select().from(agrohubFields).where(eq(agrohubFields.id, fieldId));
    expect(field[0]?.workspaceId).toBe(farmId);
    const member = await callerFor(owner).team.invite({ farmId, email: "created@workspace.test", role: "user" });
    expect(member.emailSent).toBe(true);
    const invitedUser = await auth.acceptAgroInvitation({ token: invitationTokens.shift()!, name: "Operador criado", sector: "Campo", password: "SyntheticPass123!" }, { hostname: "localhost" } as never, { cookie: vi.fn() } as never);
    const { agrohubUsers } = await import("../drizzle/schema");
    const [createdUser] = await db.select().from(agrohubUsers).where(eq(agrohubUsers.id, invitedUser!.id));
    expect(createdUser).toMatchObject({ workspaceId: farmId, active: true });
    expect(createdUser.emailVerifiedAt).toBeInstanceOf(Date);
    const secondFarmBoundary: [number, number][] = [[-20, -50], [-20, -49.99], [-19.99, -49.99], [-19.99, -50]];
    const secondFarm = await callerFor(owner).workspace.createFarm({ name: "Outra fazenda sintética", region: null, coordinates: secondFarmBoundary });
    expect((await callerFor(owner).workspace.current()).farms.map(farm => farm.id)).toContain(secondFarm.id);
    expect((await callerFor(owner).workspace.current()).farms.find(farm => farm.id === secondFarm.id)?.coordinates).toEqual(secondFarmBoundary);
    const updatedFarmBoundary: [number, number][] = [[-20.01, -50], [-20.01, -49.99], [-20, -49.99], [-20, -50]];
    await callerFor(owner).workspace.updateFarm({ farmId: secondFarm.id, name: "Fazenda atualizada", region: "Região sintética", coordinates: updatedFarmBoundary });
    expect((await callerFor(owner).workspace.current()).farms.find(farm => farm.id === secondFarm.id)).toMatchObject({ name: "Fazenda atualizada", region: "Região sintética", coordinates: updatedFarmBoundary });
    await expect(callerFor(owner).workspace.createFarm({ name: "Polígono inválido", region: null, coordinates: [[0, 0], [1, 1], [0, 1], [1, 0]] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const { agrohubAudit } = await import("../drizzle/schema");
    const farmAudits = await db.select().from(agrohubAudit).where(eq(agrohubAudit.entityId, secondFarm.id));
    expect(farmAudits).toContainEqual(expect.objectContaining({
      action: "updated",
      details: expect.objectContaining({
        before: { name: "Outra fazenda sintética", region: null, boundaryVertices: 4 },
        after: { name: "Fazenda atualizada", region: "Região sintética", boundaryVertices: 4, boundaryAreaHectares: expect.any(Number) },
      }),
    }));
    await expect(callerFor(worker).workspace.updateFarm({ farmId: secondFarm.id, name: "Tentativa", region: null })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(callerFor({ ...owner, workspaceId: randomUUID() }).workspace.updateFarm({ farmId: secondFarm.id, name: "Fora do espaço", region: null })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await callerFor(worker).workspace.current()).farms.map(farm => farm.id)).toEqual([farmId]);
    await expect(callerFor(worker).workspace.selectFarm({ farmId: secondFarm.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await callerFor(owner).workspace.selectFarm({ farmId: secondFarm.id });
    const [updatedOwner] = await db.select().from(agrohubUsers).where(eq(agrohubUsers.id, ownerId));
    expect(updatedOwner.farmId).toBe(secondFarm.id);
    const { agrohubSessions } = await import("../drizzle/schema");
    const schema = await import("../drizzle/schema");
    const managerOnSecondFarm = callerFor({ ...owner, farmId: secondFarm.id });
    await expect(managerOnSecondFarm.workspace.archiveFarm({ farmId })).rejects.toMatchObject({ code: "CONFLICT" });
    const secondFieldId = randomUUID();
    const [noAssignmentUser] = await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.email, "other-worker@example.test"));
    await db.insert(schema.agrohubFields).values({ id: secondFieldId, farmId: secondFarm.id, name: "Talhão alternativo", areaHectares: 5, crop: "Milho", coordinates: [[-20, -50], [-20, -49], [-19, -49]] });
    await db.insert(schema.agrohubAssignments).values([
      { id: randomUUID(), userId: workerId, fieldId: secondFieldId, assignedBy: ownerId },
      { id: randomUUID(), userId: invitedUser!.id, fieldId: secondFieldId, assignedBy: ownerId },
      { id: randomUUID(), userId: noAssignmentUser!.id, fieldId: secondFieldId, assignedBy: ownerId },
    ]);
    await db.insert(agrohubSessions).values({ tokenHash: "synthetic-worker-session", userId: workerId, workspaceId: farmId, farmId, expiresAt: new Date(Date.now() + 60_000) });
    const archiveAuditsBeforeRace = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityId, farmId), eq(schema.agrohubAudit.action, "archived"),
    ));
    const originalTransaction = db.transaction.bind(db);
    const archiveTransactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    try {
      await expect(managerOnSecondFarm.workspace.archiveFarm({ farmId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [unchangedFarm] = await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, farmId));
      expect(unchangedFarm.archivedAt).toBeNull();
      expect(await db.select().from(agrohubSessions).where(eq(agrohubSessions.tokenHash, "synthetic-worker-session")))
        .toMatchObject([{ farmId }]);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, farmId), eq(schema.agrohubAudit.action, "archived"),
      ))).toEqual(archiveAuditsBeforeRace);
    } finally {
      archiveTransactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: secondFarm.id, joinedBy: ownerId }).onConflictDoNothing();
    }
    await managerOnSecondFarm.workspace.archiveFarm({ farmId });
    const [archivedFarm] = await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, farmId));
    expect(archivedFarm.archivedAt).toBeInstanceOf(Date);
    expect(await db.select().from(schema.agrohubFields).where(eq(schema.agrohubFields.id, fieldId))).toHaveLength(1);
    expect(await db.select().from(agrohubSessions).where(eq(agrohubSessions.tokenHash, "synthetic-worker-session"))).toMatchObject([{ farmId: secondFarm.id }]);
    expect(await db.select().from(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, workerId))).toMatchObject([{ defaultFarmId: secondFarm.id }]);
    expect((await managerOnSecondFarm.workspace.current()).farms.map(farm => farm.id)).toEqual([secondFarm.id]);
    expect((await managerOnSecondFarm.workspace.current()).archivedFarms.map(farm => farm.id)).toEqual([farmId]);
    await expect(managerOnSecondFarm.workspace.selectFarm({ farmId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(callerFor(worker).workspace.current()).rejects.toMatchObject({ code: "FORBIDDEN" });
    const restoredAuditsBeforeRace = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityId, farmId), eq(schema.agrohubAudit.action, "restored"),
    ));
    const restoreTransactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    try {
      await expect(managerOnSecondFarm.workspace.restoreFarm({ farmId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [unchangedArchivedFarm] = await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, farmId));
      expect(unchangedArchivedFarm.archivedAt).toBeInstanceOf(Date);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, farmId), eq(schema.agrohubAudit.action, "restored"),
      ))).toEqual(restoredAuditsBeforeRace);
    } finally {
      restoreTransactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: secondFarm.id, joinedBy: ownerId }).onConflictDoNothing();
    }
    await managerOnSecondFarm.workspace.restoreFarm({ farmId });
    expect((await managerOnSecondFarm.workspace.current()).farms).toHaveLength(2);
    await managerOnSecondFarm.workspace.archiveFarm({ farmId });
    await expect(managerOnSecondFarm.workspace.archiveFarm({ farmId: secondFarm.id })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("rejects a farm edit when the saved farm changed after the preflight read", async () => {
    const schema = await import("../drizzle/schema");
    const farms = await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.workspaceId, farmId));
    const activeFarm = farms.find(candidate => !candidate.archivedAt);
    expect(activeFarm).toBeDefined();
    const activeOwner = callerFor({ ...owner, farmId: activeFarm!.id });
    const farm = await activeOwner.workspace.createFarm({ name: "Fazenda da corrida", region: null });
    const concurrentCoordinates: [number, number][] = [[-21, -51], [-21, -50.99], [-20.99, -50.99], [-20.99, -51]];
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.update(schema.agrohubFarms).set({
        name: "Alteração concorrente", region: "Região concorrente", coordinates: concurrentCoordinates,
      }).where(eq(schema.agrohubFarms.id, farm.id)).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(activeOwner.workspace.updateFarm({
        farmId: farm.id, name: "Edição baseada em estado antigo", region: null,
      })).rejects.toMatchObject({ code: "CONFLICT" });
      const [currentFarm] = await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, farm.id));
      expect(currentFarm).toMatchObject({
        name: "Alteração concorrente", region: "Região concorrente", coordinates: concurrentCoordinates,
      });
    } finally {
      transactionSpy.mockRestore();
    }
  });

  it("does not edit a farm after the owner membership is revoked before the transaction", async () => {
    const schema = await import("../drizzle/schema");
    const activeFarms = await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.workspaceId, farmId));
    const activeFarm = activeFarms.find(candidate => !candidate.archivedAt);
    expect(activeFarm).toBeDefined();
    const caller = callerFor({ ...owner, farmId: activeFarm!.id });
    const farm = await caller.workspace.createFarm({ name: "Fazenda da revogação", region: "Região original" });
    const originalMemberships = await db.select().from(schema.agrohubMemberships).where(and(
      eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
    ));
    expect(originalMemberships).toHaveLength(1);
    const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityId, farm.id), eq(schema.agrohubAudit.action, "updated"),
    ));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(caller.workspace.updateFarm({ farmId: farm.id, name: "Edição sem vínculo", region: "Região alterada" }))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
      const [unchangedFarm] = await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, farm.id));
      expect(unchangedFarm).toMatchObject({ name: "Fazenda da revogação", region: "Região original" });
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, farm.id), eq(schema.agrohubAudit.action, "updated"),
      ))).toEqual(auditBefore);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values(originalMemberships).onConflictDoNothing();
    }
  });

  it("does not edit a farm after either admin capability is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const farmIdToEdit = farmId;
    const [initialFarm] = await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, farmIdToEdit));
    const permissionKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    const permissionWhere = and(
      eq(schema.agrohubUserPermissions.userId, replayAdminId), eq(schema.agrohubUserPermissions.farmId, farmIdToEdit),
      inArray(schema.agrohubUserPermissions.capability, ["farms.read", "farms.update"]),
    );
    const priorOverrides = await db.select().from(schema.agrohubUserPermissions).where(permissionWhere);
    const auditsBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityId, farmIdToEdit), eq(schema.agrohubAudit.action, "updated"),
    ));
    const caller = callerFor(replayAdmin);

    try {
      for (const capability of ["farms.read", "farms.update"] as const) {
        await db.insert(schema.agrohubUserPermissions).values(["farms.read", "farms.update"].map(required => ({
          id: randomUUID(), workspaceId: farmId, farmId: farmIdToEdit, userId: replayAdminId, capability: required, allowed: true, changedBy: ownerId,
        }))).onConflictDoUpdate({ target: permissionKey, set: { allowed: true, changedBy: ownerId } });
        const originalTransaction = db.transaction.bind(db);
        const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
          originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
            id: randomUUID(), workspaceId: farmId, farmId: farmIdToEdit, userId: replayAdminId, capability, allowed: false, changedBy: ownerId,
          }).onConflictDoUpdate({ target: permissionKey, set: { allowed: false, changedBy: ownerId } }).run());
          return originalTransaction(callback as never, config as never);
        }) as typeof db.transaction);

        try {
          await expect(caller.workspace.updateFarm({
            farmId: farmIdToEdit, name: "Edição depois da revogação", region: "Região alterada",
          })).rejects.toMatchObject({ code: "FORBIDDEN" });
          const [unchanged] = await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, farmIdToEdit));
          expect(unchanged).toMatchObject({ name: initialFarm.name, region: initialFarm.region });
          expect(await db.select().from(schema.agrohubAudit).where(and(
            eq(schema.agrohubAudit.entityId, farmIdToEdit), eq(schema.agrohubAudit.action, "updated"),
          ))).toEqual(auditsBefore);
        } finally {
          transactionSpy.mockRestore();
        }
      }
    } finally {
      await db.delete(schema.agrohubUserPermissions).where(permissionWhere);
      if (priorOverrides.length) await db.insert(schema.agrohubUserPermissions).values(priorOverrides);
    }
  });

  it("does not select a farm after the owner membership is revoked before the transaction", async () => {
    const schema = await import("../drizzle/schema");
    const [currentProfile] = await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, ownerId));
    const originalMemberships = await db.select().from(schema.agrohubMemberships).where(and(
      eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
    ));
    expect(originalMemberships).toHaveLength(1);
    const caller = callerFor({ ...owner, farmId: currentProfile!.farmId ?? farmId });
    const farm = await caller.workspace.createFarm({ name: "Fazenda de seleção", region: null });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(caller.workspace.selectFarm({ farmId: farm.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [unchangedProfile] = await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, ownerId));
      const unchangedMemberships = await db.select().from(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
      ));
      expect(unchangedProfile?.farmId).toBe(currentProfile?.farmId);
      expect(unchangedMemberships).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values(originalMemberships).onConflictDoNothing();
    }
  });
});
