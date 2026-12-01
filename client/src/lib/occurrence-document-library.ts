import type { AgroState, OccurrenceDocument } from "./agrohub-data";

export type OccurrenceDocumentLibraryItem = {
  occurrenceId: string;
  occurrenceTitle: string;
  capturedAt: string;
  fieldId: string;
  fieldName: string;
  document: OccurrenceDocument;
};

export function mergeOccurrenceDocumentData(
  serverDocuments: OccurrenceDocument[],
  localDocuments: OccurrenceDocument[]
): OccurrenceDocument[] {
  const localDataBySha256 = new Map(
    localDocuments.flatMap(document =>
      document.sha256 && document.dataUrl
        ? [[document.sha256, document.dataUrl] as const]
        : []
    )
  );

  return serverDocuments.map(document => {
    const dataUrl = document.sha256
      ? localDataBySha256.get(document.sha256)
      : undefined;
    return dataUrl ? { ...document, dataUrl } : document;
  });
}

export function listOccurrenceDocuments(state: Pick<AgroState, "fields" | "observations">): OccurrenceDocumentLibraryItem[] {
  return state.observations.flatMap(occurrence => (occurrence.documents ?? []).map(document => ({
    occurrenceId: occurrence.id,
    occurrenceTitle: occurrence.title,
    capturedAt: occurrence.date,
    fieldId: occurrence.fieldId,
    fieldName: state.fields.find(field => field.id === occurrence.fieldId)?.name ?? "Talhão não disponível",
    document,
  }))).sort((left, right) => Date.parse(right.capturedAt) - Date.parse(left.capturedAt));
}

export function searchOccurrenceDocuments(items: OccurrenceDocumentLibraryItem[], query: string) {
  const normalized = query.trim().toLocaleLowerCase("pt-BR");
  if (!normalized) return items;
  return items.filter(item => `${item.document.displayName} ${item.occurrenceTitle} ${item.fieldName}`
    .toLocaleLowerCase("pt-BR").includes(normalized));
}

export function getOccurrenceDocumentHref(document: OccurrenceDocumentLibraryItem["document"], online: boolean): string | null {
  if (online && document.url && /^\/api\/documents\/[0-9a-f]{64}$/i.test(document.url)) {
    return document.url;
  }
  if (document.dataUrl && /^data:application\/pdf;base64,[A-Za-z0-9+/]+={0,2}$/i.test(document.dataUrl)) {
    return document.dataUrl;
  }
  return null;
}
