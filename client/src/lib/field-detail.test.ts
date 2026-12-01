import { describe, expect, it } from "vitest";
import { EMPTY_STATE, type AgroState } from "./agrohub-data";
import { getFieldDetailRecords, getFieldDetailTabs } from "./field-detail";

describe("field detail", () => {
  it("shows only sections allowed by the matching read capabilities", () => {
    expect(getFieldDetailTabs({
      seasons: true, harvests: false, occurrences: true, tasks: false,
      treatments: false, finance: false, farms: true,
    })).toEqual(["summary", "cultures", "history", "documents"]);
    expect(getFieldDetailTabs({
      seasons: false, harvests: false, occurrences: false, tasks: false,
      treatments: false, finance: false, farms: false,
    })).toEqual(["summary"]);
  });

  it("keeps each history, operation, finance entry, and document scoped to the selected field", () => {
    const state: AgroState = {
      ...EMPTY_STATE,
      fields: [
        { id: "field-a", name: "A", crop: "Soja", area: 10, status: "healthy", lastVisit: null, center: [0, 0], boundary: [] },
        { id: "field-b", name: "B", crop: "Milho", area: 20, status: "healthy", lastVisit: null, center: [0, 0], boundary: [] },
      ],
      observations: [
        { id: "visit-a", fieldId: "field-a", title: "Vistoria A", severity: "Baixa", phenology: "V1", symptoms: [], date: "2026-11-10", author: "Fixture", latitude: null, longitude: null, notes: "", syncStatus: "synced", photos: [], documents: [{ id: "doc-a", displayName: "solo.pdf", dataUrl: "data:application/pdf;base64,AA==" }] },
        { id: "visit-b", fieldId: "field-b", title: "Vistoria B", severity: "Baixa", phenology: "V1", symptoms: [], date: "2026-11-10", author: "Fixture", latitude: null, longitude: null, notes: "", syncStatus: "synced", photos: [], documents: [{ id: "doc-b", displayName: "folha.pdf", dataUrl: "data:application/pdf;base64,AA==" }] },
      ],
      treatments: [
        { id: "treatment-a", fieldId: "field-a", occurrenceId: null, product: "Manejo A", dose: "1", sprayVolume: "10", deadline: "2026-11-11", status: "planned", plannedBy: "Fixture" },
        { id: "treatment-b", fieldId: "field-b", occurrenceId: null, product: "Manejo B", dose: "1", sprayVolume: "10", deadline: "2026-11-11", status: "planned", plannedBy: "Fixture" },
      ],
      seasons: [
        { id: "season-a", fieldId: "field-a", crop: "Soja", name: "Safra A", startedAt: "2026-01-01", endedAt: null, syncStatus: "synced" },
        { id: "season-b", fieldId: "field-b", crop: "Milho", name: "Safra B", startedAt: "2026-01-01", endedAt: null, syncStatus: "synced" },
      ],
      harvests: [
        { id: "harvest-a", seasonId: "season-a", fieldId: "field-a", quantityKg: 100, areaHectares: 5, harvestedAt: "2026-05-01", notes: null, syncStatus: "synced" },
        { id: "harvest-b", seasonId: "season-b", fieldId: "field-b", quantityKg: 200, areaHectares: 8, harvestedAt: "2026-05-01", notes: null, syncStatus: "synced" },
      ],
      tasks: [
        { id: "task-a", fieldId: "field-a", assignedTo: null, title: "Tarefa A", description: null, dueAt: null, status: "open", createdAt: "2026-01-01", syncStatus: "synced" },
        { id: "task-b", fieldId: "field-b", assignedTo: null, title: "Tarefa B", description: null, dueAt: null, status: "open", createdAt: "2026-01-01", syncStatus: "synced" },
      ],
      financeEntries: [
        { id: "finance-a", kind: "expense", category: "Insumos", description: "Despesa A", amountCents: 1000, occurredAt: "2026-01-01", dueAt: null, settledAt: null, fieldId: "field-a", syncStatus: "synced" },
        { id: "finance-void-a", kind: "expense", category: "Insumos", description: "Despesa estornada A", amountCents: 500, occurredAt: "2026-01-02", dueAt: null, settledAt: null, fieldId: "field-a", voidedAt: "2026-01-03", syncStatus: "synced" },
        { id: "finance-b", kind: "revenue", category: "Vendas", description: "Receita B", amountCents: 2000, occurredAt: "2026-01-01", dueAt: null, settledAt: null, fieldId: "field-b", syncStatus: "synced" },
      ],
    };
    const records = getFieldDetailRecords(state, "field-a");
    expect(records.observations.map(item => item.id)).toEqual(["visit-a"]);
    expect(records.treatments.map(item => item.id)).toEqual(["treatment-a"]);
    expect(records.documents.map(item => item.document.id)).toEqual(["doc-a"]);
    expect(records.seasons.map(item => item.id)).toEqual(["season-a"]);
    expect(records.harvests.map(item => item.id)).toEqual(["harvest-a"]);
    expect(records.tasks.map(item => item.id)).toEqual(["task-a"]);
    expect(records.financeEntries.map(item => item.id)).toEqual(["finance-a", "finance-void-a"]);
  });
});
