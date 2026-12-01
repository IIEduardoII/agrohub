import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { Express, Request, Response } from "express";
import { and, eq, isNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  agrohubAssignments, agrohubFarms, agrohubMemberships, agrohubOccurrenceDocuments, agrohubOccurrences,
  agrohubUserPermissions, agrohubUsers,
} from "../drizzle/schema";
import { DEFAULT_USER_CAPABILITIES } from "@shared/permissions";
import { getAgroUserForRequest } from "./agrohub-auth";
import { isAgroWorkspaceScopeValid } from "./agrohub-authorization";
import { getDb } from "./db";

export const MAX_OCCURRENCE_DOCUMENT_BYTES = 1024 * 1024;
export const MAX_OCCURRENCE_DOCUMENTS = 2;
export const DEFAULT_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES = 100 * 1024 * 1024;
const uploadRoot = () => resolve(process.env.AGROHUB_UPLOADS_DIR || "./data/uploads");
let occurrenceDocumentStorageQueue: Promise<void> = Promise.resolve();

/** Serialize quota check, file publication and metadata insertion in the single-process local server. */
export async function withOccurrenceDocumentStorageLock<T>(operation: () => Promise<T>) {
  const predecessor = occurrenceDocumentStorageQueue;
  let release!: () => void;
  occurrenceDocumentStorageQueue = new Promise<void>(resolve => { release = resolve; });
  await predecessor;
  try { return await operation(); }
  finally { release(); }
}

export function getOccurrenceDocumentStorageLimitBytes() {
  const configured = process.env.AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES;
  if (configured === undefined || configured.trim() === "") return DEFAULT_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES;
  if (!/^[1-9]\d*$/.test(configured.trim())) throw new Error("AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES deve ser um inteiro positivo.");
  const limit = Number(configured);
  if (!Number.isSafeInteger(limit)) throw new Error("AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES excede o limite numérico seguro.");
  return limit;
}

export async function getOccurrenceDocumentStorageBytesOnDisk() {
  const documentsRoot = resolve(uploadRoot(), "occurrence-documents");
  let rootStats;
  try { rootStats = await lstat(documentsRoot); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return 0;
    throw error;
  }
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) throw new Error("O diretório privado de PDFs não é seguro.");

  let totalBytes = 0;
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const entryPath = resolve(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error("O diretório privado de PDFs contém um link simbólico.");
      if (entry.isDirectory()) {
        await visit(entryPath);
      } else if (entry.isFile() && entry.name.toLocaleLowerCase("en-US").endsWith(".pdf")) {
        const stats = await lstat(entryPath);
        if (!stats.isFile() || stats.isSymbolicLink()) throw new Error("O armazenamento de PDFs contém um arquivo não regular.");
        totalBytes += stats.size;
        if (!Number.isSafeInteger(totalBytes)) throw new Error("O uso local de PDFs excede o limite numérico seguro.");
      }
    }
  };
  await visit(documentsRoot);
  return totalBytes;
}

export type OccurrenceDocumentDraft = { displayName: string; dataUrl: string };
export type StoredOccurrenceDocument = {
  id: string; occurrenceId: string; objectKey: string; displayName: string; sizeBytes: number; sha256: string; created: boolean;
};

export class InvalidOccurrenceDocumentError extends Error {
  constructor(message: string) { super(message); this.name = "InvalidOccurrenceDocumentError"; }
}

function normalizeDisplayName(value: string) {
  const name = value.split(/[\\/]/).at(-1)?.replace(/[\u0000-\u001f\u007f]/g, "").trim() ?? "";
  if (!name || name.length > 160 || name === "." || name === "..") throw new InvalidOccurrenceDocumentError("Nome de documento inválido.");
  return name.toLocaleLowerCase("pt-BR").endsWith(".pdf") ? name : `${name}.pdf`;
}

function decodePdfDataUrl(dataUrl: string) {
  const match = /^data:application\/pdf;base64,([A-Za-z0-9+/]*={0,2})$/.exec(dataUrl);
  if (!match) throw new InvalidOccurrenceDocumentError("Documento inválido; envie um arquivo PDF.");
  const bytes = Buffer.from(match[1]!, "base64");
  if (!bytes.length || bytes.length > MAX_OCCURRENCE_DOCUMENT_BYTES) {
    throw new InvalidOccurrenceDocumentError("Cada PDF precisa ter até 1 MiB.");
  }
  if (bytes.toString("base64") !== match[1] || !bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
    throw new InvalidOccurrenceDocumentError("O conteúdo não corresponde a um arquivo PDF válido.");
  }
  return bytes;
}

function resolveDocumentPath(objectKey: string) {
  const root = uploadRoot();
  if (!/^occurrence-documents\/[0-9a-f-]{36}\/[0-9a-f]{64}\.pdf$/i.test(objectKey)) {
    throw new Error("Caminho de documento inválido.");
  }
  const filePath = resolve(root, objectKey);
  if (!filePath.startsWith(`${root}${sep}`)) throw new Error("Caminho de documento inválido.");
  return filePath;
}

async function resolveDocumentParent(objectKey: string) {
  const filePath = resolveDocumentPath(objectKey);
  await mkdir(dirname(filePath), { recursive: true });
  const [root, parent] = await Promise.all([realpath(uploadRoot()), realpath(dirname(filePath))]);
  const withinRoot = relative(root, parent);
  if (!withinRoot || withinRoot === ".." || withinRoot.startsWith(`..${sep}`) || isAbsolute(withinRoot)) {
    throw new Error("Diretório de documento fora do armazenamento permitido.");
  }
  return resolve(parent, basename(filePath));
}

export function describeOccurrenceDocument(occurrenceId: string, draft: OccurrenceDocumentDraft) {
  const displayName = normalizeDisplayName(draft.displayName);
  const bytes = decodePdfDataUrl(draft.dataUrl);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const id = createHash("sha256").update(`${occurrenceId}:${sha256}:${displayName}`).digest("hex");
  return {
    id, occurrenceId, objectKey: `occurrence-documents/${occurrenceId}/${id}.pdf`, displayName,
    sizeBytes: bytes.length, sha256, bytes,
  };
}

export async function persistOccurrenceDocuments(occurrenceId: string, drafts: OccurrenceDocumentDraft[]): Promise<StoredOccurrenceDocument[]> {
  if (drafts.length > MAX_OCCURRENCE_DOCUMENTS) throw new InvalidOccurrenceDocumentError(`Uma vistoria pode ter no máximo ${MAX_OCCURRENCE_DOCUMENTS} PDFs.`);
  const described = drafts.map(draft => describeOccurrenceDocument(occurrenceId, draft));
  const output: StoredOccurrenceDocument[] = [];
  try {
    for (const document of described) {
      const destination = await resolveDocumentParent(document.objectKey);
      let created = false;
      try {
        await writeFile(destination, document.bytes, { flag: "wx", mode: 0o640 });
        created = true;
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
        const existing = await lstat(destination);
        if (!existing.isFile() || existing.isSymbolicLink()) throw new Error("O documento existente não é um arquivo regular.");
        const file = await open(destination, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
        try {
          const current = await file.readFile();
          if (createHash("sha256").update(current).digest("hex") !== document.sha256) throw new Error("O documento existente não corresponde ao checksum esperado.");
        } finally { await file.close(); }
      }
      output.push({
        id: document.id, occurrenceId, objectKey: document.objectKey, displayName: document.displayName,
        sizeBytes: document.sizeBytes, sha256: document.sha256, created,
      });
    }
    return output;
  } catch (error) {
    await removeOccurrenceDocumentFiles(output.filter(document => document.created).map(document => document.objectKey));
    throw error;
  }
}

export async function removeOccurrenceDocumentFiles(objectKeys: string[]) {
  for (const objectKey of objectKeys) {
    const filePath = await resolveDocumentParent(objectKey);
    try { await unlink(filePath); }
    catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }
}

async function authorizeDocument(user: NonNullable<Awaited<ReturnType<typeof getAgroUserForRequest>>>, documentId: string) {
  const db = await getDb();
  if (!db) return { status: "unavailable" as const };
  return db.transaction(async tx => {
    const [membership] = await tx.select({ role: agrohubMemberships.role }).from(agrohubMemberships)
      .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId)).where(and(
        eq(agrohubMemberships.userId, user.id), eq(agrohubMemberships.workspaceId, user.workspaceId!), eq(agrohubUsers.active, true),
      )).limit(1);
    const [farm] = await tx.select({ id: agrohubFarms.id }).from(agrohubFarms).where(and(
      eq(agrohubFarms.id, user.farmId!), eq(agrohubFarms.workspaceId, user.workspaceId!), isNull(agrohubFarms.archivedAt),
    )).limit(1);
    if (!membership || !farm) return { status: "forbidden" as const };
    const permissions = await tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
      .from(agrohubUserPermissions).where(and(
        eq(agrohubUserPermissions.workspaceId, user.workspaceId!), eq(agrohubUserPermissions.farmId, farm.id),
        eq(agrohubUserPermissions.userId, user.id),
      ));
    const can = (capability: "farms.read" | "occurrences.read") => membership.role === "owner"
      || (permissions.find(permission => permission.capability === capability)?.allowed
        ?? (membership.role === "admin" || DEFAULT_USER_CAPABILITIES.includes(capability)));
    if (!can("farms.read") || !can("occurrences.read")) return { status: "forbidden" as const };
    const [document] = await tx.select({
      id: agrohubOccurrenceDocuments.id, occurrenceId: agrohubOccurrenceDocuments.occurrenceId,
      objectKey: agrohubOccurrenceDocuments.objectKey, displayName: agrohubOccurrenceDocuments.displayName,
      sizeBytes: agrohubOccurrenceDocuments.sizeBytes, sha256: agrohubOccurrenceDocuments.sha256,
      fieldId: agrohubOccurrences.fieldId,
    }).from(agrohubOccurrenceDocuments).innerJoin(agrohubOccurrences, eq(agrohubOccurrences.id, agrohubOccurrenceDocuments.occurrenceId)).where(and(
      eq(agrohubOccurrenceDocuments.id, documentId), eq(agrohubOccurrenceDocuments.workspaceId, user.workspaceId!),
      eq(agrohubOccurrences.workspaceId, user.workspaceId!), eq(agrohubOccurrences.farmId, farm.id),
      isNull(agrohubOccurrences.deletedAt), isNull(agrohubOccurrenceDocuments.deletedAt),
    )).limit(1);
    if (!document) return { status: "not-found" as const };
    if (membership.role === "user") {
      const [assignment] = await tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
        eq(agrohubAssignments.userId, user.id), eq(agrohubAssignments.workspaceId, user.workspaceId!),
        eq(agrohubAssignments.fieldId, document.fieldId),
      )).limit(1);
      if (!assignment) return { status: "not-found" as const };
    }
    return { status: "ok" as const, document };
  });
}

function sendAuthorizationError(response: Response, status: "unavailable" | "forbidden" | "not-found") {
  if (status === "unavailable") return response.sendStatus(503);
  if (status === "forbidden") return response.sendStatus(403);
  return response.sendStatus(404);
}

export function registerOccurrenceDocumentRoutes(app: Express) {
  app.get("/api/documents/:documentId", async (request: Request, response: Response) => {
    try {
      const user = await getAgroUserForRequest(request);
      if (!user) return response.sendStatus(401);
      if (!(await isAgroWorkspaceScopeValid(user))) return response.sendStatus(403);
      const authorization = await authorizeDocument(user, request.params.documentId!);
      if (authorization.status !== "ok") return sendAuthorizationError(response, authorization.status);
      let file: Awaited<ReturnType<typeof open>>;
      try {
        const filePath = await resolveDocumentParent(authorization.document.objectKey);
        const noFollow = fsConstants.O_NOFOLLOW ?? 0;
        file = await open(filePath, fsConstants.O_RDONLY | noFollow);
      } catch (error) {
        if (error instanceof Error && "code" in error && ["ENOENT", "ELOOP", "ENOTDIR"].includes(String(error.code))) {
          return response.sendStatus(404);
        }
        if (error instanceof Error && /caminho de documento inválido|fora do armazenamento permitido/i.test(error.message)) {
          return response.sendStatus(404);
        }
        throw error;
      }
      let bytes: Buffer;
      try {
        const stats = await file.stat();
        if (!stats.isFile() || stats.size !== authorization.document.sizeBytes || stats.size > MAX_OCCURRENCE_DOCUMENT_BYTES) return response.sendStatus(404);
        bytes = await file.readFile();
      } finally { await file.close(); }
      if (createHash("sha256").update(bytes).digest("hex") !== authorization.document.sha256 || !bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
        return response.sendStatus(404);
      }
      const currentUser = await getAgroUserForRequest(request);
      if (!currentUser) return response.sendStatus(401);
      if (currentUser.id !== user.id || currentUser.workspaceId !== user.workspaceId || currentUser.farmId !== user.farmId
        || !(await isAgroWorkspaceScopeValid(currentUser))) return response.sendStatus(403);
      const currentAuthorization = await authorizeDocument(currentUser, request.params.documentId!);
      if (currentAuthorization.status !== "ok") return sendAuthorizationError(response, currentAuthorization.status);
      if (currentAuthorization.document.objectKey !== authorization.document.objectKey) return response.sendStatus(404);
      const safeName = authorization.document.displayName.replace(/[\r\n"\\]/g, "_");
      response.set({
        "Content-Type": "application/pdf", "Content-Length": String(bytes.length),
        "Content-Disposition": `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(authorization.document.displayName)}`,
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
      });
      return response.status(200).send(bytes);
    } catch (error) {
      console.error("Falha ao servir documento AgroHub:", error instanceof Error ? error.message : "erro desconhecido");
      if (!response.headersSent) return response.sendStatus(500);
    }
  });
}
