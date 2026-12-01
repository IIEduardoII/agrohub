import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { escapeMapAttribution, mapPackageAttributionHtml, offlineMapTileUrl } from "./offline-map-packages";

const farmMap = readFileSync(new URL("../components/FarmMap.tsx", import.meta.url), "utf8");
const boundaryEditor = readFileSync(new URL("../components/FieldBoundaryEditor.tsx", import.meta.url), "utf8");
const packageManager = readFileSync(new URL("../components/OfflineMapPackageManager.tsx", import.meta.url), "utf8");

describe("offline map layers", () => {
  it("uses the online OpenStreetMap fallback only after confirming the local catalog is empty", () => {
    for (const source of [farmMap, boundaryEditor]) {
      expect(source).toContain("agro-map--offline");
      expect(source).toContain("offlineMapTileUrl(activePackage.id)");
      expect(source).toContain('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
      expect(source).toContain("packageCatalogLoaded");
    }
  });

  it("uses a same-origin local package layer and discloses online tiles", () => {
    expect(farmMap).toContain("offlineMapTileUrl(activePackage.id)");
    expect(boundaryEditor).toContain("offlineMapTileUrl(activePackage.id)");
    expect(farmMap).toContain("OpenStreetMap");
    expect(farmMap).toContain("A área visível é enviada ao serviço");
    expect(boundaryEditor).toContain("agro-map--offline");
  });

  it("labels the MBTiles file picker and delete action for keyboard and assistive technology", () => {
    expect(packageManager).toContain('aria-label="Selecionar pacote MBTiles raster para mapa offline"');
    expect(packageManager).toContain('aria-label={`Remover pacote ${item.name}`}');
    expect(packageManager).toContain("disabled={uploading || !redistributionConfirmed || !file || Boolean(storage && file.size > storage.availableBytes)}");
    expect(packageManager).toContain("livre aproximado:");
    expect(packageManager).toContain("excede o espaço livre aproximado");
    expect(packageManager).toContain("uploadAbortRef.current?.abort()");
    expect(packageManager).toContain('aria-label="Progresso do envio do pacote de mapa"');
  });

  it("keeps the optional license link in a closed Opcionais disclosure", () => {
    expect(packageManager).toContain('<details className="form-field full optional-fields"><summary>Opcionais · link da licença</summary><label');
    expect(packageManager).toContain('<span className="form-label">Link do texto da licença</span>');
  });

  it("builds a same-origin tile URL and escapes package attribution before Leaflet renders it", () => {
    expect(offlineMapTileUrl("pack-1")).toBe("/api/offline-maps/pack-1/{z}/{x}/{y}");
    expect(escapeMapAttribution('<img src=x onerror="alert(1)"> & fonte')).toBe("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; fonte");
  });

  it("links map attribution to an HTTP license page without accepting unsafe URL schemes", () => {
    expect(mapPackageAttributionHtml("© Fonte <b>local</b>", "CC0 & termos", "https://example.test/license?a=1&b=2"))
      .toBe("© Fonte &lt;b&gt;local&lt;/b&gt; · <a href=\"https://example.test/license?a=1&amp;b=2\" target=\"_blank\" rel=\"noopener noreferrer\">CC0 &amp; termos</a>");
    expect(mapPackageAttributionHtml("Fonte", "CC0", "javascript:alert(1)")).toBe("Fonte");
  });

  it("keeps storage estimates on the authenticated same-origin API", () => {
    expect(readFileSync(new URL("./offline-map-packages.ts", import.meta.url), "utf8")).toContain('fetch("/api/offline-maps/storage"');
  });
});
