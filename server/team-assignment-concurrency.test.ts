import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

describe("team field assignment replacement concurrency", () => {
  const originalDbPath = process.env.AGROHUB_DB_PATH;
  const testDir = mkdtempSync(join(tmpdir(), "agrohub-assignment-race-"));
  const workspaceId = randomUUID();
  const farmId = randomUUID();
  const ownerId = randomUUID();
  const userId = randomUUID();
  const fieldAId = randomUUID();
  const fieldBId = randomUUID();
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;
  let caller: ReturnType<(typeof import("./routers"))["appRouter"]["createCaller"]>;

  beforeAll(async () => {
    process.env.AGROHUB_DB_PATH = join(testDir, "assignments.sqlite");
    vi.resetModules();
    const schema = await import("../drizzle/schema");
    db = await (await import("./db")).getDb();
    await db.insert(schema.agrohubUsers).values([
      { id: ownerId, name: "Titular sintético", email: "assignment-owner@example.test", passwordHash: "test-only", role: "owner", active: true },
      { id: userId, name: "Operador sintético", email: "assignment-user@example.test", passwordHash: "test-only", role: "user", active: true },
    ]);
    await db.insert(schema.agrohubWorkspaces).values({ id: workspaceId, name: "Workspace sintético", createdBy: ownerId });
    await db.insert(schema.agrohubFarms).values({ id: farmId, name: "Fazenda sintética", workspaceId, createdBy: ownerId });
    await db.update(schema.agrohubUsers).set({ workspaceId, farmId }).where((await import("drizzle-orm")).eq(schema.agrohubUsers.id, ownerId));
    await db.insert(schema.agrohubMemberships).values({ userId: ownerId, workspaceId, role: "owner", defaultFarmId: farmId, joinedBy: ownerId }).onConflictDoNothing();
    await db.insert(schema.agrohubMemberships).values({ userId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: ownerId });
    await db.insert(schema.agrohubFields).values([
      { id: fieldAId, workspaceId, farmId, name: "Talhão A", areaHectares: 1, crop: "Soja", coordinates: [[-20, -50], [-20, -49], [-19, -49]] },
      { id: fieldBId, workspaceId, farmId, name: "Talhão B", areaHectares: 2, crop: "Milho", coordinates: [[-18, -48], [-18, -47], [-17, -47]] },
    ]);
    await db.insert(schema.agrohubAssignments).values({ id: randomUUID(), workspaceId, userId, fieldId: fieldAId, assignedBy: ownerId });
    const { appRouter } = await import("./routers");
    caller = appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: ownerId, name: "Titular sintético", email: "assignment-owner@example.test", role: "owner", farmId, workspaceId, active: true, createdAt: new Date() },
    });
  });

  afterAll(async () => {
    (await import("./db")).closeDb();
    if (originalDbPath === undefined) delete process.env.AGROHUB_DB_PATH;
    else process.env.AGROHUB_DB_PATH = originalDbPath;
    rmSync(testDir, { recursive: true, force: true });
  });

  it("keeps concurrent replacements atomic instead of granting the union of fields", async () => {
    const member = (await caller.team.list()).find(account => account.id === userId);
    expect(member?.fieldIds).toEqual([fieldAId]);
    const results = await Promise.allSettled([
      caller.team.assignFields({ userId, expectedFieldIds: member!.fieldIds, fieldIds: [] }),
      caller.team.assignFields({ userId, expectedFieldIds: member!.fieldIds, fieldIds: [fieldBId] }),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ code: "CONFLICT" });
    const assigned = await db.select({ fieldId: (await import("../drizzle/schema")).agrohubAssignments.fieldId })
      .from((await import("../drizzle/schema")).agrohubAssignments)
      .where((await import("drizzle-orm")).and(
        (await import("drizzle-orm")).eq((await import("../drizzle/schema")).agrohubAssignments.workspaceId, workspaceId),
        (await import("drizzle-orm")).eq((await import("../drizzle/schema")).agrohubAssignments.userId, userId),
      ));
    expect([[], [fieldBId]]).toContainEqual(assigned.map(row => row.fieldId));
  });

  it("does not persist assignments when membership removal wins the authorization race", async () => {
    const schema = await import("../drizzle/schema");
    const revokedUserId = randomUUID();
    await db.insert(schema.agrohubUsers).values({
      id: revokedUserId, name: "Operador revogado sintético", email: `revoked-${revokedUserId}@example.test`,
      passwordHash: "test-only", role: "user", active: true,
    });
    await db.insert(schema.agrohubMemberships).values({ userId: revokedUserId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: ownerId });
    await db.insert(schema.agrohubAssignments).values({ id: randomUUID(), workspaceId, userId: revokedUserId, fieldId: fieldAId, assignedBy: ownerId });

    await Promise.all([
      caller.team.assignFields({ userId: revokedUserId, expectedFieldIds: [fieldAId], fieldIds: [fieldBId] }),
      caller.team.removeMembership({ userId: revokedUserId }),
    ]);

    expect(await db.select().from(schema.agrohubMemberships).where((await import("drizzle-orm")).eq(schema.agrohubMemberships.userId, revokedUserId))).toEqual([]);
    expect(await db.select().from(schema.agrohubAssignments).where((await import("drizzle-orm")).eq(schema.agrohubAssignments.userId, revokedUserId))).toEqual([]);
  });

  it("rechecks membership inside the replacement transaction after authorization was revoked", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const revokedUserId = randomUUID();
    await db.insert(schema.agrohubUsers).values({
      id: revokedUserId, name: "Operador revogado no intervalo", email: `revoked-window-${revokedUserId}@example.test`,
      passwordHash: "test-only", role: "user", active: true,
    });
    await db.insert(schema.agrohubMemberships).values({ userId: revokedUserId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: ownerId });
    await db.insert(schema.agrohubAssignments).values({ id: randomUUID(), workspaceId, userId: revokedUserId, fieldId: fieldAId, assignedBy: ownerId });

    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubAssignments).where(eq(schema.agrohubAssignments.userId, revokedUserId)).run();
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, revokedUserId),
          eq(schema.agrohubMemberships.workspaceId, workspaceId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(caller.team.assignFields({ userId: revokedUserId, expectedFieldIds: [fieldAId], fieldIds: [fieldBId] })).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await db.select().from(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, revokedUserId))).toEqual([]);
      expect(await db.select().from(schema.agrohubAssignments).where(eq(schema.agrohubAssignments.userId, revokedUserId))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
    }
  });

  it("does not deactivate or audit a member whose association was removed before the removal transaction", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const revokedUserId = randomUUID();
    await db.insert(schema.agrohubUsers).values({
      id: revokedUserId, name: "Operador removido no intervalo", email: `removed-window-${revokedUserId}@example.test`,
      passwordHash: "test-only", role: "user", active: true,
    });
    await db.insert(schema.agrohubMemberships).values({ userId: revokedUserId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: ownerId });
    const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "membership"), eq(schema.agrohubAudit.entityId, revokedUserId),
    ));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, revokedUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(caller.team.removeMembership({ userId: revokedUserId })).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, revokedUserId))).toMatchObject([{ active: true }]);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "membership"), eq(schema.agrohubAudit.entityId, revokedUserId),
      ))).toEqual(auditBefore);
    } finally {
      transactionSpy.mockRestore();
    }
  });

  it("does not remove a membership after the manager loses farms.read before commit", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const adminId = randomUUID();
    const targetId = randomUUID();
    await db.insert(schema.agrohubUsers).values([
      { id: adminId, name: "Admin sintético", email: `admin-${adminId}@example.test`, passwordHash: "test-only", role: "admin", active: true },
      { id: targetId, name: "Operador alvo", email: `target-${targetId}@example.test`, passwordHash: "test-only", role: "user", active: true },
    ]);
    await db.insert(schema.agrohubMemberships).values([
      { userId: adminId, workspaceId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId },
      { userId: targetId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: ownerId },
    ]);
    const adminCaller = (await import("./routers")).appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: adminId, name: "Admin sintético", email: `admin-${adminId}@example.test`, role: "admin", farmId, workspaceId, active: true, createdAt: new Date() },
    });
    const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "membership"), eq(schema.agrohubAudit.entityId, targetId),
    ));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.insert(schema.agrohubUserPermissions).values({
          id: randomUUID(), workspaceId, farmId, userId: adminId, capability: "farms.read", allowed: false, changedBy: ownerId,
        }).onConflictDoUpdate({
          target: [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability],
          set: { allowed: false, changedBy: ownerId },
        }).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(adminCaller.team.removeMembership({ userId: targetId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, targetId))).toHaveLength(1);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "membership"), eq(schema.agrohubAudit.entityId, targetId),
      ))).toEqual(auditBefore);
    } finally {
      transactionSpy.mockRestore();
    }
  });

  it("does not remove a membership after the manager loses team.manage before commit", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const adminId = randomUUID();
    const targetId = randomUUID();
    await db.insert(schema.agrohubUsers).values([
      { id: adminId, name: "Admin sem capability", email: `admin-no-manage-${adminId}@example.test`, passwordHash: "test-only", role: "admin", active: true },
      { id: targetId, name: "Membro a preservar", email: `member-preserve-${targetId}@example.test`, passwordHash: "test-only", role: "user", active: true },
    ]);
    await db.insert(schema.agrohubMemberships).values([
      { userId: adminId, workspaceId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId },
      { userId: targetId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: ownerId },
    ]);
    const adminCaller = (await import("./routers")).appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: adminId, name: "Admin sem capability", email: `admin-no-manage-${adminId}@example.test`, role: "admin", farmId, workspaceId, active: true, createdAt: new Date() },
    });
    const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "membership"), eq(schema.agrohubAudit.entityId, targetId),
    ));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
        id: randomUUID(), workspaceId, farmId, userId: adminId, capability: "team.manage", allowed: false, changedBy: ownerId,
      }).onConflictDoUpdate({
        target: [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability],
        set: { allowed: false, changedBy: ownerId },
      }).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(adminCaller.team.removeMembership({ userId: targetId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, targetId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      ))).toMatchObject([{ role: "user", defaultFarmId: farmId }]);
      expect(await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, targetId))).toMatchObject([{ active: true }]);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "membership"), eq(schema.agrohubAudit.entityId, targetId),
      ))).toEqual(auditBefore);
    } finally {
      transactionSpy.mockRestore();
      await db.delete(schema.agrohubUserPermissions).where(eq(schema.agrohubUserPermissions.userId, adminId));
      await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, adminId));
      await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, targetId));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, adminId));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, targetId));
    }
  });

  it("blocks member and invitation writes when farms.read or team.manage is revoked before commit", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq, inArray } = await import("drizzle-orm");
    const adminId = randomUUID();
    const targetId = randomUUID();
    const resendInvitationId = randomUUID();
    const revokeInvitationId = randomUUID();
    const createdInviteEmail = `read-race-${randomUUID()}@example.test`;
    const resendToken = `resend-token-${randomUUID()}`;
    const revokeToken = `revoke-token-${randomUUID()}`;
    await db.insert(schema.agrohubUsers).values([
      { id: adminId, name: "Admin sintético", email: `admin-${adminId}@example.test`, passwordHash: "test-only", role: "admin", active: true },
      { id: targetId, name: "Conta para associar", email: `target-${targetId}@example.test`, passwordHash: "test-only", role: "user", active: true, emailVerifiedAt: new Date() },
    ]);
    await db.insert(schema.agrohubMemberships).values({ userId: adminId, workspaceId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId });
    await db.insert(schema.agrohubInvitations).values([
      { id: resendInvitationId, workspaceId, farmId, email: `resend-${randomUUID()}@example.test`, role: "user", tokenHash: resendToken, expiresAt: new Date(Date.now() + 3600_000), createdBy: adminId, lastSentAt: new Date(Date.now() - 120_000) },
      { id: revokeInvitationId, workspaceId, farmId, email: `revoke-${randomUUID()}@example.test`, role: "user", tokenHash: revokeToken, expiresAt: new Date(Date.now() + 3600_000), createdBy: adminId, lastSentAt: new Date(Date.now() - 120_000) },
    ]);
    const adminCaller = (await import("./routers")).appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: adminId, name: "Admin sintético", email: `admin-${adminId}@example.test`, role: "admin", farmId, workspaceId, active: true, createdAt: new Date() },
    });
    const attempts: Array<{ name: string; run: () => Promise<unknown> }> = [
      { name: "addMember", run: () => adminCaller.workspace.addMember({ email: `target-${targetId}@example.test`, role: "user", farmId, sector: "Campo" }) },
      { name: "invite", run: () => adminCaller.team.invite({ email: createdInviteEmail, farmId, role: "user" }) },
      { name: "resendInvitation", run: () => adminCaller.team.resendInvitation({ invitationId: resendInvitationId }) },
      { name: "revokeInvitation", run: () => adminCaller.team.revokeInvitation({ invitationId: revokeInvitationId }) },
    ];
    const originalTransaction = db.transaction.bind(db);

    for (const capability of ["farms.read", "team.manage"] as const) {
      for (const attempt of attempts) {
        await db.delete(schema.agrohubUserPermissions).where(and(
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmId),
        ));
        const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
          originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
            id: randomUUID(), workspaceId, farmId, userId: adminId, capability, allowed: false, changedBy: ownerId,
          }).run());
          return originalTransaction(callback as never, config as never);
        }) as typeof db.transaction);
        try {
          await expect(attempt.run(), `${attempt.name} with ${capability} revoked`).rejects.toMatchObject({ code: "FORBIDDEN" });
        } finally {
          transactionSpy.mockRestore();
        }
      }
    }

    expect(await db.select().from(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, targetId))).toEqual([]);
    expect(await db.select().from(schema.agrohubInvitations).where(eq(schema.agrohubInvitations.email, createdInviteEmail))).toEqual([]);
    expect(await db.select().from(schema.agrohubInvitations).where(eq(schema.agrohubInvitations.id, resendInvitationId))).toMatchObject([{ tokenHash: resendToken, revokedAt: null }]);
    expect(await db.select().from(schema.agrohubInvitations).where(eq(schema.agrohubInvitations.id, revokeInvitationId))).toMatchObject([{ tokenHash: revokeToken, revokedAt: null }]);
    expect(await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "invitation"),
      inArray(schema.agrohubAudit.entityId, [resendInvitationId, revokeInvitationId]),
    ))).toEqual([]);
  });

  it("rechecks authorization before returning an idempotent existing membership", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const adminId = randomUUID();
    const targetId = randomUUID();
    const email = `existing-${targetId}@example.test`;
    await db.insert(schema.agrohubUsers).values([
      { id: adminId, name: "Admin sintético", email: `admin-${adminId}@example.test`, passwordHash: "test-only", role: "admin", active: true },
      { id: targetId, name: "Membro existente", email, passwordHash: "test-only", role: "user", active: true, emailVerifiedAt: new Date() },
    ]);
    await db.insert(schema.agrohubMemberships).values([
      { userId: adminId, workspaceId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId },
      { userId: targetId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: ownerId },
    ]);
    const adminCaller = (await import("./routers")).appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: adminId, name: "Admin sintético", email: `admin-${adminId}@example.test`, role: "admin", farmId, workspaceId, active: true, createdAt: new Date() },
    });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
        id: randomUUID(), workspaceId, farmId, userId: adminId, capability: "team.manage", allowed: false, changedBy: ownerId,
      }).onConflictDoUpdate({
        target: [schema.agrohubUserPermissions.farmId, schema.agrohubUserPermissions.userId, schema.agrohubUserPermissions.capability],
        set: { allowed: false, changedBy: ownerId },
      }).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(adminCaller.workspace.addMember({ email, role: "user", farmId, sector: "Campo" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, targetId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      ))).toMatchObject([{ role: "user", defaultFarmId: farmId }]);
    } finally {
      transactionSpy.mockRestore();
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmId),
      ));
      await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, adminId));
      await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, targetId));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, adminId));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, targetId));
    }
  });

  it("does not write permission overrides after the target membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const { AGRO_CAPABILITIES, DEFAULT_USER_CAPABILITIES } = await import("../shared/permissions");
    const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "user_permissions"), eq(schema.agrohubAudit.entityId, userId),
    ));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubAssignments).where(eq(schema.agrohubAssignments.userId, userId)).run();
        tx.delete(schema.agrohubUserPermissions).where(eq(schema.agrohubUserPermissions.userId, userId)).run();
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, userId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(caller.team.setPermissions({
        userId,
        expectedCapabilities: DEFAULT_USER_CAPABILITIES,
        permissions: AGRO_CAPABILITIES.map(capability => ({ capability, allowed: true })),
      })).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await db.select().from(schema.agrohubUserPermissions).where(eq(schema.agrohubUserPermissions.userId, userId))).toEqual([]);
      expect(await db.select().from(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, userId))).toEqual([]);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "user_permissions"), eq(schema.agrohubAudit.entityId, userId),
      ))).toEqual(auditBefore);
    } finally {
      transactionSpy.mockRestore();
    }
  });

  it("does not replace permissions after the manager loses farms.read or team.manage before commit", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const { AGRO_CAPABILITIES, DEFAULT_USER_CAPABILITIES } = await import("../shared/permissions");
    const adminId = randomUUID();
    const targetId = randomUUID();
    await db.insert(schema.agrohubUsers).values([
      { id: adminId, name: "Gestor de permissões", email: `permission-manager-${adminId}@example.test`, passwordHash: "test-only", role: "admin", active: true },
      { id: targetId, name: "Alvo de permissões", email: `permission-target-${targetId}@example.test`, passwordHash: "test-only", role: "user", active: true },
    ]);
    await db.insert(schema.agrohubMemberships).values([
      { userId: adminId, workspaceId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId },
      { userId: targetId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: ownerId },
    ]);
    await db.insert(schema.agrohubUserPermissions).values([
      { id: randomUUID(), workspaceId, farmId, userId: adminId, capability: "farms.read", allowed: true, changedBy: ownerId },
      { id: randomUUID(), workspaceId, farmId, userId: adminId, capability: "team.manage", allowed: true, changedBy: ownerId },
    ]);
    const { appRouter } = await import("./routers");
    const adminCaller = appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor de permissões", email: `permission-manager-${adminId}@example.test`, role: "admin", farmId, workspaceId, active: true, createdAt: new Date() },
    });
    const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "user_permissions"), eq(schema.agrohubAudit.entityId, targetId),
    ));
    const originalTransaction = db.transaction.bind(db);
    for (const capability of ["farms.read", "team.manage"] as const) {
      for (const allowedCapability of ["farms.read", "team.manage"] as const) {
        await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
          eq(schema.agrohubUserPermissions.workspaceId, workspaceId), eq(schema.agrohubUserPermissions.farmId, farmId),
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.capability, allowedCapability),
        ));
      }
      const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
        originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
          eq(schema.agrohubUserPermissions.workspaceId, workspaceId), eq(schema.agrohubUserPermissions.farmId, farmId),
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.capability, capability),
        )).run());
        return originalTransaction(callback as never, config as never);
      }) as typeof db.transaction);
      try {
        await expect(adminCaller.team.setPermissions({
          userId: targetId,
          expectedCapabilities: DEFAULT_USER_CAPABILITIES,
          permissions: AGRO_CAPABILITIES.map(capability => ({ capability, allowed: DEFAULT_USER_CAPABILITIES.includes(capability) })),
        })).rejects.toMatchObject({ code: "FORBIDDEN" });
      } finally {
        transactionSpy.mockRestore();
      }
      expect(await db.select().from(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.workspaceId, workspaceId), eq(schema.agrohubUserPermissions.farmId, farmId),
        eq(schema.agrohubUserPermissions.userId, targetId),
      ))).toEqual([]);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "user_permissions"), eq(schema.agrohubAudit.entityId, targetId),
      ))).toEqual(auditBefore);
    }
    await db.delete(schema.agrohubUserPermissions).where(and(
      eq(schema.agrohubUserPermissions.workspaceId, workspaceId), eq(schema.agrohubUserPermissions.farmId, farmId),
      eq(schema.agrohubUserPermissions.userId, adminId),
    ));
    await db.delete(schema.agrohubUserPermissions).where(eq(schema.agrohubUserPermissions.userId, targetId));
    await db.delete(schema.agrohubMemberships).where(and(
      eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
    ));
    await db.delete(schema.agrohubMemberships).where(and(
      eq(schema.agrohubMemberships.userId, targetId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
    ));
    await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, adminId));
    await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, targetId));
  });

  it("does not replace field assignments after the manager loses farms.read or team.manage before commit", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const adminId = randomUUID();
    const targetId = randomUUID();
    await db.insert(schema.agrohubUsers).values([
      { id: adminId, name: "Gestor de atribuições", email: `assignment-manager-${adminId}@example.test`, passwordHash: "test-only", role: "admin", active: true },
      { id: targetId, name: "Alvo de atribuições", email: `assignment-target-${targetId}@example.test`, passwordHash: "test-only", role: "user", active: true },
    ]);
    await db.insert(schema.agrohubMemberships).values([
      { userId: adminId, workspaceId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId },
      { userId: targetId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: ownerId },
    ]);
    await db.insert(schema.agrohubUserPermissions).values([
      { id: randomUUID(), workspaceId, farmId, userId: adminId, capability: "farms.read", allowed: true, changedBy: ownerId },
      { id: randomUUID(), workspaceId, farmId, userId: adminId, capability: "team.manage", allowed: true, changedBy: ownerId },
    ]);
    const { appRouter } = await import("./routers");
    const adminCaller = appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor de atribuições", email: `assignment-manager-${adminId}@example.test`, role: "admin", farmId, workspaceId, active: true, createdAt: new Date() },
    });
    const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "assignment"), eq(schema.agrohubAudit.entityId, targetId),
    ));
    const originalTransaction = db.transaction.bind(db);
    for (const capability of ["farms.read", "team.manage"] as const) {
      for (const allowedCapability of ["farms.read", "team.manage"] as const) {
        await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
          eq(schema.agrohubUserPermissions.workspaceId, workspaceId), eq(schema.agrohubUserPermissions.farmId, farmId),
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.capability, allowedCapability),
        ));
      }
      const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
        originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
          eq(schema.agrohubUserPermissions.workspaceId, workspaceId), eq(schema.agrohubUserPermissions.farmId, farmId),
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.capability, capability),
        )).run());
        return originalTransaction(callback as never, config as never);
      }) as typeof db.transaction);
      try {
        await expect(adminCaller.team.assignFields({ userId: targetId, expectedFieldIds: [], fieldIds: [fieldBId] }))
          .rejects.toMatchObject({ code: "FORBIDDEN" });
      } finally {
        transactionSpy.mockRestore();
      }
      expect(await db.select().from(schema.agrohubAssignments).where(and(
        eq(schema.agrohubAssignments.workspaceId, workspaceId), eq(schema.agrohubAssignments.userId, targetId),
      ))).toEqual([]);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "assignment"), eq(schema.agrohubAudit.entityId, targetId),
      ))).toEqual(auditBefore);
    }
    await db.delete(schema.agrohubAssignments).where(eq(schema.agrohubAssignments.userId, targetId));
    await db.delete(schema.agrohubUserPermissions).where(eq(schema.agrohubUserPermissions.userId, adminId));
    await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, adminId));
    await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, targetId));
    await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, adminId));
    await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, targetId));
  });

  it("rejects stale permission replacement after another manager changes the matrix", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const { AGRO_CAPABILITIES } = await import("../shared/permissions");
    const permissionTargetId = randomUUID();
    await db.insert(schema.agrohubUsers).values({
      id: permissionTargetId, name: "Alvo de permissões", email: "permission-target-" + permissionTargetId + "@example.test",
      passwordHash: "test-only", role: "user", active: true,
    });
    await db.insert(schema.agrohubMemberships).values({
      userId: permissionTargetId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: ownerId,
    });
    const member = (await caller.team.list()).find(account => account.id === permissionTargetId);
    expect(member).toBeDefined();
    const expectedCapabilities = member!.capabilities;
    const concurrentCapability = AGRO_CAPABILITIES.find(capability => !expectedCapabilities.includes(capability));
    expect(concurrentCapability).toBeDefined();
    const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "user_permissions"), eq(schema.agrohubAudit.entityId, permissionTargetId),
    ));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
        id: randomUUID(), workspaceId, farmId, userId: permissionTargetId, capability: concurrentCapability!, allowed: true, changedBy: ownerId,
      }).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(caller.team.setPermissions({
        userId: permissionTargetId,
        expectedCapabilities,
        permissions: AGRO_CAPABILITIES.map(capability => ({ capability, allowed: expectedCapabilities.includes(capability) })),
      })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await db.select().from(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.workspaceId, workspaceId), eq(schema.agrohubUserPermissions.farmId, farmId),
        eq(schema.agrohubUserPermissions.userId, permissionTargetId),
      ))).toMatchObject([{ capability: concurrentCapability, allowed: true }]);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "user_permissions"), eq(schema.agrohubAudit.entityId, permissionTargetId),
      ))).toEqual(auditBefore);
    } finally {
      transactionSpy.mockRestore();
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.workspaceId, workspaceId), eq(schema.agrohubUserPermissions.farmId, farmId),
        eq(schema.agrohubUserPermissions.userId, permissionTargetId),
      ));
      await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, permissionTargetId));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, permissionTargetId));
    }
  });

  it("saves a permission matrix when its expected baseline is current", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const { AGRO_CAPABILITIES } = await import("../shared/permissions");
    const permissionTargetId = randomUUID();
    await db.insert(schema.agrohubUsers).values({
      id: permissionTargetId, name: "Alvo autorizado", email: `permission-current-${permissionTargetId}@example.test`,
      passwordHash: "test-only", role: "user", active: true,
    });
    await db.insert(schema.agrohubMemberships).values({
      userId: permissionTargetId, workspaceId, role: "user", defaultFarmId: farmId, joinedBy: ownerId,
    });
    const member = (await caller.team.list()).find(account => account.id === permissionTargetId);
    expect(member).toBeDefined();
    const expectedCapabilities = member!.capabilities;
    const capabilityToRevoke = expectedCapabilities[0];
    expect(capabilityToRevoke).toBeDefined();
    const nextCapabilities = expectedCapabilities.filter(capability => capability !== capabilityToRevoke);

    try {
      await expect(caller.team.setPermissions({
        userId: permissionTargetId,
        expectedCapabilities,
        permissions: AGRO_CAPABILITIES.map(capability => ({ capability, allowed: nextCapabilities.includes(capability) })),
      })).resolves.toMatchObject({ success: true, userId: permissionTargetId, capabilities: nextCapabilities });
      expect(await db.select().from(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.workspaceId, workspaceId), eq(schema.agrohubUserPermissions.farmId, farmId),
        eq(schema.agrohubUserPermissions.userId, permissionTargetId),
      ))).toHaveLength(AGRO_CAPABILITIES.length);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "user_permissions"), eq(schema.agrohubAudit.entityId, permissionTargetId),
      ))).toHaveLength(1);
    } finally {
      await db.delete(schema.agrohubUserPermissions).where(eq(schema.agrohubUserPermissions.userId, permissionTargetId));
      await db.delete(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "user_permissions"), eq(schema.agrohubAudit.entityId, permissionTargetId),
      ));
      await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, permissionTargetId));
      await db.delete(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, permissionTargetId));
    }
  });

  it("does not create an invitation after the manager membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const adminId = randomUUID();
    await db.insert(schema.agrohubUsers).values({
      id: adminId, name: "Gestor revogado", email: `manager-window-${adminId}@example.test`, passwordHash: "test-only", role: "admin", active: true,
    });
    await db.insert(schema.agrohubMemberships).values({ userId: adminId, workspaceId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId });
    const adminCaller = (await import("./routers")).appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor revogado", email: `manager-window-${adminId}@example.test`, role: "admin", farmId, workspaceId, active: true, createdAt: new Date() },
    });
    const email = `invite-window-${randomUUID()}@example.test`;
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(adminCaller.team.invite({ email, farmId, role: "user" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubInvitations).where(eq(schema.agrohubInvitations.email, email))).toEqual([]);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "invitation"), eq(schema.agrohubAudit.action, "created"),
      ))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
    }
  });

  it("does not write a second revocation audit when invitation revocation already won", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq, isNull } = await import("drizzle-orm");
    const invitationId = randomUUID();
    await db.insert(schema.agrohubInvitations).values({
      id: invitationId, workspaceId, farmId, email: `revoke-window-${invitationId}@example.test`, role: "user",
      tokenHash: `token-${invitationId}`, expiresAt: new Date(Date.now() + 60_000), createdBy: ownerId,
    });
    const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "invitation"), eq(schema.agrohubAudit.entityId, invitationId),
    ));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.update(schema.agrohubInvitations).set({ revokedAt: new Date(), tokenHash: null }).where(and(
          eq(schema.agrohubInvitations.id, invitationId), isNull(schema.agrohubInvitations.revokedAt),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(caller.team.revokeInvitation({ invitationId })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "invitation"), eq(schema.agrohubAudit.entityId, invitationId),
      ))).toEqual(auditBefore);
    } finally {
      transactionSpy.mockRestore();
    }
  });

  it("does not rotate or send an invitation after the manager membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const auth = await import("./agrohub-auth");
    const adminId = randomUUID();
    await db.insert(schema.agrohubUsers).values({
      id: adminId, name: "Gestor revogado", email: `resend-manager-${adminId}@example.test`, passwordHash: "test-only", role: "admin", active: true,
    });
    await db.insert(schema.agrohubMemberships).values({ userId: adminId, workspaceId, role: "admin", defaultFarmId: farmId, joinedBy: ownerId });
    const adminCaller = (await import("./routers")).appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor revogado", email: `resend-manager-${adminId}@example.test`, role: "admin", farmId, workspaceId, active: true, createdAt: new Date() },
    });
    const invitationId = randomUUID();
    await db.insert(schema.agrohubInvitations).values({
      id: invitationId, workspaceId, farmId, email: `resend-window-${invitationId}@example.test`, role: "user",
      tokenHash: `resend-token-${invitationId}`, expiresAt: new Date(Date.now() + 60_000), createdBy: ownerId,
      lastSentAt: new Date(Date.now() - 120_000),
    });
    const readySpy = vi.spyOn(auth, "emailVerificationReady").mockReturnValue(true);
    const sendSpy = vi.spyOn(auth, "sendAgroInvitation").mockResolvedValue();
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(adminCaller.team.resendInvitation({ invitationId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select({ tokenHash: schema.agrohubInvitations.tokenHash }).from(schema.agrohubInvitations).where(eq(schema.agrohubInvitations.id, invitationId))).toEqual([{ tokenHash: `resend-token-${invitationId}` }]);
      expect(sendSpy).not.toHaveBeenCalled();
    } finally {
      transactionSpy.mockRestore();
      sendSpy.mockRestore();
      readySpy.mockRestore();
    }
  });

  it("does not add an account after the owner membership is revoked", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const targetId = randomUUID();
    const email = `add-member-window-${targetId}@example.test`;
    await db.insert(schema.agrohubUsers).values({
      id: targetId, name: "Conta confirmada", email, passwordHash: "test-only", role: "user", active: true, emailVerifiedAt: new Date(),
    });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => {
        tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, ownerId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
        )).run();
      });
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(caller.workspace.addMember({ email, role: "user", farmId, sector: "Campo" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, targetId))).toEqual([]);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "membership"), eq(schema.agrohubAudit.entityId, targetId),
      ))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
    }
  });
});
