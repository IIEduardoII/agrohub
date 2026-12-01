import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const oldPath = process.env.AGROHUB_DB_PATH;
const dir = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "agrohub-treatments-"));
const farmId = randomUUID(); const otherFarmId = randomUUID();
const ownerId = randomUUID(); const workerId = randomUUID(); const adminId = randomUUID();
const fieldId = randomUUID(); const otherFieldId = randomUUID(); const externalFieldId = randomUUID();

const owner = { id: ownerId, name: "Proprietário", email: "owner@example.test", role: "owner" as const, farmId, workspaceId: farmId, active: true as const, createdAt: new Date() };
const worker = { ...owner, id: workerId, name: "Operador", email: "worker@example.test", role: "user" as const };
const admin = { ...owner, id: adminId, name: "Administradora", email: "admin@example.test", role: "admin" as const };

describe("treatments router", () => {
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;
  let appRouter: (typeof import("./routers"))["appRouter"];
  const callerFor = (agroUser: typeof owner | typeof worker | typeof admin) => appRouter.createCaller({ req: {} as never, res: {} as never, user: null, agroUser });

  beforeAll(async () => {
    process.env.AGROHUB_DB_PATH = join(dir, "treatments.sqlite");
    vi.resetModules();
    const schema = await import("../drizzle/schema");
    db = await (await import("./db")).getDb();
    appRouter = (await import("./routers")).appRouter;
    await db.insert(schema.agrohubUsers).values([
      { id: ownerId, name: owner.name, email: owner.email, passwordHash: "test", role: "owner", farmId },
      { id: workerId, name: worker.name, email: worker.email, passwordHash: "test", role: "user", farmId },
      { id: adminId, name: admin.name, email: admin.email, passwordHash: "test", role: "admin", farmId },
    ]);
    await db.insert(schema.agrohubFarms).values([
      { id: farmId, name: "Fazenda", createdBy: ownerId },
      { id: otherFarmId, name: "Outra fazenda", createdBy: ownerId },
    ]);
    await db.insert(schema.agrohubMemberships).values([
      { userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId },
      { userId: workerId, workspaceId: farmId, role: "user", defaultFarmId: farmId, joinedBy: ownerId },
      { userId: adminId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId },
    ]).onConflictDoNothing();
    await db.insert(schema.agrohubFields).values([
      { id: fieldId, farmId, name: "Talhão atribuído", areaHectares: 12, crop: "Soja", coordinates: [[-20, -50], [-20, -49], [-19, -49]] },
      { id: otherFieldId, farmId, name: "Talhão não atribuído", areaHectares: 8, crop: "Milho", coordinates: [[-20, -51], [-20, -50], [-19, -50]] },
      { id: externalFieldId, farmId: otherFarmId, name: "Talhão externo", areaHectares: 4, crop: "Soja", coordinates: [[-21, -51], [-21, -50], [-20, -50]] },
    ]);
    await db.insert(schema.agrohubAssignments).values({ id: randomUUID(), userId: workerId, fieldId, assignedBy: ownerId });
  });

  afterAll(() => {
    if (oldPath === undefined) delete process.env.AGROHUB_DB_PATH;
    else process.env.AGROHUB_DB_PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  });

  it("plans a treatment idempotently and rejects reuse of its ID with different contents", async () => {
    const manager = callerFor(owner); const id = randomUUID();
    const input = { id, fieldId, occurrenceId: null, product: "Adubo de cobertura", dosePerHectare: 0.18, volumeSpray: 120, deadline: "2026-11-18T12:00:00.000Z" };
    await expect(manager.treatments.plan(input)).resolves.toEqual({ id });
    await expect(manager.treatments.plan(input)).resolves.toEqual({ id });
    await expect(manager.treatments.plan({ ...input, product: "Outro produto" })).rejects.toMatchObject({ code: "CONFLICT" });
    const schema = await import("../drizzle/schema");
    expect(await db.select().from(schema.agrohubTreatments).where(eq(schema.agrohubTreatments.id, id))).toHaveLength(1);
    expect(await db.select().from(schema.agrohubAudit).where(eq(schema.agrohubAudit.entityId, id))).toHaveLength(1);
  });

  it("does not plan a treatment after either required capability is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const permissionKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    const manager = callerFor(admin);

    try {
      for (const capability of ["farms.read", "treatments.plan"] as const) {
        await db.insert(schema.agrohubUserPermissions).values(["farms.read", "treatments.plan"].map(required => ({
          id: randomUUID(), workspaceId: farmId, farmId, userId: adminId, capability: required, allowed: true, changedBy: ownerId,
        }))).onConflictDoUpdate({ target: permissionKey, set: { allowed: true, changedBy: ownerId } });

        const id = randomUUID();
        const originalTransaction = db.transaction.bind(db);
        const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
          originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
            id: randomUUID(), workspaceId: farmId, farmId, userId: adminId, capability, allowed: false, changedBy: ownerId,
          }).onConflictDoUpdate({ target: permissionKey, set: { allowed: false, changedBy: ownerId } }).run());
          return originalTransaction(callback as never, config as never);
        }) as typeof db.transaction);

        try {
          await expect(manager.treatments.plan({
            id, fieldId, occurrenceId: null, product: "Plano após revogação", dosePerHectare: 1, volumeSpray: 100,
            deadline: "2026-11-20T12:00:00.000Z",
          })).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(await db.select().from(schema.agrohubTreatments).where(eq(schema.agrohubTreatments.id, id))).toEqual([]);
          expect(await db.select().from(schema.agrohubAudit).where(and(
            eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "planned"),
          ))).toEqual([]);
        } finally {
          transactionSpy.mockRestore();
        }
      }
    } finally {
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmId),
        inArray(schema.agrohubUserPermissions.capability, ["farms.read", "treatments.plan"]),
      ));
    }
  });

  it("does not reveal another planner's treatment through an unreadable create replay", async () => {
    const schema = await import("../drizzle/schema");
    const manager = callerFor(owner); const id = randomUUID();
    const input = { id, fieldId, occurrenceId: null, product: "Plano privado", dosePerHectare: 0.2, volumeSpray: 100, deadline: "2026-11-18T12:00:00.000Z" };
    await manager.treatments.plan(input);
    await db.insert(schema.agrohubUserPermissions).values([
      { id: randomUUID(), workspaceId: farmId, farmId, userId: workerId, capability: "treatments.plan", allowed: true, changedBy: ownerId },
      { id: randomUUID(), workspaceId: farmId, farmId, userId: workerId, capability: "treatments.read", allowed: false, changedBy: ownerId },
    ]);
    await expect(callerFor(worker).treatments.plan(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("does not reveal a tombstoned treatment ID from another farm", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    await db.insert(schema.agrohubTreatments).values({
      id, farmId: otherFarmId, fieldId: externalFieldId, plannedBy: ownerId,
      product: "Plano em outra fazenda", dosePerHectare: 1, volumeSpray: 100,
      status: "planned", deletedAt: new Date(),
    });

    await expect(callerFor(owner).treatments.plan({
      id, fieldId, product: "Plano local", dosePerHectare: 1, volumeSpray: 100,
      deadline: "2026-11-18T12:00:00.000Z",
    })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("executes a treatment idempotently and refuses a replay with different execution data", async () => {
    const manager = callerFor(owner); const id = randomUUID();
    await manager.treatments.plan({ id, fieldId, product: "Monitoramento", dosePerHectare: 1, volumeSpray: 100, deadline: "2026-11-18T12:00:00.000Z" });
    const input = { id, weather: "22 °C, vento leve", quantityUsed: 14.4, executedAt: "2026-11-17T12:00:00.000Z" };
    await expect(manager.treatments.execute(input)).resolves.toMatchObject({ success: true, status: "executed" });
    await expect(manager.treatments.execute(input)).resolves.toMatchObject({ success: true, status: "executed" });
    await expect(manager.treatments.execute({ ...input, quantityUsed: 15 })).rejects.toMatchObject({ code: "CONFLICT" });
    const schema = await import("../drizzle/schema");
    expect(await db.select().from(schema.agrohubAudit).where(eq(schema.agrohubAudit.entityId, id))).toHaveLength(2);
    expect((await db.select().from(schema.agrohubTreatments).where(eq(schema.agrohubTreatments.id, id)))[0]).toMatchObject({ status: "executed", quantityUsed: 14.4 });
  });

  it("does not execute a treatment after either required capability is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const permissionKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    const plannedByOwner = callerFor(owner);
    const operator = callerFor(worker);
    const treatmentIds: string[] = [];

    try {
      for (const capability of ["farms.read", "treatments.execute"] as const) {
        await db.insert(schema.agrohubUserPermissions).values(["farms.read", "treatments.execute"].map(required => ({
          id: randomUUID(), workspaceId: farmId, farmId, userId: workerId, capability: required, allowed: true, changedBy: ownerId,
        }))).onConflictDoUpdate({ target: permissionKey, set: { allowed: true, changedBy: ownerId } });

        const id = randomUUID();
        treatmentIds.push(id);
        await plannedByOwner.treatments.plan({
          id, fieldId, product: "Manejo aguardando execução", dosePerHectare: 1, volumeSpray: 100,
          deadline: "2026-11-20T12:00:00.000Z",
        });
        const originalTransaction = db.transaction.bind(db);
        const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
          originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
            id: randomUUID(), workspaceId: farmId, farmId, userId: workerId, capability, allowed: false, changedBy: ownerId,
          }).onConflictDoUpdate({ target: permissionKey, set: { allowed: false, changedBy: ownerId } }).run());
          return originalTransaction(callback as never, config as never);
        }) as typeof db.transaction);

        try {
          await expect(operator.treatments.execute({
            id, weather: "Tempo estável", quantityUsed: 2, executedAt: "2026-11-19T12:00:00.000Z",
          })).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(await db.select().from(schema.agrohubTreatments).where(eq(schema.agrohubTreatments.id, id)))
            .toMatchObject([{ status: "planned", executedBy: null, executedAt: null }]);
          expect(await db.select().from(schema.agrohubAudit).where(and(
            eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "executed"),
          ))).toEqual([]);
        } finally {
          transactionSpy.mockRestore();
        }
      }
    } finally {
      await db.delete(schema.agrohubAudit).where(and(
        inArray(schema.agrohubAudit.entityId, treatmentIds), eq(schema.agrohubAudit.action, "planned"),
      ));
      await db.delete(schema.agrohubTreatments).where(inArray(schema.agrohubTreatments.id, treatmentIds));
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.userId, workerId), eq(schema.agrohubUserPermissions.farmId, farmId),
        inArray(schema.agrohubUserPermissions.capability, ["farms.read", "treatments.execute"]),
      ));
    }
  });

  it("limits execution to the assigned field and rejects planning against another farm", async () => {
    const manager = callerFor(owner); const operator = callerFor(worker); const administrator = callerFor(admin);
    const externalId = randomUUID();
    await expect(manager.treatments.plan({ id: externalId, fieldId: externalFieldId, product: "Produto", dosePerHectare: 1, volumeSpray: 100, deadline: "2026-11-18T12:00:00.000Z" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const assignedId = randomUUID(); const otherId = randomUUID();
    const base = { product: "Produto", dosePerHectare: 1, volumeSpray: 100, deadline: "2026-11-18T12:00:00.000Z" };
    await manager.treatments.plan({ id: assignedId, fieldId, ...base });
    await manager.treatments.plan({ id: otherId, fieldId: otherFieldId, ...base });
    const execution = { weather: "Tempo estável", quantityUsed: 4.2, executedAt: "2026-11-17T12:00:00.000Z" };
    await expect(operator.treatments.execute({ id: assignedId, ...execution })).resolves.toMatchObject({ success: true });
    await expect(operator.treatments.execute({ id: otherId, ...execution })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(administrator.treatments.execute({ id: otherId, ...execution })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
