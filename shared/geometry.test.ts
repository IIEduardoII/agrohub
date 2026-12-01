import { describe, expect, it } from "vitest";
import { isSimplePolygon, normalizeLongitude, polygonAreaHectares, polygonCenter, unwrapPolygonLongitudes } from "./geometry";

describe("farm and field polygon geometry", () => {
  it("calculates the same approximate hectare area in either ring direction", () => {
    const square: [number, number][] = [[0, 0], [0, 0.001], [0.001, 0.001], [0.001, 0]];
    const area = polygonAreaHectares(square);
    expect(area).toBeGreaterThan(1.2);
    expect(area).toBeLessThan(1.25);
    expect(polygonAreaHectares([...square].reverse())).toBeCloseTo(area, 10);
    expect(polygonAreaHectares([...square, square[0]!])).toBeCloseTo(area, 10);
  });

  it("accepts a simple polygon but rejects duplicate vertices and bow-tie crossings", () => {
    expect(isSimplePolygon([[0, 0], [0, 1], [1, 1], [1, 0]])).toBe(true);
    expect(isSimplePolygon([[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]])).toBe(true);
    expect(isSimplePolygon([[0, 0], [0, 1], [0, 1], [1, 0]])).toBe(false);
    expect(isSimplePolygon([[0, 0], [1, 1], [0, 1], [1, 0]])).toBe(false);
    expect(isSimplePolygon([[0, 0], [1, 1]])).toBe(false);
    expect(isSimplePolygon([[0, 0], [0, 1], [0, 2]])).toBe(false);
  });

  it("supports small rings near the antimeridian and at high latitudes", () => {
    const equator: [number, number][] = [[0, 0], [0, 0.01], [0.01, 0.01], [0.01, 0]];
    const highLatitude: [number, number][] = [[80, 0], [80, 0.01], [80.01, 0.01], [80.01, 0]];
    const antimeridian: [number, number][] = [[10, 179.99], [10, -179.99], [10.01, -179.99], [10.01, 179.99]];

    expect(isSimplePolygon(highLatitude)).toBe(true);
    expect(polygonAreaHectares(highLatitude)).toBeGreaterThan(0);
    expect(polygonAreaHectares(highLatitude)).toBeLessThan(polygonAreaHectares(equator) * 0.2);
    expect(isSimplePolygon(antimeridian)).toBe(true);
    expect(polygonAreaHectares(antimeridian)).toBeGreaterThan(200);
    expect(polygonAreaHectares(antimeridian)).toBeLessThan(300);
  });

  it("keeps antimeridian boundaries visually continuous and normalizes clicked longitudes", () => {
    const antimeridian: [number, number][] = [[10, 179.99], [10, -179.99], [10.01, -179.99], [10.01, 179.99]];
    const displayRing = unwrapPolygonLongitudes(antimeridian);

    expect(displayRing).toEqual([[10, 179.99], [10, 180.01], [10.01, 180.01], [10.01, 179.99]]);
    expect(Math.max(...displayRing.map(([, longitude]) => longitude)) - Math.min(...displayRing.map(([, longitude]) => longitude))).toBeLessThan(0.03);
    expect(unwrapPolygonLongitudes(antimeridian, -179.99)).toEqual([[10, -180.01], [10, -179.99], [10.01, -179.99], [10.01, -180.01]]);
    expect(normalizeLongitude(180.01)).toBeCloseTo(-179.99, 10);
    expect(normalizeLongitude(-180.01)).toBeCloseTo(179.99, 10);
    expect(polygonCenter(antimeridian)[0]).toBeCloseTo(10.005, 10);
    expect(Math.abs(polygonCenter(antimeridian)[1])).toBeCloseTo(180, 1);
  });

  it("rejects coordinates outside geographic bounds and returns no area for them", () => {
    const invalidLatitude: [number, number][] = [[91, 0], [91, 1], [90, 1], [90, 0]];
    const invalidLongitude: [number, number][] = [[0, 181], [0, 182], [1, 182], [1, 181]];

    expect(isSimplePolygon(invalidLatitude)).toBe(false);
    expect(isSimplePolygon(invalidLongitude)).toBe(false);
    expect(polygonAreaHectares(invalidLatitude)).toBe(0);
    expect(polygonAreaHectares(invalidLongitude)).toBe(0);
  });
});
