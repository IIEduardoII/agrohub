import { describe, expect, it } from "vitest";
import { occurrenceReplayMatches, type OccurrenceReplaySnapshot } from "./occurrences";

const original: OccurrenceReplaySnapshot = {
  fieldId: "field-a", severity: "high", phenology: "R6", symptoms: ["Necrose", "Clorose"],
  latitude: -12.4, longitude: -55.7, notes: "Folhas inferiores", capturedAt: "2026-11-12T12:00:00.000Z",
};

describe("occurrence replay identity", () => {
  it("accepts an exact replay across equivalent timestamp representations", () => {
    expect(occurrenceReplayMatches({ ...original, capturedAt: new Date(original.capturedAt) }, original)).toBe(true);
  });

  it.each([
    ["fieldId", "field-b"], ["severity", "critical"], ["phenology", "R7"], ["latitude", -12.5],
    ["longitude", -55.8], ["notes", "Notas diferentes"], ["capturedAt", "2026-11-12T12:00:01.000Z"],
  ] as const)("rejects a replay with different %s", (key, value) => {
    expect(occurrenceReplayMatches(original, { ...original, [key]: value })).toBe(false);
  });

  it("rejects a replay when symptom content or order differs", () => {
    expect(occurrenceReplayMatches(original, { ...original, symptoms: ["Clorose", "Necrose"] })).toBe(false);
    expect(occurrenceReplayMatches(original, { ...original, symptoms: ["Necrose"] })).toBe(false);
  });
});
