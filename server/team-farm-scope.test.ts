import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

describe("team management farm scope", () => {
  const oldDbPath = process.env.AGROHUB_DB_PATH;
  const oldSmtpHost = process.env.AGROHUB_SMTP_HOST;
  const dir = mkdtempSync(join(tmpdir(), "agrohub-team-farm-scope-"));
  const workspaceId = randomUUID();
  const unrelatedWorkspaceId = randomUUID();
  const farmAId = randomUUID();
  const farmBId = randomUUID();
  const inaccessibleFarmId = randomUUID();
  const adminId = randomUUID();
  const existingUserId = randomUUID();
  const assignedUserId = randomUUID();
  const defaultFarmOnlyUserId = randomUUID();
  const farmBFieldId = randomUUID();
  const farmAFieldId = randomUUID();
  const farmBInviteId = randomUUID();
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;
  let caller: ReturnType<(typeof import("./routers"))["appRouter"]["createCaller"]>;

  beforeAll(async () => {
    delete process.env.AGROHUB_SMTP_HOST;
    process.env.AGROHUB_DB_PATH = join(dir, "team.sqlite");
    vi.resetModules();
    const schema = await import("../drizzle/schema");
    db = await (await import("./db")).getDb();
    await db.insert(schema.agrohubUsers).values([
      { id: adminId, name: "Gestor sintético", email: "team-admin@example.test", passwordHash: "test-only", role: "admin", active: true },
      { id: existingUserId, name: "Membro sintético", email: "team-member@example.test", passwordHash: "test-only", role: "user", active: true, emailVerifiedAt: new Date() },
      { id: assignedUserId, name: "Operador de outra fazenda", email: "farm-b-worker@example.test", passwordHash: "test-only", role: "user", active: true, emailVerifiedAt: new Date() },
      { id: defaultFarmOnlyUserId, name: "Membro padrão B sem atribuição", email: "farm-b-default@example.test", passwordHash: "test-only", role: "user", active: true, emailVerifiedAt: new Date() },
    ]);
    await db.insert(schema.agrohubWorkspaces).values([
      { id: workspaceId, name: "Workspace com duas fazendas", createdBy: adminId },
      { id: unrelatedWorkspaceId, name: "Workspace sem associação", createdBy: adminId },
    ]);
    await db.insert(schema.agrohubFarms).values([
      { id: farmAId, name: "Fazenda autorizada", workspaceId, createdBy: adminId },
      { id: farmBId, name: "Fazenda sem autorização", workspaceId, createdBy: adminId },
      { id: inaccessibleFarmId, name: "Fazenda de workspace inacessível", workspaceId: unrelatedWorkspaceId, createdBy: adminId },
    ]);
    await db.update(schema.agrohubUsers).set({ workspaceId, farmId: farmAId }).where((await import("drizzle-orm")).eq(schema.agrohubUsers.id, adminId));
    await db.insert(schema.agrohubMemberships).values({ userId: adminId, workspaceId, role: "admin", defaultFarmId: farmAId, joinedBy: adminId })
      .onConflictDoUpdate({ target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId], set: { role: "admin", defaultFarmId: farmAId } });
    await db.insert(schema.agrohubMemberships).values({ userId: assignedUserId, workspaceId, role: "user", defaultFarmId: farmBId, joinedBy: adminId })
      .onConflictDoUpdate({ target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId], set: { role: "user", defaultFarmId: farmBId } });
    await db.insert(schema.agrohubMemberships).values({ userId: defaultFarmOnlyUserId, workspaceId, role: "user", defaultFarmId: farmBId, joinedBy: adminId });
    await db.insert(schema.agrohubMemberships).values({ userId: adminId, workspaceId: unrelatedWorkspaceId, role: "admin", defaultFarmId: inaccessibleFarmId, joinedBy: adminId });
    await db.insert(schema.agrohubFields).values([
      { id: farmAFieldId, workspaceId, farmId: farmAId, name: "Talhão A", areaHectares: 1, crop: "Milho", coordinates: [[-20, -50], [-20, -49], [-19, -49]] },
      { id: farmBFieldId, workspaceId, farmId: farmBId, name: "Talhão B", areaHectares: 2, crop: "Soja", coordinates: [[-20, -50], [-20, -49], [-19, -49]] },
    ]);
    await db.insert(schema.agrohubAssignments).values({ id: randomUUID(), workspaceId, userId: assignedUserId, fieldId: farmBFieldId, assignedBy: adminId });
    await db.insert(schema.agrohubInvitations).values({
      id: farmBInviteId, workspaceId, farmId: farmBId, email: "invite-b@example.test", role: "user",
      tokenHash: "fixture-token-hash", expiresAt: new Date(Date.now() + 60_000), createdBy: adminId,
    });
    await db.insert(schema.agrohubUserPermissions).values([
      { id: randomUUID(), workspaceId, farmId: farmAId, userId: adminId, capability: "team.manage", allowed: true, changedBy: adminId },
      { id: randomUUID(), workspaceId, farmId: farmBId, userId: adminId, capability: "team.manage", allowed: false, changedBy: adminId },
      { id: randomUUID(), workspaceId, farmId: farmAId, userId: adminId, capability: "farms.read", allowed: true, changedBy: adminId },
      { id: randomUUID(), workspaceId, farmId: farmAId, userId: adminId, capability: "farms.update", allowed: true, changedBy: adminId },
      { id: randomUUID(), workspaceId, farmId: farmBId, userId: adminId, capability: "farms.read", allowed: false, changedBy: adminId },
      { id: randomUUID(), workspaceId, farmId: farmBId, userId: adminId, capability: "farms.update", allowed: false, changedBy: adminId },
      { id: randomUUID(), workspaceId: unrelatedWorkspaceId, farmId: inaccessibleFarmId, userId: adminId, capability: "farms.read", allowed: false, changedBy: adminId },
    ]);
    const { appRouter } = await import("./routers");
    caller = appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor sintético", email: "team-admin@example.test", role: "admin", farmId: farmAId, workspaceId, active: true, createdAt: new Date() },
    });
  });

  afterAll(() => {
    if (oldDbPath === undefined) delete process.env.AGROHUB_DB_PATH; else process.env.AGROHUB_DB_PATH = oldDbPath;
    if (oldSmtpHost === undefined) delete process.env.AGROHUB_SMTP_HOST; else process.env.AGROHUB_SMTP_HOST = oldSmtpHost;
    rmSync(dir, { recursive: true, force: true });
  });

  it("does not let a manager with permission only on farm A invite into farm B", async () => {
    await expect(caller.team.invite({ farmId: farmBId, email: "new-user@example.test", role: "user" }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    const invitations = await db.select().from((await import("../drizzle/schema")).agrohubInvitations)
      .where((await import("drizzle-orm")).eq((await import("../drizzle/schema")).agrohubInvitations.email, "new-user@example.test"));
    expect(invitations).toHaveLength(0);
  });

  it("does not list a workspace when the member cannot read any active farm there", async () => {
    const workspaces = await caller.workspace.list();
    expect(workspaces.map(workspace => workspace.id)).not.toContain(unrelatedWorkspaceId);
  });

  it("does not return a workspace when membership is revoked before its list snapshot", async () => {
    const schema = await import("../drizzle/schema");
    await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
      eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, inaccessibleFarmId),
      eq(schema.agrohubUserPermissions.capability, "farms.read"),
    ));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, unrelatedWorkspaceId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    try {
      const workspaces = await caller.workspace.list();
      expect(workspaces.map(workspace => workspace.id)).not.toContain(unrelatedWorkspaceId);
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({
        userId: adminId, workspaceId: unrelatedWorkspaceId, role: "admin", defaultFarmId: inaccessibleFarmId, joinedBy: adminId,
      }).onConflictDoUpdate({ target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
        set: { role: "admin", defaultFarmId: inaccessibleFarmId } });
      await db.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, inaccessibleFarmId),
        eq(schema.agrohubUserPermissions.capability, "farms.read"),
      ));
    }
  });

  it("does not return capabilities after membership is revoked before the capability snapshot", async () => {
    const schema = await import("../drizzle/schema");
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);

    try {
      await expect(caller.access.myCapabilities()).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({
        userId: adminId, workspaceId, role: "admin", defaultFarmId: farmAId, joinedBy: adminId,
      }).onConflictDoUpdate({
        target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
        set: { role: "admin", defaultFarmId: farmAId },
      });
    }
  });

  it("confirms capabilities only for the requesting account, selected farm, workspace and role", async () => {
    const scope = { userId: adminId, workspaceId, farmId: farmAId, role: "admin" as const };
    expect(await caller.access.myCapabilities(scope)).toContain("farms.read");
    const mismatches = [
      { ...scope, userId: assignedUserId },
      { ...scope, workspaceId: unrelatedWorkspaceId },
      { ...scope, farmId: farmBId },
      { ...scope, role: "owner" as const },
    ];
    for (const other of mismatches) {
      await expect(caller.access.myCapabilities(other)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("returns only current active assignments in the selected farm and drops revoked fields", async () => {
    const schema = await import("../drizzle/schema");
    const { appRouter } = await import("./routers");
    const worker = appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: assignedUserId, name: "Operador sintético", email: "", role: "user", farmId: farmBId, workspaceId, active: true, createdAt: new Date() },
    });
    const scope = { userId: assignedUserId, workspaceId, farmId: farmBId, role: "user" as const };
    const crossFarmAssignment = randomUUID();
    await db.insert(schema.agrohubAssignments).values({
      id: crossFarmAssignment, workspaceId, userId: assignedUserId, fieldId: farmAFieldId, assignedBy: adminId,
    });
    try {
      expect((await worker.access.myFarmAccess(scope)).fieldIds).toEqual([farmBFieldId]);
      await db.delete(schema.agrohubAssignments).where(and(
        eq(schema.agrohubAssignments.userId, assignedUserId), eq(schema.agrohubAssignments.fieldId, farmBFieldId),
      ));
      expect((await worker.access.myFarmAccess(scope)).fieldIds).toEqual([]);
      await expect(worker.access.myFarmAccess({ ...scope, farmId: farmAId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      await db.delete(schema.agrohubAssignments).where(eq(schema.agrohubAssignments.id, crossFarmAssignment));
      await db.insert(schema.agrohubAssignments).values({
        id: randomUUID(), workspaceId, userId: assignedUserId, fieldId: farmBFieldId, assignedBy: adminId,
      }).onConflictDoNothing();
    }
  });

  it("does not let a manager with permission only on farm A add an existing user to farm B", async () => {
    await expect(caller.workspace.addMember({ email: "team-member@example.test", farmId: farmBId, role: "user", sector: "Campo" }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    const memberships = await db.select().from((await import("../drizzle/schema")).agrohubMemberships)
      .where((await import("drizzle-orm")).eq((await import("../drizzle/schema")).agrohubMemberships.userId, existingUserId));
    expect(memberships).toHaveLength(0);
  });

  it("does not let a farm A manager revoke or resend an invitation for farm B", async () => {
    await expect(caller.team.revokeInvitation({ invitationId: farmBInviteId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.team.resendInvitation({ invitationId: farmBInviteId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const invite = await db.select().from((await import("../drizzle/schema")).agrohubInvitations)
      .where((await import("drizzle-orm")).eq((await import("../drizzle/schema")).agrohubInvitations.id, farmBInviteId));
    expect(invite[0]?.revokedAt).toBeNull();
    expect(invite[0]?.tokenHash).toBe("fixture-token-hash");
  });

  it("limits the manager roster and invitation list to farm A", async () => {
    const team = await caller.team.list();
    const invitations = await caller.team.invitations();
    expect(team.some(member => member.id === assignedUserId)).toBe(false);
    expect(invitations).not.toContainEqual(expect.objectContaining({ id: farmBInviteId }));
  });

  it("does not expose the team roster or allow membership changes without farms.read", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    await db.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
      eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
      eq(schema.agrohubUserPermissions.capability, "farms.read"),
    ));
    try {
      await expect(caller.team.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(caller.workspace.addMember({ email: "team-member@example.test", farmId: farmAId, role: "user", sector: "Campo" }))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.userId, existingUserId))).toHaveLength(0);
    } finally {
      await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
        eq(schema.agrohubUserPermissions.capability, "farms.read"),
      ));
    }
  });

  it("does not return the roster after membership is revoked between middleware and the query", async () => {
    const schema = await import("../drizzle/schema");
    await db.insert(schema.agrohubMemberships).values({
      userId: existingUserId, workspaceId, role: "user", defaultFarmId: farmAId, joinedBy: adminId,
    }).onConflictDoUpdate({ target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId], set: { role: "user", defaultFarmId: farmAId } });
    const originalSelect = db.select.bind(db);
    const originalTransaction = db.transaction.bind(db);
    let revoked = false;
    const selectSpy = vi.spyOn(db, "select").mockImplementation(((fields?: Record<string, unknown>) => {
      if (!revoked && fields?.allowed === schema.agrohubUserPermissions.allowed) {
        revoked = true;
        originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
        )).run());
      }
      return originalSelect(fields as never);
    }) as typeof db.select);
    try {
      await expect(caller.team.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      selectSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: adminId, workspaceId, role: "admin", defaultFarmId: farmAId, joinedBy: adminId })
        .onConflictDoUpdate({ target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId], set: { role: "admin", defaultFarmId: farmAId } });
      await db.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, existingUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      ));
    }
  });

  it("does not return invitations after membership is revoked between middleware and the query", async () => {
    const schema = await import("../drizzle/schema");
    const invitationId = randomUUID();
    await db.insert(schema.agrohubInvitations).values({
      id: invitationId, workspaceId, farmId: farmAId, email: "visible-before-revocation@example.test", role: "user",
      tokenHash: `synthetic-${invitationId}`, expiresAt: new Date(Date.now() + 60_000), createdBy: adminId,
    });
    const originalSelect = db.select.bind(db);
    const originalTransaction = db.transaction.bind(db);
    let revoked = false;
    const selectSpy = vi.spyOn(db, "select").mockImplementation(((fields?: Record<string, unknown>) => {
      if (!revoked && fields?.allowed === schema.agrohubUserPermissions.allowed) {
        revoked = true;
        originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
          eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
        )).run());
      }
      return originalSelect(fields as never);
    }) as typeof db.select);
    try {
      await expect(caller.team.invitations()).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      selectSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({ userId: adminId, workspaceId, role: "admin", defaultFarmId: farmAId, joinedBy: adminId })
        .onConflictDoUpdate({ target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId], set: { role: "admin", defaultFarmId: farmAId } });
      await db.delete(schema.agrohubInvitations).where(eq(schema.agrohubInvitations.id, invitationId));
    }
  });

  it("does not return roster or invitations after farms.read or team.manage is revoked before the snapshot", async () => {
    const schema = await import("../drizzle/schema");
    const originalTransaction = db.transaction.bind(db);
    const reads: Array<{ name: string; run: () => Promise<unknown> }> = [
      { name: "team roster", run: () => caller.team.list() },
      { name: "invitations", run: () => caller.team.invitations() },
    ];
    for (const capability of ["farms.read", "team.manage"] as const) {
      for (const allowedCapability of ["farms.read", "team.manage"] as const) {
        await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
          eq(schema.agrohubUserPermissions.capability, allowedCapability),
        ));
      }
      for (const read of reads) {
        const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
          originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
            eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
            eq(schema.agrohubUserPermissions.capability, capability),
          )).run());
          return originalTransaction(callback as never, config as never);
        }) as typeof db.transaction);
        try {
          await expect(read.run(), `${read.name} with ${capability} revoked`).rejects.toMatchObject({ code: "FORBIDDEN" });
        } finally {
          transactionSpy.mockRestore();
        }
        await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
          eq(schema.agrohubUserPermissions.capability, capability),
        ));
      }
    }
  });

  it("does not return current workspace metadata when no active farm is readable", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    await db.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
      eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
      eq(schema.agrohubUserPermissions.capability, "farms.read"),
    ));
    try {
      await expect(caller.workspace.current()).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
        eq(schema.agrohubUserPermissions.capability, "farms.read"),
      ));
    }
  });

  it("does not return workspace data after farms.read is revoked before its query snapshot", async () => {
    const schema = await import("../drizzle/schema");
    const originalTransaction = db.transaction.bind(db);
    const reads: Array<{ name: string; run: () => Promise<unknown>; assert: (result: any) => void }> = [
      { name: "current workspace", run: () => caller.workspace.current(), assert: () => {} },
      { name: "workspace list", run: () => caller.workspace.list(), assert: result => expect(result.map((row: any) => row.id)).not.toContain(workspaceId) },
    ];
    for (const read of reads) {
      await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
        eq(schema.agrohubUserPermissions.capability, "farms.read"),
      ));
      const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
        originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
          eq(schema.agrohubUserPermissions.capability, "farms.read"),
        )).run());
        return originalTransaction(callback as never, config as never);
      }) as typeof db.transaction);
      try {
        if (read.name === "current workspace") {
          await expect(read.run(), read.name).rejects.toMatchObject({ code: "FORBIDDEN" });
        } else {
          read.assert(await read.run());
        }
      } finally {
        transactionSpy.mockRestore();
        await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
          eq(schema.agrohubUserPermissions.capability, "farms.read"),
        ));
      }
    }
  });

  it("does not return current workspace metadata after membership is revoked before its snapshot", async () => {
    const schema = await import("../drizzle/schema");
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    try {
      await expect(caller.workspace.current()).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({
        userId: adminId, workspaceId, role: "admin", defaultFarmId: farmAId, joinedBy: adminId,
      }).onConflictDoUpdate({ target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
        set: { role: "admin", defaultFarmId: farmAId } });
    }
  });

  it("does not list fields after membership is revoked after capability preflight", async () => {
    const schema = await import("../drizzle/schema");
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    try {
      await expect(caller.fields.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({
        userId: adminId, workspaceId, role: "admin", defaultFarmId: farmAId, joinedBy: adminId,
      }).onConflictDoUpdate({ target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
        set: { role: "admin", defaultFarmId: farmAId } });
    }
  });

  it("does not list occurrences or photo links after membership is revoked after preflight", async () => {
    const schema = await import("../drizzle/schema");
    const occurrenceId = randomUUID();
    const photoId = randomUUID();
    await db.insert(schema.agrohubOccurrences).values({
      id: occurrenceId, workspaceId, farmId: farmAId, fieldId: farmAFieldId, userId: adminId,
      severity: "high", phenology: "V3", symptoms: ["sintoma sintético"], capturedAt: new Date(), syncStatus: "synced",
    });
    await db.insert(schema.agrohubPhotos).values({
      id: photoId, workspaceId, occurrenceId, objectKey: "synthetic/occurrence.jpg", sha256: "0".repeat(64),
    });
    expect(await caller.occurrences.list()).toContainEqual(expect.objectContaining({ id: occurrenceId, photos: [`/api/media/${photoId}`] }));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    try {
      await expect(caller.occurrences.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({
        userId: adminId, workspaceId, role: "admin", defaultFarmId: farmAId, joinedBy: adminId,
      }).onConflictDoUpdate({ target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
        set: { role: "admin", defaultFarmId: farmAId } });
      await db.delete(schema.agrohubPhotos).where(eq(schema.agrohubPhotos.id, photoId));
      await db.delete(schema.agrohubOccurrences).where(eq(schema.agrohubOccurrences.id, occurrenceId));
    }
  });

  it("does not list treatments after membership is revoked after capability preflight", async () => {
    const schema = await import("../drizzle/schema");
    const treatmentId = randomUUID();
    await db.insert(schema.agrohubTreatments).values({
      id: treatmentId, workspaceId, farmId: farmAId, fieldId: farmAFieldId, product: "Manejo sintético",
      dosePerHectare: 1, volumeSpray: 100, plannedBy: adminId,
    });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    try {
      await expect(caller.treatments.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({
        userId: adminId, workspaceId, role: "admin", defaultFarmId: farmAId, joinedBy: adminId,
      }).onConflictDoUpdate({ target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
        set: { role: "admin", defaultFarmId: farmAId } });
      await db.delete(schema.agrohubTreatments).where(eq(schema.agrohubTreatments.id, treatmentId));
    }
  });

  it("does not list finance entries after membership is revoked after capability preflight", async () => {
    const schema = await import("../drizzle/schema");
    const entryId = randomUUID();
    await db.insert(schema.agrohubFinanceEntries).values({
      id: entryId, workspaceId, farmId: farmAId, fieldId: farmAFieldId, createdBy: adminId,
      kind: "expense", category: "fixture", description: "Despesa sintética", amountCents: 100,
      occurredAt: new Date(), dueAt: null, settledAt: null,
    });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    try {
      await expect(caller.finance.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      transactionSpy.mockRestore();
      await db.insert(schema.agrohubMemberships).values({
        userId: adminId, workspaceId, role: "admin", defaultFarmId: farmAId, joinedBy: adminId,
      }).onConflictDoUpdate({ target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
        set: { role: "admin", defaultFarmId: farmAId } });
      await db.delete(schema.agrohubFinanceEntries).where(eq(schema.agrohubFinanceEntries.id, entryId));
    }
  });

  it("does not return module data when its read capability is revoked before the query snapshot", async () => {
    const schema = await import("../drizzle/schema");
    const reads = [
      { capability: "fields.read", run: () => caller.fields.list() },
      { capability: "occurrences.read", run: () => caller.occurrences.list() },
      { capability: "treatments.read", run: () => caller.treatments.list() },
      { capability: "finance.read", run: () => caller.finance.list() },
      { capability: "seasons.read", run: () => caller.production.seasons() },
      { capability: "harvests.read", run: () => caller.production.harvests() },
      { capability: "tasks.read", run: () => caller.tasks.list() },
      { capability: "library.read", run: () => caller.library.list() },
    ] as const;

    for (const { capability, run } of reads) {
      const permissionWhere = and(
        eq(schema.agrohubUserPermissions.workspaceId, workspaceId), eq(schema.agrohubUserPermissions.farmId, farmAId),
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.capability, capability),
      );
      const previousOverrides = await db.select().from(schema.agrohubUserPermissions).where(permissionWhere);
      await db.delete(schema.agrohubUserPermissions).where(permissionWhere);
      await db.insert(schema.agrohubUserPermissions).values({
        id: randomUUID(), workspaceId, farmId: farmAId, userId: adminId, capability, allowed: true, changedBy: adminId,
      });

      const originalTransaction = db.transaction.bind(db);
      const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
        originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
          eq(schema.agrohubUserPermissions.workspaceId, workspaceId), eq(schema.agrohubUserPermissions.farmId, farmAId),
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.capability, capability),
        )).run());
        return originalTransaction(callback as never, config as never);
      }) as typeof db.transaction);
      try {
        await expect(run(), `${capability} revoked after preflight`).rejects.toMatchObject({ code: "FORBIDDEN" });
      } finally {
        transactionSpy.mockRestore();
        await db.delete(schema.agrohubUserPermissions).where(permissionWhere);
        if (previousOverrides.length) await db.insert(schema.agrohubUserPermissions).values(previousOverrides);
      }
    }
  });

  it("does not create a field after farms.read or fields.create is revoked before commit", async () => {
    const schema = await import("../drizzle/schema");
    const newFieldId = randomUUID();
    const before = await db.select().from(schema.agrohubFields).where(eq(schema.agrohubFields.farmId, farmAId));

    for (const capability of ["farms.read", "fields.create"] as const) {
      const permissionWhere = and(
        eq(schema.agrohubUserPermissions.workspaceId, workspaceId), eq(schema.agrohubUserPermissions.farmId, farmAId),
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.capability, capability),
      );
      const previousOverrides = await db.select().from(schema.agrohubUserPermissions).where(permissionWhere);
      await db.delete(schema.agrohubUserPermissions).where(permissionWhere);
      await db.insert(schema.agrohubUserPermissions).values({
        id: randomUUID(), workspaceId, farmId: farmAId, userId: adminId, capability, allowed: true, changedBy: adminId,
      });

      const originalTransaction = db.transaction.bind(db);
      const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
        originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(permissionWhere).run());
        return originalTransaction(callback as never, config as never);
      }) as typeof db.transaction);
      try {
        await expect(caller.fields.create({
          id: newFieldId, name: "Talhão sintético", areaHectares: 1, crop: "Milho",
          coordinates: [[-20, -50], [-20, -49], [-19, -49]],
        }), `${capability} revoked after preflight`).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await db.select().from(schema.agrohubFields).where(eq(schema.agrohubFields.farmId, farmAId))).toEqual(before);
      } finally {
        transactionSpy.mockRestore();
        await db.delete(schema.agrohubUserPermissions).where(permissionWhere);
        if (previousOverrides.length) await db.insert(schema.agrohubUserPermissions).values(previousOverrides);
      }
    }
  });

  it("does not return finance entries after the request session is revoked before its snapshot", async () => {
    const schema = await import("../drizzle/schema");
    const { hashAgroToken } = await import("./agrohub-auth");
    const { appRouter } = await import("./routers");
    const token = randomUUID();
    const tokenHash = hashAgroToken(token);
    const entryId = randomUUID();
    await db.insert(schema.agrohubSessions).values({ tokenHash, userId: adminId, workspaceId, farmId: farmAId, expiresAt: new Date(Date.now() + 60_000) });
    await db.insert(schema.agrohubFinanceEntries).values({
      id: entryId, workspaceId, farmId: farmAId, fieldId: farmAFieldId, createdBy: adminId,
      kind: "expense", category: "fixture", description: "Despesa sintética após logout", amountCents: 100,
      occurredAt: new Date(), dueAt: null, settledAt: null,
    });
    const sessionCaller = appRouter.createCaller({
      req: { header: () => undefined, headers: { cookie: `agrohub_session=${token}` } } as never,
      res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor sintético", email: "team-admin@example.test", role: "admin", farmId: farmAId, workspaceId, active: true, createdAt: new Date() },
    });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash)).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    try {
      await expect(sessionCaller.finance.list()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    } finally {
      transactionSpy.mockRestore();
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash));
      await db.delete(schema.agrohubFinanceEntries).where(eq(schema.agrohubFinanceEntries.id, entryId));
    }
  });

  it.each([
    ["workspace list", (caller: any) => caller.workspace.list()],
    ["current workspace", (caller: any) => caller.workspace.current()],
    ["capabilities", (caller: any) => caller.access.myCapabilities()],
    ["fields", (caller: any) => caller.fields.list()],
    ["occurrences", (caller: any) => caller.occurrences.list()],
    ["team roster", (caller: any) => caller.team.list()],
    ["invitations", (caller: any) => caller.team.invitations()],
    ["team invite", (caller: any) => caller.team.invite({ farmId: farmAId, email: `${randomUUID()}@example.test`, role: "user" })],
    ["treatments", (caller: any) => caller.treatments.list()],
    ["seasons", (caller: any) => caller.production.seasons()],
    ["harvests", (caller: any) => caller.production.harvests()],
    ["tasks", (caller: any) => caller.tasks.list()],
    ["library", (caller: any) => caller.library.list()],
  ])("rejects %s after session revocation before its snapshot", async (_name, read) => {
    const schema = await import("../drizzle/schema");
    const { hashAgroToken } = await import("./agrohub-auth");
    const { appRouter } = await import("./routers");
    const token = randomUUID();
    const tokenHash = hashAgroToken(token);
    await db.insert(schema.agrohubSessions).values({
      tokenHash, userId: adminId, workspaceId, farmId: farmAId, expiresAt: new Date(Date.now() + 60_000),
    });
    const sessionCaller = appRouter.createCaller({
      req: { header: () => undefined, headers: { cookie: `agrohub_session=${token}` } } as never,
      res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor sintético", email: "team-admin@example.test", role: "admin", farmId: farmAId, workspaceId, active: true, createdAt: new Date() },
    });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash)).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    try {
      await expect(read(sessionCaller)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    } finally {
      transactionSpy.mockRestore();
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash));
    }
  });

  it("does not select a farm archived after the preflight authorization", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
      eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmBId),
      eq(schema.agrohubUserPermissions.capability, "farms.read"),
    ));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.update(schema.agrohubFarms).set({ archivedAt: new Date() }).where(eq(schema.agrohubFarms.id, farmBId)).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    try {
      await expect(caller.workspace.selectFarm({ farmId: farmBId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, adminId)))
        .toMatchObject([{ farmId: farmAId }]);
      expect(await db.select().from(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      ))).toMatchObject([{ defaultFarmId: farmAId }]);
    } finally {
      transactionSpy.mockRestore();
      await db.update(schema.agrohubFarms).set({ archivedAt: null }).where(eq(schema.agrohubFarms.id, farmBId));
      await db.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmBId),
        eq(schema.agrohubUserPermissions.capability, "farms.read"),
      ));
      await db.update(schema.agrohubUsers).set({ farmId: farmAId }).where(eq(schema.agrohubUsers.id, adminId));
      await db.update(schema.agrohubMemberships).set({ defaultFarmId: farmAId }).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      ));
    }
  });

  it("does not let a farm A manager change permissions for a member scoped only to farm B", async () => {
    const { AGRO_CAPABILITIES, DEFAULT_USER_CAPABILITIES } = await import("../shared/permissions");
    await expect(caller.team.setPermissions({
      userId: assignedUserId,
      expectedCapabilities: DEFAULT_USER_CAPABILITIES,
      permissions: AGRO_CAPABILITIES.map(capability => ({ capability, allowed: true })),
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const schema = await import("../drizzle/schema");
    expect(await db.select().from(schema.agrohubUserPermissions).where((await import("drizzle-orm")).eq(schema.agrohubUserPermissions.userId, assignedUserId))).toHaveLength(0);
  });

  it("does not let a farm A manager change assignments for a member scoped only to farm B", async () => {
    await expect(caller.team.assignFields({ userId: assignedUserId, expectedFieldIds: [], fieldIds: [] }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    const schema = await import("../drizzle/schema");
    expect(await db.select().from(schema.agrohubAssignments).where((await import("drizzle-orm")).eq(schema.agrohubAssignments.userId, assignedUserId))).toHaveLength(1);
    expect(await db.select().from(schema.agrohubAudit).where((await import("drizzle-orm")).and(
      (await import("drizzle-orm")).eq(schema.agrohubAudit.entityType, "assignment"),
      (await import("drizzle-orm")).eq(schema.agrohubAudit.entityId, assignedUserId),
    ))).toHaveLength(0);
  });

  it("does not treat an assignment to a deleted farm A field as an active member link", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const deletedAssignmentId = randomUUID();
    await db.insert(schema.agrohubAssignments).values({
      id: deletedAssignmentId, workspaceId, userId: assignedUserId, fieldId: farmAFieldId, assignedBy: adminId,
    });
    await db.update(schema.agrohubFields).set({ deletedAt: new Date() }).where(eq(schema.agrohubFields.id, farmAFieldId));

    try {
      const member = (await caller.team.list()).find(account => account.id === assignedUserId);
      expect(member).toBeUndefined();
      await expect(caller.team.assignFields({ userId: assignedUserId, expectedFieldIds: [], fieldIds: [] }))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubAssignments).where(eq(schema.agrohubAssignments.id, deletedAssignmentId)))
        .toHaveLength(1);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "assignment"), eq(schema.agrohubAudit.entityId, assignedUserId),
      ))).toHaveLength(0);
    } finally {
      await db.delete(schema.agrohubAssignments).where(eq(schema.agrohubAssignments.id, deletedAssignmentId));
      await db.update(schema.agrohubFields).set({ deletedAt: null }).where(eq(schema.agrohubFields.id, farmAFieldId));
    }
  });

  it("does not use an assignment to a deleted field to authorize permission changes", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const { AGRO_CAPABILITIES, DEFAULT_USER_CAPABILITIES } = await import("../shared/permissions");
    const deletedAssignmentId = randomUUID();
    await db.insert(schema.agrohubAssignments).values({
      id: deletedAssignmentId, workspaceId, userId: assignedUserId, fieldId: farmAFieldId, assignedBy: adminId,
    });
    await db.update(schema.agrohubFields).set({ deletedAt: new Date() }).where(eq(schema.agrohubFields.id, farmAFieldId));

    try {
      await expect(caller.team.setPermissions({
        userId: assignedUserId,
        expectedCapabilities: DEFAULT_USER_CAPABILITIES,
        permissions: AGRO_CAPABILITIES.map(capability => ({ capability, allowed: true })),
      })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.userId, assignedUserId), eq(schema.agrohubUserPermissions.farmId, farmAId),
      ))).toHaveLength(0);
      expect(await db.select().from(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "user_permissions"), eq(schema.agrohubAudit.entityId, assignedUserId),
      ))).toHaveLength(0);
    } finally {
      await db.delete(schema.agrohubAssignments).where(eq(schema.agrohubAssignments.id, deletedAssignmentId));
      await db.update(schema.agrohubFields).set({ deletedAt: null }).where(eq(schema.agrohubFields.id, farmAFieldId));
    }
  });

  it("does not let a farm A manager remove a workspace member assigned in farm B", async () => {
    await expect(caller.team.removeMembership({ userId: assignedUserId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const schema = await import("../drizzle/schema");
    expect(await db.select().from(schema.agrohubMemberships).where((await import("drizzle-orm")).eq(schema.agrohubMemberships.userId, assignedUserId))).toHaveLength(1);
    expect(await db.select().from(schema.agrohubAssignments).where((await import("drizzle-orm")).eq(schema.agrohubAssignments.fieldId, farmBFieldId))).toHaveLength(1);
  });

  it("does not treat an assignment in an archived farm as active access during membership removal", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    await db.insert(schema.agrohubMemberships).values({
      userId: existingUserId, workspaceId, role: "user", defaultFarmId: farmAId, joinedBy: adminId,
    }).onConflictDoUpdate({
      target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
      set: { role: "user", defaultFarmId: farmAId },
    });
    await db.insert(schema.agrohubAssignments).values({
      id: randomUUID(), workspaceId, userId: existingUserId, fieldId: farmBFieldId, assignedBy: adminId,
    });
    await db.update(schema.agrohubFarms).set({ archivedAt: new Date() }).where(eq(schema.agrohubFarms.id, farmBId));

    try {
      await expect(caller.team.removeMembership({ userId: existingUserId }))
        .resolves.toMatchObject({ success: true, deactivated: true });
      expect(await db.select().from(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, existingUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      ))).toHaveLength(0);
      expect(await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, existingUserId)))
        .toMatchObject([{ active: false }]);
    } finally {
      await db.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, existingUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      ));
      await db.delete(schema.agrohubAssignments).where(and(
        eq(schema.agrohubAssignments.userId, existingUserId), eq(schema.agrohubAssignments.workspaceId, workspaceId),
      ));
      await db.delete(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "membership"), eq(schema.agrohubAudit.entityId, existingUserId),
      ));
      await db.update(schema.agrohubUsers).set({ active: true, workspaceId: null, farmId: null, role: "user" })
        .where(eq(schema.agrohubUsers.id, existingUserId));
      await db.update(schema.agrohubFarms).set({ archivedAt: null }).where(eq(schema.agrohubFarms.id, farmBId));
    }
  });

  it("does not let a farm A manager remove an unassigned member whose default farm is B", async () => {
    await expect(caller.team.removeMembership({ userId: defaultFarmOnlyUserId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const schema = await import("../drizzle/schema");
    expect(await db.select().from(schema.agrohubMemberships).where((await import("drizzle-orm")).eq(schema.agrohubMemberships.userId, defaultFarmOnlyUserId))).toMatchObject([{ defaultFarmId: farmBId }]);
    expect(await db.select().from(schema.agrohubUsers).where((await import("drizzle-orm")).eq(schema.agrohubUsers.id, defaultFarmOnlyUserId))).toMatchObject([{ active: true }]);
  });

  it("lists and changes farms only when the selected farm grants those capabilities", async () => {
    const schema = await import("../drizzle/schema");
    const visible = await caller.workspace.current();
    expect(visible.farms.map(farm => farm.id)).toEqual([farmAId]);
    await expect(caller.workspace.selectFarm({ farmId: farmBId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.workspace.updateFarm({ farmId: farmBId, name: "Tentativa cruzada", region: null }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.workspace.archiveFarm({ farmId: farmBId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const archivedAt = new Date();
    await db.update(schema.agrohubFarms).set({ archivedAt }).where((await import("drizzle-orm")).eq(schema.agrohubFarms.id, farmBId));
    try {
      expect((await caller.workspace.current()).archivedFarms).toEqual([]);
      await expect(caller.workspace.restoreFarm({ farmId: farmBId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [farm] = await db.select().from(schema.agrohubFarms).where((await import("drizzle-orm")).eq(schema.agrohubFarms.id, farmBId));
      expect(farm?.archivedAt).toEqual(archivedAt);
    } finally {
      await db.update(schema.agrohubFarms).set({ archivedAt: null }).where((await import("drizzle-orm")).eq(schema.agrohubFarms.id, farmBId));
    }
  });

  it("requires farms.read before updating, archiving or restoring a farm", async () => {
    const schema = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where((await import("drizzle-orm")).and(
      eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmBId),
      eq(schema.agrohubUserPermissions.capability, "farms.update"),
    ));
    await expect(caller.workspace.updateFarm({ farmId: farmBId, name: "Edição sem leitura", region: null })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.workspace.archiveFarm({ farmId: farmBId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const archivedAt = new Date();
    await db.update(schema.agrohubFarms).set({ archivedAt }).where(eq(schema.agrohubFarms.id, farmBId));
    try {
      await expect(caller.workspace.restoreFarm({ farmId: farmBId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      await db.update(schema.agrohubFarms).set({ archivedAt: null }).where(eq(schema.agrohubFarms.id, farmBId));
      await db.update(schema.agrohubUserPermissions).set({ allowed: false }).where((await import("drizzle-orm")).and(
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmBId),
        eq(schema.agrohubUserPermissions.capability, "farms.update"),
      ));
    }
  });

  it("does not update a farm after farms.read or farms.update is revoked before commit", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const [before] = await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, farmAId));
    const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "farm"), eq(schema.agrohubAudit.entityId, farmAId), eq(schema.agrohubAudit.action, "updated"),
    ));
    const originalTransaction = db.transaction.bind(db);
    for (const capability of ["farms.read", "farms.update"] as const) {
      for (const allowedCapability of ["farms.read", "farms.update"] as const) {
        await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
          eq(schema.agrohubUserPermissions.capability, allowedCapability),
        ));
      }
      const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
        originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
          eq(schema.agrohubUserPermissions.capability, capability),
        )).run());
        return originalTransaction(callback as never, config as never);
      }) as typeof db.transaction);
      try {
        await expect(caller.workspace.updateFarm({ farmId: farmAId, name: `Mudança negada ${capability}`, region: "Região negada" }))
          .rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, farmAId))).toEqual([before]);
        expect(await db.select().from(schema.agrohubAudit).where(and(
          eq(schema.agrohubAudit.entityType, "farm"), eq(schema.agrohubAudit.entityId, farmAId), eq(schema.agrohubAudit.action, "updated"),
        ))).toEqual(auditBefore);
      } finally {
        transactionSpy.mockRestore();
        await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
          eq(schema.agrohubUserPermissions.capability, capability),
        ));
      }
    }
  });

  it("does not archive or restore a farm after farms.read or farms.update is revoked before commit", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const activeFarmId = randomUUID();
    const archivedFarmId = randomUUID();
    await db.insert(schema.agrohubFarms).values([
      { id: activeFarmId, name: "Fazenda para teste de arquivamento", region: null, workspaceId, createdBy: adminId },
      { id: archivedFarmId, name: "Fazenda para teste de restauração", region: null, workspaceId, createdBy: adminId, archivedAt: new Date() },
    ]);
    await db.insert(schema.agrohubUserPermissions).values([
      ...[activeFarmId, archivedFarmId].flatMap(farmId => (["farms.read", "farms.update"] as const).map(capability => ({
        id: randomUUID(), workspaceId, farmId, userId: adminId, capability, allowed: true, changedBy: adminId,
      }))),
    ]);
    const originalTransaction = db.transaction.bind(db);
    const operations = [
      { name: "archiveFarm", farmId: activeFarmId, run: () => caller.workspace.archiveFarm({ farmId: activeFarmId }) },
      { name: "restoreFarm", farmId: archivedFarmId, run: () => caller.workspace.restoreFarm({ farmId: archivedFarmId }) },
    ];
    try {
      for (const operation of operations) {
        const [farmBefore] = await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, operation.farmId));
        const auditBefore = await db.select().from(schema.agrohubAudit).where(and(
          eq(schema.agrohubAudit.entityType, "farm"), eq(schema.agrohubAudit.entityId, operation.farmId),
          eq(schema.agrohubAudit.action, operation.name === "archiveFarm" ? "archived" : "restored"),
        ));
        for (const capability of ["farms.read", "farms.update"] as const) {
          for (const allowedCapability of ["farms.read", "farms.update"] as const) {
            await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
              eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, operation.farmId),
              eq(schema.agrohubUserPermissions.capability, allowedCapability),
            ));
          }
          const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
            originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
              eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, operation.farmId),
              eq(schema.agrohubUserPermissions.capability, capability),
            )).run());
            return originalTransaction(callback as never, config as never);
          }) as typeof db.transaction);
          try {
            await expect(operation.run(), `${operation.name} with ${capability} revoked`).rejects.toMatchObject({ code: "FORBIDDEN" });
            expect(await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, operation.farmId))).toEqual([farmBefore]);
            expect(await db.select().from(schema.agrohubAudit).where(and(
              eq(schema.agrohubAudit.entityType, "farm"), eq(schema.agrohubAudit.entityId, operation.farmId),
              eq(schema.agrohubAudit.action, operation.name === "archiveFarm" ? "archived" : "restored"),
            ))).toEqual(auditBefore);
          } finally {
            transactionSpy.mockRestore();
            await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
              eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, operation.farmId),
              eq(schema.agrohubUserPermissions.capability, capability),
            ));
          }
        }
      }
    } finally {
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.userId, adminId),
        (await import("drizzle-orm")).inArray(schema.agrohubUserPermissions.farmId, [activeFarmId, archivedFarmId]),
      ));
      await db.delete(schema.agrohubFarms).where((await import("drizzle-orm")).inArray(schema.agrohubFarms.id, [activeFarmId, archivedFarmId]));
    }
  });

  it("does not block farm archival for an expired session without replacement assignments", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const sessionTokenHash = randomUUID();
    const replacementAssignmentId = randomUUID();
    const [originalFarm] = await db.select().from(schema.agrohubFarms).where(eq(schema.agrohubFarms.id, farmBId));
    await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
      eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmBId),
      (await import("drizzle-orm")).inArray(schema.agrohubUserPermissions.capability, ["farms.read", "farms.update"]),
    ));
    await db.update(schema.agrohubMemberships).set({ defaultFarmId: farmAId }).where(and(
      eq(schema.agrohubMemberships.userId, defaultFarmOnlyUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
    ));
    await db.insert(schema.agrohubSessions).values({
      tokenHash: sessionTokenHash, userId: defaultFarmOnlyUserId, workspaceId, farmId: farmBId,
      expiresAt: new Date(Date.now() - 60_000),
    });
    await db.insert(schema.agrohubAssignments).values({
      id: replacementAssignmentId, workspaceId, userId: assignedUserId, fieldId: farmAFieldId, assignedBy: adminId,
    });

    try {
      await expect(caller.workspace.archiveFarm({ farmId: farmBId }))
        .resolves.toMatchObject({ success: true, alreadyArchived: false });
      expect(await db.select().from(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, sessionTokenHash)))
        .toMatchObject([{ farmId: farmBId }]);
      expect(await db.select().from(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, defaultFarmOnlyUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      ))).toMatchObject([{ defaultFarmId: farmAId }]);
    } finally {
      await db.update(schema.agrohubFarms).set({ archivedAt: originalFarm?.archivedAt ?? null }).where(eq(schema.agrohubFarms.id, farmBId));
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, sessionTokenHash));
      await db.update(schema.agrohubMemberships).set({ defaultFarmId: farmBId }).where(and(
        eq(schema.agrohubMemberships.userId, defaultFarmOnlyUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      ));
      await db.update(schema.agrohubMemberships).set({ defaultFarmId: farmBId }).where(and(
        eq(schema.agrohubMemberships.userId, assignedUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      ));
      await db.delete(schema.agrohubAssignments).where(eq(schema.agrohubAssignments.id, replacementAssignmentId));
      await db.delete(schema.agrohubAudit).where(and(
        eq(schema.agrohubAudit.entityType, "farm"), eq(schema.agrohubAudit.entityId, farmBId),
        eq(schema.agrohubAudit.action, "archived"), eq(schema.agrohubAudit.userId, adminId),
      ));
      await db.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmBId),
        (await import("drizzle-orm")).inArray(schema.agrohubUserPermissions.capability, ["farms.read", "farms.update"]),
      ));
    }
  });

  it("denies module data on an existing session after farms.read is revoked", async () => {
    const { appRouter } = await import("./routers");
    const farmBSession = appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor sintético", email: "team-admin@example.test", role: "admin", farmId: farmBId, workspaceId, active: true, createdAt: new Date() },
    });
    await expect(farmBSession.fields.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await farmBSession.workspace.current()).farms.map(farm => farm.id)).toEqual([farmAId]);
    await farmBSession.workspace.selectFarm({ farmId: farmAId });
  });

  it("does not select a workspace whose default farm is unreadable", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const { hashAgroToken } = await import("./agrohub-auth");
    const token = "synthetic-unreadable-workspace-selection";
    await db.insert(schema.agrohubSessions).values({
      tokenHash: hashAgroToken(token), userId: adminId, workspaceId, farmId: farmAId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await db.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
      eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
      eq(schema.agrohubUserPermissions.capability, "farms.read"),
    ));
    const { appRouter } = await import("./routers");
    const sessionCaller = appRouter.createCaller({
      req: { header: () => undefined, headers: { cookie: `agrohub_session=${token}` } } as never,
      res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor sintético", email: "team-admin@example.test", role: "admin", farmId: farmAId, workspaceId, active: true, createdAt: new Date() },
    });
    try {
      await expect(sessionCaller.workspace.select({ workspaceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, hashAgroToken(token))))
        .toMatchObject([{ workspaceId, farmId: farmAId }]);
    } finally {
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, hashAgroToken(token)));
      await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
        eq(schema.agrohubUserPermissions.capability, "farms.read"),
      ));
    }
  });

  it("does not switch workspaces after its membership is revoked before commit", async () => {
    const schema = await import("../drizzle/schema");
    const { hashAgroToken } = await import("./agrohub-auth");
    const token = "synthetic-revoked-workspace-selection";
    const tokenHash = hashAgroToken(token);
    const originalMemberships = await db.select().from(schema.agrohubMemberships).where(and(
      eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, unrelatedWorkspaceId),
    ));
    const originalReadPermissions = await db.select().from(schema.agrohubUserPermissions).where(and(
      eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, inaccessibleFarmId),
      eq(schema.agrohubUserPermissions.capability, "farms.read"),
    ));
    await db.insert(schema.agrohubMemberships).values({
      userId: adminId, workspaceId: unrelatedWorkspaceId, role: "admin", defaultFarmId: inaccessibleFarmId, joinedBy: adminId,
    }).onConflictDoUpdate({
      target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
      set: { role: "admin", defaultFarmId: inaccessibleFarmId },
    });
    await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
      eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, inaccessibleFarmId),
      eq(schema.agrohubUserPermissions.capability, "farms.read"),
    ));
    await db.insert(schema.agrohubSessions).values({
      tokenHash, userId: adminId, workspaceId, farmId: farmAId, expiresAt: new Date(Date.now() + 60_000),
    });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, unrelatedWorkspaceId),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    const { appRouter } = await import("./routers");
    const sessionCaller = appRouter.createCaller({
      req: { header: () => undefined, headers: { cookie: `agrohub_session=${token}` } } as never,
      res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor sintético", email: "team-admin@example.test", role: "admin", farmId: farmAId, workspaceId, active: true, createdAt: new Date() },
    });
    try {
      await expect(sessionCaller.workspace.select({ workspaceId: unrelatedWorkspaceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash)))
        .toMatchObject([{ workspaceId, farmId: farmAId }]);
      expect(await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, adminId)))
        .toMatchObject([{ workspaceId, farmId: farmAId }]);
      expect(await db.select().from(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, unrelatedWorkspaceId),
      ))).toEqual([]);
    } finally {
      transactionSpy.mockRestore();
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash));
      await db.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, unrelatedWorkspaceId),
      ));
      if (originalMemberships.length) await db.insert(schema.agrohubMemberships).values(originalMemberships).onConflictDoNothing();
      for (const permission of originalReadPermissions) {
        await db.update(schema.agrohubUserPermissions).set({ allowed: permission.allowed }).where(eq(schema.agrohubUserPermissions.id, permission.id));
      }
    }
  });

  it("does not select a farm after farms.read is revoked before commit", async () => {
    const schema = await import("../drizzle/schema");
    const { hashAgroToken } = await import("./agrohub-auth");
    const token = "synthetic-revoked-farm-selection";
    const tokenHash = hashAgroToken(token);
    const originalProfile = (await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, adminId)))[0]!;
    const originalMembership = (await db.select().from(schema.agrohubMemberships).where(and(
      eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
    )))[0]!;
    const farm = await caller.workspace.createFarm({ name: "Fazenda de leitura revogada", region: null });
    await db.insert(schema.agrohubSessions).values({
      tokenHash, userId: adminId, workspaceId, farmId: farmAId, expiresAt: new Date(Date.now() + 60_000),
    });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.insert(schema.agrohubUserPermissions).values({
        id: randomUUID(), workspaceId, farmId: farm.id, userId: adminId, capability: "farms.read", allowed: false, changedBy: adminId,
      }).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    const { appRouter } = await import("./routers");
    const sessionCaller = appRouter.createCaller({
      req: { header: () => undefined, headers: { cookie: `agrohub_session=${token}` } } as never,
      res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor sintético", email: "team-admin@example.test", role: "admin", farmId: farmAId, workspaceId, active: true, createdAt: new Date() },
    });
    try {
      await expect(sessionCaller.workspace.selectFarm({ farmId: farm.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [profile] = await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, adminId));
      const [membership] = await db.select().from(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      ));
      expect(profile?.farmId).toBe(originalProfile.farmId);
      expect(membership?.defaultFarmId).toBe(originalMembership.defaultFarmId);
      expect(await db.select().from(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash)))
        .toMatchObject([{ workspaceId, farmId: farmAId }]);
    } finally {
      transactionSpy.mockRestore();
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash));
      await db.delete(schema.agrohubUserPermissions).where(and(
        eq(schema.agrohubUserPermissions.workspaceId, workspaceId), eq(schema.agrohubUserPermissions.farmId, farm.id),
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.capability, "farms.read"),
      ));
    }
  });

  it("does not select a workspace whose farm is archived after preflight", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const { hashAgroToken } = await import("./agrohub-auth");
    const token = "synthetic-archived-workspace-selection";
    await db.insert(schema.agrohubSessions).values({
      tokenHash: hashAgroToken(token), userId: adminId, workspaceId, farmId: farmAId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
      eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, inaccessibleFarmId),
      eq(schema.agrohubUserPermissions.capability, "farms.read"),
    ));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.update(schema.agrohubFarms).set({ archivedAt: new Date() }).where(eq(schema.agrohubFarms.id, inaccessibleFarmId)).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    const { appRouter } = await import("./routers");
    const sessionCaller = appRouter.createCaller({
      req: { header: () => undefined, headers: { cookie: `agrohub_session=${token}` } } as never,
      res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor sintético", email: "team-admin@example.test", role: "admin", farmId: farmAId, workspaceId, active: true, createdAt: new Date() },
    });
    try {
      await expect(sessionCaller.workspace.select({ workspaceId: unrelatedWorkspaceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, hashAgroToken(token))))
        .toMatchObject([{ workspaceId, farmId: farmAId }]);
      expect(await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, adminId)))
        .toMatchObject([{ workspaceId, farmId: farmAId }]);
    } finally {
      transactionSpy.mockRestore();
      await db.update(schema.agrohubFarms).set({ archivedAt: null }).where(eq(schema.agrohubFarms.id, inaccessibleFarmId));
      await db.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, inaccessibleFarmId),
        eq(schema.agrohubUserPermissions.capability, "farms.read"),
      ));
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, hashAgroToken(token)));
    }
  });

  it("does not select a workspace after the session expires between preflight and transaction", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const { hashAgroToken } = await import("./agrohub-auth");
    const token = "synthetic-expired-workspace-selection";
    const tokenHash = hashAgroToken(token);
    await db.insert(schema.agrohubSessions).values({
      tokenHash, userId: adminId, workspaceId, farmId: farmAId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
      eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, inaccessibleFarmId),
      eq(schema.agrohubUserPermissions.capability, "farms.read"),
    ));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.update(schema.agrohubSessions).set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(schema.agrohubSessions.tokenHash, tokenHash)).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    const { appRouter } = await import("./routers");
    const sessionCaller = appRouter.createCaller({
      req: { header: () => undefined, headers: { cookie: `agrohub_session=${token}` } } as never,
      res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor sintético", email: "team-admin@example.test", role: "admin", farmId: farmAId, workspaceId, active: true, createdAt: new Date() },
    });
    try {
      await expect(sessionCaller.workspace.select({ workspaceId: unrelatedWorkspaceId })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(await db.select().from(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash)))
        .toMatchObject([{ workspaceId, farmId: farmAId }]);
      expect(await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, adminId)))
        .toMatchObject([{ workspaceId, farmId: farmAId }]);
    } finally {
      transactionSpy.mockRestore();
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash));
      await db.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, inaccessibleFarmId),
        eq(schema.agrohubUserPermissions.capability, "farms.read"),
      ));
    }
  });

  it("does not switch workspaces after farms.read is revoked before commit", async () => {
    const schema = await import("../drizzle/schema");
    const { hashAgroToken } = await import("./agrohub-auth");
    const token = "synthetic-revoked-workspace-read";
    const tokenHash = hashAgroToken(token);
    const originalMemberships = await db.select().from(schema.agrohubMemberships).where(and(
      eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, unrelatedWorkspaceId),
    ));
    const originalReadPermissions = await db.select().from(schema.agrohubUserPermissions).where(and(
      eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, inaccessibleFarmId),
      eq(schema.agrohubUserPermissions.capability, "farms.read"),
    ));
    await db.insert(schema.agrohubMemberships).values({
      userId: adminId, workspaceId: unrelatedWorkspaceId, role: "admin", defaultFarmId: inaccessibleFarmId, joinedBy: adminId,
    }).onConflictDoUpdate({
      target: [schema.agrohubMemberships.userId, schema.agrohubMemberships.workspaceId],
      set: { role: "admin", defaultFarmId: inaccessibleFarmId },
    });
    await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
      eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, inaccessibleFarmId),
      eq(schema.agrohubUserPermissions.capability, "farms.read"),
    ));
    await db.insert(schema.agrohubSessions).values({
      tokenHash, userId: adminId, workspaceId, farmId: farmAId, expiresAt: new Date(Date.now() + 60_000),
    });
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, inaccessibleFarmId),
        eq(schema.agrohubUserPermissions.capability, "farms.read"),
      )).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    const { appRouter } = await import("./routers");
    const sessionCaller = appRouter.createCaller({
      req: { header: () => undefined, headers: { cookie: `agrohub_session=${token}` } } as never,
      res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor sintético", email: "team-admin@example.test", role: "admin", farmId: farmAId, workspaceId, active: true, createdAt: new Date() },
    });
    try {
      await expect(sessionCaller.workspace.select({ workspaceId: unrelatedWorkspaceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.select().from(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash)))
        .toMatchObject([{ workspaceId, farmId: farmAId }]);
      expect(await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, adminId)))
        .toMatchObject([{ workspaceId, farmId: farmAId }]);
      expect(await db.select().from(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, unrelatedWorkspaceId),
      ))).toHaveLength(1);
    } finally {
      transactionSpy.mockRestore();
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash));
      await db.delete(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, unrelatedWorkspaceId),
      ));
      if (originalMemberships.length) await db.insert(schema.agrohubMemberships).values(originalMemberships).onConflictDoNothing();
      for (const permission of originalReadPermissions) {
        await db.update(schema.agrohubUserPermissions).set({ allowed: permission.allowed }).where(eq(schema.agrohubUserPermissions.id, permission.id));
      }
    }
  });

  it("does not create a workspace when its session expires before migration", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const { hashAgroToken } = await import("./agrohub-auth");
    const token = "synthetic-expired-workspace-creation";
    const tokenHash = hashAgroToken(token);
    const workspaceName = `Sessão expirada ${randomUUID()}`;
    const [originalProfile] = await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, adminId));
    const [originalMembership] = await db.select().from(schema.agrohubMemberships).where(and(
      eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
    ));
    await db.update(schema.agrohubUsers).set({ role: "owner" }).where(eq(schema.agrohubUsers.id, adminId));
    await db.update(schema.agrohubMemberships).set({ role: "owner" }).where(and(
      eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
    ));
    await db.insert(schema.agrohubSessions).values({
      tokenHash, userId: adminId, workspaceId, farmId: farmAId, expiresAt: new Date(Date.now() + 60_000),
    });
    const rawDb = (db as unknown as { $client: { exec: (statement: string) => void } }).$client;
    rawDb.exec(`CREATE TRIGGER expire_workspace_session_on_owner_insert AFTER INSERT ON agrohub_workspace_ownership
      BEGIN UPDATE agrohub_sessions SET expires_at = ${Date.now() - 1_000} WHERE token_hash = '${tokenHash}'; END`);
    const { appRouter } = await import("./routers");
    const sessionCaller = appRouter.createCaller({
      req: { header: () => undefined, headers: { cookie: `agrohub_session=${token}` } } as never,
      res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor sintético", email: "team-admin@example.test", role: "owner", farmId: farmAId, workspaceId, active: true, createdAt: new Date() },
    });
    try {
      await expect(sessionCaller.workspace.create({ name: workspaceName, farmName: "Fazenda sintética" }))
        .rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(await db.select().from(schema.agrohubWorkspaces).where(eq(schema.agrohubWorkspaces.name, workspaceName))).toHaveLength(0);
      expect(await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, adminId)))
        .toMatchObject([{ workspaceId, farmId: farmAId, role: "owner" }]);
    } finally {
      rawDb.exec("DROP TRIGGER IF EXISTS expire_workspace_session_on_owner_insert");
      await db.update(schema.agrohubUsers).set({
        workspaceId: originalProfile!.workspaceId, farmId: originalProfile!.farmId, role: originalProfile!.role,
      }).where(eq(schema.agrohubUsers.id, adminId));
      await db.update(schema.agrohubMemberships).set({
        role: originalMembership!.role, defaultFarmId: originalMembership!.defaultFarmId,
      }).where(and(eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId)));
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash));
      const [createdWorkspace] = await db.select().from(schema.agrohubWorkspaces).where(eq(schema.agrohubWorkspaces.name, workspaceName));
      if (createdWorkspace) {
        await db.delete(schema.agrohubAudit).where(eq(schema.agrohubAudit.workspaceId, createdWorkspace.id));
        await db.delete(schema.agrohubWorkspaceOwnership).where(eq(schema.agrohubWorkspaceOwnership.workspaceId, createdWorkspace.id));
        await db.delete(schema.agrohubMemberships).where(eq(schema.agrohubMemberships.workspaceId, createdWorkspace.id));
        await db.delete(schema.agrohubFarms).where(eq(schema.agrohubFarms.workspaceId, createdWorkspace.id));
        await db.delete(schema.agrohubWorkspaces).where(eq(schema.agrohubWorkspaces.id, createdWorkspace.id));
      }
    }
  });

  it("does not accept a field assignment from an unrelated workspace when selecting a farm", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const { hashAgroToken } = await import("./agrohub-auth");
    const token = "synthetic-cross-workspace-field-assignment";
    const assignmentId = randomUUID();
    const occurrenceId = randomUUID();
    await db.insert(schema.agrohubAssignments).values({
      id: assignmentId, workspaceId: unrelatedWorkspaceId, userId: assignedUserId,
      fieldId: farmAFieldId, assignedBy: adminId,
    });
    await db.insert(schema.agrohubOccurrences).values({
      id: occurrenceId, workspaceId, farmId: farmAId, fieldId: farmAFieldId, userId: assignedUserId,
      severity: "high", phenology: "V2", symptoms: ["fixture sintético"], capturedAt: new Date(), syncStatus: "synced",
    });
    await db.insert(schema.agrohubSessions).values({
      tokenHash: hashAgroToken(token), userId: assignedUserId, workspaceId, farmId: farmBId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const { appRouter } = await import("./routers");
    const sessionCaller = appRouter.createCaller({
      req: { header: () => undefined, headers: { cookie: `agrohub_session=${token}` } } as never,
      res: {} as never, user: null,
      agroUser: { id: assignedUserId, name: "Operador sintético", email: "farm-b-worker@example.test", role: "user", farmId: farmBId, workspaceId, active: true, createdAt: new Date() },
    });
    const farmACaller = appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: assignedUserId, name: "Operador sintético", email: "farm-b-worker@example.test", role: "user", farmId: farmAId, workspaceId, active: true, createdAt: new Date() },
    });
    try {
      await expect(sessionCaller.workspace.selectFarm({ farmId: farmAId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await farmACaller.fields.list()).not.toContainEqual(expect.objectContaining({ id: farmAFieldId }));
      expect(await farmACaller.occurrences.list()).toEqual([]);
      expect(await db.select().from(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, hashAgroToken(token))))
        .toMatchObject([{ workspaceId, farmId: farmBId }]);
      expect(await db.select().from(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, assignedUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      ))).toMatchObject([{ defaultFarmId: farmBId }]);
    } finally {
      await db.delete(schema.agrohubAssignments).where(eq(schema.agrohubAssignments.id, assignmentId));
      await db.delete(schema.agrohubOccurrences).where(eq(schema.agrohubOccurrences.id, occurrenceId));
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, hashAgroToken(token)));
    }
  });

  it("does not select a farm after the session expires between preflight and transaction", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const { hashAgroToken } = await import("./agrohub-auth");
    const token = "synthetic-expired-farm-selection";
    const tokenHash = hashAgroToken(token);
    await db.insert(schema.agrohubSessions).values({
      tokenHash, userId: adminId, workspaceId, farmId: farmAId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
      eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmBId),
      eq(schema.agrohubUserPermissions.capability, "farms.read"),
    ));
    const originalTransaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
      originalTransaction((tx: any) => tx.update(schema.agrohubSessions).set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(schema.agrohubSessions.tokenHash, tokenHash)).run());
      return originalTransaction(callback as never, config as never);
    }) as typeof db.transaction);
    const { appRouter } = await import("./routers");
    const sessionCaller = appRouter.createCaller({
      req: { header: () => undefined, headers: { cookie: `agrohub_session=${token}` } } as never,
      res: {} as never, user: null,
      agroUser: { id: adminId, name: "Gestor sintético", email: "team-admin@example.test", role: "admin", farmId: farmAId, workspaceId, active: true, createdAt: new Date() },
    });
    try {
      await expect(sessionCaller.workspace.selectFarm({ farmId: farmBId })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(await db.select().from(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash)))
        .toMatchObject([{ workspaceId, farmId: farmAId }]);
      expect(await db.select().from(schema.agrohubMemberships).where(and(
        eq(schema.agrohubMemberships.userId, adminId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
      ))).toMatchObject([{ defaultFarmId: farmAId }]);
      expect(await db.select().from(schema.agrohubUsers).where(eq(schema.agrohubUsers.id, adminId)))
        .toMatchObject([{ workspaceId, farmId: farmAId }]);
    } finally {
      transactionSpy.mockRestore();
      await db.delete(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, tokenHash));
      await db.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
        eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmBId),
        eq(schema.agrohubUserPermissions.capability, "farms.read"),
      ));
    }
  });

  it("does not reveal an unassigned field through an idempotent create replay", async () => {
    const schema = await import("../drizzle/schema");
    await db.insert(schema.agrohubUserPermissions).values([
      { id: randomUUID(), workspaceId, farmId: farmBId, userId: defaultFarmOnlyUserId, capability: "farms.read", allowed: true, changedBy: adminId },
      { id: randomUUID(), workspaceId, farmId: farmBId, userId: defaultFarmOnlyUserId, capability: "fields.create", allowed: true, changedBy: adminId },
      { id: randomUUID(), workspaceId, farmId: farmBId, userId: defaultFarmOnlyUserId, capability: "fields.read", allowed: true, changedBy: adminId },
    ]);
    const { appRouter } = await import("./routers");
    const worker = appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: defaultFarmOnlyUserId, name: "Membro padrão B sem atribuição", email: "farm-b-default@example.test", role: "user", farmId: farmBId, workspaceId, active: true, createdAt: new Date() },
    });

    await expect(worker.fields.create({
      id: farmBFieldId, name: "Talhão B", areaHectares: 2, crop: "Soja",
      coordinates: [[-20, -50], [-20, -49], [-19, -49]],
    })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await db.delete(schema.agrohubUserPermissions).where((await import("drizzle-orm")).and(
      (await import("drizzle-orm")).eq(schema.agrohubUserPermissions.userId, defaultFarmOnlyUserId),
      (await import("drizzle-orm")).eq(schema.agrohubUserPermissions.farmId, farmBId),
    ));
  });

  it("does not replay an existing field when fields.read was revoked", async () => {
    const schema = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    await db.insert(schema.agrohubAssignments).values({ id: randomUUID(), workspaceId, userId: defaultFarmOnlyUserId, fieldId: farmBFieldId, assignedBy: adminId });
    await db.insert(schema.agrohubUserPermissions).values([
      { id: randomUUID(), workspaceId, farmId: farmBId, userId: defaultFarmOnlyUserId, capability: "farms.read", allowed: true, changedBy: adminId },
      { id: randomUUID(), workspaceId, farmId: farmBId, userId: defaultFarmOnlyUserId, capability: "fields.create", allowed: true, changedBy: adminId },
      { id: randomUUID(), workspaceId, farmId: farmBId, userId: defaultFarmOnlyUserId, capability: "fields.read", allowed: false, changedBy: adminId },
    ]);
    const { appRouter } = await import("./routers");
    const worker = appRouter.createCaller({
      req: {} as never, res: {} as never, user: null,
      agroUser: { id: defaultFarmOnlyUserId, name: "Membro padrão B sem atribuição", email: "farm-b-default@example.test", role: "user", farmId: farmBId, workspaceId, active: true, createdAt: new Date() },
    });
    await expect(worker.fields.create({
      id: farmBFieldId, name: "Talhão B", areaHectares: 2, crop: "Soja",
      coordinates: [[-20, -50], [-20, -49], [-19, -49]],
    })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await db.delete(schema.agrohubAssignments).where(and(
      eq(schema.agrohubAssignments.userId, defaultFarmOnlyUserId), eq(schema.agrohubAssignments.fieldId, farmBFieldId),
    ));
    await db.delete(schema.agrohubUserPermissions).where(and(
      eq(schema.agrohubUserPermissions.userId, defaultFarmOnlyUserId), eq(schema.agrohubUserPermissions.farmId, farmBId),
    ));
  });

  it("lets a farm manager complete a legacy employee sector only in the authorized farm", async () => {
    const schema = await import("../drizzle/schema");
    await expect(caller.workspace.addMember({ email: "team-member@example.test", role: "user", farmId: farmAId, sector: "   " }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    await caller.workspace.addMember({ email: "team-member@example.test", role: "user", farmId: farmAId, sector: "Operação" });
    const [created] = await db.select({ sector: schema.agrohubMemberships.sector }).from(schema.agrohubMemberships)
      .where(and(eq(schema.agrohubMemberships.userId, existingUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId)));
    expect(created?.sector).toBe("Operação");
    // A null sector represents a pre-migration membership that must be completed by a manager.
    await db.update(schema.agrohubMemberships).set({ sector: null }).where(and(
      eq(schema.agrohubMemberships.userId, existingUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId),
    ));
    await caller.team.setSector({ userId: existingUserId, sector: "  Campo  " });
    const [membership] = await db.select({ sector: schema.agrohubMemberships.sector }).from(schema.agrohubMemberships)
      .where(and(eq(schema.agrohubMemberships.userId, existingUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId)));
    expect(membership?.sector).toBe("Campo");
    expect(await caller.team.list()).toEqual(expect.arrayContaining([expect.objectContaining({ id: existingUserId, sector: "Campo" })]));
    await expect(caller.team.setSector({ userId: existingUserId, sector: "   " })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.team.setSector({ userId: assignedUserId, sector: "Campo" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const [outOfScope] = await db.select({ sector: schema.agrohubMemberships.sector }).from(schema.agrohubMemberships)
      .where(and(eq(schema.agrohubMemberships.userId, assignedUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId)));
    expect(outOfScope?.sector).toBeNull();
  });

  it("does not update an employee sector if farms.read or team.manage is revoked before the transaction snapshot", async () => {
    const schema = await import("../drizzle/schema");
    const originalTransaction = db.transaction.bind(db);
    const [before] = await db.select({ sector: schema.agrohubMemberships.sector }).from(schema.agrohubMemberships)
      .where(and(eq(schema.agrohubMemberships.userId, existingUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId)));
    const beforeAudits = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "membership"), eq(schema.agrohubAudit.entityId, existingUserId),
      eq(schema.agrohubAudit.action, "sector_updated"),
    ));
    for (const capability of ["farms.read", "team.manage"] as const) {
      for (const allowedCapability of ["farms.read", "team.manage"] as const) {
        await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
          eq(schema.agrohubUserPermissions.capability, allowedCapability),
        ));
      }
      const transactionSpy = vi.spyOn(db, "transaction").mockImplementation(((callback: (tx: any) => unknown, config?: unknown) => {
        originalTransaction((tx: any) => tx.update(schema.agrohubUserPermissions).set({ allowed: false }).where(and(
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
          eq(schema.agrohubUserPermissions.capability, capability),
        )).run());
        return originalTransaction(callback as never, config as never);
      }) as typeof db.transaction);
      try {
        await expect(caller.team.setSector({ userId: existingUserId, sector: "Novo setor" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      } finally {
        transactionSpy.mockRestore();
        await db.update(schema.agrohubUserPermissions).set({ allowed: true }).where(and(
          eq(schema.agrohubUserPermissions.userId, adminId), eq(schema.agrohubUserPermissions.farmId, farmAId),
          eq(schema.agrohubUserPermissions.capability, capability),
        ));
      }
    }
    const [after] = await db.select({ sector: schema.agrohubMemberships.sector }).from(schema.agrohubMemberships)
      .where(and(eq(schema.agrohubMemberships.userId, existingUserId), eq(schema.agrohubMemberships.workspaceId, workspaceId)));
    const afterAudits = await db.select().from(schema.agrohubAudit).where(and(
      eq(schema.agrohubAudit.entityType, "membership"), eq(schema.agrohubAudit.entityId, existingUserId),
      eq(schema.agrohubAudit.action, "sector_updated"),
    ));
    expect(after?.sector).toBe(before?.sector);
    expect(afterAudits).toEqual(beforeAudits);
  });
});
