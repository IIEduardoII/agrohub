import { describe, expect, it } from "vitest";
import { parseBoundaryImport } from "@shared/boundary-import";

describe("farm boundary coordinate input", () => {
  it("accepts latitude/longitude pairs and removes an optional closing duplicate", () => {
    expect(parseBoundaryImport("[[-15, -56], [-15, -55.99], [-14.99, -55.99], [-15, -56]]"))
      .toEqual([[-15, -56], [-15, -55.99], [-14.99, -55.99]]);
  });

  it("converts GeoJSON longitude/latitude order and enforces geographic bounds", () => {
    const geoJson = JSON.stringify({ type: "Polygon", coordinates: [[[-56, -15], [-55.99, -15], [-55.99, -14.99], [-56, -15]]] });
    expect(parseBoundaryImport(geoJson)).toEqual([[-15, -56], [-15, -55.99], [-14.99, -55.99]]);
    expect(() => parseBoundaryImport("[[91, 0], [91, 1], [90, 1]]")).toThrow("Latitude deve estar entre -90 e 90");
    expect(() => parseBoundaryImport("[[0, 181], [0, 182], [1, 182]]")).toThrow("longitude entre -180 e 180");
  });

  it("finds the single polygon in a FeatureCollection without mistaking an earlier point for the boundary", () => {
    const geoJson = JSON.stringify({
      type: "FeatureCollection",
      features: [
        { type: "Feature", geometry: { type: "Point", coordinates: [-56, -15] }, properties: {} },
        { type: "Feature", geometry: { type: "Polygon", coordinates: [[[-56, -15], [-55.99, -15], [-55.99, -14.99], [-56, -15]]] }, properties: {} },
      ],
    });

    expect(parseBoundaryImport(geoJson)).toEqual([[-15, -56], [-15, -55.99], [-14.99, -55.99]]);
  });

  it("rejects a FeatureCollection with multiple polygons instead of silently dropping a boundary", () => {
    const geoJson = JSON.stringify({
      type: "FeatureCollection",
      features: [
        { type: "Feature", geometry: { type: "Polygon", coordinates: [[[-56, -15], [-55.99, -15], [-55.99, -14.99]]] }, properties: {} },
        { type: "Feature", geometry: { type: "Polygon", coordinates: [[[-56, -15], [-55.98, -15], [-55.98, -14.98]]] }, properties: {} },
      ],
    });

    expect(() => parseBoundaryImport(geoJson)).toThrow("uma única feição Polygon");
  });
});
