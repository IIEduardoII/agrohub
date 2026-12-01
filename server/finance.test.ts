import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const nativeSqliteAvailable = (() => {
  try { new (require("better-sqlite3") as new (path: string) => { close(): void })(":memory:").close(); return true; }
  catch { return false; }
})();

// The local host may lack the approved native addon; Docker runs this integration suite with its built addon.
(nativeSqliteAvailable ? describe : describe.skip)("finance router", () => {
  const originalDbPath = process.env.AGROHUB_DB_PATH;
  const testDir = mkdtempSync(join(tmpdir(), "agrohub-finance-"));
  const farmId = randomUUID();
  const otherFarmId = randomUUID();
  const ownerId = randomUUID();
  const otherOwnerId = randomUUID();
  const workerId = randomUUID();
  const adminId = randomUUID();
  const fieldId = randomUUID();
  const seasonId = randomUUID();
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;
  let appRouter: (typeof import("./routers"))["appRouter"];
  let owner: { id: string; name: string; email: string; role: "owner"; farmId: string; workspaceId: string; active: true; createdAt: Date };
  let otherFieldId: string;

  beforeAll(async () => {
    process.env.AGROHUB_DB_PATH = join(testDir, "finance.sqlite");
    vi.resetModules();
    const schema = await import("../drizzle/schema");
    const database = await (await import("./db")).getDb();
    db = database;
    appRouter = (await import("./routers")).appRouter;
    owner = { id: ownerId, name: "Proprietária de teste", email: "owner@example.test", role: "owner", farmId, workspaceId: farmId, active: true, createdAt: new Date() };
    await database.insert(schema.agrohubUsers).values({ id: ownerId, name: owner.name, email: owner.email, passwordHash: "test-only-hash", role: "owner", farmId, emailVerifiedAt: new Date() });
    await database.insert(schema.agrohubFarms).values([
      { id: farmId, name: "Fazenda de teste", createdBy: ownerId },
      { id: otherFarmId, name: "Outra fazenda", createdBy: ownerId },
    ]);
    await database.insert(schema.agrohubUsers).values([
      { id: otherOwnerId, name: "Outra conta", email: "other@example.test", passwordHash: "test-only-hash", role: "owner", farmId: otherFarmId, emailVerifiedAt: new Date() },
      { id: workerId, name: "Operador de teste", email: "worker@example.test", passwordHash: "test-only-hash", role: "user", farmId },
    ]);
    otherFieldId = randomUUID();
    await database.insert(schema.agrohubFields).values([
      { id: fieldId, farmId, name: "Talhão de teste", areaHectares: 12, crop: "Soja", coordinates: [[-20, -50], [-20, -49], [-19, -49]] },
      { id: otherFieldId, farmId: otherFarmId, name: "Talhão isolado", areaHectares: 8, crop: "Milho", coordinates: [[-21, -51], [-21, -50], [-20, -50]] },
    ]);
    await database.insert(schema.agrohubSeasons).values({ id: seasonId, farmId, fieldId, createdBy: ownerId, crop: "Soja", name: "Safra sintética", startedAt: new Date("2026-09-01T00:00:00.000Z") });
  });

  afterAll(() => {
    if (originalDbPath === undefined) delete process.env.AGROHUB_DB_PATH;
    else process.env.AGROHUB_DB_PATH = originalDbPath;
    rmSync(testDir, { recursive: true, force: true });
  });

  const callerFor = (user: typeof owner) => appRouter.createCaller({
    req: {} as never, res: {} as never, user: null, agroUser: user,
  });
  const entryId = randomUUID();
  const input = {
    id: entryId, kind: "expense" as const, category: "Insumos", description: "Sementes sintéticas",
    amountCents: 12_345, occurredAt: "2026-11-10T12:00:00.000Z", dueAt: "2026-11-20T12:00:00.000Z",
    settledAt: null, fieldId,
  };

  it("creates farm-scoped entries idempotently and audits once", async () => {
    const caller = callerFor(owner);
    const first = await caller.finance.create(input);
    const repeated = await caller.finance.create(input);
    const entries = await caller.finance.list();
    const auditRows = await db.select().from((await import("../drizzle/schema")).agrohubAudit);
    expect(first).toEqual({ id: entryId, updatedAt: expect.any(Date) });
    expect(repeated).toEqual(first);
    expect(entries).toHaveLength(1);
    expect(auditRows).toHaveLength(1);
  });

  it("does not create a finance entry after the manager membership is revoked", async () => {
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
      await expect(callerFor(owner).finance.create({ ...input, id })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubFinanceEntries).where(eq(schema.agrohubFinanceEntries.id, id))).toEqual([]);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "created"),
      ))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not create a finance entry after either required capability is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const managerId = randomUUID();
    const manager = { ...owner, id: managerId, name: "Gestor de teste", email: `manager-${managerId}@example.test`, role: "admin" as const };
    const permissionKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    await db.insert(schema.agrohubUsers).values({
      id: managerId, name: manager.name, email: manager.email, passwordHash: "test-only-hash", role: "admin", farmId, emailVerifiedAt: new Date(),
    });
    await db.insert(schema.agrohubMemberships).values({
      userId: managerId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId,
    }).onConflictDoNothing();

    try {
      for (const capability of ["farms.read", "finance.create"] as const) {
        await db.insert(schema.agrohubUserPermissions).values(["farms.read", "finance.create"].map(required => ({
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
          await expect(callerFor(manager).finance.create({ ...input, id })).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(await db.select().from(schema.agrohubFinanceEntries).where(eq(schema.agrohubFinanceEntries.id, id))).toEqual([]);
          expect(await db.select().from(schema.agrohubAudit).where(and(
            eq(schema.agrohubAudit.entityType, "finance_entry"), eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "created"),
          ))).toEqual([]);
        } finally {
          transactionSpy.mockRestore();
        }
      }
    } finally {
      await db.delete(schema.agrohubUserPermissions).where(eq(schema.agrohubUserPermissions.userId, managerId));
      await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, managerId));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, managerId));
    }
  });

  it("does not update or void finance after either required capability is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const managerId = randomUUID();
    const manager = { ...owner, id: managerId, name: "Gestor sintético", email: `finance-update-${managerId}@example.test`, role: "admin" as const };
    const permissionKey = [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability];
    const managerCaller = callerFor(manager);
    const entryIds: string[] = [];
    await db.insert(schema.agrohubUsers).values({ id: managerId, name: manager.name, email: manager.email, passwordHash: "test-only-hash", role: "admin", farmId, emailVerifiedAt: new Date() });
    await db.insert(schema.agrohubMemberships).values({ userId: managerId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();

    try {
      for (const action of ["update", "void"] as const) {
        for (const capability of ["farms.read", "finance.update"] as const) {
          await db.insert(schema.agrohubUserPermissions).values(["farms.read", "finance.update"].map(required => ({
            id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability: required, allowed: true, changedBy: ownerId,
          }))).onConflictDoUpdate({ target: permissionKey, set: { allowed: true, changedBy: ownerId } });

          const id = randomUUID();
          entryIds.push(id);
          const created = await callerFor(owner).finance.create({ ...input, id, description: "Lançamento antes da revogação" });
          const originalTransaction = db.transaction.bind(db);
          const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
            originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
              id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability, allowed: false, changedBy: ownerId,
            }).onConflictDoUpdate({ target: permissionKey, set: { allowed: false, changedBy: ownerId } }).run());
            return originalTransaction(callback as never, config as never);
          }) as typeof db.transaction);

          try {
            if (action === "update") {
              await expect(managerCaller.finance.update({
                id, mutationId: randomUUID(), expectedUpdatedAt: created.updatedAt.toISOString(), kind: input.kind,
                category: input.category, description: "Edição após revogação", amountCents: input.amountCents + 1,
                occurredAt: input.occurredAt, dueAt: input.dueAt, settledAt: input.settledAt, fieldId, seasonId: null,
              })).rejects.toMatchObject({ code: "FORBIDDEN" });
              const [unchanged] = await db.select().from(schema.agrohubFinanceEntries).where(eq(schema.agrohubFinanceEntries.id, id));
              expect(unchanged?.description).toBe("Lançamento antes da revogação");
              expect(await db.select().from(schema.agrohubAudit).where(and(
                eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "updated"),
              ))).toEqual([]);
            } else {
              await expect(managerCaller.finance.void({
                id, mutationId: randomUUID(), expectedUpdatedAt: created.updatedAt.toISOString(), reason: "Estorno após revogação",
              })).rejects.toMatchObject({ code: "FORBIDDEN" });
              const [unchanged] = await db.select().from(schema.agrohubFinanceEntries).where(eq(schema.agrohubFinanceEntries.id, id));
              expect(unchanged?.voidedAt).toBeNull();
              expect(await db.select().from(schema.agrohubAudit).where(and(
                eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "voided"),
              ))).toEqual([]);
            }
          } finally {
            transactionSpy.mockRestore();
          }
        }
      }
    } finally {
      await db.delete(schema.agrohubAudit).where(inArray(schema.agrohubAudit.entityId, entryIds));
      await db.delete(schema.agrohubFinanceEntries).where(inArray(schema.agrohubFinanceEntries.id, entryIds));
      await db.delete(schema.agrohubUserPermissions).where(eq(schema.agrohubUserPermissions.userId, managerId));
      await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, managerId));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, managerId));
    }
  });

  it("does not update or void finance after the manager membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    const created = await callerFor(owner).finance.create({ ...input, id });
    const mutationId = randomUUID();
    const beforeAudits = await db.select().from(schema.agrohubAudit).where(eq(schema.agrohubAudit.entityId, id));
    const originalTransaction = db.transaction.bind(db);
    const revokeBeforeTransaction = () => vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, farmId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    const updateSpy = revokeBeforeTransaction();
    try {
      await expect(callerFor(owner).finance.update({
        id, mutationId, expectedUpdatedAt: created.updatedAt.toISOString(), kind: input.kind, category: input.category,
        description: "Tentativa sem acesso", amountCents: input.amountCents + 1, occurredAt: input.occurredAt,
        dueAt: input.dueAt, settledAt: input.settledAt, fieldId: input.fieldId, seasonId: null,
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [unchanged] = await db.select().from(schema.agrohubFinanceEntries).where(eq(schema.agrohubFinanceEntries.id, id));
      expect(unchanged?.description).toBe(input.description);
      expect(await db.select().from(schema.agrohubAudit).where(eq(schema.agrohubAudit.entityId, id))).toEqual(beforeAudits);
    } finally {
      updateSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }

    const voidSpy = revokeBeforeTransaction();
    try {
      await expect(callerFor(owner).finance.void({
        id, mutationId: randomUUID(), expectedUpdatedAt: created.updatedAt.toISOString(), reason: "Tentativa sem acesso",
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [unchanged] = await db.select().from(schema.agrohubFinanceEntries).where(eq(schema.agrohubFinanceEntries.id, id));
      expect(unchanged?.voidedAt).toBeNull();
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "voided"),
      ))).toEqual([]);
    } finally {
      voidSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId: farmId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    }
  });

  it("does not update a finance entry if trash moves it after the preflight read", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    const created = await callerFor(owner).finance.create({ ...input, id });
    const originalTransaction = db.transaction.bind(db);
    const trashBeforeTransaction = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        // Same-millisecond tombstones can retain the optimistic version value.
        tx.update(schema.agrohubFinanceEntries).set({ deletedAt: new Date(), updatedAt: created.updatedAt }).where(eq(schema.agrohubFinanceEntries.id, id)).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).finance.update({
        id, mutationId: randomUUID(), expectedUpdatedAt: created.updatedAt.toISOString(), kind: input.kind,
        category: input.category, description: "Edição concorrente da lixeira", amountCents: input.amountCents + 1,
        occurredAt: input.occurredAt, dueAt: input.dueAt, settledAt: input.settledAt, fieldId: input.fieldId, seasonId: null,
      })).rejects.toMatchObject({ code: "CONFLICT" });
      const [persisted] = await db.select().from(schema.agrohubFinanceEntries).where(eq(schema.agrohubFinanceEntries.id, id));
      expect(persisted?.deletedAt).toBeInstanceOf(Date);
      expect(persisted?.description).toBe(input.description);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "updated"),
      ))).toEqual([]);
    } finally {
      trashBeforeTransaction.mockRestore();
    }
  });

  it("does not void a finance entry if trash moves it after the preflight read", async () => {
    const schema = await import("../drizzle/schema");
    const id = randomUUID();
    const created = await callerFor(owner).finance.create({ ...input, id });
    const originalTransaction = db.transaction.bind(db);
    const trashBeforeTransaction = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        // Same-millisecond tombstones can retain the optimistic version value.
        tx.update(schema.agrohubFinanceEntries).set({ deletedAt: new Date(), updatedAt: created.updatedAt }).where(eq(schema.agrohubFinanceEntries.id, id)).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(callerFor(owner).finance.void({
        id, mutationId: randomUUID(), expectedUpdatedAt: created.updatedAt.toISOString(), reason: "Estorno concorrente da lixeira",
      })).rejects.toMatchObject({ code: "CONFLICT" });
      const [persisted] = await db.select().from(schema.agrohubFinanceEntries).where(eq(schema.agrohubFinanceEntries.id, id));
      expect(persisted?.deletedAt).toBeInstanceOf(Date);
      expect(persisted?.voidedAt).toBeNull();
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "voided"),
      ))).toEqual([]);
    } finally {
      trashBeforeTransaction.mockRestore();
    }
  });

  it("rejects reusing an id with different contents and rejects another farm's field", async () => {
    const caller = callerFor(owner);
    await expect(caller.finance.create({ ...input, amountCents: input.amountCents + 1 })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.finance.create({ ...input, id: randomUUID(), fieldId: otherFieldId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("blocks an operational user from reading financial records", async () => {
    const worker = { ...owner, id: workerId, role: "user" as const };
    await expect(callerFor(worker).finance.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("allows authorized write-only finance mutations but returns minimal acknowledgements", async () => {
    const schema = await import("../drizzle/schema");
    const admin = { ...owner, id: adminId, name: "Gestor de teste", email: "admin@example.test", role: "admin" as const };
    await db.insert(schema.agrohubUsers).values({ id: adminId, name: admin.name, email: admin.email, passwordHash: "test-only-hash", role: "admin", farmId, emailVerifiedAt: new Date() });
    await db.insert(schema.agrohubMemberships).values({ userId: adminId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    for (const [capability, allowed] of [["finance.update", true], ["finance.read", false]] as const) {
      await db.insert(schema.agrohubUserPermissions).values({ id: randomUUID(), farmId, userId: adminId, capability, allowed, changedBy: ownerId });
    }
    const manager = callerFor(admin);
    const updateEntry = await callerFor(owner).finance.create({ ...input, id: randomUUID(), description: "Valor que não deve ser exposto" });
    const updateRequest = {
      id: updateEntry.id, mutationId: randomUUID(), expectedUpdatedAt: updateEntry.updatedAt.toISOString(), kind: input.kind,
      category: input.category, description: "Tentativa de edição sem leitura", amountCents: input.amountCents,
      occurredAt: input.occurredAt, dueAt: input.dueAt, settledAt: input.settledAt, fieldId, seasonId: null,
    };
    const updated = await manager.finance.update(updateRequest);
    expect(updated).toMatchObject({ id: updateEntry.id, updatedAt: expect.any(Date) });
    expect(updated).not.toHaveProperty("description");
    await expect(callerFor(owner).finance.update(updateRequest)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(manager.finance.update({ ...updateRequest, expectedUpdatedAt: updated.updatedAt.toISOString(), description: "Reuso com versão atual" }))
      .rejects.toMatchObject({ code: "CONFLICT" });

    const voidEntry = await callerFor(owner).finance.create({ ...input, id: randomUUID(), description: "Valor confidencial para estorno" });
    const voidRequest = {
      id: voidEntry.id, mutationId: randomUUID(), expectedUpdatedAt: voidEntry.updatedAt.toISOString(), reason: "Estorno sem leitura",
    };
    const voided = await manager.finance.void(voidRequest);
    expect(voided).toMatchObject({ id: voidEntry.id, updatedAt: expect.any(Date), voidedAt: expect.any(Date), voidReason: "Estorno sem leitura" });
    expect(voided).not.toHaveProperty("description");
    expect(voided).not.toHaveProperty("amountCents");
    await expect(callerFor(owner).finance.void(voidRequest)).rejects.toMatchObject({ code: "CONFLICT" });

    const { eq } = await import("drizzle-orm");
    const [persistedUpdate] = await db.select().from(schema.agrohubFinanceEntries).where(eq(schema.agrohubFinanceEntries.id, updateEntry.id));
    const [persistedVoid] = await db.select().from(schema.agrohubFinanceEntries).where(eq(schema.agrohubFinanceEntries.id, voidEntry.id));
    expect(persistedUpdate?.description).toBe("Tentativa de edição sem leitura");
    expect(persistedVoid?.voidedAt).toEqual(voided.voidedAt);
  });

  it("rechecks finance permission before acknowledging an update replay", async () => {
    const schema = await import("../drizzle/schema");
    const managerId = randomUUID();
    const managerActor = { ...owner, id: managerId, name: "Gestor sintético", email: `manager-${managerId}@example.test`, role: "admin" as const };
    await db.insert(schema.agrohubUsers).values({ id: managerId, name: managerActor.name, email: managerActor.email, passwordHash: "test-only-hash", role: "admin", farmId, emailVerifiedAt: new Date() });
    await db.insert(schema.agrohubMemberships).values({ userId: managerId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    await db.insert(schema.agrohubUserPermissions).values({ id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability: "finance.update", allowed: true, changedBy: ownerId });
    const id = randomUUID();
    const created = await callerFor(owner).finance.create({ ...input, id, description: "Entrada antes do replay" });
    const request = {
      id, mutationId: randomUUID(), expectedUpdatedAt: created.updatedAt.toISOString(), kind: input.kind, category: input.category,
      description: "Entrada atualizada", amountCents: input.amountCents, occurredAt: input.occurredAt,
      dueAt: input.dueAt, settledAt: input.settledAt, fieldId, seasonId: null,
    };
    const manager = callerFor(managerActor);
    await manager.finance.update(request);
    const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "finance_entry"), eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "updated"),
    ));
    const originalSelect = db.select.bind(db);
    const originalTransaction = db.transaction.bind(db);
    const selectSpy = vi.spyOn(db, "select").mockImplementation(((fields?: Record<string, unknown>) => {
      if (fields?.userId === schema.agrohubAudit.userId && fields?.details === schema.agrohubAudit.details) {
        originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
          id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability: "finance.update", allowed: false, changedBy: ownerId,
        }).onConflictDoUpdate({
          target: [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability],
          set: { allowed: false, changedBy: ownerId },
        }).run());
      }
      return originalSelect(fields as never);
    }) as typeof db.select);

    try {
      await expect(manager.finance.update(request)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "finance_entry"), eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "updated"),
      ))).toEqual(auditBefore);
    } finally {
      selectSpy.mockRestore();
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.userId, managerId), eq(schema.agrohubUserPermissions.farmId, farmId),
        eq(schema.agrohubUserPermissions.capability, "finance.update"),
      ));
      await db.delete(schema.agrohubMemberships).where(and(eq(schema.agrohubMemberships.userId, managerId), eq(schema.agrohubMemberships.workspaceId, farmId)));
    }
  });

  it("rechecks finance permission before acknowledging a void replay", async () => {
    const schema = await import("../drizzle/schema");
    const managerId = randomUUID();
    const managerActor = { ...owner, id: managerId, name: "Gestor sintético", email: `void-manager-${managerId}@example.test`, role: "admin" as const };
    await db.insert(schema.agrohubUsers).values({ id: managerId, name: managerActor.name, email: managerActor.email, passwordHash: "test-only-hash", role: "admin", farmId, emailVerifiedAt: new Date() });
    await db.insert(schema.agrohubMemberships).values({ userId: managerId, workspaceId: farmId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    await db.insert(schema.agrohubUserPermissions).values({ id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability: "finance.update", allowed: true, changedBy: ownerId });
    const id = randomUUID();
    const created = await callerFor(owner).finance.create({ ...input, id, description: "Entrada antes do replay de estorno" });
    const request = { id, mutationId: randomUUID(), expectedUpdatedAt: created.updatedAt.toISOString(), reason: "Estorno sintético" };
    const manager = callerFor(managerActor);
    const first = await manager.finance.void(request);
    const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "finance_entry"), eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "voided"),
    ));
    const originalSelect = db.select.bind(db);
    const originalTransaction = db.transaction.bind(db);
    const selectSpy = vi.spyOn(db, "select").mockImplementation(((fields?: Record<string, unknown>) => {
      if (fields?.userId === schema.agrohubAudit.userId && fields?.details === schema.agrohubAudit.details) {
        originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
          id: randomUUID(), workspaceId: farmId, farmId, userId: managerId, capability: "finance.update", allowed: false, changedBy: ownerId,
        }).onConflictDoUpdate({
          target: [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability],
          set: { allowed: false, changedBy: ownerId },
        }).run());
      }
      return originalSelect(fields as never);
    }) as typeof db.select);

    try {
      await expect(manager.finance.void(request)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "finance_entry"), eq(schema.agrohubAudit.entityId, id), eq(schema.agrohubAudit.action, "voided"),
      ))).toEqual(auditBefore);
      expect(first.voidReason).toBe(request.reason);
    } finally {
      selectSpy.mockRestore();
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.userId, managerId), eq(schema.agrohubUserPermissions.farmId, farmId),
        eq(schema.agrohubUserPermissions.capability, "finance.update"),
      ));
      await db.delete(schema.agrohubMemberships).where(and(eq(schema.agrohubMemberships.userId, managerId), eq(schema.agrohubMemberships.workspaceId, farmId)));
    }
  });

  it("honors capability overrides while keeping finance scoped to assigned fields", async () => {
    const schema = await import("../drizzle/schema");
    const worker = { ...owner, id: workerId, role: "user" as const };
    await db.insert(schema.agrohubUserPermissions).values({ id: randomUUID(), farmId, userId: workerId, capability: "finance.create", allowed: true, changedBy: ownerId });
    const caller = callerFor(worker);
    const workerEntry = { ...input, id: randomUUID(), description: "Despesa de campo", amountCents: 3500 };
    await expect(caller.finance.create({ ...workerEntry, fieldId: null })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.finance.create(workerEntry)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await db.insert(schema.agrohubAssignments).values({ id: randomUUID(), userId: workerId, fieldId, assignedBy: ownerId });
    await expect(caller.finance.create(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.finance.create(workerEntry)).resolves.toMatchObject({ id: workerEntry.id, updatedAt: expect.any(Date) });
    await expect(caller.finance.create(workerEntry)).resolves.toMatchObject({ id: workerEntry.id, updatedAt: expect.any(Date) });
    await db.insert(schema.agrohubUserPermissions).values({ id: randomUUID(), farmId, userId: workerId, capability: "finance.read", allowed: true, changedBy: ownerId });
    await expect(caller.finance.update({ id: workerEntry.id, mutationId: randomUUID(), expectedUpdatedAt: new Date().toISOString(), kind: "expense", category: "Insumos", description: "Bloqueado", amountCents: 3500, occurredAt: input.occurredAt, dueAt: input.dueAt, settledAt: null, fieldId, seasonId: null })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.finance.list()).resolves.toEqual(expect.any(Array));
  });

  it("does not let a capability override turn an operational user into a team manager", async () => {
    const schema = await import("../drizzle/schema");
    await db.insert(schema.agrohubUserPermissions).values({ id: randomUUID(), farmId, userId: workerId, capability: "team.manage", allowed: true, changedBy: ownerId });
    const worker = { ...owner, id: workerId, role: "user" as const };
    await expect(callerFor(worker).team.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("does not expose one farm's entries to another owner", async () => {
    const otherOwner = { ...owner, id: otherOwnerId, email: "other@example.test", farmId: otherFarmId, workspaceId: otherFarmId };
    await expect(callerFor(otherOwner).finance.list()).resolves.toEqual([]);
  });

  it("rejects invalid amounts and due dates before insertion", async () => {
    const caller = callerFor(owner);
    await expect(caller.finance.create({ ...input, id: randomUUID(), amountCents: 0 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.finance.create({ ...input, id: randomUUID(), dueAt: "2026-11-09T12:00:00.000Z" })).rejects.toThrow();
    expect((await caller.finance.list()).map(entry => entry.id)).toContain(entryId);
  });

  it("validates farm and field when linking a finance entry to a season", async () => {
    const caller = callerFor(owner); const linked = { ...input, id: randomUUID(), seasonId };
    const saved = await caller.finance.create(linked);
    expect(saved).toEqual({ id: linked.id, updatedAt: expect.any(Date) });
    const { eq } = await import("drizzle-orm");
    const [persisted] = await db.select().from((await import("../drizzle/schema")).agrohubFinanceEntries).where(eq((await import("../drizzle/schema")).agrohubFinanceEntries.id, linked.id));
    expect(persisted).toMatchObject({ seasonId, fieldId });
    await expect(caller.finance.create({ ...linked, id: randomUUID(), fieldId: null })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("keeps linked finance entries inside the inclusive season period", async () => {
    const caller = callerFor(owner);
    await expect(caller.finance.create({ ...input, id: randomUUID(), seasonId, occurredAt: "2026-08-31T12:00:00.000Z" }))
      .rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("dentro do período da safra") });

    const linked = await caller.finance.create({ ...input, id: randomUUID(), seasonId });
    await expect(caller.finance.update({
      id: linked.id, mutationId: randomUUID(), expectedUpdatedAt: linked.updatedAt.toISOString(), kind: input.kind,
      category: input.category, description: input.description, amountCents: input.amountCents,
      occurredAt: "2026-08-31T12:00:00.000Z", dueAt: input.dueAt, settledAt: input.settledAt, fieldId, seasonId,
    })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("dentro do período da safra") });

    const season = (await caller.production.seasons()).find(item => item.id === seasonId)!;
    await expect(caller.production.updateSeason({
      id: seasonId, mutationId: randomUUID(), expectedUpdatedAt: season.updatedAt.toISOString(), crop: season.crop,
      name: season.name, startedAt: "2026-09-01T00:00:00.000Z", endedAt: "2026-10-31T00:00:00.000Z",
    })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("lançamentos financeiros válidos vinculados") });
  });

  it("edits entries with optimistic concurrency and replays the same mutation idempotently", async () => {
    const caller = callerFor(owner); const current = (await caller.finance.list()).find(entry => entry.id === entryId)!;
    const update = { id: entryId, mutationId: randomUUID(), expectedUpdatedAt: current.updatedAt.toISOString(), kind: "expense" as const, category: "Sementes", description: "Compra revisada", amountCents: 22_500, occurredAt: input.occurredAt, dueAt: input.dueAt, settledAt: input.settledAt, fieldId, seasonId };
    const saved = await caller.finance.update(update);
    const replay = await caller.finance.update(update);
    expect(saved).toMatchObject({ id: entryId, updatedAt: expect.any(Date) });
    expect(saved).not.toHaveProperty("description");
    expect(replay.updatedAt).toEqual(saved.updatedAt);
    expect((await caller.finance.list()).find(entry => entry.id === entryId)?.seasonId).toBe(seasonId);
    const auditRows = await db.select().from((await import("../drizzle/schema")).agrohubAudit);
    expect(auditRows.filter(row => row.action === "updated" && row.entityId === entryId)).toHaveLength(1);
    expect(auditRows.find(row => row.action === "updated" && row.entityId === entryId)?.details).toMatchObject({ operation: "update", mutationId: update.mutationId, before: { amountCents: input.amountCents }, after: { amountCents: update.amountCents, seasonId } });
    await expect(caller.finance.update({ ...update, description: "Conteúdo diferente" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.finance.update({ ...update, mutationId: randomUUID() })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("rejects an update replay after a newer mutation changes the finance entry", async () => {
    const caller = callerFor(owner);
    const id = randomUUID();
    const created = await caller.finance.create({ ...input, id, description: "Lançamento antes das edições" });
    const first = {
      id, mutationId: randomUUID(), expectedUpdatedAt: created.updatedAt.toISOString(), kind: "expense" as const,
      category: input.category, description: "Primeira edição", amountCents: 20_000, occurredAt: input.occurredAt,
      dueAt: input.dueAt, settledAt: input.settledAt, fieldId, seasonId: null,
    };
    const firstAck = await caller.finance.update(first);
    const second = { ...first, mutationId: randomUUID(), expectedUpdatedAt: firstAck.updatedAt.toISOString(), description: "Edição mais recente", amountCents: 30_000 };
    await caller.finance.update(second);

    await expect(caller.finance.update(first)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await caller.finance.list()).find(entry => entry.id === id)).toMatchObject({ description: second.description, amountCents: second.amountCents });
  });

  it("voids without deleting, records reason, excludes it from totals and supports safe replay", async () => {
    const caller = callerFor(owner); const current = (await caller.finance.list()).find(entry => entry.id === entryId)!;
    const request = { id: entryId, mutationId: randomUUID(), expectedUpdatedAt: current.updatedAt.toISOString(), reason: "Duplicidade sintética" };
    const saved = await caller.finance.void(request); const replay = await caller.finance.void(request);
    expect(saved).toMatchObject({ id: entryId, voidReason: request.reason, voidedAt: expect.any(Date), updatedAt: expect.any(Date) });
    expect(saved).not.toHaveProperty("description");
    expect(saved).not.toHaveProperty("amountCents");
    expect(replay.voidedAt).toEqual(saved.voidedAt);
    await expect(caller.finance.void({ ...request, reason: "Motivo divergente" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await caller.finance.list()).some(entry => entry.id === entryId && entry.voidedAt)).toBe(true);
    await expect(caller.finance.void({ ...request, mutationId: randomUUID() })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("rechecks field assignment before replaying finance update or void", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const worker = { ...owner, id: workerId, role: "user" as const };
    const workerCaller = callerFor(worker);
    await db.delete(schema.agrohubAssignments).where(and(eq(schema.agrohubAssignments.userId, workerId), eq(schema.agrohubAssignments.fieldId, fieldId)));
    await db.insert(schema.agrohubUserPermissions).values({ id: randomUUID(), farmId, userId: workerId, capability: "finance.update", allowed: true, changedBy: ownerId })
      .onConflictDoUpdate({ target: [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability], set: { allowed: true } });
    await db.insert(schema.agrohubUserPermissions).values({ id: randomUUID(), farmId, userId: workerId, capability: "finance.read", allowed: true, changedBy: ownerId })
      .onConflictDoUpdate({ target: [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability], set: { allowed: true } });

    const updateEntry = await callerFor(owner).finance.create({ ...input, id: randomUUID(), description: "Atualização reexecutada" });
    await db.insert(schema.agrohubAssignments).values({ id: randomUUID(), userId: workerId, fieldId, assignedBy: ownerId });
    const updateRequest = {
      id: updateEntry.id, mutationId: randomUUID(), expectedUpdatedAt: updateEntry.updatedAt.toISOString(), kind: input.kind,
      category: input.category, description: "Descrição atualizada", amountCents: input.amountCents,
      occurredAt: input.occurredAt, dueAt: input.dueAt, settledAt: input.settledAt, fieldId, seasonId: null,
    };
    await workerCaller.finance.update(updateRequest);
    await expect(workerCaller.finance.update(updateRequest)).resolves.toMatchObject({ id: updateEntry.id, updatedAt: expect.any(Date) });
    await db.delete(schema.agrohubAssignments).where(and(eq(schema.agrohubAssignments.userId, workerId), eq(schema.agrohubAssignments.fieldId, fieldId)));
    await expect(workerCaller.finance.update(updateRequest)).rejects.toMatchObject({ code: "FORBIDDEN" });

    const voidEntry = await callerFor(owner).finance.create({ ...input, id: randomUUID(), description: "Estorno reexecutado" });
    await db.insert(schema.agrohubAssignments).values({ id: randomUUID(), userId: workerId, fieldId, assignedBy: ownerId });
    const voidRequest = { id: voidEntry.id, mutationId: randomUUID(), expectedUpdatedAt: voidEntry.updatedAt.toISOString(), reason: "Motivo sintético" };
    await workerCaller.finance.void(voidRequest);
    await expect(workerCaller.finance.void(voidRequest)).resolves.toMatchObject({ id: voidEntry.id, voidReason: voidRequest.reason, voidedAt: expect.any(Date), updatedAt: expect.any(Date) });
    await db.delete(schema.agrohubAssignments).where(and(eq(schema.agrohubAssignments.userId, workerId), eq(schema.agrohubAssignments.fieldId, fieldId)));
    await expect(workerCaller.finance.void(voidRequest)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
