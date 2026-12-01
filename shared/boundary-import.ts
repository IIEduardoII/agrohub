import type { GeoPoint } from "./geometry";

export function parseBoundaryImport(raw: string): GeoPoint[] {
  const parsed: unknown = JSON.parse(raw);
  let points: unknown;
  let geoJsonCoordinates = false;

  if (Array.isArray(parsed)) {
    points = parsed;
  } else if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    let geometry = record;
    if (record.type === "Feature" && record.geometry && typeof record.geometry === "object") {
      geometry = record.geometry as Record<string, unknown>;
    } else if (record.type === "FeatureCollection" && Array.isArray(record.features)) {
      const polygons = record.features.flatMap(value => {
        if (!value || typeof value !== "object") return [];
        const candidate = (value as Record<string, unknown>).geometry;
        if (!candidate || typeof candidate !== "object") return [];
        const featureGeometry = candidate as Record<string, unknown>;
        return featureGeometry.type === "Polygon" ? [featureGeometry] : [];
      });
      if (!polygons.length) throw new Error("GeoJSON sem feição Polygon.");
      if (polygons.length > 1) throw new Error("O GeoJSON deve conter uma única feição Polygon para representar o talhão.");
      geometry = polygons[0]!;
    }
    if (geometry.type !== "Polygon" || !Array.isArray(geometry.coordinates)) {
      throw new Error("Use uma lista de pares latitude/longitude ou um GeoJSON Polygon.");
    }
    const ring = geometry.coordinates[0];
    if (!Array.isArray(ring)) throw new Error("O anel externo do polígono não foi encontrado.");
    points = ring;
    geoJsonCoordinates = true;
  }

  if (!Array.isArray(points)) throw new Error("Formato de coordenadas inválido.");
  const coordinates = points.map((point): GeoPoint => {
    if (!Array.isArray(point) || point.length < 2 || !Number.isFinite(Number(point[0])) || !Number.isFinite(Number(point[1]))) {
      throw new Error("Cada vértice deve conter dois números.");
    }
    const first = Number(point[0]);
    const second = Number(point[1]);
    const [latitude, longitude] = geoJsonCoordinates ? [second, first] : [first, second];
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      throw new Error("Latitude deve estar entre -90 e 90 e longitude entre -180 e 180.");
    }
    return [latitude, longitude];
  });
  if (coordinates.length > 1 && coordinates[0][0] === coordinates.at(-1)?.[0] && coordinates[0][1] === coordinates.at(-1)?.[1]) {
    coordinates.pop();
  }
  if (coordinates.length < 3 || coordinates.length > 500) throw new Error("O perímetro precisa ter de 3 a 500 vértices.");
  return coordinates;
}
