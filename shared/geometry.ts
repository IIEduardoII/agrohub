export type GeoPoint = [latitude: number, longitude: number];

const EARTH_RADIUS_METERS = 6_371_008.8;
const DEGREES_TO_RADIANS = Math.PI / 180;

function samePoint(first: GeoPoint, second: GeoPoint) {
  return first[0] === second[0] && first[1] === second[1];
}

function isValidGeoPoint(point: unknown): point is GeoPoint {
  if (!Array.isArray(point) || point.length !== 2) return false;
  const [latitude, longitude] = point;
  return Number.isFinite(latitude) && Number.isFinite(longitude)
    && latitude >= -90 && latitude <= 90
    && longitude >= -180 && longitude <= 180;
}

function orientation(a: [number, number], b: [number, number], c: [number, number]) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment(a: [number, number], b: [number, number], point: [number, number]) {
  return Math.abs(orientation(a, b, point)) < 1e-12
    && point[0] >= Math.min(a[0], b[0]) - 1e-12
    && point[0] <= Math.max(a[0], b[0]) + 1e-12
    && point[1] >= Math.min(a[1], b[1]) - 1e-12
    && point[1] <= Math.max(a[1], b[1]) + 1e-12;
}

function segmentsIntersect(a: [number, number], b: [number, number], c: [number, number], d: [number, number]) {
  const first = orientation(a, b, c);
  const second = orientation(a, b, d);
  const third = orientation(c, d, a);
  const fourth = orientation(c, d, b);
  if (((first > 0 && second < 0) || (first < 0 && second > 0))
    && ((third > 0 && fourth < 0) || (third < 0 && fourth > 0))) return true;
  return (Math.abs(first) < 1e-12 && onSegment(a, b, c))
    || (Math.abs(second) < 1e-12 && onSegment(a, b, d))
    || (Math.abs(third) < 1e-12 && onSegment(c, d, a))
    || (Math.abs(fourth) < 1e-12 && onSegment(c, d, b));
}

function openRing(points: GeoPoint[]) {
  if (points.length > 3 && samePoint(points[0]!, points.at(-1)!)) return points.slice(0, -1);
  return points;
}

function unwrapLongitudes(ring: GeoPoint[]) {
  const longitudes = [ring[0]![1]];
  for (let index = 1; index < ring.length; index += 1) {
    let delta = ring[index]![1] - ring[index - 1]![1];
    if (delta > 180) delta -= 360;
    else if (delta < -180) delta += 360;
    longitudes.push(longitudes[index - 1]! + delta);
  }
  let closingDelta = ring[0]![1] - ring.at(-1)![1];
  if (closingDelta > 180) closingDelta -= 360;
  else if (closingDelta < -180) closingDelta += 360;
  if (Math.abs(longitudes.at(-1)! + closingDelta - longitudes[0]!) > 1e-9) return null;
  return longitudes;
}

/** Converts wrapped map longitudes into one continuous ring for rendering. */
export function unwrapPolygonLongitudes(points: GeoPoint[], referenceLongitude = points[0]?.[1]) {
  if (!Array.isArray(points) || !points.length || !points.every(isValidGeoPoint)) return points;
  const ring = openRing(points);
  const longitudes = unwrapLongitudes(ring);
  if (!longitudes) return ring;
  const offset = referenceLongitude === undefined ? 0 : 360 * Math.round((referenceLongitude - longitudes[0]!) / 360);
  return ring.map(([latitude], index): GeoPoint => [latitude, longitudes[index]! + offset]);
}

/** Wraps a map longitude to the canonical range accepted by the API. */
export function normalizeLongitude(longitude: number) {
  return ((longitude + 180) % 360 + 360) % 360 - 180;
}

/** Returns the vertex-average center while keeping antimeridian rings near ±180°. */
export function polygonCenter(points: GeoPoint[]): GeoPoint {
  if (!Array.isArray(points) || !points.length || !points.every(isValidGeoPoint)) return [0, 0];
  const ring = openRing(points);
  const longitudes = unwrapLongitudes(ring);
  const latitude = ring.reduce((total, point) => total + point[0] / ring.length, 0);
  const longitudeValues = longitudes ?? ring.map(point => point[1]);
  const longitude = longitudeValues.reduce((total, value) => total + value / longitudeValues.length, 0);
  return [latitude, normalizeLongitude(longitude)];
}

/** Checks a geographic ring for enough distinct vertices and self-intersections. */
export function isSimplePolygon(points: GeoPoint[]) {
  if (!Array.isArray(points) || !points.every(isValidGeoPoint)) return false;
  const ring = openRing(points);
  if (ring.length < 3 || new Set(ring.map(point => `${point[0]},${point[1]}`)).size !== ring.length) return false;

  const longitudes = unwrapLongitudes(ring);
  if (!longitudes) return false;
  const meanLatitude = ring.reduce((total, point) => total + point[0] / ring.length, 0) * DEGREES_TO_RADIANS;
  const projected = ring.map(([latitude], index) => [(longitudes[index]! - longitudes[0]!) * Math.cos(meanLatitude), latitude] as [number, number]);
  for (let first = 0; first < projected.length; first += 1) {
    const firstNext = (first + 1) % projected.length;
    for (let second = first + 1; second < projected.length; second += 1) {
      const secondNext = (second + 1) % projected.length;
      if (first === second || firstNext === second || secondNext === first) continue;
      if (segmentsIntersect(projected[first]!, projected[firstNext]!, projected[second]!, projected[secondNext]!)) return false;
    }
  }
  const signedArea = projected.reduce((area, point, index) => {
    const next = projected[(index + 1) % projected.length]!;
    return area + point[0] * next[1] - next[0] * point[1];
  }, 0);
  return Math.abs(signedArea) > 1e-12;
}

/** Approximate geodesic polygon area using a spherical Earth model, returned in hectares. */
export function polygonAreaHectares(points: GeoPoint[]) {
  if (!Array.isArray(points) || !points.every(isValidGeoPoint)) return 0;
  const ring = openRing(points);
  if (ring.length < 3) return 0;
  let sum = 0;
  for (let index = 0; index < ring.length; index += 1) {
    const current = ring[index]!;
    const next = ring[(index + 1) % ring.length]!;
    const latitude1 = current[0] * DEGREES_TO_RADIANS;
    const latitude2 = next[0] * DEGREES_TO_RADIANS;
    let longitudeDelta = (next[1] - current[1]) * DEGREES_TO_RADIANS;
    if (longitudeDelta > Math.PI) longitudeDelta -= Math.PI * 2;
    else if (longitudeDelta < -Math.PI) longitudeDelta += Math.PI * 2;
    sum += longitudeDelta * (2 + Math.sin(latitude1) + Math.sin(latitude2));
  }
  return Math.abs(sum * EARTH_RADIUS_METERS * EARTH_RADIUS_METERS / 2) / 10_000;
}
