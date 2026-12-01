import { NOT_ADMIN_ERR_MSG, UNAUTHED_ERR_MSG } from "@shared/const";
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import { hasAgroCapability, isAgroWorkspaceScopeValid } from "../agrohub-authorization";
import type { AgroCapability } from "@shared/permissions";
import { and, eq } from "drizzle-orm";
import { agrohubInstallationOwner, agrohubUsers } from "../../drizzle/schema";
import { getDb } from "../db";

const t = initTRPC.context<TrpcContext>().create({ transformer: superjson });
export const router = t.router;
export const publicProcedure = t.procedure;

const requireUser = t.middleware(async ({ ctx, next }) => {
  if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  return next({ ctx: { ...ctx, user: ctx.user } });
});
export const protectedProcedure = t.procedure.use(requireUser);
export const adminProcedure = t.procedure.use(t.middleware(async ({ ctx, next }) => {
  if (!ctx.user || ctx.user.role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
  return next({ ctx: { ...ctx, user: ctx.user } });
}));

const requireAgroUser = t.middleware(async ({ ctx, next }) => {
  if (!ctx.agroUser) throw new TRPCError({ code: "UNAUTHORIZED", message: "Entre na sua conta AgroHub para continuar." });
  if (!(await isAgroWorkspaceScopeValid(ctx.agroUser))) {
    throw new TRPCError({ code: "FORBIDDEN", message: "A conta não possui acesso válido ao espaço e à fazenda selecionados." });
  }
  return next({ ctx: { ...ctx, agroUser: ctx.agroUser } });
});
export const agroProtectedProcedure = t.procedure.use(requireAgroUser);
export const agroManagerProcedure = agroProtectedProcedure.use(t.middleware(async ({ ctx, next }) => {
  if (!ctx.agroUser || !["owner", "admin"].includes(ctx.agroUser.role)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Esta ação exige perfil de Proprietário ou Administrador." });
  }
  if (!(await hasAgroCapability(ctx.agroUser, "farms.read"))) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Esta ação exige acesso de leitura à fazenda selecionada." });
  }
  return next({ ctx: { ...ctx, agroUser: ctx.agroUser } });
}));
export const agroCapabilityProcedure = (capability: AgroCapability) => agroProtectedProcedure.use(t.middleware(async ({ ctx, next }) => {
  if (!ctx.agroUser) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }
  const canReadCurrentFarm = await hasAgroCapability(ctx.agroUser, "farms.read");
  const hasCapability = capability === "farms.read" || await hasAgroCapability(ctx.agroUser, capability);
  if (!canReadCurrentFarm || !hasCapability) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Esta ação não está autorizada para sua conta." });
  }
  return next({ ctx: { ...ctx, agroUser: ctx.agroUser } });
}));
export const agroOwnerProcedure = agroProtectedProcedure.use(t.middleware(async ({ ctx, next }) => {
  if (!ctx.agroUser || ctx.agroUser.role !== "owner") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Esta ação exige perfil de Proprietário." });
  }
  return next({ ctx: { ...ctx, agroUser: ctx.agroUser } });
}));

/** Full-instance operations can only be used by the locally bootstrapped instance owner. */
export const agroInstanceOwnerProcedure = agroProtectedProcedure.use(t.middleware(async ({ ctx, next }) => {
  if (!ctx.agroUser) throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  const db = await getDb();
  const [account] = db ? await db.select({ id: agrohubUsers.id }).from(agrohubUsers).innerJoin(
    agrohubInstallationOwner, eq(agrohubInstallationOwner.ownerUserId, agrohubUsers.id),
  ).where(and(eq(agrohubUsers.id, ctx.agroUser.id), eq(agrohubUsers.active, true), eq(agrohubInstallationOwner.id, "primary"))).limit(1) : [];
  if (!account) throw new TRPCError({ code: "FORBIDDEN", message: "Esta ação exige a conta proprietária desta instalação." });
  return next({ ctx: { ...ctx, agroUser: ctx.agroUser } });
}));
