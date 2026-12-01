import { useEffect, useRef, useState } from "react";
import { Check, Download, Map, Trash2 } from "lucide-react";
import { getOfflineMapStorage, listOfflineMapPackages, type OfflineMapPackage, type OfflineMapStorage, type OfflineMapUploadProgress, uploadOfflineMapPackage } from "@/lib/offline-map-packages";

const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

function formatBytes(bytes: number) {
  return bytes >= 1024 * 1024 * 1024 ? `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB` : `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

function formatBounds(bounds: OfflineMapPackage["bounds"]) {
  return bounds.map(value => new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 4 }).format(value)).join(", ");
}

export function OfflineMapPackageManager({ canManage, cloudMode }: { canManage: boolean; cloudMode: boolean }) {
  const [packages, setPackages] = useState<OfflineMapPackage[]>([]);
  const [storage, setStorage] = useState<OfflineMapStorage | null>(null);
  const [loading, setLoading] = useState(true);
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState("");
  const [license, setLicense] = useState("");
  const [licenseUrl, setLicenseUrl] = useState("");
  const [attribution, setAttribution] = useState("");
  const [redistributionConfirmed, setRedistributionConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<OfflineMapUploadProgress | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true);
    setError("");
    try {
      const [catalogResult, storageResult] = await Promise.allSettled([
        listOfflineMapPackages(),
        canManage ? getOfflineMapStorage() : Promise.resolve(null),
      ]);
      if (catalogResult.status === "fulfilled") setPackages(catalogResult.value);
      else setError(catalogResult.reason instanceof Error ? catalogResult.reason.message : "Não foi possível ler o catálogo local de mapas.");
      if (storageResult.status === "fulfilled") setStorage(storageResult.value);
      else {
        setStorage(null);
        setError(storageResult.reason instanceof Error ? storageResult.reason.message : "Não foi possível estimar o espaço para mapas.");
      }
    } finally { setLoading(false); }
  };

  useEffect(() => {
    if (cloudMode) { setLoading(false); return; }
    void refresh();
  }, [cloudMode, canManage]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setError(""); setMessage("");
    if (!file) { setError("Escolha um arquivo MBTiles raster."); return; }
    if (file.size === 0 || file.size > MAX_UPLOAD_BYTES) { setError("O arquivo precisa ter até 512 MiB."); return; }
    if (storage && file.size > storage.availableBytes) { setError("O arquivo excede o espaço livre aproximado do volume local."); return; }
    if (!redistributionConfirmed) { setError("Confirme que a licença permite armazenar e usar este pacote offline."); return; }
    setUploading(true);
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setUploadProgress({ loadedBytes: 0, totalBytes: file.size, percent: 0 });
    try {
      await uploadOfflineMapPackage(file, { source, license, licenseUrl, attribution }, controller.signal, setUploadProgress);
      setFile(null); setSource(""); setLicense(""); setLicenseUrl(""); setAttribution(""); setRedistributionConfirmed(false);
      setMessage("Pacote verificado e armazenado neste workspace. Ele já pode ser usado como fundo dos mapas locais.");
      await refresh();
    } catch (cause) {
      if (controller.signal.aborted) setMessage("Envio cancelado. Pacotes já armazenados não foram alterados.");
      else setError(cause instanceof Error ? cause.message : "Falha ao importar o pacote offline.");
    } finally { uploadAbortRef.current = null; setUploading(false); }
  };

  const removePackage = async (item: OfflineMapPackage) => {
    if (!window.confirm(`Remover o pacote “${item.name}” deste workspace? O arquivo MBTiles local será apagado; polígonos e registros de campo não serão alterados.`)) return;
    setError(""); setMessage(""); setRemovingId(item.id);
    try {
      const response = await fetch(`/api/offline-maps/${encodeURIComponent(item.id)}`, { method: "DELETE", credentials: "same-origin" });
      if (!response.ok) throw new Error("Não foi possível remover este pacote de mapas.");
      setMessage(`Pacote “${item.name}” removido. Os registros e perímetros permanecem intactos.`);
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao remover o pacote offline."); }
    finally { setRemovingId(null); }
  };

  return <section className="panel" style={{ gridColumn: "1/-1" }}>
    <div className="panel-heading"><div><h2 className="panel-title">Pacotes de mapa offline</h2><div className="panel-note">MBTiles raster armazenado no volume local; nenhum tile é buscado em provedores externos. O pacote mais recente fica ativo.</div></div><Map size={17} color="#6f9078" /></div>
    {cloudMode && <p className="panel-note">Gerenciamento desativado no Preview; nenhum pacote será enviado para cloud.</p>}
    {!cloudMode && canManage && <form className="form-grid" style={{ marginTop: 8 }} onSubmit={event => void submit(event)}>
      <label className="form-field full"><span className="form-label">Arquivo MBTiles raster *</span><input className="input-field" type="file" required accept=".mbtiles,application/vnd.sqlite3" aria-label="Selecionar pacote MBTiles raster para mapa offline" disabled={uploading} onChange={event => { setFile(event.target.files?.[0] ?? null); setError(""); }} /><span className="panel-note">PNG, JPEG ou WebP · máximo 512 MiB · {file ? `${file.name} · ${formatBytes(file.size)}` : "nenhum arquivo selecionado"}. PBF vetorial ainda não é compatível.</span></label>
      <label className="form-field"><span className="form-label">Fonte dos dados *</span><input className="input-field" required maxLength={300} value={source} onChange={event => setSource(event.target.value)} placeholder="Ex.: IBGE, Geofabrik, Natural Earth" /></label>
      <label className="form-field"><span className="form-label">Licença *</span><input className="input-field" required maxLength={120} value={license} onChange={event => setLicense(event.target.value)} placeholder="Ex.: CC0 1.0, ODbL 1.0" /></label>
      <details className="form-field full optional-fields"><summary>Opcionais · link da licença</summary><label className="form-field full" style={{ marginTop: 10 }}><span className="form-label">Link do texto da licença</span><input className="input-field" type="url" maxLength={1000} value={licenseUrl} onChange={event => setLicenseUrl(event.target.value)} placeholder="https://…" /></label></details>
      <label className="form-field full"><span className="form-label">Atribuição exigida pela fonte *</span><input className="input-field" required maxLength={500} value={attribution} onChange={event => setAttribution(event.target.value)} placeholder="Texto que deve aparecer junto ao mapa" /></label>
      <label className="form-field full" style={{ display: "flex", alignItems: "flex-start", gap: 8 }}><input type="checkbox" required checked={redistributionConfirmed} onChange={event => setRedistributionConfirmed(event.target.checked)} /><span className="panel-note">Confirmo que a licença e os termos da fonte permitem armazenar, exibir offline e redistribuir este pacote neste AgroHub. *</span></label>
      <div className="form-field full" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}><button className="button" type="submit" disabled={uploading || !redistributionConfirmed || !file || Boolean(storage && file.size > storage.availableBytes)}><Download size={14} /> {uploading ? `Enviando ${uploadProgress?.percent ?? 0}%…` : "Importar pacote local"}</button>{uploading && <button className="button secondary small" type="button" aria-label="Cancelar envio do pacote de mapa" onClick={() => uploadAbortRef.current?.abort()}>Cancelar envio</button>}</div>
      {uploading && uploadProgress && <div className="form-field full" aria-live="polite"><progress aria-label="Progresso do envio do pacote de mapa" value={uploadProgress.loadedBytes} max={uploadProgress.totalBytes} style={{ width: "100%" }} /><span className="panel-note">{formatBytes(uploadProgress.loadedBytes)} de {formatBytes(uploadProgress.totalBytes)} enviados · {uploadProgress.percent}%</span></div>}
    </form>}
    {error && <div className="auth-error" role="alert" style={{ marginTop: 10 }}>{error}</div>}
    {message && <div className="sync-tag done" role="status" style={{ display: "block", marginTop: 10, padding: 10 }}>{message}</div>}
    <div className="field-list" style={{ marginTop: 12 }}>
      {storage && <p className="panel-note">Espaço neste volume · usado por pacotes: {formatBytes(storage.usedBytes)} · livre aproximado: {formatBytes(storage.availableBytes)} · limite por pacote: {formatBytes(storage.maxPackageBytes)}. O espaço livre é uma estimativa do filesystem compartilhado e pode mudar por outros processos.</p>}
      {!loading && canManage && !storage && <p className="panel-note" role="status">Estimativa de espaço indisponível. O servidor recusará o upload se faltar espaço.</p>}
      {loading ? <p className="panel-note">Lendo o catálogo local…</p> : packages.length === 0 ? <p className="panel-note">Nenhum pacote raster importado. Os limites dos talhões continuam disponíveis sem imagem de fundo.</p> : packages.map((item, index) => <div className="metric-row" key={item.id} style={{ alignItems: "flex-start", gap: 10 }}><div style={{ flex: 1 }}><strong>{item.name}{index === 0 && <span className="sync-tag done" style={{ marginLeft: 8 }}>ATIVO</span>}</strong><div className="panel-note">{item.source} · {item.license}{item.licenseUrl ? ` · ${item.licenseUrl}` : ""}</div><div className="panel-note">Atribuição: {item.attribution}</div><div className="panel-note">Cobertura [oeste, sul, leste, norte]: {formatBounds(item.bounds)} · zoom {item.minZoom}–{item.maxZoom} · {item.format.toUpperCase()} · {formatBytes(item.bytes)}</div><div className="panel-note">SHA-256: {item.sha256}</div></div>{canManage && !cloudMode && <button className="button danger small" type="button" aria-label={`Remover pacote ${item.name}`} onClick={() => void removePackage(item)} disabled={removingId === item.id}>{removingId === item.id ? "Removendo…" : <><Trash2 size={13} /> Remover</>}</button>}</div>)}
    </div>
    <p className="panel-note" style={{ marginTop: 10 }}>A atribuição é verificada contra o metadado MBTiles quando ele existe. A licença/origem é declarada pelo importador e não é verificada automaticamente; confirme a permissão antes de importar. Tiles raster externos não são usados como fallback.</p>
  </section>;
}
