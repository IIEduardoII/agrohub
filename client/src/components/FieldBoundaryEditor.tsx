import { useEffect, useRef } from "react";
import L from "leaflet";
import { normalizeLongitude, unwrapPolygonLongitudes, type GeoPoint } from "@shared/geometry";
import { mapPackageAttributionHtml, offlineMapTileUrl, useOfflineMapPackages } from "@/lib/offline-map-packages";

export function FieldBoundaryEditor({ points, center, onAdd, label, descriptionId }: {
  points: GeoPoint[];
  center: GeoPoint;
  onAdd: (coordinate: GeoPoint) => void;
  label: string;
  descriptionId: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const { packages, loaded: packageCatalogLoaded } = useOfflineMapPackages();
  const activePackage = packages[0];
  const initialView = useRef({ center, zoom: points.length ? 14 : 5 });

  useEffect(() => {
    if (!containerRef.current) return;
    const map = L.map(containerRef.current, { scrollWheelZoom: true })
      .setView(initialView.current.center, initialView.current.zoom);
    const zoomIn = containerRef.current.querySelector<HTMLAnchorElement>(".leaflet-control-zoom-in");
    zoomIn?.setAttribute("aria-label", "Aproximar mapa");
    if (zoomIn) zoomIn.title = "Aproximar mapa";
    const zoomOut = containerRef.current.querySelector<HTMLAnchorElement>(".leaflet-control-zoom-out");
    zoomOut?.setAttribute("aria-label", "Afastar mapa");
    if (zoomOut) zoomOut.title = "Afastar mapa";
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || (!activePackage && !packageCatalogLoaded)) return;
    if (activePackage) {
      const layer = L.tileLayer(offlineMapTileUrl(activePackage.id), {
        attribution: mapPackageAttributionHtml(activePackage.attribution, activePackage.license, activePackage.licenseUrl),
        minZoom: activePackage.minZoom,
        maxZoom: activePackage.maxZoom,
        maxNativeZoom: activePackage.maxZoom,
      }).addTo(map);
      return () => { map.removeLayer(layer); };
    }
    const osmLayer = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>',
      maxZoom: 19,
    }).addTo(map);
    return () => { map.removeLayer(osmLayer); };
  }, [activePackage, packageCatalogLoaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const handleClick = (event: L.LeafletMouseEvent) => onAdd([event.latlng.lat, normalizeLongitude(event.latlng.lng)]);
    map.on("click", handleClick);
    return () => { map.off("click", handleClick); };
  }, [onAdd]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setView(center, Math.max(map.getZoom(), 14), { animate: false });
  }, [center]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const geometry = L.layerGroup();
    const displayPoints = unwrapPolygonLongitudes(points);
    if (displayPoints.length >= 3) {
      L.polygon(displayPoints, { color: "#246b45", fillColor: "#65a46c", fillOpacity: 0.2, weight: 2 }).addTo(geometry);
    } else if (displayPoints.length >= 2) {
      L.polyline(displayPoints, { color: "#246b45", weight: 2 }).addTo(geometry);
    }
    for (const point of displayPoints) {
      L.circleMarker(point, { radius: 5, color: "#fff", weight: 2, fillColor: "#246b45", fillOpacity: 1 }).addTo(geometry);
    }
    geometry.addTo(map);
    return () => { map.removeLayer(geometry); };
  }, [points]);

  return (
    <div style={{ height: 245, width: "100%", overflow: "hidden", borderRadius: 9, border: "1px solid #dbe4d7" }}>
      <div ref={containerRef} className="agro-map--offline" role="region" aria-label={label} aria-describedby={descriptionId} style={{ height: "100%", width: "100%" }} />
    </div>
  );
}
