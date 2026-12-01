import { createHash } from "node:crypto";
import { desc, eq, inArray, lte } from "drizzle-orm";
import { agrohubLoginAttempts } from "../drizzle/schema";
import { getDb } from "./db";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_IP = 60;
const MAX_PER_IP_AND_EMAIL = 10;
const MAX_BUCKETS = 4096;

type RateLimitPurpose =
  | "login"
  | "registration"
  | "verification-resend"
  | "email-verification"
  | "invite-acceptance"
  | "password-reset";

type RateLimitBucket = { keyHash: string; limit: number };

function keys(ip: string, email: string): readonly [RateLimitBucket, RateLimitBucket];
function keys(ip: string, email: string, purpose: RateLimitPurpose): readonly RateLimitBucket[];
function keys(ip: string, email: string, purpose: RateLimitPurpose = "login"): readonly RateLimitBucket[] {
  const normalized = email.trim().toLowerCase();
  if (purpose === "email-verification" || purpose === "invite-acceptance" || purpose === "password-reset") {
    return [{ keyHash: createHash("sha256").update(`${purpose}:ip:${ip}`).digest("hex"), limit: MAX_PER_IP }] as const;
  }

  const namespace = purpose === "login" ? "" : purpose === "registration" ? "registration:" : "verification:";
  return [
    { keyHash: createHash("sha256").update(`${namespace}ip:${ip}`).digest("hex"), limit: MAX_PER_IP },
    { keyHash: createHash("sha256").update(`${namespace}pair:${ip}:${normalized}`).digest("hex"), limit: MAX_PER_IP_AND_EMAIL },
  ] as const;
}

export class LoginRateLimitError extends Error {
  constructor() {
    super("Muitas tentativas de acesso. Aguarde 15 minutos antes de tentar novamente.");
    this.name = "LoginRateLimitError";
  }
}

export class VerificationResendRateLimitError extends Error {
  constructor() {
    super("Muitas solicitações. Aguarde 15 minutos antes de tentar novamente.");
    this.name = "VerificationResendRateLimitError";
  }
}

/** Persistent, hashed fixed-window counters shared by every local app process. */
async function reserveAttempt(ip: string, email: string, purpose: RateLimitPurpose, now = new Date()) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const buckets = keys(ip, email, purpose);
  return db.transaction(tx => {
    const current = buckets.map(bucket => {
      const [row] = tx.select().from(agrohubLoginAttempts).where(eq(agrohubLoginAttempts.keyHash, bucket.keyHash)).limit(1).all();
      return { bucket, row: row && row.expiresAt.getTime() > now.getTime() ? row : null };
    });
    if (current.some(({ bucket, row }) => (row?.attempts ?? 0) >= bucket.limit)) return false;
    const expiresAt = new Date(now.getTime() + WINDOW_MS);
    for (const { bucket, row } of current) {
      const { keyHash } = bucket;
      if (!row) {
        tx.insert(agrohubLoginAttempts).values({ keyHash, attempts: 1, createdAt: now, expiresAt })
          .onConflictDoUpdate({ target: agrohubLoginAttempts.keyHash, set: { attempts: 1, createdAt: now, expiresAt } }).run();
      } else {
        tx.update(agrohubLoginAttempts).set({ attempts: row.attempts + 1 })
          .where(eq(agrohubLoginAttempts.keyHash, keyHash)).run();
      }
    }
    tx.delete(agrohubLoginAttempts).where(lte(agrohubLoginAttempts.expiresAt, now)).run();
    const retained = tx.select({ keyHash: agrohubLoginAttempts.keyHash }).from(agrohubLoginAttempts)
      .orderBy(desc(agrohubLoginAttempts.createdAt)).limit(MAX_BUCKETS).all();
    const retainedKeys = new Set(retained.map(row => row.keyHash));
    const allKeys = tx.select({ keyHash: agrohubLoginAttempts.keyHash }).from(agrohubLoginAttempts).all();
    const excess = allKeys.filter(row => !retainedKeys.has(row.keyHash)).map(row => row.keyHash);
    if (excess.length) tx.delete(agrohubLoginAttempts).where(inArray(agrohubLoginAttempts.keyHash, excess)).run();
    return true;
  });
}

export function reserveLoginAttempt(ip: string, email: string, now = new Date()) {
  return reserveAttempt(ip, email, "login", now);
}

export function reserveRegistrationAttempt(ip: string, email: string, now = new Date()) {
  return reserveAttempt(ip, email, "registration", now);
}

export async function reserveVerificationResendAttempt(ip: string, email: string, now = new Date()) {
  const allowed = await reserveAttempt(ip, email, "verification-resend", now);
  if (!allowed) throw new VerificationResendRateLimitError();
}

export function reservePublicTokenAttempt(
  ip: string,
  purpose: "email-verification" | "invite-acceptance" | "password-reset",
  now = new Date(),
) {
  return reserveAttempt(ip, "", purpose, now);
}

export async function completeSuccessfulLogin(ip: string, email: string) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const [ipBucket, pairBucket] = keys(ip, email);
  db.transaction(tx => {
    tx.delete(agrohubLoginAttempts).where(eq(agrohubLoginAttempts.keyHash, pairBucket.keyHash)).run();
    const [ipRow] = tx.select().from(agrohubLoginAttempts).where(eq(agrohubLoginAttempts.keyHash, ipBucket.keyHash)).limit(1).all();
    if (!ipRow) return;
    if (ipRow.attempts <= 1) tx.delete(agrohubLoginAttempts).where(eq(agrohubLoginAttempts.keyHash, ipBucket.keyHash)).run();
    else tx.update(agrohubLoginAttempts).set({ attempts: ipRow.attempts - 1 }).where(eq(agrohubLoginAttempts.keyHash, ipBucket.keyHash)).run();
  });
}
