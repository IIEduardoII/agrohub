import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

describe("offline field boundary update contract", () => {
  const oldDbPath = process.env.AGROHUB_DB_PATH;
  const dir = mkdtempSync(join(tmpdir(), "agrohub-field-boundary-update-"));
  const workspaceId = randomUUID();
  const farmId = randomUUID();
  const ownerId = randomUUID();
  const userId = randomUUID();
  const fieldId = randomUUID();
  const original = [[-20, -50], [-20, -49], [-19, -49]] as [number, number][];
  const changed = [[-20.1, -50], [-20, -49], [-19, -49]] as [number, number][];
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;
  let owner: ReturnType<(typeof import("./routers"))["appRouter"]["createCaller"]>;
  let worker: ReturnType<(typeof import("./routers"))["appRouter"]["createCaller"]>;

  beforeAll(async () => {
    process.env.AGROHUB_DB_PATH = join(dir, "fields.sqlite");
    vi.resetModules();
    const schema = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    db = await (await import("./db")).getDb();
    await db.insert(schema.agrohubUsers).values([
      { id: ownerId, name: "Owner sintético", email: "field-owner@example.test", passwordHash: "test-only", role: "owner", active: true },
      { id: userId, name: "Operador sintético", email: "field-worker@example.test", passwordHash: "test-only", role: "user", active: true },
    ]);
    await db.insert(schema.agrohubWorkspaces).values({ id: workspaceId, name: "Workspace de teste", createdBy: ownerId });
    await db.insert(schema.agrohubFarms).values({ id: farmId, name: "Fazenda de teste", workspaceId, createdBy: ownerId });
    await db.update(schema.agrohubUsers).set({ workspaceId, farmId }).where(eq(schema.agrohubUsers.id, ownerId));
    await db.insert(schema.agrohubMemberships).values([
      { userId: ownerId, workspaceId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId },
      { userId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: ownerId },
    ]).onConflictDoNothing();
    await db.insert(schema.agrohubFields).values({ id: fieldId, workspaceId, farmId, name: "Talhão QA", areaHectares: 12, crop: "Soja", coordinates: original });
    await db.insert(schema.agrohubAssignments).values({ id: randomUUID(), workspaceId, userId, fieldId, assignedBy: ownerId });
    await db.insert(schema.agrohubUserPermissions).values([
      { id: randomUUID(), workspaceId, farmId, userId, capability: "farms.read", allowed: true, changedBy: ownerId },
      { id: randomUUID(), workspaceId, farmId, userId, capability: "fields.read", allowed: true, changedBy: ownerId },
      { id: randomUUID(), workspaceId, farmId, userId, capability: "fields.update", allowed: true, changedBy: ownerId },
    ]);
    const { appRouter } = await import("./routers");
    owner = appRouter.createCaller({ req: {} as never, res: {} as never, user: null, agroUser: { id: ownerId, name: "Owner sintético", email: "field-owner@example.test", role: "owner", farmId, workspaceId, active: true, createdAt: new Date() } });
    worker = appRouter.createCaller({ req: {} as never, res: {} as never, user: null, agroUser: { id: userId, name: "Operador sintético", email: "field-worker@example.test", role: "user", farmId, workspaceId, active: true, createdAt: new Date() } });
  });

  afterAll(() => {
    if (oldDbPath === undefined) delete process.env.AGROHUB_DB_PATH; else process.env.AGROHUB_DB_PATH = oldDbPath;
    rmSync(dir, { recursive: true, force: true });
  });

  it("updates a field geometry once and returns an idempotent acknowledgement on replay", async () => {
    const mutationId = randomUUID();
    const input = { id: fieldId, mutationId, expectedCoordinates: original, coordinates: changed };
    const first = await owner.fields.updateBoundary(input);
    const replay = await owner.fields.updateBoundary(input);
    expect(first).toEqual({ id: fieldId });
    expect(replay).toEqual(first);
    expect((await db.select().from((await import("../drizzle/schema")).agrohubFields))[0]?.coordinates).toEqual(changed);
    expect((await db.select().from((await import("../drizzle/schema")).agrohubAudit).where((await import("drizzle-orm")).eq((await import("../drizzle/schema")).agrohubAudit.id, mutationId)))).toHaveLength(1);
  });

  it("rejects a stale geometry snapshot without overwriting the current boundary", async () => {
    const staleId = randomUUID();
    await expect(owner.fields.updateBoundary({ id: fieldId, mutationId: staleId, expectedCoordinates: original, coordinates: original })).rejects.toMatchObject({ code: "CONFLICT" });
    const [field] = await db.select().from((await import("../drizzle/schema")).agrohubFields);
    expect(field?.coordinates).toEqual(changed);
  });

  it("requires fields.update and an assignment for worker edits", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    await db.delete(schema.agrohubUserPermissions).where(and(eq(schema.agrohubUserPermissions.userId, userId), eq(schema.agrohubUserPermissions.capability, "fields.update")));
    const mutationId = randomUUID();
    const input = { id: fieldId, mutationId, expectedCoordinates: changed, coordinates: original };
    await expect(worker.fields.updateBoundary(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await db.insert(schema.agrohubUserPermissions).values({ id: randomUUID(), workspaceId, farmId, userId, capability: "fields.update", allowed: true, changedBy: ownerId });
    await db.delete(schema.agrohubAssignments).where(and(eq(schema.agrohubAssignments.userId, userId), eq(schema.agrohubAssignments.fieldId, fieldId)));
    await expect(worker.fields.updateBoundary({ ...input, mutationId: randomUUID() })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("does not update a boundary when fields.update is revoked after preflight", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const next = [[-20.2, -50], [-20, -49], [-19, -49]] as [number, number][];
    const assignmentId = randomUUID();
    await db.insert(schema.agrohubAssignments).values({ id: assignmentId, workspaceId, userId, fieldId, assignedBy: ownerId });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
        eq(schema.agrohubUserPermissions.userId, userId),
        eq(schema.agrohubUserPermissions.farmId, farmId),
        eq(schema.agrohubUserPermissions.capability, "fields.update"),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(worker.fields.updateBoundary({
        id: fieldId, mutationId: randomUUID(), expectedCoordinates: changed, coordinates: next,
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [field] = await db.select().from(schema.agrohubFields).where(eq(schema.agrohubFields.id, fieldId));
      expect(field?.coordinates).toEqual(changed);
    } finally {
      transactionSpy.mockRestore();
      await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
        eq(schema.agrohubUserPermissions.userId, userId),
        eq(schema.agrohubUserPermissions.farmId, farmId),
        eq(schema.agrohubUserPermissions.capability, "fields.update"),
      ));
      await db.delete(schema.agrohubAssignments).where(eq(schema.agrohubAssignments.id, assignmentId));
    }
  });

  it("does not update a boundary after the worker membership is revoked before commit", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const mutationId = randomUUID();
    const next = [[-20.3, -50], [-20, -49], [-19, -49]] as [number, number][];
    const assignmentId = randomUUID();
    await db.insert(schema.agrohubAssignments).values({ id: assignmentId, workspaceId, userId, fieldId, assignedBy: ownerId });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, userId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(worker.fields.updateBoundary({
        id: fieldId, mutationId, expectedCoordinates: changed, coordinates: next,
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
      await db.delete(schema.agrohubAssignments).where(eq(schema.agrohubAssignments.id, assignmentId));
    }
    const [field] = await db.select().from(schema.agrohubFields).where(eq(schema.agrohubFields.id, fieldId));
    expect(field?.coordinates).toEqual(changed);
    expect(await db.select().from(schema.agrohubAudit).where(eq(schema.agrohubAudit.id, mutationId))).toEqual([]);
  });

  it("rejects self-intersecting polygon updates at the API boundary", async () => {
    await expect(owner.fields.updateBoundary({
      id: fieldId, mutationId: randomUUID(), expectedCoordinates: changed,
      coordinates: [[0, 0], [1, 1], [0, 1], [1, 0]],
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
