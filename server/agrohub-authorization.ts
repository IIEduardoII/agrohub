import { and, eq, isNull } from "drizzle-orm";
import { DEFAULT_USER_CAPABILITIES, type AgroCapability } from "@shared/permissions";
import { agrohubFarms, agrohubMemberships, agrohubUserPermissions } from "../drizzle/schema";
import { getDb } from "./db";

export type AgroActor = { id: string; role: string; farmId: string | null; workspaceId: string | null };

/** Rejects a stale or forged account/farm pairing before any protected route runs. */
export async function isAgroWorkspaceScopeValid(actor: AgroActor): Promise<boolean> {
  if (!actor.workspaceId || !actor.farmId) return false;
  const db = await getDb();
  if (!db) return false;
  const [[farm], memberships] = await Promise.all([
    db.select({ workspaceId: agrohubFarms.workspaceId }).from(agrohubFarms)
      .where(and(eq(agrohubFarms.id, actor.farmId), isNull(agrohubFarms.archivedAt))).limit(1),
    db.select({ userId: agrohubMemberships.userId }).from(agrohubMemberships).where(and(
      eq(agrohubMemberships.userId, actor.id), eq(agrohubMemberships.workspaceId, actor.workspaceId),
    )).limit(1),
  ]);
  return farm?.workspaceId === actor.workspaceId && memberships.length > 0;
}

/** Owners remain unrestricted. Managers start with the legacy full matrix; explicit rows override it. */
export async function hasAgroCapability(actor: AgroActor, capability: AgroCapability): Promise<boolean> {
  if (actor.role === "owner") return true;
  if (!actor.farmId) return false;
  const db = await getDb();
  if (!db) return false;
  const [override] = await db.select({ allowed: agrohubUserPermissions.allowed })
    .from(agrohubUserPermissions)
    .where(and(
      eq(agrohubUserPermissions.farmId, actor.farmId),
      eq(agrohubUserPermissions.userId, actor.id),
      eq(agrohubUserPermissions.capability, capability),
    )).limit(1);
  if (override) return override.allowed;
  return actor.role === "admin" || DEFAULT_USER_CAPABILITIES.includes(capability);
}
