import fs from "node:fs";
import path from "node:path";
import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";
import type { Feature, MultiPolygon, Polygon } from "geojson";

export type BoundaryFeature = Feature<Polygon | MultiPolygon>;

function loadNabarohBoundary(): BoundaryFeature {
  const boundaryPath = path.resolve(import.meta.dirname, "../data/nabaroh-boundary.geojson");
  const raw: unknown = JSON.parse(fs.readFileSync(boundaryPath, "utf8"));
  if (
    typeof raw !== "object" ||
    raw === null ||
    !("type" in raw) ||
    raw.type !== "Feature" ||
    !("geometry" in raw) ||
    typeof raw.geometry !== "object" ||
    raw.geometry === null ||
    !("type" in raw.geometry) ||
    (raw.geometry.type !== "Polygon" && raw.geometry.type !== "MultiPolygon")
  ) {
    throw new Error(`Invalid GeoJSON boundary file at ${boundaryPath}`);
  }
  return raw as BoundaryFeature;
}

function computeBbox(feature: BoundaryFeature): [number, number, number, number] {
  const rings =
    feature.geometry.type === "Polygon"
      ? feature.geometry.coordinates
      : feature.geometry.coordinates.flat();
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const ring of rings) {
    for (const [lng, lat] of ring) {
      if (lng < minLng) minLng = lng;
      if (lat < minLat) minLat = lat;
      if (lng > maxLng) maxLng = lng;
      if (lat > maxLat) maxLat = lat;
    }
  }
  return [minLng, minLat, maxLng, maxLat];
}

const nabarohBoundary = loadNabarohBoundary();
const [minLng, minLat, maxLng, maxLat] = computeBbox(nabarohBoundary);

/** Returns true when `(lat, lng)` falls inside or on the boundary of Markaz Nabaroh. */
export function isPointInNabaroh(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lng < minLng || lng > maxLng || lat < minLat || lat > maxLat) return false;
  // GeoJSON positions are [longitude, latitude].
  return booleanPointInPolygon([lng, lat], nabarohBoundary);
}

/** Returns the cached GeoJSON boundary feature for Markaz Nabaroh. */
export function getNabarohBoundary(): BoundaryFeature {
  return nabarohBoundary;
}
