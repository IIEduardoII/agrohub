import { useEffect, useRef } from "react";
import L from "leaflet";
import type { Field } from "@/lib/agrohub-data";
import { farmCenterDefault, STATUS_COLOR, STATUS_LABEL } from "@/lib/agrohub-data";
import { mapPackageAttributionHtml, offlineMapTileUrl, useOfflineMapPackages } from "@/lib/offline-map-packages";
import { polygonAreaHectares, type GeoPoint, unwrapPolygonLongitudes } from "@shared/geometry";

export function FarmMap({ fields, farmBoundary = null, className = "", selectedFieldId = null }: { fields: Field[]; farmBoundary?: GeoPoint[] | null; className?: string; selectedFieldId?: string | null }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const { packages, loaded: packageCatalogLoaded, failed } = useOfflineMapPackages();
  const activePackage = packages[0];
  const lastBounds = useRef("");
  const boundedFields = fields.filter(field => field.boundary.length >= 3);

  useEffect(() => {
    if (!containerRef.current) return;
    const map = L.map(containerRef.current, { scrollWheelZoom: true }).setView(farmCenterDefault, 14);
    const mapContainer = containerRef.current;
    mapContainer.setAttribute("role", "region");
    mapContainer.setAttribute("aria-label", "Mapa de talhões");
    mapContainer.setAttribute("aria-describedby", "farm-map-description");
    const zoomIn = mapContainer.querySelector<HTMLAnchorElement>(".leaflet-control-zoom-in");
    zoomIn?.setAttribute("aria-label", "Aproximar mapa");
    if (zoomIn) zoomIn.title = "Aproximar mapa";
    const zoomOut = mapContainer.querySelector<HTMLAnchorElement>(".leaflet-control-zoom-out");
    zoomOut?.setAttribute("aria-label", "Afastar mapa");
    if (zoomOut) zoomOut.title = "Afastar mapa";
    mapRef.current = map;
    const observer = new ResizeObserver(() => map.invalidateSize({ pan: false }));
    observer.observe(mapContainer);
    lastBounds.current = "";
    return () => {
      observer.disconnect();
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
    const polygons = L.featureGroup();
    const longitudeAnchor = farmBoundary?.[0]?.[1] ?? boundedFields[0]?.boundary[0]?.[1];
    if (farmBoundary && farmBoundary.length >= 3) {
      const tooltip = document.createElement("span");
      const name = document.createElement("strong");
      name.textContent = "Limite da fazenda";
      tooltip.append(name, document.createElement("br"), document.createTextNode(`≈ ${polygonAreaHectares(farmBoundary).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} ha`));
      L.polygon(unwrapPolygonLongitudes(farmBoundary, longitudeAnchor), { color: "#246b45", fillColor: "#78a942", fillOpacity: 0.04, weight: 2, dashArray: "9 6" })
        .bindTooltip(tooltip, { sticky: true, direction: "center", className: "field-tooltip" }).addTo(polygons);
    }
    for (const field of boundedFields) {
      const color = STATUS_COLOR[field.status];
      const tooltip = document.createElement("span");
      const name = document.createElement("strong");
      name.textContent = field.name;
      tooltip.append(name, document.createElement("br"), document.createTextNode(`${field.area.toFixed(1)} ha · ${STATUS_LABEL[field.status]}`));
      L.polygon(unwrapPolygonLongitudes(field.boundary, longitudeAnchor), {
        color,
        fillColor: color,
        fillOpacity: field.status === "unvisited" ? 0.1 : 0.26,
        weight: 2.5,
        dashArray: field.status === "unvisited" ? "7 7" : undefined,
      }).bindTooltip(tooltip, { sticky: true, direction: "center", className: "field-tooltip" }).addTo(polygons);
    }
    polygons.addTo(map);
    const fieldBounds = L.featureGroup(polygons.getLayers().filter(layer => layer instanceof L.Polygon && layer !== undefined));
    const bounds = fieldBounds.getBounds();
    const boundsKey = bounds.isValid() ? bounds.toBBoxString() : "";
    if (selectedFieldId) {
      const selected = boundedFields.find(field => field.id === selectedFieldId);
      if (selected) map.fitBounds(L.latLngBounds(unwrapPolygonLongitudes(selected.boundary, longitudeAnchor)), { padding: [40, 40], maxZoom: 16, animate: false });
    } else if (boundsKey && boundsKey !== lastBounds.current) map.fitBounds(bounds.pad(0.28), { maxZoom: boundedFields.length === 1 ? 15 : undefined, animate: false });
    else if (!bounds.isValid() && farmBoundary && farmBoundary.length >= 3 && lastBounds.current === "") map.fitBounds(L.latLngBounds(unwrapPolygonLongitudes(farmBoundary)), { padding: [36, 36], maxZoom: 14, animate: false });
    lastBounds.current = boundsKey;
    return () => { map.removeLayer(polygons); };
  }, [boundedFields, farmBoundary, selectedFieldId]);

  return (
    <div className={`farm-map ${className}`}>
      <div id="farm-map-description" className="map-attribution-note">{activePackage ? "Este mapa usa o pacote cartográfico local deste workspace." : packageCatalogLoaded ? "Sem pacote local, o mapa carrega tiles online do OpenStreetMap. A área visível é enviada ao serviço; a base não funciona offline. Limites e polígonos permanecem no AgroHub." : failed ? "Não foi possível consultar o catálogo. Reconecte-se ou recarregue para tentar novamente." : "Carregando os pacotes cartográficos locais; o mapa externo só será consultado se o catálogo confirmar que nenhum pacote está disponível."} Os nomes e condições dos talhões também aparecem na lista abaixo.</div>
      <button className="button small secondary" type="button" style={{ margin: "8px 0" }} onClick={() => { const map = mapRef.current; if (!map) return; const bounds = L.latLngBounds(boundedFields.flatMap(field => unwrapPolygonLongitudes(field.boundary))); if (bounds.isValid()) map.fitBounds(bounds.pad(0.28), { maxZoom: boundedFields.length === 1 ? 15 : undefined }); else if (farmBoundary?.length) map.fitBounds(L.latLngBounds(unwrapPolygonLongitudes(farmBoundary)), { maxZoom: 14 }); }}>Ver fazenda</button>
      <div ref={containerRef} className="farm-map__canvas agro-map--offline" />
    </div>
  );
}
