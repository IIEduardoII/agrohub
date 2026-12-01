import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const sqliteAvailable = (() => { try { new (require("better-sqlite3") as new (path: string) => { close(): void })(":memory:").close(); return true; } catch { return false; } })();

(sqliteAvailable ? describe : describe.skip)("local AgroHub bootstrap", () => {
  const originalPath = process.env.AGROHUB_DB_PATH;
  const originalSmtpHost = process.env.AGROHUB_SMTP_HOST;
  const testDir = mkdtempSync(join(tmpdir(), "agrohub-workspace-auth-"));
  let auth: typeof import("./agrohub-auth");
  let db: Awaited<ReturnType<(typeof import("./db"))["getDb"]>>;

  beforeAll(async () => {
    process.env.AGROHUB_DB_PATH = join(testDir, "bootstrap.sqlite");
    process.env.AGROHUB_SMTP_HOST = "smtp-test";
    vi.resetModules();
    auth = await import("./agrohub-auth");
    db = await (await import("./db")).getDb();
  });

  afterAll(() => {
    if (originalPath === undefined) delete process.env.AGROHUB_DB_PATH;
    else process.env.AGROHUB_DB_PATH = originalPath;
    if (originalSmtpHost === undefined) delete process.env.AGROHUB_SMTP_HOST;
    else process.env.AGROHUB_SMTP_HOST = originalSmtpHost;
    rmSync(testDir, { recursive: true, force: true });
  });

  it("creates one isolated workspace and binds its owner, farm, and session", async () => {
    const ownerEmail = `owner-${randomUUID()}@workspace.test`;
    const failMailer = auth.overrideVerificationMailerForTests(async () => { throw new Error("synthetic SMTP outage"); });
    await expect(auth.registerFirstOwner({ name: "Proprietário sintético", email: ownerEmail, password: "SyntheticPassword123!", farmName: "Fazenda sintética" })).rejects.toThrow("synthetic SMTP outage");
    failMailer();
    const deliveredTokens: string[] = [];
    const restoreMailer = auth.overrideVerificationMailerForTests(async (_recipient, token) => { deliveredTokens.push(token); });
    await expect(auth.registerFirstOwner({
      name: "Proprietário sintético", email: ownerEmail, password: "SyntheticPassword123!", farmName: "Fazenda sintética",
    })).resolves.toMatchObject({ verificationRequired: true });
    const schema = await import("../drizzle/schema");
    const pendingOwner = (await db.select().from(schema.agrohubUsers))[0]!;
    expect(pendingOwner).toMatchObject({ active: false, emailVerifiedAt: null, workspaceId: null, farmId: null });
    expect(await auth.accountCount()).toBe(0);
    await expect(auth.loginWithPassword({ email: pendingOwner.email, password: "SyntheticPassword123!" }, {} as never, {} as never)).rejects.toThrow("E-mail ou senha incorretos.");
    const expiredToken = deliveredTokens.shift()!;
    const { eq } = await import("drizzle-orm");
    await db.update(schema.agrohubUsers).set({ emailVerificationExpiresAt: new Date(Date.now() - 1) }).where(eq(schema.agrohubUsers.id, pendingOwner.id));
    await expect(auth.verifyAgroEmail(expiredToken, {} as never, {} as never)).rejects.toThrow("Link de confirmação inválido ou expirado.");
    await auth.registerFirstOwner({ name: "Proprietário sintético", email: ownerEmail, password: "SyntheticPassword123!", farmName: "Fazenda sintética" });
    const ownerVerificationToken = deliveredTokens.shift()!;
    const cookie = vi.fn();
    const owner = await auth.verifyAgroEmail(ownerVerificationToken, { hostname: "localhost" } as never, { cookie } as never);
    expect(owner).toMatchObject({ role: "owner" });
    expect(owner?.farmId).toBeTruthy(); expect(owner?.workspaceId).toBeTruthy();
    expect(owner?.emailVerifiedAt).toBeInstanceOf(Date);
    expect(await auth.accountCount()).toBe(1);
    await expect(auth.verifyAgroEmail(ownerVerificationToken, {} as never, {} as never)).rejects.toThrow("Link de confirmação inválido ou expirado.");
    expect(cookie).toHaveBeenCalledOnce();
    expect(await db.select().from(schema.agrohubWorkspaceOwnership)).toMatchObject([
      { workspaceId: owner?.workspaceId, primaryOwnerId: owner?.id },
    ]);
    expect(await db.select().from(schema.agrohubInstallationOwner)).toEqual([{ id: "primary", ownerUserId: owner?.id }]);
    expect(await db.select().from(schema.agrohubWorkspaces)).toMatchObject([{ id: owner?.workspaceId, name: "Fazenda sintética" }]);
    expect(await db.select().from(schema.agrohubFarms)).toMatchObject([{ id: owner?.farmId, workspaceId: owner?.workspaceId }]);
    expect(await db.select({ workspaceId: schema.agrohubSessions.workspaceId, farmId: schema.agrohubSessions.farmId }).from(schema.agrohubSessions)).toEqual([{ workspaceId: owner?.workspaceId, farmId: owner?.farmId }]);
    expect(await db.select().from(schema.agrohubMemberships)).toMatchObject([{ userId: owner?.id, workspaceId: owner?.workspaceId, role: "owner", defaultFarmId: owner?.farmId }]);

    const ownerToken = String(cookie.mock.calls[0]?.[1]);
    const request = { header: () => undefined, headers: { cookie: `agrohub_session=${ownerToken}` } };
    const firstActor = await auth.getAgroUserForRequest(request as never);
    const appRouter = (await import("./routers")).appRouter;
    const firstCaller = appRouter.createCaller({ req: request as never, res: {} as never, user: null, agroUser: firstActor });
    const inviteTokens: string[] = [];
    const restoreInviteMailer = auth.overrideInvitationMailerForTests(async (_recipient, token) => { inviteTokens.push(token); });
    const invitedEmail = `member-${randomUUID()}@workspace.test`;
    const invitation = await firstCaller.team.invite({ email: invitedEmail, farmId: owner!.farmId!, role: "admin" });
    expect(invitation).toMatchObject({ email: invitedEmail, role: "admin", emailSent: true });
    const storedInvite = (await db.select().from(schema.agrohubInvitations))[0]!;
    expect(storedInvite.tokenHash).toBe(auth.hashAgroToken(inviteTokens[0]!));
    expect(storedInvite.tokenHash).not.toBe(inviteTokens[0]);
    expect(storedInvite.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);
    const concurrentInviteEmail = `concurrent-${randomUUID()}@workspace.test`;
    const inviteCountBeforeRace = inviteTokens.length;
    const concurrentInviteResults = await Promise.allSettled([
      firstCaller.team.invite({ email: concurrentInviteEmail, farmId: owner!.farmId!, role: "user" }),
      firstCaller.team.invite({ email: concurrentInviteEmail, farmId: owner!.farmId!, role: "user" }),
    ]);
    expect(concurrentInviteResults.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(concurrentInviteResults.filter(result => result.status === "rejected")).toMatchObject([{ reason: { code: "CONFLICT" } }]);
    expect(inviteTokens).toHaveLength(inviteCountBeforeRace + 1);
    const concurrentInviteRows = await db.select().from(schema.agrohubInvitations)
      .where((await import("drizzle-orm")).eq(schema.agrohubInvitations.email, concurrentInviteEmail));
    expect(concurrentInviteRows).toHaveLength(1);
    inviteTokens.pop();
    await firstCaller.team.revokeInvitation({ invitationId: concurrentInviteRows[0]!.id });
    const workerCookie = vi.fn(); const acceptedInviteToken = inviteTokens.shift()!;
    const worker = await auth.acceptAgroInvitation({ token: acceptedInviteToken, name: "Membro sintético", sector: "Campo", password: "SyntheticPassword123!" }, { hostname: "localhost" } as never, { cookie: workerCookie } as never);
    expect(worker).toMatchObject({ email: invitedEmail, role: "admin", active: true });
    const acceptedMembership = await db.select({ sector: schema.agrohubMemberships.sector }).from(schema.agrohubMemberships)
      .where((await import("drizzle-orm")).eq(schema.agrohubMemberships.userId, worker!.id));
    expect(acceptedMembership).toContainEqual({ sector: "Campo" });
    expect(worker?.emailVerifiedAt).toBeInstanceOf(Date);
    await expect(auth.acceptAgroInvitation({ token: acceptedInviteToken, name: "Membro sintético", sector: "Campo", password: "SyntheticPassword123!" }, {} as never, {} as never)).rejects.toThrow("Convite inválido");
    const acceptedWorkerActor = await auth.getAgroUserForRequest({ header: () => undefined, headers: { cookie: `agrohub_session=${String(workerCookie.mock.calls[0]?.[1])}` } } as never);
    const adminCaller = appRouter.createCaller({ req: {} as never, res: {} as never, user: null, agroUser: acceptedWorkerActor });
    await expect(adminCaller.team.invite({ email: `admin-${randomUUID()}@workspace.test`, farmId: owner!.farmId!, role: "admin" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const concurrentAcceptEmail = `concurrent-accept-${randomUUID()}@workspace.test`;
    const concurrentAcceptInvite = await firstCaller.team.invite({ email: concurrentAcceptEmail, farmId: owner!.farmId!, role: "user" });
    const concurrentAcceptToken = inviteTokens.shift()!;
    const acceptResults = await Promise.allSettled([
      auth.acceptAgroInvitation({ token: concurrentAcceptToken, name: "Primeiro aceite", sector: "Campo", password: "SyntheticPassword123!" }, { hostname: "localhost" } as never, { cookie: vi.fn() } as never),
      auth.acceptAgroInvitation({ token: concurrentAcceptToken, name: "Segundo aceite", sector: "Campo", password: "SyntheticPassword456!" }, { hostname: "localhost" } as never, { cookie: vi.fn() } as never),
    ]);
    expect(acceptResults.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(acceptResults.filter(result => result.status === "rejected")).toHaveLength(1);
    const acceptedAccounts = await db.select().from(schema.agrohubUsers)
      .where((await import("drizzle-orm")).eq(schema.agrohubUsers.email, concurrentAcceptEmail));
    expect(acceptedAccounts).toHaveLength(1);
    const acceptedInvitation = (await db.select().from(schema.agrohubInvitations)
      .where((await import("drizzle-orm")).eq(schema.agrohubInvitations.id, concurrentAcceptInvite.id)))[0]!;
    expect(acceptedInvitation.acceptedAt).toBeInstanceOf(Date);
    expect(acceptedInvitation.tokenHash).toBeNull();
    expect(await db.select().from(schema.agrohubSessions)
      .where((await import("drizzle-orm")).eq(schema.agrohubSessions.userId, acceptedAccounts[0]!.id))).toHaveLength(1);
    expect(await db.select().from(schema.agrohubMemberships)
      .where((await import("drizzle-orm")).eq(schema.agrohubMemberships.userId, acceptedAccounts[0]!.id))).toHaveLength(1);
    const second = await firstCaller.workspace.create({ name: "Segundo espaço sintético", farmName: "Fazenda 2" });
    const secondActor = await auth.getAgroUserForRequest(request as never);
    expect(secondActor).toMatchObject({ workspaceId: second.workspaceId, farmId: second.farmId, role: "owner" });
    const firstWorkspaceOwnerToken = "first-workspace-owner-session";
    await db.insert(schema.agrohubSessions).values({
      tokenHash: auth.hashAgroToken(firstWorkspaceOwnerToken), userId: owner!.id, workspaceId: owner!.workspaceId!,
      farmId: owner!.farmId!, expiresAt: new Date(Date.now() + 60_000),
    });
    const firstWorkspaceOwnerRequest = {
      header: () => undefined, headers: { cookie: `agrohub_session=${firstWorkspaceOwnerToken}` },
    };
    const firstWorkspaceOwnerActor = await auth.getAgroUserForRequest(firstWorkspaceOwnerRequest as never);
    const firstWorkspaceOwnerCaller = appRouter.createCaller({
      req: firstWorkspaceOwnerRequest as never, res: {} as never, user: null, agroUser: firstWorkspaceOwnerActor,
    });

    const secondFieldId = randomUUID();
    await db.insert(schema.agrohubFields).values({ id: secondFieldId, workspaceId: second.workspaceId, farmId: second.farmId, name: "Talhão 2", areaHectares: 3, crop: "Soja", coordinates: [[-20, -50], [-20, -49], [-19, -49]] });
    const secondCaller = appRouter.createCaller({ req: request as never, res: {} as never, user: null, agroUser: secondActor });
    await expect(secondCaller.team.invite({ email: `wrong-farm-${randomUUID()}@workspace.test`, farmId: owner!.farmId!, role: "user" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await secondCaller.workspace.addMember({ email: worker.email, role: "user", farmId: second.farmId, sector: "Campo" });
    await db.insert(schema.agrohubAssignments).values({ id: randomUUID(), workspaceId: second.workspaceId, userId: worker.id, fieldId: secondFieldId, assignedBy: owner!.id });
    const workerMemberships = await db.select({ workspaceId: schema.agrohubMemberships.workspaceId, role: schema.agrohubMemberships.role }).from(schema.agrohubMemberships).where((await import("drizzle-orm")).eq(schema.agrohubMemberships.userId, worker.id));
    expect(workerMemberships).toContainEqual({ workspaceId: owner?.workspaceId, role: "admin" });
    expect(workerMemberships).toContainEqual({ workspaceId: second.workspaceId, role: "user" });
    await db.insert(schema.agrohubUserPermissions).values({ id: randomUUID(), workspaceId: second.workspaceId, farmId: second.farmId!, userId: worker!.id, capability: "finance.read", allowed: false, changedBy: owner!.id });

    const workerToken = String(workerCookie.mock.calls[workerCookie.mock.calls.length - 1]?.[1]);
    const workerRequest = { header: () => undefined, headers: { cookie: `agrohub_session=${workerToken}` } };
    const workerActorStart = await auth.getAgroUserForRequest(workerRequest as never);
    expect(workerActorStart).toMatchObject({ workspaceId: owner?.workspaceId, role: "admin" });
    const workerCaller = appRouter.createCaller({ req: workerRequest as never, res: {} as never, user: null, agroUser: workerActorStart });
    await expect(workerCaller.workspace.list()).resolves.toHaveLength(2);
    await workerCaller.workspace.select({ workspaceId: second.workspaceId });
    const workerActor = await auth.getAgroUserForRequest(workerRequest as never);
    expect(workerActor).toMatchObject({ workspaceId: second.workspaceId, farmId: second.farmId, role: "user" });
    const workerSecondCaller = appRouter.createCaller({ req: workerRequest as never, res: {} as never, user: null, agroUser: workerActor });
    await workerSecondCaller.workspace.select({ workspaceId: owner!.workspaceId! });
    const workerOwnerActor = await auth.getAgroUserForRequest(workerRequest as never);
    expect(workerOwnerActor).toMatchObject({ workspaceId: owner?.workspaceId, farmId: owner?.farmId, role: "admin" });
    const workerOwnerCaller = appRouter.createCaller({ req: workerRequest as never, res: {} as never, user: null, agroUser: workerOwnerActor });
    await expect(workerOwnerCaller.workspace.select({ workspaceId: randomUUID() })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const removeFromSecond = appRouter.createCaller({ req: request as never, res: {} as never, user: null, agroUser: secondActor });
    await expect(removeFromSecond.team.removeMembership({ userId: owner!.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await db.insert(schema.agrohubSessions).values({ tokenHash: auth.hashAgroToken("second-workspace-session"), userId: worker!.id, workspaceId: second.workspaceId, farmId: second.farmId!, expiresAt: new Date(Date.now() + 60_000) });
    const removalResults = await Promise.allSettled([
      firstWorkspaceOwnerCaller.team.removeMembership({ userId: worker!.id }),
      removeFromSecond.team.removeMembership({ userId: worker!.id }),
    ]);
    const fulfilledRemovals = removalResults.filter(result => result.status === "fulfilled");
    expect(fulfilledRemovals).toHaveLength(1);
    expect(removalResults.filter(result => result.status === "rejected")).toMatchObject([{ reason: { code: "CONFLICT" } }]);
    const remainingMemberships = await db.select({ workspaceId: schema.agrohubMemberships.workspaceId, defaultFarmId: schema.agrohubMemberships.defaultFarmId })
      .from(schema.agrohubMemberships).where((await import("drizzle-orm")).eq(schema.agrohubMemberships.userId, worker!.id));
    expect(remainingMemberships).toHaveLength(1);
    const [remainingProfile] = await db.select().from(schema.agrohubUsers).where((await import("drizzle-orm")).eq(schema.agrohubUsers.id, worker!.id));
    expect(remainingProfile).toMatchObject({ active: true, workspaceId: remainingMemberships[0]!.workspaceId, farmId: remainingMemberships[0]!.defaultFarmId });
    const remainingCaller = remainingMemberships[0]!.workspaceId === owner!.workspaceId ? firstWorkspaceOwnerCaller : removeFromSecond;
    await expect(remainingCaller.team.removeMembership({ userId: worker!.id })).resolves.toMatchObject({ success: true, deactivated: true });
    expect(await db.select().from(schema.agrohubMemberships).where((await import("drizzle-orm")).eq(schema.agrohubMemberships.userId, worker!.id))).toEqual([]);
    expect(await db.select().from(schema.agrohubUsers).where((await import("drizzle-orm")).eq(schema.agrohubUsers.id, worker!.id))).toMatchObject([{ active: false, workspaceId: null, farmId: null }]);
    expect(await auth.getAgroUserForRequest(workerRequest as never)).toBeNull();
    expect(await db.select().from(schema.agrohubAssignments).where((await import("drizzle-orm")).and((await import("drizzle-orm")).eq(schema.agrohubAssignments.userId, worker!.id), (await import("drizzle-orm")).eq(schema.agrohubAssignments.workspaceId, second.workspaceId)))).toHaveLength(0);
    expect(await db.select().from(schema.agrohubUserPermissions).where((await import("drizzle-orm")).and((await import("drizzle-orm")).eq(schema.agrohubUserPermissions.userId, worker!.id), (await import("drizzle-orm")).eq(schema.agrohubUserPermissions.workspaceId, second.workspaceId)))).toHaveLength(0);
    expect(await db.select().from(schema.agrohubSessions).where((await import("drizzle-orm")).eq(schema.agrohubSessions.tokenHash, auth.hashAgroToken("second-workspace-session")))).toHaveLength(0);
    expect(await db.select().from(schema.agrohubAssignments).where((await import("drizzle-orm")).and((await import("drizzle-orm")).eq(schema.agrohubAssignments.userId, worker!.id), (await import("drizzle-orm")).eq(schema.agrohubAssignments.workspaceId, owner!.workspaceId!)))).toHaveLength(0);
    const revokedInvite = await firstWorkspaceOwnerCaller.team.invite({ email: `revoked-${randomUUID()}@workspace.test`, farmId: owner!.farmId!, role: "user" });
    const rotatedToken = inviteTokens.shift()!;
    await db.update(schema.agrohubInvitations).set({ lastSentAt: new Date(Date.now() - 61_000) }).where((await import("drizzle-orm")).eq(schema.agrohubInvitations.id, revokedInvite.id));
    const tokensBeforeConcurrentResend = inviteTokens.length;
    const resendResults = await Promise.allSettled([
      firstWorkspaceOwnerCaller.team.resendInvitation({ invitationId: revokedInvite.id }),
      firstWorkspaceOwnerCaller.team.resendInvitation({ invitationId: revokedInvite.id }),
    ]);
    expect(resendResults.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(resendResults.filter(result => result.status === "rejected")).toMatchObject([{ reason: { code: "TOO_MANY_REQUESTS" } }]);
    expect(inviteTokens).toHaveLength(tokensBeforeConcurrentResend + 1);
    const revokedToken = inviteTokens.shift()!;
    expect(revokedToken).not.toBe(rotatedToken);
    await expect(auth.acceptAgroInvitation({ token: rotatedToken, name: "Token antigo", sector: "Campo", password: "SyntheticPassword123!" }, {} as never, {} as never)).rejects.toThrow("Convite inválido");
    await firstWorkspaceOwnerCaller.team.revokeInvitation({ invitationId: revokedInvite.id });
    await expect(auth.acceptAgroInvitation({ token: revokedToken, name: "Não entra", sector: "Campo", password: "SyntheticPassword123!" }, {} as never, {} as never)).rejects.toThrow("Convite inválido");
    const expiredInvite = await firstWorkspaceOwnerCaller.team.invite({ email: `expired-${randomUUID()}@workspace.test`, farmId: owner!.farmId!, role: "user" });
    const expiredInvitationToken = inviteTokens.shift()!;
    await db.update(schema.agrohubInvitations).set({ expiresAt: new Date(Date.now() - 1) }).where((await import("drizzle-orm")).eq(schema.agrohubInvitations.id, expiredInvite.id));
    await expect(auth.acceptAgroInvitation({ token: expiredInvitationToken, name: "Expirado", sector: "Campo", password: "SyntheticPassword123!" }, {} as never, {} as never)).rejects.toThrow("Convite inválido");
    expect(await firstWorkspaceOwnerCaller.team.invitations()).toContainEqual(expect.objectContaining({ id: expiredInvite.id, status: "expired" }));
    const singleSpaceInvite = await firstWorkspaceOwnerCaller.team.invite({ email: `single-${randomUUID()}@workspace.test`, farmId: owner!.farmId!, role: "user" });
    const singleSpaceUser = await auth.acceptAgroInvitation({ token: inviteTokens.shift()!, name: "Acesso único", sector: "Campo", password: "SyntheticPassword123!" }, { hostname: "localhost" } as never, { cookie: vi.fn() } as never);
    await db.insert(schema.agrohubSessions).values({ tokenHash: auth.hashAgroToken("single-space-session"), userId: singleSpaceUser!.id, workspaceId: owner!.workspaceId!, farmId: owner!.farmId!, expiresAt: new Date(Date.now() + 60_000) });
    const singleSpaceRequest = { header: () => undefined, headers: { cookie: "agrohub_session=single-space-session" } };
    expect(await auth.getAgroUserForRequest(singleSpaceRequest as never)).toMatchObject({ id: singleSpaceUser!.id, workspaceId: owner!.workspaceId });
    await firstWorkspaceOwnerCaller.team.removeMembership({ userId: singleSpaceUser!.id });
    expect(await db.select().from(schema.agrohubMemberships).where((await import("drizzle-orm")).eq(schema.agrohubMemberships.userId, singleSpaceUser!.id))).toHaveLength(0);
    expect(await db.select().from(schema.agrohubUsers).where((await import("drizzle-orm")).eq(schema.agrohubUsers.id, singleSpaceUser!.id))).toMatchObject([{ active: false, workspaceId: null, farmId: null }]);
    expect(await db.select().from(schema.agrohubSessions).where((await import("drizzle-orm")).eq(schema.agrohubSessions.userId, singleSpaceUser!.id))).toHaveLength(0);
    expect(await auth.getAgroUserForRequest(singleSpaceRequest as never)).toBeNull();
    expect(singleSpaceInvite.emailSent).toBe(true);
    restoreInviteMailer();
    await expect(auth.registerFirstOwner({ name: "Outro", email: "other@workspace.test", password: "SyntheticPassword123!", farmName: "Outra" })).rejects.toThrow("cadastro inicial já foi realizado");
    restoreMailer();
  }, 30000);

  it("returns TOO_MANY_REQUESTS after repeated invalid local login attempts", async () => {
    const { appRouter } = await import("./routers");
    const req = { ip: "198.51.100.77", socket: { remoteAddress: "198.51.100.77" }, headers: {} };
    const caller = appRouter.createCaller({ req: req as never, res: {} as never, user: null, agroUser: null });
    const credentials = { email: "rate-limit@example.test", password: "IncorrectSyntheticPassword!" };
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await expect(caller.agroAuth.login(credentials)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await expect(caller.agroAuth.login(credentials)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  }, 30000);

  it("revokes the local AgroHub session and clears its cookie through agroAuth.logout", async () => {
    const schema = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const { AGRO_COOKIE, hashAgroToken, getAgroUserForRequest } = auth;
    const { appRouter } = await import("./routers");
    const userId = randomUUID(); const workspaceId = randomUUID(); const farmId = randomUUID();
    const token = randomUUID(); const email = `logout-${userId}@workspace.test`;
    const clearedCookies: Array<{ name: string; options: Record<string, unknown> }> = [];
    await db.insert(schema.agrohubUsers).values({
      id: userId, name: "Titular sintético", email, passwordHash: "synthetic-only", role: "owner",
      active: true, emailVerifiedAt: new Date(),
    });
    await db.insert(schema.agrohubWorkspaces).values({ id: workspaceId, name: "Workspace logout", createdBy: userId });
    await db.insert(schema.agrohubFarms).values({ id: farmId, workspaceId, name: "Fazenda logout", createdBy: userId });
    await db.update(schema.agrohubUsers).set({ workspaceId, farmId }).where(eq(schema.agrohubUsers.id, userId));
    await db.insert(schema.agrohubSessions).values({
      tokenHash: hashAgroToken(token), userId, workspaceId, farmId, expiresAt: new Date(Date.now() + 60_000),
    });
    const req = { protocol: "https", hostname: "localhost", headers: { cookie: `${AGRO_COOKIE}=${token}` } };
    const caller = appRouter.createCaller({
      req: req as never,
      res: { clearCookie: (name: string, options: Record<string, unknown>) => clearedCookies.push({ name, options }) } as never,
      user: null, agroUser: null,
    });

    await expect(caller.agroAuth.logout()).resolves.toEqual({ success: true });
    expect(await db.select().from(schema.agrohubSessions).where(eq(schema.agrohubSessions.tokenHash, hashAgroToken(token)))).toEqual([]);
    expect(await getAgroUserForRequest(req as never)).toBeNull();
    expect(clearedCookies).toHaveLength(1);
    expect(clearedCookies[0]).toMatchObject({
      name: AGRO_COOKIE,
      options: { httpOnly: true, secure: true, path: "/", sameSite: "none" },
    });
    expect(await db.select({ email: schema.agrohubUsers.email }).from(schema.agrohubUsers)
      .where(eq(schema.agrohubUsers.id, userId))).toEqual([{ email }]);
  }, 30000);
});
