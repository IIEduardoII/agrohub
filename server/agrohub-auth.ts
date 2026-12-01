import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import nodemailer from "nodemailer";
import { and, eq, gt, isNull, lte, or } from "drizzle-orm";
import type { Request, Response } from "express";
import { parse as parseCookie } from "cookie";
import { agrohubAudit, agrohubFarms, agrohubInstallationOwner, agrohubInvitations, agrohubMemberships, agrohubSessions, agrohubUsers, agrohubWorkspaceOwnership, agrohubWorkspaces, type AgroHubUser, type AgroHubUserPublic } from "../drizzle/schema";
import { getDb } from "./db";
import { completeSuccessfulLogin, LoginRateLimitError, reserveLoginAttempt } from "./auth-rate-limit";

export const AGRO_COOKIE = "agrohub_session";
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
export const hashAgroToken = (token: string) => createHash("sha256").update(token).digest("hex");
const VERIFY_EMAIL_MS = 24 * 60 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const PASSWORD_RESET_MS = 60 * 60 * 1000;
let dummyPasswordHash: Promise<string> | null = null;

function clientAddress(req: Request) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

function getDummyPasswordHash() {
  dummyPasswordHash ??= bcrypt.hash(randomBytes(32).toString("hex"), 12);
  return dummyPasswordHash;
}

export type VerificationMailer = (recipient: string, verificationUrl: string) => Promise<void>;
export type InvitationMailer = (recipient: string, token: string, workspaceName: string) => Promise<void>;
export type PasswordResetMailer = (recipient: string, token: string) => Promise<void>;

async function deliverVerificationEmail(recipient: string, verificationUrl: string) {
  const host = process.env.AGROHUB_SMTP_HOST;
  const port = Number(process.env.AGROHUB_SMTP_PORT ?? 1025);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("E-mail local não configurado. Inicie o Mailpit pelo Docker Compose.");
  }
  const publicUrl = process.env.AGROHUB_PUBLIC_URL ?? "http://127.0.0.1:8010";
  const sender = process.env.AGROHUB_EMAIL_FROM ?? "AgroHub <nao-responda@agrohub.local>";
  const transporter = nodemailer.createTransport({ host, port, secure: false, connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 8000 });
  // Keep the bearer token in the URL fragment: browsers never send fragments to
  // the server, so it cannot land in the HTTP request line or proxy access logs.
  const url = `${publicUrl.replace(/\/$/, "")}/#verifyEmail=${encodeURIComponent(verificationUrl)}`;
  try {
    await transporter.sendMail({
      from: sender,
      to: recipient,
      subject: "Confirme seu e-mail do AgroHub",
      text: `Para confirmar seu e-mail e ativar sua conta AgroHub, abra este link (válido por 24 horas): ${url}`,
      html: `<p>Confirme seu e-mail para ativar sua conta AgroHub.</p><p><a href="${url}">Confirmar e-mail</a></p><p>O link vence em 24 horas. Se você não solicitou esta conta, ignore esta mensagem.</p>`,
    });
  } finally {
    transporter.close();
  }
}

let verificationMailer: VerificationMailer = deliverVerificationEmail;
async function deliverInvitationEmail(recipient: string, token: string, workspaceName: string) {
  const host = process.env.AGROHUB_SMTP_HOST;
  const port = Number(process.env.AGROHUB_SMTP_PORT ?? 1025);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("E-mail local não configurado. Inicie o Mailpit pelo Docker Compose.");
  const publicUrl = process.env.AGROHUB_PUBLIC_URL ?? "http://127.0.0.1:8010";
  const sender = process.env.AGROHUB_EMAIL_FROM ?? "AgroHub <nao-responda@agrohub.local>";
  const url = `${publicUrl.replace(/\/$/, "")}/#acceptInvite=${encodeURIComponent(token)}`;
  const safeWorkspaceName = workspaceName.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  const transporter = nodemailer.createTransport({ host, port, secure: false, connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 8000 });
  try {
    await transporter.sendMail({
      from: sender, to: recipient, subject: "Convite para o AgroHub",
      text: `Você foi convidado para participar do espaço ${workspaceName} no AgroHub. Abra este link para criar sua conta (válido por 7 dias): ${url}`,
      html: `<p>Você foi convidado para participar do espaço <strong>${safeWorkspaceName}</strong> no AgroHub.</p><p><a href="${url}">Aceitar convite e criar sua conta</a></p><p>O link é de uso único e vence em 7 dias. Se não esperava este convite, ignore esta mensagem.</p>`,
    });
  } finally { transporter.close(); }
}
let invitationMailer: InvitationMailer = deliverInvitationEmail;
export function overrideInvitationMailerForTests(mailer: InvitationMailer | null) {
  const previous = invitationMailer;
  invitationMailer = mailer ?? deliverInvitationEmail;
  return () => { invitationMailer = previous; };
}
export async function sendAgroInvitation(recipient: string, token: string, workspaceName: string) {
  await invitationMailer(recipient, token, workspaceName);
}

async function deliverPasswordResetEmail(recipient: string, token: string) {
  const host = process.env.AGROHUB_SMTP_HOST;
  const port = Number(process.env.AGROHUB_SMTP_PORT ?? 1025);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("E-mail local não configurado.");
  const publicUrl = process.env.AGROHUB_PUBLIC_URL ?? "http://127.0.0.1:8010";
  const sender = process.env.AGROHUB_EMAIL_FROM ?? "AgroHub <nao-responda@agrohub.local>";
  const url = `${publicUrl.replace(/\/$/, "")}/#resetPassword=${encodeURIComponent(token)}`;
  const transporter = nodemailer.createTransport({ host, port, secure: false, connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 8000 });
  try {
    await transporter.sendMail({
      from: sender, to: recipient, subject: "Redefina sua senha do AgroHub",
      text: `Para criar uma nova senha, abra este link (válido por uma hora): ${url}`,
      html: `<p>Foi solicitado um link para redefinir sua senha do AgroHub.</p><p><a href="${url}">Criar nova senha</a></p><p>O link é de uso único e vence em uma hora. Se você não solicitou a alteração, ignore esta mensagem; sua senha não será modificada.</p>`,
    });
  } finally { transporter.close(); }
}
let passwordResetMailer: PasswordResetMailer = deliverPasswordResetEmail;
export function overridePasswordResetMailerForTests(mailer: PasswordResetMailer | null) {
  const previous = passwordResetMailer;
  passwordResetMailer = mailer ?? deliverPasswordResetEmail;
  return () => { passwordResetMailer = previous; };
}

export function overrideVerificationMailerForTests(mailer: VerificationMailer | null) {
  const previous = verificationMailer;
  verificationMailer = mailer ?? deliverVerificationEmail;
  return () => { verificationMailer = previous; };
}

export function emailVerificationReady() {
  return Boolean(process.env.AGROHUB_SMTP_HOST);
}

export function setAgroCookie(req: Request, res: Response, token: string, maxAge = SESSION_MS) {
  // Cloud Preview is HTTPS even when its upstream request is HTTP. Only explicit local
  // HTTP mode opts out of Secure; NODE_ENV/req.secure are intentionally not consulted.
  const localHttp = process.env.AGROHUB_LOCAL_HTTP === "true" &&
    ["localhost", "127.0.0.1"].includes(req.hostname);
  res.cookie(AGRO_COOKIE, token, {
    httpOnly: true,
    path: "/",
    sameSite: localHttp ? "lax" : "none",
    secure: !localHttp,
    maxAge,
  });
}

export function clearAgroCookie(req: Request, res: Response) {
  const localHttp = process.env.AGROHUB_LOCAL_HTTP === "true" &&
    ["localhost", "127.0.0.1"].includes(req.hostname);
  res.clearCookie(AGRO_COOKIE, {
    httpOnly: true,
    path: "/",
    sameSite: localHttp ? "lax" : "none",
    secure: !localHttp,
  });
}

export function getAgroToken(req: Request): string | null {
  const authorization = typeof req.header === "function" ? req.header("authorization") : req.headers?.authorization;
  const bearer = typeof authorization === "string" ? authorization.match(/^Bearer\s+(.+)$/i)?.[1] : undefined;
  if (bearer) return bearer;
  try {
    return parseCookie(req.headers.cookie ?? "")[AGRO_COOKIE] ?? null;
  } catch {
    return null;
  }
}

export function toPublicUser(user: AgroHubUser): AgroHubUserPublic {
  const {
    passwordHash: _passwordHash,
    emailVerificationTokenHash: _tokenHash,
    emailVerificationExpiresAt: _tokenExpiresAt,
    emailVerificationSentAt: _tokenSentAt,
    passwordResetTokenHash: _passwordResetTokenHash,
    passwordResetExpiresAt: _passwordResetExpiresAt,
    passwordResetRequestedAt: _passwordResetRequestedAt,
    pendingFarmName: _pendingFarmName,
    ...safe
  } = user;
  return safe;
}

export async function getAgroUserForRequest(req: Request): Promise<AgroHubUserPublic | null> {
  const token = getAgroToken(req);
  if (!token) return null;
  const db = await getDb();
  if (!db) return null;
  const tokenHash = hashAgroToken(token);
  const [session] = await db.select().from(agrohubSessions)
    .where(and(eq(agrohubSessions.tokenHash, tokenHash), gt(agrohubSessions.expiresAt, new Date())))
    .limit(1);
  if (!session) return null;
  const [user] = await db.select().from(agrohubUsers)
    .where(and(eq(agrohubUsers.id, session.userId), eq(agrohubUsers.active, true))).limit(1);
  if (!user) return null;
  const workspaceId = session.workspaceId ?? user.workspaceId;
  if (!workspaceId) return null;
  const [membership] = await db.select().from(agrohubMemberships).where(and(
    eq(agrohubMemberships.userId, user.id), eq(agrohubMemberships.workspaceId, workspaceId),
  )).limit(1);
  if (!membership) return null;
  return { ...toPublicUser(user), workspaceId, role: membership.role, farmId: session.farmId ?? membership.defaultFarmId ?? user.farmId };
}

export async function accountCount(): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const rows = await db.select({ id: agrohubUsers.id }).from(agrohubUsers).where(and(
    eq(agrohubUsers.active, true),
    // Existing accounts are marked verified by migration 0007. New accounts only
    // close bootstrap after their email token has been accepted.
    gt(agrohubUsers.emailVerifiedAt, new Date(0)),
  )).limit(1);
  return rows.length;
}

export async function registerFirstOwner(input: { name: string; email: string; password: string; farmName: string }) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível. Tente novamente quando o serviço estiver conectado.");
  const email = input.email.trim().toLowerCase();
  const now = new Date();
  const [existingAccount] = await db.select({ id: agrohubUsers.id }).from(agrohubUsers).where(and(
    eq(agrohubUsers.active, true), gt(agrohubUsers.emailVerifiedAt, new Date(0)),
  )).limit(1);
  if (existingAccount) throw new Error("O cadastro inicial já foi realizado. Peça a um administrador para criar sua conta.");

  const [pendingOwner] = await db.select({
    id: agrohubUsers.id, email: agrohubUsers.email, emailVerificationExpiresAt: agrohubUsers.emailVerificationExpiresAt,
    emailVerificationSentAt: agrohubUsers.emailVerificationSentAt,
  }).from(agrohubUsers).where(and(
    eq(agrohubUsers.role, "owner"), isNull(agrohubUsers.emailVerifiedAt), isNull(agrohubUsers.workspaceId),
  )).limit(1);
  if (pendingOwner && pendingOwner.email !== email && pendingOwner.emailVerificationExpiresAt && pendingOwner.emailVerificationExpiresAt > now) {
    throw new Error("Já existe um cadastro inicial pendente. Confirme o e-mail informado ou aguarde a expiração do link.");
  }
  if (pendingOwner?.email === email && pendingOwner.emailVerificationExpiresAt && pendingOwner.emailVerificationExpiresAt > now
    && pendingOwner.emailVerificationSentAt
    && now.getTime() - pendingOwner.emailVerificationSentAt.getTime() < RESEND_COOLDOWN_MS) {
    return { verificationRequired: true as const };
  }

  const passwordHash = await bcrypt.hash(input.password, 12);
  const token = randomBytes(32).toString("base64url");
  const shouldSendVerification = db.transaction(tx => {
    const [existingAccount] = tx.select({ id: agrohubUsers.id }).from(agrohubUsers).where(and(
      eq(agrohubUsers.active, true), gt(agrohubUsers.emailVerifiedAt, new Date(0)),
    )).limit(1).all();
    if (existingAccount) throw new Error("O cadastro inicial já foi realizado. Peça a um administrador para criar sua conta.");

    const [pendingOwner] = tx.select({
      id: agrohubUsers.id, email: agrohubUsers.email, emailVerificationExpiresAt: agrohubUsers.emailVerificationExpiresAt,
      emailVerificationSentAt: agrohubUsers.emailVerificationSentAt,
    }).from(agrohubUsers).where(and(
      eq(agrohubUsers.role, "owner"), isNull(agrohubUsers.emailVerifiedAt), isNull(agrohubUsers.workspaceId),
    )).limit(1).all();
    if (pendingOwner && pendingOwner.email !== email && pendingOwner.emailVerificationExpiresAt && pendingOwner.emailVerificationExpiresAt > now) {
      throw new Error("Já existe um cadastro inicial pendente. Confirme o e-mail informado ou aguarde a expiração do link.");
    }
    if (pendingOwner?.email === email && pendingOwner.emailVerificationExpiresAt && pendingOwner.emailVerificationExpiresAt > now
      && pendingOwner.emailVerificationSentAt
      && now.getTime() - pendingOwner.emailVerificationSentAt.getTime() < RESEND_COOLDOWN_MS) return false;

    const userId = pendingOwner?.id ?? randomUUID();
    const userValues = {
      name: input.name.trim(), email, passwordHash, active: false,
      pendingFarmName: input.farmName.trim(), emailVerificationTokenHash: hashAgroToken(token),
      emailVerificationExpiresAt: new Date(now.getTime() + VERIFY_EMAIL_MS), emailVerificationSentAt: now,
    };
    if (pendingOwner) tx.update(agrohubUsers).set(userValues).where(eq(agrohubUsers.id, userId)).run();
    else tx.insert(agrohubUsers).values({ id: userId, role: "owner", ...userValues }).run();
    return true;
  });
  if (shouldSendVerification) {
    try {
      await verificationMailer(email, token);
    } catch (error) {
      try {
        db.transaction(tx => {
          tx.update(agrohubUsers).set({ emailVerificationSentAt: null })
            .where(eq(agrohubUsers.emailVerificationTokenHash, hashAgroToken(token))).run();
        });
      } catch { /* Keep the original mail delivery error. */ }
      throw error;
    }
  }
  return { verificationRequired: true as const };
}

export async function verifyAgroEmail(token: string, req: Request, res: Response) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  if (token.length < 32 || token.length > 128) throw new Error("Link de confirmação inválido ou expirado.");
  const now = new Date();
  const tokenHash = hashAgroToken(token);
  const [user] = await db.select().from(agrohubUsers).where(and(
    eq(agrohubUsers.emailVerificationTokenHash, tokenHash),
    gt(agrohubUsers.emailVerificationExpiresAt, now), isNull(agrohubUsers.emailVerifiedAt),
  )).limit(1);
  if (!user) throw new Error("Link de confirmação inválido ou expirado. Solicite um novo e-mail.");
  const isFirstOwner = user.role === "owner" && !user.workspaceId && !user.farmId;
  const sessionToken = randomBytes(32).toString("base64url");
  let workspaceId = user.workspaceId;
  let farmId = user.farmId;
  db.transaction(tx => {
    if (isFirstOwner) {
      workspaceId = randomUUID();
      farmId = randomUUID();
      const farmName = user.pendingFarmName?.trim();
      if (!farmName) throw new Error("O nome da fazenda não está disponível para concluir o cadastro.");
      tx.insert(agrohubWorkspaces).values({ id: workspaceId, name: farmName, createdBy: user.id }).run();
      tx.insert(agrohubFarms).values({ id: farmId, workspaceId, name: farmName, region: null, createdBy: user.id }).run();
    }
    if (!workspaceId || !farmId) throw new Error("A conta não possui um espaço e uma fazenda válidos.");
    const consumed = tx.update(agrohubUsers).set({
      workspaceId, farmId, active: true, emailVerifiedAt: now, pendingFarmName: null,
      emailVerificationTokenHash: null, emailVerificationExpiresAt: null, emailVerificationSentAt: null,
    }).where(and(
      eq(agrohubUsers.id, user.id), eq(agrohubUsers.emailVerificationTokenHash, tokenHash),
      gt(agrohubUsers.emailVerificationExpiresAt, now), isNull(agrohubUsers.emailVerifiedAt),
    )).run();
    if (consumed.changes !== 1) throw new Error("Link de confirmação inválido ou expirado. Solicite um novo e-mail.");
    if (isFirstOwner) {
      tx.insert(agrohubWorkspaceOwnership).values({ workspaceId: workspaceId!, primaryOwnerId: user.id }).run();
      tx.insert(agrohubInstallationOwner).values({ id: "primary", ownerUserId: user.id }).run();
    }
    // The membership compatibility trigger follows this scope update and writes
    // the owner's first membership in the same transaction.
    tx.insert(agrohubSessions).values({
      tokenHash: hashAgroToken(sessionToken), userId: user.id, workspaceId, farmId,
      expiresAt: new Date(Date.now() + SESSION_MS),
    }).run();
  });
  setAgroCookie(req, res, sessionToken);
  const [verified] = await db.select().from(agrohubUsers).where(eq(agrohubUsers.id, user.id)).limit(1);
  return verified ? toPublicUser(verified) : null;
}

export async function acceptAgroInvitation(input: { token: string; name: string; sector: string; password: string }, req: Request, res: Response) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  if (input.token.length < 32 || input.token.length > 128) throw new Error("Convite inválido, expirado ou revogado. Peça um novo convite ao administrador.");
  const now = new Date();
  const [invite] = await db.select().from(agrohubInvitations).where(and(
    eq(agrohubInvitations.tokenHash, hashAgroToken(input.token)), gt(agrohubInvitations.expiresAt, now),
    isNull(agrohubInvitations.acceptedAt), isNull(agrohubInvitations.revokedAt),
  )).limit(1);
  if (!invite) throw new Error("Convite inválido, expirado ou revogado. Peça um novo convite ao administrador.");
  const [existingUser] = await db.select({ id: agrohubUsers.id }).from(agrohubUsers).where(eq(agrohubUsers.email, invite.email)).limit(1);
  if (existingUser) throw new Error("Já existe uma conta com este e-mail. Entre na conta e peça ao administrador para associá-la ao espaço.");
  const [workspace] = await db.select({ id: agrohubWorkspaces.id, name: agrohubWorkspaces.name }).from(agrohubWorkspaces).where(eq(agrohubWorkspaces.id, invite.workspaceId)).limit(1);
  if (!workspace) throw new Error("O espaço do convite não está mais disponível.");
  const sessionToken = randomBytes(32).toString("base64url");
  const passwordHash = await bcrypt.hash(input.password, 12);
  const userId = randomUUID();
  db.transaction(tx => {
    const [currentInvite] = tx.select().from(agrohubInvitations).where(and(
      eq(agrohubInvitations.id, invite.id), eq(agrohubInvitations.tokenHash, hashAgroToken(input.token)),
      gt(agrohubInvitations.expiresAt, now), isNull(agrohubInvitations.acceptedAt), isNull(agrohubInvitations.revokedAt),
    )).limit(1).all();
    if (!currentInvite) throw new Error("Convite inválido, expirado ou revogado. Peça um novo convite ao administrador.");
    const [farm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
      eq(agrohubFarms.id, currentInvite.farmId), eq(agrohubFarms.workspaceId, currentInvite.workspaceId), isNull(agrohubFarms.archivedAt),
    )).limit(1).all();
    if (!farm) throw new Error("A fazenda vinculada ao convite não está mais disponível.");
    const [duplicate] = tx.select({ id: agrohubUsers.id }).from(agrohubUsers).where(eq(agrohubUsers.email, currentInvite.email)).limit(1).all();
    if (duplicate) throw new Error("Já existe uma conta com este e-mail. Peça ao administrador para associá-la ao espaço.");
    tx.insert(agrohubUsers).values({
      id: userId, name: input.name.trim(), email: currentInvite.email, passwordHash, role: currentInvite.role,
      workspaceId: currentInvite.workspaceId, farmId: currentInvite.farmId, active: true, emailVerifiedAt: now,
    }).run();
    tx.update(agrohubMemberships).set({ joinedBy: currentInvite.createdBy, sector: input.sector.trim() }).where(and(
      eq(agrohubMemberships.userId, userId), eq(agrohubMemberships.workspaceId, currentInvite.workspaceId),
    )).run();
    const accepted = tx.update(agrohubInvitations).set({ acceptedAt: now, tokenHash: null }).where(and(
      eq(agrohubInvitations.id, currentInvite.id), eq(agrohubInvitations.tokenHash, hashAgroToken(input.token)),
      isNull(agrohubInvitations.acceptedAt), isNull(agrohubInvitations.revokedAt),
    )).run();
    if (accepted.changes !== 1) throw new Error("Convite já utilizado ou revogado.");
    tx.insert(agrohubSessions).values({ tokenHash: hashAgroToken(sessionToken), userId, workspaceId: currentInvite.workspaceId, farmId: currentInvite.farmId, expiresAt: new Date(Date.now() + SESSION_MS) }).run();
    tx.insert(agrohubAudit).values({ id: randomUUID(), workspaceId: currentInvite.workspaceId, farmId: currentInvite.farmId, userId, entityType: "invitation", entityId: currentInvite.id, action: "accepted", details: { role: currentInvite.role, invitedBy: currentInvite.createdBy } }).run();
  });
  setAgroCookie(req, res, sessionToken);
  const [createdUser] = await db.select().from(agrohubUsers).where(eq(agrohubUsers.id, userId)).limit(1);
  return createdUser ? toPublicUser(createdUser) : null;
}

export async function resendAgroEmailVerification(emailInput: string) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const email = emailInput.trim().toLowerCase();
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const shouldSend = db.transaction(tx => {
    const [user] = tx.select().from(agrohubUsers).where(and(
      eq(agrohubUsers.email, email), isNull(agrohubUsers.emailVerifiedAt), eq(agrohubUsers.active, false),
    )).limit(1).all();
    if (!user) return false;
    if (user.emailVerificationSentAt && now.getTime() - user.emailVerificationSentAt.getTime() < RESEND_COOLDOWN_MS) return false;
    const updated = tx.update(agrohubUsers).set({
      emailVerificationTokenHash: hashAgroToken(token),
      emailVerificationExpiresAt: new Date(now.getTime() + VERIFY_EMAIL_MS),
      emailVerificationSentAt: now,
    }).where(and(
      eq(agrohubUsers.id, user.id), isNull(agrohubUsers.emailVerifiedAt), eq(agrohubUsers.active, false),
    )).run();
    return updated.changes === 1;
  });
  if (shouldSend) {
    const tokenHash = hashAgroToken(token);
    void verificationMailer(email, token).catch(async () => {
      // Keep the public response independent from account existence and SMTP
      // latency. If local delivery fails, make the same token immediately
      // retryable without clearing a newer concurrent resend.
      try {
        await db.update(agrohubUsers).set({
          emailVerificationTokenHash: null,
          emailVerificationExpiresAt: null,
          emailVerificationSentAt: null,
        }).where(and(
          eq(agrohubUsers.email, email),
          eq(agrohubUsers.emailVerificationTokenHash, tokenHash),
          isNull(agrohubUsers.emailVerifiedAt),
        ));
      } catch { /* Preserve the generic response; a later resend can retry. */ }
    });
  }
  return { success: true as const };
}

/** Always returns the same response; email delivery is detached to avoid account enumeration by SMTP timing. */
export async function requestAgroPasswordReset(emailInput: string, ip = "unknown") {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  if (!emailVerificationReady()) throw new Error("E-mail local indisponível. Inicie o Mailpit pelo Docker Compose.");
  if (!(await reserveLoginAttempt(ip, "password-reset"))) throw new LoginRateLimitError();
  const email = emailInput.trim().toLowerCase();
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashAgroToken(token);
  const now = new Date();
  const recipient = db.transaction(tx => {
    const [user] = tx.select({ id: agrohubUsers.id, email: agrohubUsers.email, requestedAt: agrohubUsers.passwordResetRequestedAt })
      .from(agrohubUsers).where(and(
        eq(agrohubUsers.email, email), eq(agrohubUsers.active, true), gt(agrohubUsers.emailVerifiedAt, new Date(0)),
      )).limit(1).all();
    if (!user || (user.requestedAt && now.getTime() - user.requestedAt.getTime() < RESEND_COOLDOWN_MS)) return null;
    const changed = tx.update(agrohubUsers).set({
      passwordResetTokenHash: tokenHash,
      passwordResetExpiresAt: new Date(now.getTime() + PASSWORD_RESET_MS),
      passwordResetRequestedAt: now,
    }).where(and(
      eq(agrohubUsers.id, user.id), eq(agrohubUsers.active, true), gt(agrohubUsers.emailVerifiedAt, new Date(0)),
      or(isNull(agrohubUsers.passwordResetRequestedAt), lte(agrohubUsers.passwordResetRequestedAt, new Date(now.getTime() - RESEND_COOLDOWN_MS))),
    )).run();
    return changed.changes === 1 ? user.email : null;
  });
  if (recipient) {
    void passwordResetMailer(recipient, token).catch(() => db.update(agrohubUsers)
      .set({ passwordResetTokenHash: null, passwordResetExpiresAt: null, passwordResetRequestedAt: null })
      .where(and(eq(agrohubUsers.email, recipient), eq(agrohubUsers.passwordResetTokenHash, tokenHash)))
      .catch(() => undefined));
  }
  return { success: true as const };
}

export async function resetAgroPassword(input: { token: string; password: string }) {
  if (input.token.length < 32 || input.token.length > 128) throw new Error("Link inválido ou expirado. Solicite um novo e-mail.");
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const tokenHash = hashAgroToken(input.token);
  const now = new Date();
  const [candidate] = await db.select({ id: agrohubUsers.id }).from(agrohubUsers).where(and(
    eq(agrohubUsers.passwordResetTokenHash, tokenHash), gt(agrohubUsers.passwordResetExpiresAt, now),
    eq(agrohubUsers.active, true), gt(agrohubUsers.emailVerifiedAt, new Date(0)),
  )).limit(1);
  if (!candidate) throw new Error("Link inválido ou expirado. Solicite um novo e-mail.");

  const passwordHash = await bcrypt.hash(input.password, 12);
  const changed = db.transaction(tx => {
    const [user] = tx.select({ id: agrohubUsers.id }).from(agrohubUsers).where(and(
      eq(agrohubUsers.passwordResetTokenHash, tokenHash), gt(agrohubUsers.passwordResetExpiresAt, now),
      eq(agrohubUsers.active, true), gt(agrohubUsers.emailVerifiedAt, new Date(0)),
    )).limit(1).all();
    if (!user) return false;
    const updated = tx.update(agrohubUsers).set({
      passwordHash, passwordResetTokenHash: null, passwordResetExpiresAt: null, passwordResetRequestedAt: null,
    }).where(and(
      eq(agrohubUsers.id, user.id),
      eq(agrohubUsers.passwordResetTokenHash, tokenHash), gt(agrohubUsers.passwordResetExpiresAt, now),
      eq(agrohubUsers.active, true), gt(agrohubUsers.emailVerifiedAt, new Date(0)),
    )).run();
    if (updated.changes !== 1) return false;
    tx.delete(agrohubSessions).where(eq(agrohubSessions.userId, user.id)).run();
    return true;
  });
  if (!changed) throw new Error("Link inválido ou expirado. Solicite um novo e-mail.");
  return { success: true as const };
}

export async function loginWithPassword(input: { email: string; password: string }, req: Request, res: Response) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const email = input.email.trim().toLowerCase();
  const ip = clientAddress(req);
  if (!(await reserveLoginAttempt(ip, email))) throw new LoginRateLimitError();
  const [user] = await db.select().from(agrohubUsers)
    .where(eq(agrohubUsers.email, email)).limit(1);
  const passwordHash = user?.passwordHash ?? await getDummyPasswordHash();
  const passwordMatches = await bcrypt.compare(input.password, passwordHash);
  if (!user || !user.active || !user.emailVerifiedAt || !passwordMatches) {
    throw new Error("E-mail ou senha incorretos.");
  }
  await completeSuccessfulLogin(ip, email);
  const token = await createSession(user.id);
  setAgroCookie(req, res, token);
  return toPublicUser(user);
}

async function createSession(userId: string) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const token = randomBytes(32).toString("base64url");
  const [user] = await db.select({ workspaceId: agrohubUsers.workspaceId, farmId: agrohubUsers.farmId }).from(agrohubUsers).where(eq(agrohubUsers.id, userId)).limit(1);
  if (!user?.workspaceId || !user.farmId) throw new Error("A conta não possui espaço e fazenda padrão válidos.");
  await db.insert(agrohubSessions).values({
    tokenHash: hashAgroToken(token), userId, workspaceId: user.workspaceId, farmId: user.farmId,
    expiresAt: new Date(Date.now() + SESSION_MS),
  });
  return token;
}

export async function logoutAgroUser(req: Request, res: Response) {
  const token = getAgroToken(req);
  const db = await getDb();
  if (token && db) await db.delete(agrohubSessions).where(eq(agrohubSessions.tokenHash, hashAgroToken(token)));
  clearAgroCookie(req, res);
  return { success: true as const };
}
