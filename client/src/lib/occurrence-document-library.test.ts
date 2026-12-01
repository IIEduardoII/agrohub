import { describe, expect, it } from "vitest";
import { EMPTY_STATE, type Observation } from "./agrohub-data";
import { getOccurrenceDocumentHref, listOccurrenceDocuments, mergeOccurrenceDocumentData, searchOccurrenceDocuments } from "./occurrence-document-library";

const occurrence = (id: string, fieldId: string, date: string, documents: NonNullable<Observation["documents"]>): Observation => ({
  id, fieldId, title: `Vistoria ${id}`, severity: "Média", phenology: "V2", symptoms: [], date,
  author: "Fixture sintética", latitude: null, longitude: null, notes: "", syncStatus: "synced", photos: [], documents,
});

describe("occurrence document library", () => {
  it("keeps server document metadata and restores its matching local PDF data", () => {
    const serverDocument = {
      id: "doc-1", displayName: "solo.pdf", sizeBytes: 24, sha256: "a".repeat(64), url: `/api/documents/${"a".repeat(64)}`,
    };
    const localDocument = { ...serverDocument, dataUrl: "data:application/pdf;base64,JVBERg==" };

    const merged = mergeOccurrenceDocumentData([serverDocument], [localDocument]);
    expect(merged).toEqual([localDocument]);
    expect(getOccurrenceDocumentHref(merged[0]!, false)).toBe(localDocument.dataUrl);
    expect(mergeOccurrenceDocumentData([serverDocument], [])).toEqual([serverDocument]);
    expect(mergeOccurrenceDocumentData([serverDocument], [{ ...localDocument, sha256: "b".repeat(64) }])).toEqual([serverDocument]);
  });

  it("lists PDFs newest first with their field and occurrence labels", () => {
    const state = {
      ...EMPTY_STATE,
      fields: [{ ...EMPTY_STATE.fields[0], id: "field-1", name: "Talhão Norte" }],
      observations: [
        occurrence("older", "field-1", "2026-11-10T10:00:00.000Z", [{ displayName: "laudo antigo.pdf", dataUrl: "data:application/pdf;base64,AA==" }]),
        occurrence("newer", "field-1", "2026-11-12T10:00:00.000Z", [{ displayName: "análise.pdf", dataUrl: "data:application/pdf;base64,AA==" }]),
      ],
    };
    expect(listOccurrenceDocuments(state).map(item => [item.document.displayName, item.fieldName, item.occurrenceTitle])).toEqual([
      ["análise.pdf", "Talhão Norte", "Vistoria newer"],
      ["laudo antigo.pdf", "Talhão Norte", "Vistoria older"],
    ]);
  });

  it("searches document name, occurrence, and field without changing the source list", () => {
    const items = listOccurrenceDocuments({
      ...EMPTY_STATE,
      fields: [{ ...EMPTY_STATE.fields[0], id: "field-1", name: "Talhão Sul" }],
      observations: [occurrence("001", "field-1", "2026-11-12T10:00:00.000Z", [{ displayName: "solo.pdf", dataUrl: "data:application/pdf;base64,AA==" }])],
    });
    expect(searchOccurrenceDocuments(items, "  SOLO.PDF ")).toHaveLength(1);
    expect(searchOccurrenceDocuments(items, "talhão sul")).toHaveLength(1);
    expect(searchOccurrenceDocuments(items, "inexistente")).toHaveLength(0);
    expect(items).toHaveLength(1);
  });

  it("only returns same-origin authenticated URLs or valid local PDF data URLs", () => {
    const document = { displayName: "laudo.pdf", dataUrl: "data:application/pdf;base64,AA==" };
    const documentUrl = `/api/documents/${"a".repeat(64)}`;
    expect(getOccurrenceDocumentHref({ ...document, url: documentUrl }, true)).toBe(documentUrl);
    expect(getOccurrenceDocumentHref({ ...document, url: "javascript:alert(1)" }, true)).toBe(document.dataUrl);
    expect(getOccurrenceDocumentHref(document, false)).toBe(document.dataUrl);
    expect(getOccurrenceDocumentHref({ ...document, dataUrl: "data:text/html;base64,PGgxPkhlbGxvPC9oMT4=" }, false)).toBeNull();
    expect(getOccurrenceDocumentHref({ ...document, url: "javascript:alert(1)", dataUrl: "data:text/html;base64,PGgxPkhlbGxvPC9oMT4=" }, true)).toBeNull();
  });
});
