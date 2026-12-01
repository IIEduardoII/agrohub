import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import type { User, AgroHubUserPublic } from "../../drizzle/schema";
import { getAgroUserForRequest } from "../agrohub-auth";

export type TrpcContext = {
  req: CreateExpressContextOptions["req"];
  res: CreateExpressContextOptions["res"];
  user: User | null;
  agroUser: AgroHubUserPublic | null;
};

export async function createContext(opts: CreateExpressContextOptions): Promise<TrpcContext> {
  let agroUser: AgroHubUserPublic | null = null;
  try {
    agroUser = await getAgroUserForRequest(opts.req);
  } catch {
    agroUser = null;
  }
  // Self-hosted accounts are authenticated only against the AgroHub SQLite session store.
  const user: User | null = null;
  return { req: opts.req, res: opts.res, user, agroUser };
}
