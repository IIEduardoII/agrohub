import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES, describeOccurrenceDocument, getOccurrenceDocumentStorageBytesOnDisk, getOccurrenceDocumentStorageLimitBytes, MAX_OCCURRENCE_DOCUMENT_BYTES, persistOccurrenceDocuments } from "./local-documents";

const originalUploadsDir = process.env.AGROHUB_UPLOADS_DIR;
const originalStorageLimit = process.env.AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES;
const testDirectories: string[] = [];
const pdf = (bytes = Buffer.from("%PDF-1.7\nsynthetic document\n")) => `data:application/pdf;base64,${bytes.toString("base64")}`;

afterEach(async () => {
  process.env.AGROHUB_UPLOADS_DIR = originalUploadsDir;
  if (originalStorageLimit === undefined) delete process.env.AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES;
  else process.env.AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES = originalStorageLimit;
  await Promise.all(testDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe("local occurrence documents", () => {
  it("uses a bounded default and validates a configured installation-wide storage limit", () => {
    delete process.env.AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES;
    expect(getOccurrenceDocumentStorageLimitBytes()).toBe(DEFAULT_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES);
    process.env.AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES = "2048";
    expect(getOccurrenceDocumentStorageLimitBytes()).toBe(2048);
    process.env.AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES = "0";
    expect(() => getOccurrenceDocumentStorageLimitBytes()).toThrow("inteiro positivo");
    process.env.AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES = "9007199254740992";
    expect(() => getOccurrenceDocumentStorageLimitBytes()).toThrow("limite numérico seguro");
  });

  it("counts private PDFs on disk even when a process stopped before committing their metadata", async () => {
    const root = await mkdtemp(join(tmpdir(), "agrohub-documents-orphan-"));
    testDirectories.push(root);
    process.env.AGROHUB_UPLOADS_DIR = root;
    const orphanDirectory = join(root, "occurrence-documents", randomUUID());
    const orphan = Buffer.from("%PDF-1.7\nuncommitted local file");
    await mkdir(orphanDirectory, { recursive: true });
    await writeFile(join(orphanDirectory, `${"a".repeat(64)}.pdf`), orphan);
    await expect(getOccurrenceDocumentStorageBytesOnDisk()).resolves.toBe(orphan.length);
  });

  it("validates PDF content, normalizes the display name and derives an integrity identifier", () => {
    const document = describeOccurrenceDocument(randomUUID(), { displayName: "../vistoria.PDF", dataUrl: pdf() });
    expect(document.displayName).toBe("vistoria.PDF");
    expect(document.sizeBytes).toBeGreaterThan(0);
    expect(document.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(document.objectKey).toMatch(/^occurrence-documents\/[0-9a-f-]{36}\/[a-f0-9]{64}\.pdf$/);
    expect(() => describeOccurrenceDocument(randomUUID(), { displayName: "malware.pdf", dataUrl: "data:application/pdf;base64,SGVsbG8=" })).toThrow("PDF válido");
    expect(() => describeOccurrenceDocument(randomUUID(), { displayName: "not-pdf.txt", dataUrl: "data:text/plain;base64,JVBERi0=" })).toThrow("envie um arquivo PDF");
  });

  it("stores at most two bounded PDFs, verifies the content and safely replays the same upload", async () => {
    const root = await mkdtemp(join(tmpdir(), "agrohub-documents-"));
    testDirectories.push(root);
    process.env.AGROHUB_UPLOADS_DIR = root;
    const occurrenceId = randomUUID();
    const draft = { displayName: "laudo.pdf", dataUrl: pdf() };
    const [first] = await persistOccurrenceDocuments(occurrenceId, [draft]);
    const [replay] = await persistOccurrenceDocuments(occurrenceId, [draft]);
    expect(first).toMatchObject({ id: replay!.id, objectKey: replay!.objectKey, created: true });
    expect(replay!.created).toBe(false);
    expect(await readFile(join(root, first!.objectKey), "utf8")).toContain("%PDF-1.7");
    await expect(persistOccurrenceDocuments(occurrenceId, [draft, draft, draft])).rejects.toThrow("no máximo 2 PDFs");
    const oversized = Buffer.alloc(MAX_OCCURRENCE_DOCUMENT_BYTES + 1, 0x41);
    oversized.write("%PDF-1.7");
    await expect(persistOccurrenceDocuments(occurrenceId, [{ displayName: "grande.pdf", dataUrl: pdf(oversized) }])).rejects.toThrow("até 1 MiB");
  });

  it("rejects a symlinked occurrence directory that points outside local storage", async () => {
    const root = await mkdtemp(join(tmpdir(), "agrohub-documents-root-"));
    const outside = await mkdtemp(join(tmpdir(), "agrohub-documents-outside-"));
    testDirectories.push(root, outside);
    process.env.AGROHUB_UPLOADS_DIR = root;
    const occurrenceId = randomUUID();
    await mkdir(join(root, "occurrence-documents"), { recursive: true });
    await symlink(outside, join(root, "occurrence-documents", occurrenceId), "dir");
    await expect(getOccurrenceDocumentStorageBytesOnDisk()).rejects.toThrow("link simbólico");
    await expect(persistOccurrenceDocuments(occurrenceId, [{ displayName: "laudo.pdf", dataUrl: pdf() }]))
      .rejects.toThrow("fora do armazenamento permitido");
    await expect((await import("node:fs/promises")).readdir(outside)).resolves.toEqual([]);
  });
});
