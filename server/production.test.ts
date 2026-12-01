import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const sqliteAvailable = (() => { try { new (require("better-sqlite3") as new (path: string) => { close(): void })(":memory:").close(); return true; } catch { return false; } })();

(sqliteAvailable ? describe : describe.skip)("production router", () => {
  const oldPath = process.env.AGROHUB_DB_PATH;
  const dir = mkdtempSync(join(tmpdir(), "agrohub-production-"));
  const farmId = randomUUID(); const otherFarmId = randomUUID(); const ownerId = randomUUID();
  const otherOwnerId = randomUUID(); const managerId = randomUUID(); const workerId = randomUUID(); const fieldId = randomUUID(); const otherFieldId = randomUUID();
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;
  let appRouter: (typeof import("./routers"))["appRouter"];
  const owner = { id: ownerId, name: "Proprietária", email: "owner@example.test", role: "owner" as const, farmId, workspaceId: farmId, active: true as const, createdAt: new Date() };
  const seasonId = randomUUID(); const harvestId = randomUUID();

  beforeAll(async () => {
    process.env.AGROHUB_DB_PATH = join(dir, "production.sqlite"); vi.resetModules();
    const schema = await import("../drizzle/schema");
    db = await (await import("./db")).getDb(); appRouter = (await import("./routers")).appRouter;
    await db.insert(schema.agrohubUsers).values([
      { id: ownerId, name: owner.name, email: owner.email, passwordHash: "test", role: "owner", farmId, emailVerifiedAt: new Date() },
      { id: otherOwnerId, name: "Outro proprietário", email: "other@example.test", passwordHash: "test", role: "owner", farmId: otherFarmId, emailVerifiedAt: new Date() },
      { id: managerId, name: "Gestor", email: "manager@example.test", passwordHash: "test", role: "admin", farmId, emailVerifiedAt: new Date() },
      { id: workerId, name: "Operador", email: "worker@example.test", passwordHash: "test", role: "user", farmId, emailVerifiedAt: new Date() },
    ]);
    await db.insert(schema.agrohubFarms).values([{ id: farmId, name: "Fazenda", createdBy: ownerId }, { id: otherFarmId, name: "Outra", createdBy: otherOwnerId }]);
    await db.insert(schema.agrohubFields).values([
      { id: fieldId, farmId, name: "Talhão 1", areaHectares: 12, crop: "Soja", coordinates: [[-20, -50], [-20, -49], [-19, -49]] },
      { id: otherFieldId, farmId: otherFarmId, name: "Talhão externo", areaHectares: 8, crop: "Milho", coordinates: [[-21, -51], [-21, -50], [-20, -50]] },
    ]);
    await db.insert(schema.agrohubMemberships).values([
      { userId: managerId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId },
      { userId: workerId, workspaceId: farmId, role: "user", defaultFarmId: farmId, joinedBy: ownerId },
    ]).onConflictDoNothing();
    await db.insert(schema.agrohubAssignments).values({ id: randomUUID(), workspaceId: farmId, userId: workerId, fieldId, assignedBy: ownerId });
  });
  afterAll(() => { if (oldPath === undefined) delete process.env.AGROHUB_DB_PATH; else process.env.AGROHUB_DB_PATH = oldPath; rmSync(dir, { recursive: true, force: true }); });
  const callerFor = (user: typeof owner | (Omit<typeof owner, "role"> & { role: "admin" | "user" })) => appRouter.createCaller({ req: {} as never, res: {} as never, user: null, agroUser: user });

  it("creates an idempotent season and harvest, scoped to the field and farm", async () => {
    const caller = callerFor(owner);
    const seasonInput = { id: seasonId, fieldId, crop: "Soja", name: "Safra 2026/27", startedAt: "2026-09-01T00:00:00.000Z", endedAt: null };
    const seasonAck = await caller.production.createSeason(seasonInput);
    expect(seasonAck).toEqual({ id: seasonId, updatedAt: expect.any(Date) });
    expect(await caller.production.createSeason(seasonInput)).toEqual(seasonAck);
    const season = (await db.select().from((await import("../drizzle/schema")).agrohubSeasons).where(eq((await import("../drizzle/schema")).agrohubSeasons.id, seasonId)))[0]!;
    const harvestInput = { id: harvestId, seasonId, fieldId, quantityKg: 7_000, areaHectares: 20, harvestedAt: "2027-02-01T00:00:00.000Z", notes: null };
    const harvestAck = await caller.production.createHarvest(harvestInput);
    expect(harvestAck).toEqual({ id: harvestId, updatedAt: expect.any(Date) });
    expect(await caller.production.createHarvest(harvestInput)).toEqual(harvestAck);
    await expect(caller.production.createHarvest({ ...harvestInput, notes: "conteúdo divergente" })).rejects.toMatchObject({ code: "CONFLICT" });
    const seasonUpdate = { id: seasonId, mutationId: randomUUID(), expectedUpdatedAt: season.updatedAt.toISOString(), crop: "Soja", name: "Safra revisada", startedAt: season.startedAt.toISOString(), endedAt: null };
    const editedSeason = await caller.production.updateSeason(seasonUpdate);
    expect(editedSeason).toEqual({ id: seasonId, updatedAt: expect.any(Date) });
    expect(await caller.production.updateSeason(seasonUpdate)).toEqual(editedSeason);
    const managerCaller = callerFor({ ...owner, id: managerId, role: "admin", name: "Gestor", email: "manager@example.test" });
    await expect(managerCaller.production.updateSeason(seasonUpdate)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.production.updateSeason({ ...seasonUpdate, name: "Replay divergente" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.production.updateSeason({ ...seasonUpdate, expectedUpdatedAt: editedSeason.updatedAt.toISOString(), name: "Replay com versão atual" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await db.select().from((await import("../drizzle/schema")).agrohubSeasons).where(eq((await import("../drizzle/schema")).agrohubSeasons.id, seasonId)))[0]?.name).toBe("Safra revisada");
    await expect(caller.production.updateSeason({ ...seasonUpdate, mutationId: randomUUID(), name: "Versão desatualizada" })).rejects.toMatchObject({ code: "CONFLICT" });
    const [harvest] = await db.select().from((await import("../drizzle/schema")).agrohubHarvests);
    const harvestUpdate = { id: harvestId, mutationId: randomUUID(), expectedUpdatedAt: harvest.updatedAt.toISOString(), quantityKg: 7_500, areaHectares: 21, harvestedAt: harvest.harvestedAt.toISOString(), notes: "medição revisada" };
    const editedHarvest = await caller.production.updateHarvest(harvestUpdate);
    expect(editedHarvest).toEqual({ id: harvestId, updatedAt: expect.any(Date) });
    expect(await caller.production.updateHarvest(harvestUpdate)).toEqual(editedHarvest);
    await expect(managerCaller.production.updateHarvest(harvestUpdate)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.production.updateHarvest({ ...harvestUpdate, notes: "Replay divergente" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.production.updateHarvest({ ...harvestUpdate, expectedUpdatedAt: editedHarvest.updatedAt.toISOString(), notes: "Replay com versão atual" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await db.select().from((await import("../drizzle/schema")).agrohubHarvests).where(eq((await import("../drizzle/schema")).agrohubHarvests.id, harvestId)))[0]).toMatchObject({ quantityKg: 7_500, areaHectares: 21, notes: "medição revisada" });
    await expect(caller.production.updateSeason({ ...seasonUpdate, mutationId: randomUUID(), expectedUpdatedAt: editedSeason.updatedAt.toISOString(), endedAt: "2027-01-01T00:00:00.000Z" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const closedSeason = await caller.production.updateSeason({ ...seasonUpdate, mutationId: randomUUID(), expectedUpdatedAt: editedSeason.updatedAt.toISOString(), endedAt: "2027-03-01T00:00:00.000Z" });
    expect(closedSeason).toEqual({ id: seasonId, updatedAt: expect.any(Date) });
    expect((await db.select().from((await import("../drizzle/schema")).agrohubSeasons).where(eq((await import("../drizzle/schema")).agrohubSeasons.id, seasonId)))[0]?.endedAt?.toISOString()).toBe("2027-03-01T00:00:00.000Z");
    await expect(caller.production.createHarvest({ ...harvestInput, id: randomUUID(), harvestedAt: "2027-02-15T00:00:00.000Z" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await caller.production.harvests()).toHaveLength(1);
    expect((await db.select().from((await import("../drizzle/schema")).agrohubAudit))).toHaveLength(5);
    await expect(caller.production.createSeason({ ...seasonInput, id: randomUUID(), fieldId: otherFieldId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.production.createHarvest({ ...harvestInput, id: randomUUID(), fieldId: otherFieldId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("blocks workers from creating seasons and rejects invalid date ranges", async () => {
    const worker = { ...owner, id: randomUUID(), role: "user" as const };
    await expect(callerFor(worker).production.createSeason({ id: randomUUID(), fieldId, crop: "Soja", name: "Inválida", startedAt: "2026-09-01T00:00:00.000Z", endedAt: null })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(callerFor(worker).production.updateSeason({ id: seasonId, mutationId: randomUUID(), expectedUpdatedAt: new Date().toISOString(), crop: "Soja", name: "Inválida", startedAt: "2026-09-01T00:00:00.000Z", endedAt: null })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(callerFor(owner).production.createSeason({ id: randomUUID(), fieldId, crop: "Soja", name: "Inválida", startedAt: "2026-09-02T00:00:00.000Z", endedAt: "2026-09-01T00:00:00.000Z" })).rejects.toThrow();
    await expect(callerFor(owner).production.createHarvest({ id: randomUUID(), seasonId, fieldId, quantityKg: 2, areaHectares: null, harvestedAt: "2026-08-31T00:00:00.000Z", notes: null })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const otherOwner = { ...owner, id: otherOwnerId, farmId: otherFarmId, workspaceId: otherFarmId, email: "other@example.test" };
    expect(await callerFor(otherOwner).production.seasons()).toEqual([]);
  });

  it("does not create a season after the owner's membership is revoked", async () => {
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
      await expect(callerFor(owner).production.createSeason({
        id, fieldId, crop: "Soja", name: "Safra após revogação", startedAt: "2026-09-01T00:00:00.000Z", endedAt: null,
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubSeasons).where(eq(schema.agrohubSeasons.id, id))).toEqual([]);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "created"),
      ))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not create a season after farms.read or seasons.create is revoked before commit", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    const manager = callerFor({ ...owner, id: managerId, role: "admin", name: "Gestor", email: "manager@example.test" });

    for (const capability of ["farms.read", "seasons.create"] as const) {
      const permissionWhere = and(
        eq(schema.agrohubUserPermissions.farmId, farmId), eq(schema.agrohubUserPermissions.userId, managerId),
        eq(schema.agrohubUserPermissions.capability, capability),
      );
      const previousOverrides = await db.select().from(schema.agrohubUserPermissions).where(permissionWhere);
      await db.delete(schema.agrohubUserPermissions).where(permissionWhere);
      await db.insert(schema.agrohubUserPermissions).values({
        id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability, allowed: true, changedBy: ownerId,
      });

      const originalTransaction = db.transaction.bind(db);
      const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
        originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(permissionWhere).run());
        return originalTransaction(callback as never, config as never);
      }) as typeof db.transaction);
      try {
        await expect(manager.production.createSeason({
          id, fieldId, crop: "Soja", name: "Safra após revogação", startedAt: "2026-09-01T00:00:00.000Z", endedAt: null,
        }), `${capability} revoked after preflight`).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await db.select().from(schema.agrohubSeasons).where(eq(schema.agrohubSeasons.id, id))).toEqual([]);
        expect(await db.select().from(schema.agrohubAudit).where(and(
          eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "created"),
        ))).toEqual([]);
      } finally {
        transactionSpy.mockRestore();
        await db.delete(schema.agrohubUserPermissions).where(permissionWhere);
        if (previousOverrides.length) await db.insert(schema.agrohubUserPermissions).values(previousOverrides);
      }
    }
  });

  it("does not create a harvest after the owner's membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const localSeasonId = randomUUID(); const id = randomUUID();
    await callerFor(owner).production.createSeason({
      id: localSeasonId, fieldId, crop: "Soja", name: "Safra para corrida", startedAt: "2026-09-01T00:00:00.000Z", endedAt: null,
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
      await expect(callerFor(owner).production.createHarvest({
        id, seasonId: localSeasonId, fieldId, quantityKg: 1000, areaHectares: 5,
        harvestedAt: "2027-02-01T00:00:00.000Z", notes: null,
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubHarvests).where(eq(schema.agrohubHarvests.id, id))).toEqual([]);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "created"),
      ))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not create a harvest after farms.read or harvests.create is revoked before commit", async () => {
    const schema = await import("../drizzle/schema");
    const localSeasonId = randomUUID();
    const id = randomUUID();
    await callerFor(owner).production.createSeason({
      id: localSeasonId, fieldId, crop: "Soja", name: "Safra para teste de autorização",
      startedAt: "2026-09-01T00:00:00.000Z", endedAt: null,
    });
    const manager = callerFor({ ...owner, id: managerId, role: "admin", name: "Gestor", email: "manager@example.test" });

    try {
      for (const capability of ["farms.read", "harvests.create"] as const) {
        const permissionWhere = and(
          eq(schema.agrohubUserPermissions.farmId, farmId), eq(schema.agrohubUserPermissions.userId, managerId),
          eq(schema.agrohubUserPermissions.capability, capability),
        );
        const previousOverrides = await db.select().from(schema.agrohubUserPermissions).where(permissionWhere);
        await db.delete(schema.agrohubUserPermissions).where(permissionWhere);
        await db.insert(schema.agrohubUserPermissions).values({
          id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability, allowed: true, changedBy: ownerId,
        });

        const originalTransaction = db.transaction.bind(db);
        const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
          originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(permissionWhere).run());
          return originalTransaction(callback as never, config as never);
        }) as typeof db.transaction);
        try {
          await expect(manager.production.createHarvest({
            id, seasonId: localSeasonId, fieldId, quantityKg: 1_000, areaHectares: 5,
            harvestedAt: "2027-02-01T00:00:00.000Z", notes: null,
          }), `${capability} revoked after preflight`).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(await db.select().from(schema.agrohubHarvests).where(eq(schema.agrohubHarvests.id, id))).toEqual([]);
          expect(await db.select().from(schema.agrohubAudit).where(and(
            eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "created"),
          ))).toEqual([]);
        } finally {
          transactionSpy.mockRestore();
          await db.delete(schema.agrohubUserPermissions).where(permissionWhere);
          if (previousOverrides.length) await db.insert(schema.agrohubUserPermissions).values(previousOverrides);
        }
      }
    } finally {
      await db.delete(schema.agrohubAudit).where(eq(schema.agrohubAudit.entityId, id));
      await db.delete(schema.agrohubHarvests).where(eq(schema.agrohubHarvests.id, id));
      await db.delete(schema.agrohubSeasons).where(eq(schema.agrohubSeasons.id, localSeasonId));
    }
  });

  it("rechecks harvests added before a season period update commits", async () => {
    const schema = await import("../drizzle/schema");
    const localSeasonId = randomUUID();
    await callerFor(owner).production.createSeason({
      id: localSeasonId, fieldId, crop: "Soja", name: "Safra com colheita concorrente", startedAt: "2026-09-01T00:00:00.000Z", endedAt: null,
    });
    const [seasonBefore] = await db.select().from(schema.agrohubSeasons).where(eq(schema.agrohubSeasons.id, localSeasonId));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.insert(schema.agrohubHarvests).values({
          id: randomUUID(), workspaceId: farmId, farmId, seasonId: localSeasonId, fieldId, createdBy: ownerId,
          quantityKg: 1000, areaHectares: 5, harvestedAt: new Date("2027-02-01T00:00:00.000Z"), updatedAt: new Date(),
        }).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).production.updateSeason({
        id: localSeasonId, mutationId: randomUUID(), expectedUpdatedAt: (seasonBefore!.updatedAt ?? seasonBefore!.createdAt).toISOString(),
        crop: seasonBefore!.crop, name: seasonBefore!.name, startedAt: seasonBefore!.startedAt.toISOString(), endedAt: "2027-01-01T00:00:00.000Z",
      })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      const [unchanged] = await db.select().from(schema.agrohubSeasons).where(eq(schema.agrohubSeasons.id, localSeasonId));
      expect(unchanged?.endedAt).toBeNull();
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, localSeasonId), eq(schema.agrohubAudit.action, "updated"),
      ))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
    }
  });

  it("does not update a harvest after the owner's membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const localSeasonId = randomUUID(); const harvestId = randomUUID();
    await callerFor(owner).production.createSeason({
      id: localSeasonId, fieldId, crop: "Soja", name: "Safra para editar colheita", startedAt: "2026-09-01T00:00:00.000Z", endedAt: null,
    });
    await callerFor(owner).production.createHarvest({
      id: harvestId, seasonId: localSeasonId, fieldId, quantityKg: 1000, areaHectares: 5,
      harvestedAt: "2027-02-01T00:00:00.000Z", notes: null,
    });
    const [before] = await db.select().from(schema.agrohubHarvests).where(eq(schema.agrohubHarvests.id, harvestId));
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
      await expect(callerFor(owner).production.updateHarvest({
        id: harvestId, mutationId: randomUUID(), expectedUpdatedAt: (before!.updatedAt ?? before!.createdAt).toISOString(),
        quantityKg: 1200, areaHectares: 6, harvestedAt: before!.harvestedAt.toISOString(), notes: "alteração bloqueada",
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [unchanged] = await db.select().from(schema.agrohubHarvests).where(eq(schema.agrohubHarvests.id, harvestId));
      expect(unchanged?.quantityKg).toBe(1000);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, harvestId), eq(schema.agrohubAudit.action, "updated"),
      ))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not update a season after the owner's membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const seasonId = randomUUID();
    await callerFor(owner).production.createSeason({
      id: seasonId, fieldId, crop: "Soja", name: "Safra para editar", startedAt: "2026-09-01T00:00:00.000Z", endedAt: null,
    });
    const [before] = await db.select().from(schema.agrohubSeasons).where(eq(schema.agrohubSeasons.id, seasonId));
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
      await expect(callerFor(owner).production.updateSeason({
        id: seasonId, mutationId: randomUUID(), expectedUpdatedAt: (before!.updatedAt ?? before!.createdAt).toISOString(),
        crop: "Milho", name: "Edição bloqueada", startedAt: before!.startedAt.toISOString(), endedAt: null,
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [unchanged] = await db.select().from(schema.agrohubSeasons).where(eq(schema.agrohubSeasons.id, seasonId));
      expect(unchanged?.crop).toBe("Soja");
      expect(unchanged?.name).toBe("Safra para editar");
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, seasonId), eq(schema.agrohubAudit.action, "updated"),
      ))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not update a season or harvest after its required capability is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const localManagerId = randomUUID();
    const localManager = { ...owner, id: localManagerId, name: "Gestor sintético", email: `production-update-${localManagerId}@example.test`, role: "admin" as const };
    const permissionKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    const manager = callerFor(localManager);
    const seasonIds: string[] = [];
    const harvestIds: string[] = [];
    await db.insert(schema.agrohubUsers).values({ id: localManagerId, name: localManager.name, email: localManager.email, passwordHash: "test-only-hash", role: "admin", farmId, emailVerifiedAt: new Date() });
    await db.insert(schema.agrohubMemberships).values({ userId: localManagerId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();

    try {
      for (const capability of ["seasons.update", "harvests.update"] as const) {
        await db.insert(schema.agrohubUserPermissions).values(["farms.read", capability].map(required => ({
          id: randomUUID(), workspaceId: farmId, farmId, userId: localManagerId, capability: required, allowed: true, changedBy: ownerId,
        }))).onConflictDoUpdate({ target: permissionKey, set: { allowed: true, changedBy: ownerId } });

        const seasonId = randomUUID();
        seasonIds.push(seasonId);
        await callerFor(owner).production.createSeason({
          id: seasonId, fieldId, crop: "Soja", name: "Safra antes da revogação", startedAt: "2026-09-01T00:00:00.000Z", endedAt: null,
        });
        const seasonBefore = (await db.select().from(schema.agrohubSeasons).where(eq(schema.agrohubSeasons.id, seasonId)))[0]!;
        let harvestId: string | undefined;
        if (capability === "harvests.update") {
          harvestId = randomUUID();
          harvestIds.push(harvestId);
          await callerFor(owner).production.createHarvest({
            id: harvestId, seasonId, fieldId, quantityKg: 1000, areaHectares: 5, harvestedAt: "2027-02-01T00:00:00.000Z", notes: null,
          });
        }

        const originalTransaction = db.transaction.bind(db);
        const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
          originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
            id: randomUUID(), workspaceId: farmId, farmId, userId: localManagerId, capability, allowed: false, changedBy: ownerId,
          }).onConflictDoUpdate({ target: permissionKey, set: { allowed: false, changedBy: ownerId } }).run());
          return originalTransaction(callback as never, config as never);
        }) as typeof db.transaction);

        try {
          if (capability === "seasons.update") {
            await expect(manager.production.updateSeason({
              id: seasonId, mutationId: randomUUID(), expectedUpdatedAt: (seasonBefore.updatedAt ?? seasonBefore.createdAt).toISOString(),
              crop: "Milho", name: "Edição após revogação", startedAt: seasonBefore.startedAt.toISOString(), endedAt: null,
            })).rejects.toMatchObject({ code: "FORBIDDEN" });
            const [unchanged] = await db.select().from(schema.agrohubSeasons).where(eq(schema.agrohubSeasons.id, seasonId));
            expect(unchanged?.name).toBe("Safra antes da revogação");
            expect(await db.select().from(schema.agrohubAudit).where(and(
              eq(schema.agrohubAudit.entityId, seasonId), eq(schema.agrohubAudit.action, "updated"),
            ))).toEqual([]);
          } else {
            const harvestBefore = (await db.select().from(schema.agrohubHarvests).where(eq(schema.agrohubHarvests.id, harvestId!)))[0]!;
            await expect(manager.production.updateHarvest({
              id: harvestId!, mutationId: randomUUID(), expectedUpdatedAt: (harvestBefore.updatedAt ?? harvestBefore.createdAt).toISOString(),
              quantityKg: 1200, areaHectares: 6, harvestedAt: harvestBefore.harvestedAt.toISOString(), notes: "Edição após revogação",
            })).rejects.toMatchObject({ code: "FORBIDDEN" });
            const [unchanged] = await db.select().from(schema.agrohubHarvests).where(eq(schema.agrohubHarvests.id, harvestId!));
            expect(unchanged?.quantityKg).toBe(1000);
            expect(await db.select().from(schema.agrohubAudit).where(and(
              eq(schema.agrohubAudit.entityId, harvestId!), eq(schema.agrohubAudit.action, "updated"),
            ))).toEqual([]);
          }
        } finally {
          transactionSpy.mockRestore();
        }
      }
    } finally {
      await db.delete(schema.agrohubAudit).where(inArray(schema.agrohubAudit.entityId, [...seasonIds, ...harvestIds]));
      await db.delete(schema.agrohubHarvests).where(inArray(schema.agrohubHarvests.id, harvestIds));
      await db.delete(schema.agrohubSeasons).where(inArray(schema.agrohubSeasons.id, seasonIds));
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.userId, localManagerId), eq(schema.agrohubUserPermissions.farmId, farmId),
      ));
      await db.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, localManagerId), eq(schema.agrohubMemberships.workspaceId, farmId),
      ));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, localManagerId));
    }
  });

  it("rechecks permissions before acknowledging season and harvest update replays", async () => {
    const schema = await import("../drizzle/schema");
    const managerId = randomUUID();
    const managerActor = { ...owner, id: managerId, name: "Gestor sintético", email: `production-manager-${managerId}@example.test`, role: "admin" as const };
    await db.insert(schema.agrohubUsers).values({ id: managerId, name: managerActor.name, email: managerActor.email, passwordHash: "test-only-hash", role: "admin", farmId, emailVerifiedAt: new Date() });
    await db.insert(schema.agrohubMemberships).values({ userId: managerId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    const manager = callerFor(managerActor);
    const season = await callerFor(owner).production.createSeason({
      id: randomUUID(), fieldId, crop: "Soja", name: "Safra para replay", startedAt: "2026-09-01T00:00:00.000Z", endedAt: null,
    });
    const [seasonRow] = await db.select().from(schema.agrohubSeasons).where(eq(schema.agrohubSeasons.id, season.id));
    const seasonRequest = {
      id: season.id, mutationId: randomUUID(), expectedUpdatedAt: (seasonRow!.updatedAt ?? seasonRow!.createdAt).toISOString(),
      crop: "Soja", name: "Safra atualizada", startedAt: seasonRow!.startedAt.toISOString(), endedAt: null,
    };
    const harvest = await callerFor(owner).production.createHarvest({
      id: randomUUID(), seasonId: season.id, fieldId, quantityKg: 1000, areaHectares: 5,
      harvestedAt: "2027-02-01T00:00:00.000Z", notes: "nota inicial",
    });
    const [harvestRow] = await db.select().from(schema.agrohubHarvests).where(eq(schema.agrohubHarvests.id, harvest.id));
    const harvestRequest = {
      id: harvest.id, mutationId: randomUUID(), expectedUpdatedAt: (harvestRow!.updatedAt ?? harvestRow!.createdAt).toISOString(),
      quantityKg: 1200, areaHectares: 6, harvestedAt: harvestRow!.harvestedAt.toISOString(), notes: "nota revisada",
    };

    const setPermission = (capability: "seasons.update" | "harvests.update", allowed: boolean) => db.transaction(tx => {
      tx.insert(schema.agrohubUserPermissions).values({
        id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability, allowed, changedBy: ownerId,
      }).onConflictDoUpdate({
        target: [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability],
        set: { allowed, changedBy: ownerId },
      }).run();
    });
    const revokeBeforeAuditRead = (capability: "seasons.update" | "harvests.update") => {
      const originalSelect = db.select.bind(db);
      const originalTransaction = db.transaction.bind(db);
      return vi.spyOn(db, "select").mockImplementation(((fields?: Record<string, unknown>) => {
        if (fields?.userId === schema.agrohubAudit.userId && fields?.details === schema.agrohubAudit.details) {
          originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
            id: randomUUID(), workspaceId: farmId, farmId, userId: managerId,
            capability, allowed: false, changedBy: ownerId,
          }).onConflictDoUpdate({
            target: [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability],
            set: { allowed: false, changedBy: ownerId },
          }).run());
        }
        return originalSelect(fields as never);
      }) as typeof db.select);
    };

    try {
      await setPermission("seasons.update", true);
      const seasonFirst = await manager.production.updateSeason(seasonRequest);
      const seasonAudits = await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "season"), eq(schema.agrohubAudit.entityId, season.id), eq(schema.agrohubAudit.action, "updated"),
      ));
      await setPermission("seasons.update", true);
      const seasonSpy = revokeBeforeAuditRead("seasons.update");
      try {
        await expect(manager.production.updateSeason(seasonRequest)).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(seasonFirst).toEqual({ id: season.id, updatedAt: expect.any(Date) });
        expect(await db.select().from(schema.agrohubAudit).where(and(
          eq(schema.agrohubAudit.entityType, "season"), eq(schema.agrohubAudit.entityId, season.id), eq(schema.agrohubAudit.action, "updated"),
        ))).toEqual(seasonAudits);
      } finally {
        seasonSpy.mockRestore();
      }

      await setPermission("harvests.update", true);
      const harvestFirst = await manager.production.updateHarvest(harvestRequest);
      const harvestAudits = await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "harvest"), eq(schema.agrohubAudit.entityId, harvest.id), eq(schema.agrohubAudit.action, "updated"),
      ));
      await setPermission("harvests.update", true);
      const harvestSpy = revokeBeforeAuditRead("harvests.update");
      try {
        await expect(manager.production.updateHarvest(harvestRequest)).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(harvestFirst).toEqual({ id: harvest.id, updatedAt: expect.any(Date) });
        expect(await db.select().from(schema.agrohubAudit).where(and(
          eq(schema.agrohubAudit.entityType, "harvest"), eq(schema.agrohubAudit.entityId, harvest.id), eq(schema.agrohubAudit.action, "updated"),
        ))).toEqual(harvestAudits);
      } finally {
        harvestSpy.mockRestore();
      }
    } finally {
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.userId, managerId), eq(schema.agrohubUserPermissions.farmId, farmId),
      ));
      await db.delete(schema.agrohubMemberships).where(and(eq(schema.agrohubMemberships.userId, managerId), eq(schema.agrohubMemberships.workspaceId, farmId)));
    }
  });

  it("does not reveal another creator's harvest through an unreadable create replay", async () => {
    const schema = await import("../drizzle/schema");
    const worker = { ...owner, id: workerId, name: "Operador", email: "worker@example.test", role: "user" as const };
    const manager = callerFor(owner);
    const localSeasonId = randomUUID(); const localHarvestId = randomUUID();
    const seasonInput = { id: localSeasonId, fieldId, crop: "Soja", name: "Safra de replay", startedAt: "2026-09-01T00:00:00.000Z", endedAt: null };
    await manager.production.createSeason(seasonInput);
    const harvestInput = { id: localHarvestId, seasonId: localSeasonId, fieldId, quantityKg: 5_000, areaHectares: 10, harvestedAt: "2027-02-01T00:00:00.000Z", notes: "nota sintética" };
    await manager.production.createHarvest(harvestInput);
    await db.insert(schema.agrohubUserPermissions).values([
      { id: randomUUID(), workspaceId: farmId, farmId, userId: workerId, capability: "harvests.create", allowed: true, changedBy: ownerId },
      { id: randomUUID(), workspaceId: farmId, farmId, userId: workerId, capability: "harvests.read", allowed: false, changedBy: ownerId },
    ]);
    await expect(callerFor(worker).production.createHarvest(harvestInput)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("does not return seasons after membership is revoked before the list snapshot", async () => {
    const schema = await import("../drizzle/schema");
    const localSeasonId = randomUUID();
    await callerFor(owner).production.createSeason({
      id: localSeasonId, fieldId, crop: "Soja", name: "Safra protegida", startedAt: "2026-09-01T00:00:00.000Z", endedAt: null,
    });
    const manager = callerFor({ ...owner, id: managerId, role: "admin", name: "Gestor", email: "manager@example.test" });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, managerId), eq(schema.agrohubMemberships.workspaceId, farmId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(manager.production.seasons()).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: managerId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
      await db.delete(schema.agrohubSeasons).where(eq(schema.agrohubSeasons.id, localSeasonId));
    }
  });

  it("does not return harvests after membership is revoked before the list snapshot", async () => {
    const schema = await import("../drizzle/schema");
    const localSeasonId = randomUUID(); const localHarvestId = randomUUID();
    await callerFor(owner).production.createSeason({
      id: localSeasonId, fieldId, crop: "Soja", name: "Safra protegida", startedAt: "2026-09-01T00:00:00.000Z", endedAt: null,
    });
    await callerFor(owner).production.createHarvest({
      id: localHarvestId, seasonId: localSeasonId, fieldId, quantityKg: 1_000, areaHectares: 5,
      harvestedAt: "2027-02-01T00:00:00.000Z", notes: null,
    });
    const manager = callerFor({ ...owner, id: managerId, role: "admin", name: "Gestor", email: "manager@example.test" });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, managerId), eq(schema.agrohubMemberships.workspaceId, farmId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(manager.production.harvests()).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: managerId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
      await db.delete(schema.agrohubHarvests).where(eq(schema.agrohubHarvests.id, localHarvestId));
      await db.delete(schema.agrohubSeasons).where(eq(schema.agrohubSeasons.id, localSeasonId));
    }
  });

  it("keeps production lists limited to a worker's active field assignments", async () => {
    const schema = await import("../drizzle/schema");
    const unassignedFieldId = randomUUID();
    const assignedSeasonId = randomUUID(); const unassignedSeasonId = randomUUID();
    const assignedHarvestId = randomUUID(); const unassignedHarvestId = randomUUID();
    await db.insert(schema.agrohubFields).values({
      id: unassignedFieldId, workspaceId: farmId, farmId, name: "Talhão sem atribuição", areaHectares: 3, crop: "Milho",
      coordinates: [[-20, -50], [-20, -49], [-19, -49]], createdBy: ownerId,
    });
    await db.insert(schema.agrohubSeasons).values([
      { id: assignedSeasonId, workspaceId: farmId, farmId, fieldId, createdBy: ownerId, crop: "Soja", name: "Safra atribuída", startedAt: new Date("2026-09-01T00:00:00.000Z"), endedAt: null },
      { id: unassignedSeasonId, workspaceId: farmId, farmId, fieldId: unassignedFieldId, createdBy: ownerId, crop: "Milho", name: "Safra sem atribuição", startedAt: new Date("2026-09-01T00:00:00.000Z"), endedAt: null },
    ]);
    await db.insert(schema.agrohubHarvests).values([
      { id: assignedHarvestId, workspaceId: farmId, farmId, seasonId: assignedSeasonId, fieldId, createdBy: ownerId, quantityKg: 500, areaHectares: 2, harvestedAt: new Date("2027-02-01T00:00:00.000Z") },
      { id: unassignedHarvestId, workspaceId: farmId, farmId, seasonId: unassignedSeasonId, fieldId: unassignedFieldId, createdBy: ownerId, quantityKg: 700, areaHectares: 3, harvestedAt: new Date("2027-02-01T00:00:00.000Z") },
    ]);
    await db.insert(schema.agrohubUserPermissions).values([
      { id: randomUUID(), workspaceId: farmId, farmId, userId: workerId, capability: "farms.read", allowed: true, changedBy: ownerId },
      { id: randomUUID(), workspaceId: farmId, farmId, userId: workerId, capability: "seasons.read", allowed: true, changedBy: ownerId },
      { id: randomUUID(), workspaceId: farmId, farmId, userId: workerId, capability: "harvests.read", allowed: true, changedBy: ownerId },
    ]).onConflictDoUpdate({
      target: [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability],
      set: { allowed: true, changedBy: ownerId },
    });
    const worker = callerFor({ ...owner, id: workerId, name: "Operador", email: "worker@example.test", role: "user" });

    try {
      expect((await worker.production.seasons()).map(row => row.id)).toContain(assignedSeasonId);
      expect((await worker.production.seasons()).map(row => row.id)).not.toContain(unassignedSeasonId);
      expect((await worker.production.harvests()).map(row => row.id)).toContain(assignedHarvestId);
      expect((await worker.production.harvests()).map(row => row.id)).not.toContain(unassignedHarvestId);
    } finally {
      await db.delete(schema.agrohubHarvests).where(and(
        eq(schema.agrohubHarvests.id, assignedHarvestId), eq(schema.agrohubHarvests.farmId, farmId),
      ));
      await db.delete(schema.agrohubHarvests).where(eq(schema.agrohubHarvests.id, unassignedHarvestId));
      await db.delete(schema.agrohubSeasons).where(and(
        eq(schema.agrohubSeasons.id, assignedSeasonId), eq(schema.agrohubSeasons.farmId, farmId),
      ));
      await db.delete(schema.agrohubSeasons).where(eq(schema.agrohubSeasons.id, unassignedSeasonId));
      await db.delete(schema.agrohubFields).where(eq(schema.agrohubFields.id, unassignedFieldId));
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.userId, workerId), eq(schema.agrohubUserPermissions.farmId, farmId),
      ));
    }
  });

  it("updates an existing season with a legacy ID while requiring UUIDs for new seasons", async () => {
    const { agrohubSeasons } = await import("../drizzle/schema");
    const id = "season-legacy-fixture";
    const startedAt = new Date("2026-09-01T00:00:00.000Z");
    const updatedAt = new Date("2026-09-02T00:00:00.000Z");
    await db.insert(agrohubSeasons).values({
      id, workspaceId: farmId, farmId, fieldId, createdBy: ownerId,
      crop: "Soja", name: "Safra antiga", startedAt, updatedAt,
    });
    const input = {
      id, mutationId: randomUUID(), expectedUpdatedAt: updatedAt.toISOString(),
      crop: "Soja", name: "Safra revisada", startedAt: startedAt.toISOString(), endedAt: null,
    };
    const caller = callerFor(owner);
    const outsideOwner = { ...owner, id: otherOwnerId, farmId: otherFarmId, workspaceId: otherFarmId };

    await expect(caller.production.updateSeason(input)).resolves.toMatchObject({ id });
    expect((await caller.production.seasons()).find(season => season.id === id)?.name).toBe(input.name);
    await expect(callerFor(outsideOwner).production.updateSeason(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.production.createSeason({
      id, fieldId, crop: input.crop, name: input.name, startedAt: input.startedAt, endedAt: null,
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
