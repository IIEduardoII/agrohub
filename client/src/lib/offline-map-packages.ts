import { createContext, useContext, useEffect, useState } from "react";

export type OfflineMapPackage = {
  id: string;
  name: string;
  source: string;
  license: string;
  licenseUrl: string | null;
  attribution: string;
  bounds: [number, number, number, number];
  minZoom: number;
  maxZoom: number;
  format: "png" | "jpg" | "jpeg" | "webp";
  sha256: string;
  bytes: number;
  importedAt: string;
};

export type OfflineMapStorage = {
  availableBytes: number;
  usedBytes: number;
  maxPackageBytes: number;
};

export type OfflineMapUploadProgress = { loadedBytes: number; totalBytes: number; percent: number };

export async function listOfflineMapPackages() {
  const response = await fetch("/api/offline-maps", { credentials: "same-origin", headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? "Pacotes de mapa indisponíveis para esta conta." : "Não foi possível listar os pacotes de mapa locais.");
  return await response.json() as OfflineMapPackage[];
}

export async function getOfflineMapStorage() {
  const response = await fetch("/api/offline-maps/storage", { credentials: "same-origin", headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? "Disponibilidade de armazenamento restrita a gestores." : "Não foi possível estimar o espaço disponível para mapas.");
  return await response.json() as OfflineMapStorage;
}

function encodeUploadDetails(details: { source: string; license: string; licenseUrl: string; attribution: string }) {
  const bytes = new TextEncoder().encode(JSON.stringify(details));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function uploadOfflineMapPackage(
  file: File,
  details: { source: string; license: string; licenseUrl: string; attribution: string },
  signal: AbortSignal,
  onProgress: (progress: OfflineMapUploadProgress) => void,
) {
  return new Promise<OfflineMapPackage>((resolve, reject) => {
    const request = new XMLHttpRequest();
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", abortRequest);
    const finish = (error?: Error, value?: OfflineMapPackage) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(value!);
    };
    const abortRequest = () => request.abort();
    request.open("POST", "/api/offline-maps");
    request.withCredentials = true;
    request.responseType = "json";
    request.setRequestHeader("content-type", "application/vnd.sqlite3");
    request.setRequestHeader("x-agrohub-map-details", encodeUploadDetails(details));
    request.upload.addEventListener("progress", event => {
      const totalBytes = event.lengthComputable ? event.total : file.size;
      onProgress({ loadedBytes: event.loaded, totalBytes, percent: totalBytes > 0 ? Math.min(100, Math.round(event.loaded / totalBytes * 100)) : 0 });
    });
    request.addEventListener("load", () => {
      const result = request.response as OfflineMapPackage | { message?: string } | null;
      if (request.status >= 200 && request.status < 300 && result && "id" in result) finish(undefined, result);
      else finish(new Error(result && "message" in result && result.message ? result.message : "O servidor recusou o pacote MBTiles."));
    }, { once: true });
    request.addEventListener("error", () => finish(new Error("Falha de rede durante o envio do pacote offline.")), { once: true });
    request.addEventListener("abort", () => finish(new DOMException("Envio cancelado.", "AbortError")), { once: true });
    signal.addEventListener("abort", abortRequest, { once: true });
    if (signal.aborted) { abortRequest(); return; }
    request.send(file);
  });
}

// The local demo has synthetic fields and no authenticated package catalog.
export const DemoMapContext = createContext(false);
const emptyCatalog = { packages: [] as OfflineMapPackage[], loaded: true, failed: false };

export function useOfflineMapPackages() {
  const demo = useContext(DemoMapContext);
  const [catalog, setCatalog] = useState({ ...emptyCatalog, loaded: false });
  useEffect(() => {
    if (demo) return;
    let active = true;
    let attempt = 0;
    const refresh = async () => {
      const current = ++attempt;
      try {
        const packages = await listOfflineMapPackages();
        if (active && attempt === current) setCatalog({ packages, loaded: true, failed: false });
      } catch {
        if (active && attempt === current) setCatalog({ packages: [], loaded: false, failed: true });
      }
    };
    void refresh();
    window.addEventListener("online", refresh);
    return () => { active = false; window.removeEventListener("online", refresh); };
  }, [demo]);
  return demo ? emptyCatalog : catalog;
}

export function offlineMapTileUrl(packageId: string) {
  return `/api/offline-maps/${encodeURIComponent(packageId)}/{z}/{x}/{y}`;
}

export function escapeMapAttribution(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function mapPackageAttributionHtml(attribution: string, license: string, licenseUrl: string | null) {
  const escapedAttribution = escapeMapAttribution(attribution);
  if (!licenseUrl) return escapedAttribution;
  try {
    const url = new URL(licenseUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") return escapedAttribution;
    return `${escapedAttribution} · <a href="${escapeMapAttribution(url.href)}" target="_blank" rel="noopener noreferrer">${escapeMapAttribution(license)}</a>`;
  } catch { return escapedAttribution; }
}
