import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, realpath, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import type { Express } from "express";
import { and, eq, isNull } from "drizzle-orm";
import { DEFAULT_USER_CAPABILITIES } from "@shared/permissions";
import { agrohubAssignments, agrohubFarms, agrohubMemberships, agrohubOccurrences, agrohubPhotos, agrohubUserPermissions, agrohubUsers } from "../drizzle/schema";
import { getAgroUserForRequest } from "./agrohub-auth";
import { isAgroWorkspaceScopeValid } from "./agrohub-authorization";
import { getDb } from "./db";

const MAX_IMAGE_BYTES = 700 * 1024;
const uploadRoot = () => resolve(process.env.AGROHUB_UPLOADS_DIR || "./data/uploads");
const allowedTypes = {
  jpeg: { extension: ".jpg", contentType: "image/jpeg" },
  png: { extension: ".png", contentType: "image/png" },
  webp: { extension: ".webp", contentType: "image/webp" },
} as const;

type ImageType = keyof typeof allowedTypes;

function decodeImageDataUrl(value: string) {
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
  if (!match) throw new Error("Foto inválida; envie JPEG, PNG ou WebP comprimido.");
  const type = match[1] as ImageType;
  const buffer = Buffer.from(match[2], "base64");
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    throw new Error("Cada foto precisa ter até 700 KB após a compressão no dispositivo.");
  }
  const validSignature = type === "jpeg"
    ? buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
    : type === "png"
      ? buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      : buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP";
  if (!validSignature) throw new Error("A foto não corresponde ao formato declarado.");
  return { type, buffer };
}

export async function persistOccurrencePhotoFiles(occurrenceId: string, dataUrls: string[]) {
  const root = uploadRoot();
  const output: { id: string; occurrenceId: string; objectKey: string; sha256: string; created: boolean }[] = [];
  try {
    for (const dataUrl of dataUrls) {
      const { type, buffer } = decodeImageDataUrl(dataUrl);
      const sha256 = createHash("sha256").update(buffer).digest("hex");
      const filename = `${sha256}${allowedTypes[type].extension}`;
      const objectKey = `occurrences/${occurrenceId}/${filename}`;
      const destination = resolve(root, objectKey);
      if (!destination.startsWith(`${root}${sep}`)) throw new Error("Caminho de imagem inválido.");
      await mkdir(dirname(destination), { recursive: true });
      const safeDestination = await resolveUnderUploadRoot(objectKey);
      let created = false;
      try {
        await writeFile(safeDestination, buffer, { flag: "wx", mode: 0o640 });
        created = true;
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
        const existing = await lstat(safeDestination);
        if (!existing.isFile()) throw new Error("O destino da mídia existente não é um arquivo regular.");
      }
      const id = createHash("sha256").update(`${occurrenceId}:${sha256}`).digest("hex");
      output.push({ id, occurrenceId, objectKey, sha256, created });
    }
    return output;
  } catch (error) {
    await removeLocalMediaFiles(output.filter(photo => photo.created).map(photo => photo.objectKey));
    throw error;
  }
}

type LocalPhotoAuthorization =
  | { status: "ok"; objectKey: string }
  | { status: "forbidden" }
  | { status: "not-found" }
  | { status: "unavailable" };

async function authorizeLocalPhotoRead(user: NonNullable<Awaited<ReturnType<typeof getAgroUserForRequest>>>, photoId: string): Promise<LocalPhotoAuthorization> {
  const db = await getDb();
  if (!db) return { status: "unavailable" };
  return db.transaction(tx => {
    const [membership] = tx.select({ role: agrohubMemberships.role })
      .from(agrohubMemberships)
      .innerJoin(agrohubUsers, eq(agrohubUsers.id, agrohubMemberships.userId))
      .where(and(eq(agrohubMemberships.userId, user.id), eq(agrohubMemberships.workspaceId, user.workspaceId!), eq(agrohubUsers.active, true)))
      .limit(1).all();
    const [farm] = tx.select({ id: agrohubFarms.id }).from(agrohubFarms)
      .where(and(eq(agrohubFarms.id, user.farmId!), eq(agrohubFarms.workspaceId, user.workspaceId!), isNull(agrohubFarms.archivedAt)))
      .limit(1).all();
    if (!membership || !farm) return { status: "forbidden" as const };

    const overrides = tx.select({ capability: agrohubUserPermissions.capability, allowed: agrohubUserPermissions.allowed })
      .from(agrohubUserPermissions).where(and(
        eq(agrohubUserPermissions.workspaceId, user.workspaceId!), eq(agrohubUserPermissions.farmId, farm.id),
        eq(agrohubUserPermissions.userId, user.id),
      )).all();
    const can = (capability: "farms.read" | "occurrences.read") => {
      if (membership.role === "owner") return true;
      const override = overrides.find(item => item.capability === capability);
      return override ? override.allowed : membership.role === "admin" || DEFAULT_USER_CAPABILITIES.includes(capability);
    };
    if (!can("farms.read") || !can("occurrences.read")) return { status: "forbidden" as const };

    const [photo] = tx.select({ occurrenceId: agrohubPhotos.occurrenceId, objectKey: agrohubPhotos.objectKey })
      .from(agrohubPhotos).where(and(
        eq(agrohubPhotos.id, photoId), eq(agrohubPhotos.workspaceId, user.workspaceId!), isNull(agrohubPhotos.deletedAt),
      )).limit(1).all();
    if (!photo) return { status: "not-found" as const };
    const [occurrence] = tx.select({ fieldId: agrohubOccurrences.fieldId }).from(agrohubOccurrences)
      .where(and(eq(agrohubOccurrences.id, photo.occurrenceId), eq(agrohubOccurrences.workspaceId, user.workspaceId!),
        eq(agrohubOccurrences.farmId, user.farmId!), isNull(agrohubOccurrences.deletedAt))).limit(1).all();
    if (!occurrence) return { status: "not-found" as const };
    if (membership.role === "user") {
      const [assignment] = tx.select({ id: agrohubAssignments.id }).from(agrohubAssignments).where(and(
        eq(agrohubAssignments.userId, user.id), eq(agrohubAssignments.workspaceId, user.workspaceId!),
        eq(agrohubAssignments.fieldId, occurrence.fieldId),
      )).limit(1).all();
      if (!assignment) return { status: "not-found" as const };
    }
    return { status: "ok" as const, objectKey: photo.objectKey };
  });
}

export function registerLocalMediaRoutes(app: Express) {
  app.get("/api/media/:photoId", async (req, res) => {
    try {
      const user = await getAgroUserForRequest(req);
      if (!user) return res.sendStatus(401);
      if (!(await isAgroWorkspaceScopeValid(user))) return res.sendStatus(403);
      if (!user.farmId) return res.sendStatus(404);
      const authorization = await authorizeLocalPhotoRead(user, req.params.photoId);
      if (authorization.status === "unavailable") return res.sendStatus(503);
      if (authorization.status === "forbidden") return res.sendStatus(403);
      if (authorization.status === "not-found") return res.sendStatus(404);
      let media: Awaited<ReturnType<typeof resolveExistingLocalMedia>>;
      try { media = await resolveExistingLocalMedia(authorization.objectKey); }
      catch { return res.sendStatus(404); }
      let authorizedToStream = false;
      try {
        const currentUser = await getAgroUserForRequest(req);
        if (!currentUser) return res.sendStatus(401);
        if (currentUser.id !== user.id || currentUser.workspaceId !== user.workspaceId || currentUser.farmId !== user.farmId
          || !(await isAgroWorkspaceScopeValid(currentUser))) return res.sendStatus(403);
        const currentAuthorization = await authorizeLocalPhotoRead(currentUser, req.params.photoId);
        if (currentAuthorization.status === "unavailable") return res.sendStatus(503);
        if (currentAuthorization.status === "forbidden") return res.sendStatus(403);
        if (currentAuthorization.status === "not-found" || currentAuthorization.objectKey !== authorization.objectKey) return res.sendStatus(404);
        authorizedToStream = true;
      } finally {
        if (!authorizedToStream) await media.file.close();
      }
      res.set({
        "Content-Type": media.contentType,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      });
      const stream = media.file.createReadStream();
      stream.on("error", error => {
        if (!res.headersSent) res.sendStatus("code" in error && error.code === "ENOENT" ? 404 : 500);
        else res.destroy(error);
      });
      return stream.pipe(res);
    } catch (error) {
      console.error("Falha ao servir mídia AgroHub:", error instanceof Error ? error.message : "erro desconhecido");
      if (!res.headersSent) return res.sendStatus(500);
    }
  });
}

async function resolveExistingLocalMedia(objectKey: string) {
  const candidate = resolveLocalMedia(objectKey);
  const [root, filePath] = await Promise.all([realpath(uploadRoot()), realpath(candidate.filePath)]);
  const withinRoot = relative(root, filePath);
  if (!withinRoot || withinRoot === ".." || withinRoot.startsWith(`..${sep}`) || isAbsolute(withinRoot)) {
    throw new Error("Caminho de mídia fora do diretório permitido.");
  }
  const noFollow = fsConstants.O_NOFOLLOW ?? 0;
  const file = await open(filePath, fsConstants.O_RDONLY | noFollow);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Mídia não é um arquivo regular.");
    return { file, contentType: candidate.contentType };
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function resolveUnderUploadRoot(objectKey: string) {
  const { filePath } = resolveLocalMedia(objectKey);
  const [root, parent] = await Promise.all([realpath(uploadRoot()), realpath(dirname(filePath))]);
  const withinRoot = relative(root, parent);
  if (withinRoot === ".." || withinRoot.startsWith(`..${sep}`) || isAbsolute(withinRoot)) {
    throw new Error("Diretório de mídia fora do caminho permitido.");
  }
  return resolve(parent, basename(filePath));
}

export function resolveLocalMedia(objectKey: string) {
  const root = uploadRoot();
  const filePath = resolve(root, objectKey);
  if (!filePath.startsWith(`${root}${sep}`)) throw new Error("Caminho de mídia inválido.");
  const extension = extname(filePath).toLowerCase();
  const contentType = extension === ".jpg" ? "image/jpeg"
    : extension === ".png" ? "image/png"
      : extension === ".webp" ? "image/webp" : null;
  if (!contentType) throw new Error("Tipo de mídia não permitido.");
  return { filePath, contentType };
}

export async function removeLocalMediaFiles(objectKeys: string[]) {
  for (const objectKey of objectKeys) {
    const filePath = await resolveUnderUploadRoot(objectKey);
    try { await unlink(filePath); }
    catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }
}
