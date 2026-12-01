import { DemoMapContext } from "@/lib/offline-map-packages";
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import {
  Activity, AlertTriangle, Archive, ArrowDownRight, ArrowUpRight, BarChart3, BookOpen, CalendarDays, CircleDollarSign,
  Camera, Check, CheckCircle2, ChevronDown, ChevronRight, CircleHelp, ClipboardList,
  Clock3, CloudUpload, Download, FileText, FlaskConical, Flower2, Gauge, ImagePlus,
  LayoutDashboard, Leaf, LoaderCircle, LockKeyhole, LogOut, Map, MapPin, MoreHorizontal, Moon,
  Plus, RefreshCw, RotateCcw, Search, Send, ShieldCheck, Sprout, Tractor, Upload, Users, Wifi,
  WifiOff, X, LocateFixed, Mail, Sun,
} from "lucide-react";
import { FarmMap } from "@/components/FarmMap";
import { AssistantPhotoControls, PHOTO_ANALYSIS_UNAVAILABLE } from "@/components/AssistantPhotoControls";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTheme, type ThemePreference } from "@/contexts/ThemeContext";
import { FieldBoundaryEditor } from "@/components/FieldBoundaryEditor";
import { OfflineMapPackageManager } from "@/components/OfflineMapPackageManager";
import { parseBoundaryImport } from "@shared/boundary-import";
import { isSimplePolygon, polygonAreaHectares, polygonCenter, type GeoPoint } from "@shared/geometry";
import { trpc } from "@/lib/trpc";
import { cloudDataEnabled, supabaseBrowser } from "@/lib/supabase-browser";
import { compressImage } from "@/lib/image-optimizer";
import {
  DEMO_STATE, EMPTY_STATE, STATUS_COLOR, STATUS_LABEL, applyOccurrenceDocumentReplacement, deriveAgroState, fieldById, loadFarmState,
  saveFarmState, clearFarmState, severityColor, moveToLocalTrash, restoreFromLocalTrash, purgeExpiredLocalTrash, photoIdFromSource, offlinePhotoSource, cacheOccurrencePhotosOffline, applyLocalPhotoTrash, applyLocalDocumentTrash,
  setupOfflineFarmAccess, unlockOfflineFarmAccess, getOfflineFarmAccess, lockOfflineFarmAccess,
  validateOfflineFarmAccess, setOfflineFarmValidity, clearOfflineFarmCache,
  loadFarmAccess, saveFarmAccess,
  retryConflictedFieldWithNewId, reassignConflictedOccurrenceField, stageFieldBoundaryUpdate, resolveFieldBoundaryConflict,
  type LocalTrashEntry,
  type AgroState, type Field, type FieldStatus, type FinanceEntry, type Observation, type OccurrenceDocument, type ReferenceItem, mergeServerRecords,
  type Severity, type Treatment, type Season, type Harvest, type Task, type TaskRepeatRule,
} from "@/lib/agrohub-data";
import { cachedFarmAccess, canReadFarmTrash, readableFarmState, restrictToAssignedFields, type FarmAccessScope, type FarmAccessSnapshot } from "@/lib/farm-access";
import { calculateFinanceSummary } from "@shared/finance";
import { calculateFinanceReport, isReportRangeValid, isWithinReportPeriod, reportDayKey } from "@shared/finance-report";
import { buildFinanceReportCsvRows } from "@shared/finance-report-csv";
import { buildOccurrenceReportCsvRows, buildOperationsReportCsvRows, buildProductionReportCsvRows, describeReportSource } from "@shared/report-csv";
import { calculateHarvestSummary } from "@shared/harvest";
import { isDateWithinSeasonPeriod } from "@shared/season-period";
import { calculateProductionReport, type ProductionReport } from "@shared/production-report";
import { calculateOperationsReport, type OperationsReport } from "@shared/operations-report";
import { getOccurrenceDocumentHref, listOccurrenceDocuments, mergeOccurrenceDocumentData, searchOccurrenceDocuments } from "@/lib/occurrence-document-library";
import { getFieldDetailRecords, getFieldDetailTabs, type FieldDetailTab } from "@/lib/field-detail";
import { serializeCsvRows } from "@shared/csv";
import { REMOTE_AI_DISABLED_MESSAGE, REMOTE_AI_ENABLED, REMOTE_VISION_DISABLED_MESSAGE } from "@shared/ai-policy";
import { getDemoAgroAssistantResponse } from "@shared/agro-assistant-demo";
import { AGRO_CAPABILITIES, AGRO_CAPABILITY_LABELS, DEFAULT_USER_CAPABILITIES, type AgroCapability } from "@shared/permissions";
import { generateTaskDueDates } from "@shared/tasks";
import { TRASH_RETENTION_MS, type TrashEntry } from "@shared/trash";
import { canPromptPwaInstall, getPwaInstallInstructions, isPwaInstalled, requestPwaInstall, subscribeToPwaInstall, supportsNativePwaInstall } from "@/lib/pwa-install";
import { DEFAULT_OFFLINE_VALIDITY_DAYS, isOfflineVaultExpired, OFFLINE_VALIDITY_OPTIONS, validateOfflinePin } from "@/lib/offline-vault";

const NAV = [
  { path: "/", label: "Visão geral", mobileLabel: "Início", icon: LayoutDashboard },
  { path: "/talhoes", label: "Talhões", mobileLabel: "Mapa", icon: Map },
  { path: "/ocorrencias", label: "Ocorrências", mobileLabel: "Campo", icon: ClipboardList },
  { path: "/manejos", label: "Manejos", icon: FlaskConical },
  { path: "/tarefas", label: "Tarefas", icon: CheckCircle2 },
  { path: "/financeiro", label: "Financeiro", mobileLabel: "Financeiro", icon: CircleDollarSign },
  { path: "/safras", label: "Safras", icon: Tractor },
  { path: "/biblioteca", label: "Biblioteca", icon: BookOpen },
  { path: "/assistente", label: "Assistente técnico", mobileLabel: "IA", icon: Flower2 },
  { path: "/relatorios", label: "Relatórios", icon: BarChart3 },
  { path: "/administracao", label: "Administração", icon: Users },
  { path: "/lixeira", label: "Lixeira", icon: Archive },
];
type LocalBackupRestoreGroups = { database: boolean; media: boolean };
type LocalBackupRestoreRequest = { id: string; groups: LocalBackupRestoreGroups; scope: string };
type LocalAgroUser = { id: string; name: string; email: string; role: "owner" | "admin" | "user"; farmId: string | null; workspaceId?: string | null };

function farmScopeKey(user: LocalAgroUser | null, demoMode: boolean) {
  return demoMode ? "demo" : user ? (user.workspaceId && user.farmId && user.workspaceId !== user.farmId ? `${user.id}_${user.farmId}` : user.id) : "guest";
}

const fmtDate = (value?: string | null) => value ? new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value)) : "Sem registro";
const fmtDay = (value?: string | null) => value ? new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short" }).format(new Date(value)) : "—";
const cx = (...classes: (string | false | null | undefined)[]) => classes.filter(Boolean).join(" ");
const isFieldCreateConflict = (message: string) => /Este talhão está na lixeira e não pode ser reutilizado|Este identificador pertence a outra fazenda|UUID já está associado a outro conteúdo/i.test(message);
const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const INVALID_OCCURRENCE_FIELD_ID = "O talhão vinculado a esta vistoria tem um identificador inválido. Selecione o talhão correto para reenviar; os dados e as fotos locais foram preservados.";

function FileInputButton({ label, accessibleName, icon, accept, capture, multiple = false, disabled = false, onChange }: {
  label: string;
  accessibleName: string;
  icon: React.ReactNode;
  accept: string;
  capture?: React.InputHTMLAttributes<HTMLInputElement>["capture"];
  multiple?: boolean;
  disabled?: boolean;
  onChange: React.ChangeEventHandler<HTMLInputElement>;
}) {
  return <label className={cx("button", "secondary", "small", "file-input-control", disabled && "is-disabled")} style={{ width: "fit-content" }} aria-disabled={disabled || undefined}>
    {icon} {label}
    <input className="sr-only" type="file" accept={accept} aria-label={accessibleName} capture={capture} multiple={multiple} disabled={disabled} onChange={onChange} />
  </label>;
}
type TrashDisplayEntry = TrashEntry & { pending?: boolean };

export default function Home() {
  const [location, setLocation] = useLocation();
  const { theme, preference, setPreference } = useTheme();
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();
  const [demoMode, setDemoMode] = useState(() => typeof window !== "undefined" && sessionStorage.getItem("agrohub-demo") === "1");
  const cloudMeQuery = useQuery({ queryKey: ["supabase", "profile"], queryFn: () => supabaseBrowser.currentProfile(), enabled: cloudDataEnabled, retry: false });
  const cloudFieldsQuery = useQuery({ queryKey: ["supabase", "fields"], queryFn: () => supabaseBrowser.listFields(), enabled: Boolean(cloudDataEnabled && cloudMeQuery.data && !demoMode), retry: false });
  const cloudOccurrencesQuery = useQuery({ queryKey: ["supabase", "occurrences"], queryFn: () => supabaseBrowser.listOccurrences(), enabled: Boolean(cloudDataEnabled && cloudMeQuery.data && !demoMode), retry: false });
  const meQuery = trpc.agroAuth.me.useQuery(undefined, { enabled: !cloudDataEnabled, retry: false });
  const statusQuery = trpc.agroAuth.status.useQuery(undefined, { enabled: !cloudDataEnabled, retry: false, staleTime: 30_000 });
  const verificationAttempted = useRef(false);
  const [verificationError, setVerificationError] = useState("");
  const [invitationToken, setInvitationToken] = useState("");
  const [passwordResetToken, setPasswordResetToken] = useState("");
  useEffect(() => {
    if (cloudDataEnabled || verificationAttempted.current) return;
    const params = new URLSearchParams(window.location.hash.slice(1));
    const invite = params.get("acceptInvite");
    if (invite) {
      verificationAttempted.current = true;
      sessionStorage.removeItem("agrohub-demo");
      setDemoMode(false);
      window.history.replaceState({}, "", window.location.pathname + window.location.search);
      setInvitationToken(invite);
      return;
    }
    const resetToken = params.get("resetPassword");
    if (resetToken) {
      verificationAttempted.current = true;
      sessionStorage.removeItem("agrohub-demo");
      setDemoMode(false);
      window.history.replaceState({}, "", window.location.pathname + window.location.search);
      setPasswordResetToken(resetToken);
      return;
    }
    const token = params.get("verifyEmail");
    if (!token) return;
    verificationAttempted.current = true;
    void utils.client.agroAuth.verifyEmail.mutate({ token }).then(async () => {
      window.history.replaceState({}, "", window.location.pathname + window.location.search);
      await Promise.all([utils.agroAuth.me.invalidate(), utils.agroAuth.status.invalidate(), utils.workspace.current.invalidate()]);
      setToast("E-mail confirmado. Sua propriedade AgroHub está ativa.");
    }).catch(cause => {
      window.history.replaceState({}, "", window.location.pathname + window.location.search);
      setVerificationError(cause instanceof Error ? cause.message : "Não foi possível confirmar o e-mail.");
    });
  }, [cloudDataEnabled, utils]);
  const [cachedUser, setCachedUser] = useState<LocalAgroUser | null>(() => {
    try { return JSON.parse(localStorage.getItem("agrohub-local-profile") ?? "null") as LocalAgroUser | null; } catch { return null; }
  });
  const [cloudCachedUser, setCloudCachedUser] = useState<LocalAgroUser | null>(() => {
    try { return JSON.parse(localStorage.getItem("agrohub-cloud-profile") ?? "null") as LocalAgroUser | null; } catch { return null; }
  });
  const cloudUser = useMemo(() => {
    if (cloudMeQuery.data) return {
      id: cloudMeQuery.data.id, name: cloudMeQuery.data.name, email: cloudMeQuery.data.email,
      role: cloudMeQuery.data.role, farmId: cloudMeQuery.data.farm_id,
    } as LocalAgroUser;
    return cloudCachedUser;
  }, [cloudMeQuery.data, cloudCachedUser]);
  const [online, setOnline] = useState(() => typeof navigator === "undefined" ? true : navigator.onLine);
  const [unlockedScopeKey, setUnlockedScopeKey] = useState<string | null>(null);
  const [sessionRevalidatePending, setSessionRevalidatePending] = useState(false);
  const [sessionRevalidateFailed, setSessionRevalidateFailed] = useState(false);
  const verifiedUser = cloudDataEnabled ? (cloudMeQuery.data ? cloudUser : null) : meQuery.data ?? null;
  const cachedIdentity = cloudDataEnabled ? cloudCachedUser : cachedUser;
  const vaultIdentity = online ? verifiedUser : cachedIdentity ?? verifiedUser;
  const scopeKey = farmScopeKey(online ? verifiedUser ?? cachedIdentity : cachedIdentity ?? verifiedUser, demoMode);
  const offlineUnlocked = unlockedScopeKey === scopeKey;
  const user = demoMode ? null : online
    ? (sessionRevalidatePending || !offlineUnlocked ? null : verifiedUser)
    : (offlineUnlocked ? cachedIdentity ?? verifiedUser : null);
  const capabilityScope = useMemo<FarmAccessScope | undefined>(() => {
    if (!user?.workspaceId || !user.farmId || cloudDataEnabled) return undefined;
    return { userId: user.id, workspaceId: user.workspaceId, farmId: user.farmId, role: user.role };
  }, [user?.id, user?.workspaceId, user?.farmId, user?.role, cloudDataEnabled]);
  const [cachedAccess, setCachedAccess] = useState<FarmAccessSnapshot | null>(null);
  const [accessStorageError, setAccessStorageError] = useState(false);
  const farmAccessQuery = trpc.access.myFarmAccess.useQuery(capabilityScope && online ? capabilityScope : skipToken, {
    retry: false, staleTime: 0,
  });
  const permissionCode = farmAccessQuery.error?.data?.code;
  const deniedByServer = permissionCode === "FORBIDDEN" || permissionCode === "UNAUTHORIZED" || permissionCode === "PRECONDITION_FAILED";
  const liveAccess = useMemo<FarmAccessSnapshot | undefined>(() => {
    if (!capabilityScope || !online || farmAccessQuery.isFetching) return undefined;
    if (farmAccessQuery.isSuccess) return { scope: capabilityScope, ...farmAccessQuery.data };
    return deniedByServer ? { scope: capabilityScope, capabilities: [], fieldIds: [] } : undefined;
  }, [capabilityScope, online, farmAccessQuery.isFetching, farmAccessQuery.isSuccess, farmAccessQuery.data, deniedByServer]);
  const localAccess = online ? liveAccess : cachedFarmAccess(capabilityScope, cachedAccess);
  const localCapabilities = localAccess?.capabilities;
  const workerFields = useMemo(() => localAccess?.scope.role === "user"
    ? { userId: localAccess.scope.userId, fieldIds: new Set(localAccess.fieldIds ?? []) }
    : null, [localAccess]);
  const capabilities = useMemo(() => {
    if (demoMode) return new Set<AgroCapability>(AGRO_CAPABILITIES);
    if (cloudDataEnabled) return new Set<AgroCapability>(user?.role === "owner" || user?.role === "admin" ? AGRO_CAPABILITIES : DEFAULT_USER_CAPABILITIES);
    return new Set<AgroCapability>(localCapabilities?.includes("farms.read") ? localCapabilities : []);
  }, [demoMode, cloudDataEnabled, user?.role, localCapabilities]);
  const canExecuteTreatment = capabilities.has("treatments.execute") && user?.role !== "admin";
  const workspaceQuery = trpc.workspace.current.useQuery(undefined, { enabled: Boolean(user && !demoMode && !cloudDataEnabled && capabilities.has("farms.read")), retry: false });
  const activeWorkspace = capabilities.has("farms.read") && workspaceQuery.data?.id === user?.workspaceId ? workspaceQuery.data : undefined;
  const farmBoundary = activeWorkspace?.farms.find(farm => farm.id === user?.farmId)?.coordinates ?? null;
  const membershipsQuery = trpc.workspace.list.useQuery(undefined, { enabled: Boolean(user && !demoMode && !cloudDataEnabled), retry: false });
  const [state, setState] = useState<AgroState>(EMPTY_STATE);
  const [loaded, setLoaded] = useState(false);
  const [loadedScopeKey, setLoadedScopeKey] = useState<string | null>(null);
  const [storageAvailable, setStorageAvailable] = useState(false);
  const [storageError, setStorageError] = useState("");
  const [toast, setToast] = useState("");
  const [backupRestorePending, setBackupRestorePending] = useState(false);
  const [backupRestoreRequest, setBackupRestoreRequest] = useState<LocalBackupRestoreRequest | null>(null);
  const [restoreConfirmationText, setRestoreConfirmationText] = useState("");
  const [cachingPhotoId, setCachingPhotoId] = useState<string | null>(null);
  const [replacingDocumentId, setReplacingDocumentId] = useState<string | null>(null);
  const replacementMutation = useRef(new globalThis.Map<string, { fingerprint: string; mutationId: string }>());
  const [modal, setModal] = useState<"field" | "occurrence" | "reference" | "finance" | "finance-edit" | null>(null);
  const [pendingTrash, setPendingTrash] = useState<{ type: TrashEntry["type"]; id: string; label: string } | null>(null);
  const trashTriggerRef = useRef<HTMLElement | null>(null);
  const [financeEditing, setFinanceEditing] = useState<FinanceEntry | null>(null);
  const [fieldEditing, setFieldEditing] = useState<Field | null>(null);
  const [financeVoiding, setFinanceVoiding] = useState<FinanceEntry | null>(null);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const syncBusy = useRef(false);
  const fieldsCreate = trpc.fields.create.useMutation();
  const fieldsUpdate = trpc.fields.updateBoundary.useMutation();
  const occurrenceCreate = trpc.occurrences.create.useMutation();
  const occurrenceReplaceDocument = trpc.occurrences.replaceDocument.useMutation();
  const occurrenceResolve = trpc.occurrences.resolve.useMutation();
  const treatmentPlan = trpc.treatments.plan.useMutation();
  const treatmentExecute = trpc.treatments.execute.useMutation();
  const financeCreate = trpc.finance.create.useMutation();
  const financeUpdate = trpc.finance.update.useMutation();
  const financeVoid = trpc.finance.void.useMutation();
  const seasonCreate = trpc.production.createSeason.useMutation();
  const seasonUpdate = trpc.production.updateSeason.useMutation();
  const harvestCreate = trpc.production.createHarvest.useMutation();
  const harvestUpdate = trpc.production.updateHarvest.useMutation();
  const taskCreate = trpc.tasks.create.useMutation();
  const taskUpdate = trpc.tasks.update.useMutation();
  const trashRemove = trpc.trash.remove.useMutation();
  const requestTrashRemoval = (type: TrashEntry["type"], id: string, label: string) => {
    trashTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPendingTrash({ type, id, label });
  };
  const closeTrashConfirmation = () => {
    setPendingTrash(null);
    window.requestAnimationFrame(() => {
      if (trashTriggerRef.current?.isConnected) trashTriggerRef.current.focus();
      trashTriggerRef.current = null;
    });
  };
  const confirmTrashRemoval = async () => {
    if (!pendingTrash) return;
    const item = pendingTrash;
    setPendingTrash(null);
    await trashRecord(item.type, item.id, item.label);
    window.requestAnimationFrame(() => {
      const target = trashTriggerRef.current?.isConnected
        ? trashTriggerRef.current
        : document.querySelector<HTMLElement>('a[href="/lixeira"]');
      target?.focus();
      trashTriggerRef.current = null;
    });
  };
  const trashRecord = async (type: TrashEntry["type"], id: string, label: string) => {
    if (type === "field" && (
      state.tasks.some(item => item.fieldId === id) || state.observations.some(item => item.fieldId === id) ||
      state.treatments.some(item => item.fieldId === id) || state.seasons.some(item => item.fieldId === id) ||
      state.harvests.some(item => item.fieldId === id)
    )) { setToast("Mova primeiro para a lixeira as tarefas, ocorrências, manejos, safras e colheitas ativas deste talhão."); return; }
    if (type === "season" && state.harvests.some(item => item.seasonId === id)) { setToast("Mova primeiro para a lixeira as colheitas ativas desta safra."); return; }
    const serverBacked = (() => {
      switch (type) {
        case "field": return state.fields.find(item => item.id === id)?.syncStatus === "synced";
        case "occurrence": return state.observations.find(item => item.id === id)?.syncStatus === "synced";
        case "photo": return state.observations.some(item => item.syncStatus === "synced" && item.photos.some(src => photoIdFromSource(src) === id));
        case "document": return state.observations.some(item => item.syncStatus === "synced" && item.documents?.some(document => document.id === id));
        case "treatment": return state.treatments.find(item => item.id === id)?.syncStatus === "synced";
        case "finance": return state.financeEntries.find(item => item.id === id)?.syncStatus === "synced";
        case "season": return state.seasons.find(item => item.id === id)?.syncStatus === "synced";
        case "harvest": return state.harvests.find(item => item.id === id)?.syncStatus === "synced";
        case "task": return state.tasks.find(item => item.id === id)?.syncStatus === "synced";
        default: return false;
      }
    })();
    const options = { deletedAt: new Date().toISOString(), mutationId: serverBacked ? crypto.randomUUID() : null, serverBacked };
    const staged = moveToLocalTrash(state, type, id, options);
    if (!staged.entry) { setToast(`Não foi possível localizar ${label} neste dispositivo.`); return; }
    try { await saveFarmState(scopeKey, staged.state); }
    catch { setToast("A exclusão não foi aplicada porque a lixeira não pôde ser salva neste dispositivo."); return; }
    updateState(() => staged.state);
    if (!serverBacked || demoMode || cloudDataEnabled) {
      setToast(serverBacked ? `${label} movido para a lixeira local; sincronização indisponível neste modo.` : `${label} movido para a lixeira deste dispositivo.`);
      return;
    }
    setToast(navigator.onLine ? `${label} salvo localmente; sincronização em andamento.` : `${label} salvo na lixeira local; será sincronizado ao reconectar.`);
    if (navigator.onLine) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const cachePhotoOffline = async (photoId: string) => {
    if (!online || cachingPhotoId) return;
    setCachingPhotoId(photoId);
    try {
      const response = await fetch(`/api/media/${photoId}`, { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) throw new Error(response.status === 403 ? "Sem permissão para salvar esta foto." : "Não foi possível baixar a foto para este dispositivo.");
      const blob = await response.blob();
      if (blob.size <= 0 || blob.size > 700 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(blob.type)) {
        throw new Error("A foto excede o limite local ou tem formato não compatível.");
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Não foi possível preparar a foto local."));
        reader.onerror = () => reject(reader.error ?? new Error("Não foi possível ler a foto local."));
        reader.readAsDataURL(blob);
      });
      const occurrence = state.observations.find(item => item.photos.some(src => photoIdFromSource(src) === photoId));
      if (!occurrence) throw new Error("A ocorrência não está disponível neste dispositivo.");
      const cache = await cacheOccurrencePhotosOffline(occurrence.id, [dataUrl]);
      const localSrc = cache[photoId];
      if (!localSrc) throw new Error("O arquivo recebido não corresponde ao identificador desta foto.");
      const next = {
        ...state,
        observations: state.observations.map(item => item.id !== occurrence.id ? item : {
          ...item, offlinePhotoCache: { ...item.offlinePhotoCache, [photoId]: localSrc },
        }),
      };
      await saveFarmState(scopeKey, next);
      updateState(() => next);
      setToast("Cópia cifrada da foto salva neste dispositivo para uso offline.");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Não foi possível salvar a foto para uso offline.");
    } finally {
      setCachingPhotoId(null);
    }
  };
  const replaceOccurrenceDocument = async (occurrenceId: string, documentId: string, file: File) => {
    if (!online || demoMode || cloudDataEnabled) { setToast("Conecte-se ao AgroHub local para substituir este PDF."); return; }
    if (replacingDocumentId) return;
    if (!canTrashType("document")) { setToast("Seu perfil não pode substituir documentos nesta fazenda."); return; }
    if (file.size <= 0 || file.size > 1024 * 1024 || (file.type && file.type !== "application/pdf")) {
      setToast("Selecione um PDF válido de até 1 MiB."); return;
    }
    setReplacingDocumentId(documentId);
    try {
      const occurrence = state.observations.find(item => item.id === occurrenceId && item.syncStatus === "synced");
      const oldDocument = occurrence?.documents?.find(item => item.id === documentId);
      if (!occurrence || !oldDocument) throw new Error("O documento não está mais disponível nesta vistoria.");
      const newBytes = new Uint8Array(await file.arrayBuffer());
      if (newBytes.length < 5 || new TextDecoder().decode(newBytes.subarray(0, 5)) !== "%PDF-") throw new Error("O arquivo selecionado não contém um cabeçalho PDF válido.");
      const fingerprint = [...new Uint8Array(await crypto.subtle.digest("SHA-256", newBytes))].map(byte => byte.toString(16).padStart(2, "0")).join("");
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Não foi possível preparar o PDF selecionado."));
        reader.onerror = () => reject(reader.error ?? new Error("Não foi possível ler o PDF selecionado."));
        reader.readAsDataURL(file);
      });
      let oldDataUrl = oldDocument.dataUrl;
      if (!oldDataUrl) {
        const response = await fetch(`/api/documents/${encodeURIComponent(documentId)}`, { credentials: "same-origin", cache: "no-store" });
        if (!response.ok) throw new Error(response.status === 403 ? "Sem permissão para preservar o PDF atual." : "Não foi possível baixar o PDF atual para a cópia local de restauração.");
        const oldBlob = await response.blob();
        if (oldBlob.size <= 0 || oldBlob.size > 1024 * 1024 || oldBlob.type !== "application/pdf") throw new Error("O PDF atual excede o limite local ou tem tipo incompatível.");
        const oldBytes = new Uint8Array(await oldBlob.arrayBuffer());
        if (new TextDecoder().decode(oldBytes.subarray(0, 5)) !== "%PDF-") throw new Error("O PDF atual não passou na validação de formato.");
        oldDataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Não foi possível preparar a cópia local do PDF atual."));
          reader.onerror = () => reject(reader.error ?? new Error("Não foi possível ler o PDF atual."));
          reader.readAsDataURL(oldBlob);
        });
      }
      const previousAttempt = replacementMutation.current.get(documentId);
      const mutationId = previousAttempt?.fingerprint === fingerprint ? previousAttempt.mutationId : crypto.randomUUID();
      replacementMutation.current.set(documentId, { fingerprint, mutationId });
      const result = await occurrenceReplaceDocument.mutateAsync({
        occurrenceId, documentId, mutationId, document: { displayName: file.name, dataUrl },
      });
      replacementMutation.current.delete(documentId);
      if ("unchanged" in result && result.unchanged) { setToast("Este PDF já está anexado a esta vistoria."); return; }
      if (!result.deletedAt || !result.document.id) throw new Error("O servidor não confirmou a substituição do PDF.");
      const stateWithOfflineCopy = { ...state, observations: state.observations.map(item => item.id !== occurrenceId ? item : {
        ...item, documents: item.documents?.map(document => document.id === documentId ? { ...document, dataUrl: oldDataUrl } : document),
      }) };
      const next = applyOccurrenceDocumentReplacement(stateWithOfflineCopy, occurrenceId, documentId,
        { ...result.document, dataUrl }, result.deletedAt.toISOString());
      if (next === stateWithOfflineCopy) throw new Error("A substituição foi concluída, mas a vistoria mudou neste dispositivo. Atualize a tela.");
      let localCopySaved = true;
      try { await saveFarmState(scopeKey, next); }
      catch { localCopySaved = false; setToast("PDF substituído no servidor. A cópia local de restauração não pôde ser salva; mantenha a conexão para recuperar o anterior."); }
      updateState(() => next);
      await Promise.all([utils.occurrences.list.invalidate(), utils.trash.list.invalidate()]);
      if (localCopySaved) setToast("PDF substituído. O anterior está na lixeira por 30 dias.");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Não foi possível substituir o PDF.");
    } finally { setReplacingDocumentId(null); }
  };
  const restoreTrashRecord = async (item: TrashEntry) => {
    const localEntry = state.localTrash.find(entry => entry.type === item.type && entry.record.id === item.id);
    if (localEntry) {
      if (Date.now() >= new Date(localEntry.expiresAt).getTime()) { setToast("O prazo de restauração de 30 dias terminou."); return; }
      if (localEntry.type === "photo" && !state.observations.some(occurrence => occurrence.id === localEntry.record.occurrenceId)) { setToast("Restaure primeiro a ocorrência associada para recuperar esta foto."); return; }
      if (localEntry.type === "document" && !state.observations.some(occurrence => occurrence.id === localEntry.record.occurrenceId)) { setToast("Restaure primeiro a ocorrência associada para recuperar este PDF."); return; }
      if (!localEntry.serverBacked) {
        const next = restoreFromLocalTrash(state, localEntry);
        try { await saveFarmState(scopeKey, next); }
        catch { setToast("A restauração não foi aplicada porque a cópia local não pôde ser salva."); return; }
        updateState(() => next);
        setToast("Registro restaurado neste dispositivo.");
        return;
      }
      if (localEntry.serverState === "active" && localEntry.pendingAction === "delete") {
        const next = restoreFromLocalTrash(state, localEntry);
        try { await saveFarmState(scopeKey, next); }
        catch { setToast("A exclusão pendente permaneceu porque a cópia restaurada não pôde ser salva."); return; }
        updateState(() => next);
        setToast("Exclusão offline cancelada; registro restaurado neste dispositivo.");
        return;
      }
      const mutationId = crypto.randomUUID();
      const restored = restoreFromLocalTrash(state, localEntry);
      const next = { ...restored, localTrash: [...restored.localTrash, { ...localEntry, mutationId, pendingAction: "restore" as const }] };
      try { await saveFarmState(scopeKey, next); }
      catch { setToast("A restauração não foi aplicada porque a fila não pôde ser salva neste dispositivo."); return; }
      updateState(() => next);
      setToast(navigator.onLine ? "Registro restaurado localmente; sincronização em andamento." : "Restauração salva neste dispositivo; será sincronizada ao reconectar.");
      return;
    }
    if (!navigator.onLine) { setToast("Conecte-se para restaurar um registro sincronizado sem cópia local."); return; }
    const operation = state.trashOperations.find(value => value.type === item.type && value.id === item.id);
    if (operation) { setToast("Restauração já aguardando sincronização."); return; }
    const next = { ...state, trashOperations: [...state.trashOperations, { type: item.type, id: item.id, action: "restore" as const, mutationId: crypto.randomUUID() }] };
    try { await saveFarmState(scopeKey, next); }
    catch { setToast("A restauração não foi enviada porque a fila não pôde ser salva neste dispositivo."); return; }
    updateState(() => next);
    setToast("Restauração salva; sincronização em andamento.");
  };
  const trashRestore = trpc.trash.restore.useMutation({ onSuccess: async () => { await Promise.all([utils.trash.list.invalidate(), utils.fields.list.invalidate(), utils.occurrences.list.invalidate(), utils.treatments.list.invalidate(), utils.finance.list.invalidate(), utils.production.seasons.invalidate(), utils.production.harvests.invalidate(), utils.tasks.list.invalidate(), utils.library.list.invalidate()]); setToast("Registro restaurado."); }, onError: error => setToast(error.message) });
  const selectFarm = trpc.workspace.selectFarm.useMutation({ onSuccess: async () => {
    await Promise.all([utils.agroAuth.me.invalidate(), utils.workspace.current.invalidate(), utils.fields.list.invalidate(), utils.occurrences.list.invalidate(), utils.finance.list.invalidate(), utils.production.seasons.invalidate(), utils.production.harvests.invalidate(), utils.tasks.list.invalidate()]);
    setLocation("/"); setToast("Fazenda selecionada.");
  }, onError: error => setToast(error.message) });
  const selectWorkspace = trpc.workspace.select.useMutation({ onSuccess: async () => {
    await Promise.all([utils.agroAuth.me.invalidate(), utils.access.myFarmAccess.invalidate(), utils.workspace.current.invalidate(), utils.workspace.list.invalidate(), utils.team.list.invalidate(), utils.team.invitations.invalidate(), utils.fields.list.invalidate(), utils.occurrences.list.invalidate(), utils.finance.list.invalidate(), utils.production.seasons.invalidate(), utils.production.harvests.invalidate(), utils.tasks.list.invalidate()]);
    setLocation("/"); setToast("Espaço de trabalho selecionado.");
  }, onError: error => setToast(error.message) });
  const serverFields = trpc.fields.list.useQuery(undefined, { enabled: Boolean(user && !demoMode && !cloudDataEnabled), retry: false });
  const serverOccurrences = trpc.occurrences.list.useQuery(undefined, { enabled: Boolean(user && !demoMode && !cloudDataEnabled), retry: false });
  const serverTreatments = trpc.treatments.list.useQuery(undefined, { enabled: Boolean(user && capabilities.has("treatments.read") && !demoMode && !cloudDataEnabled), retry: false });
  const serverFinance = trpc.finance.list.useQuery(undefined, { enabled: Boolean(user && capabilities.has("finance.read") && !demoMode && !cloudDataEnabled), retry: false });
  const serverSeasons = trpc.production.seasons.useQuery(undefined, { enabled: Boolean(user && !demoMode && !cloudDataEnabled), retry: false });
  const serverHarvests = trpc.production.harvests.useQuery(undefined, { enabled: Boolean(user && !demoMode && !cloudDataEnabled), retry: false });
  const serverTasks = trpc.tasks.list.useQuery(undefined, { enabled: Boolean(user && !demoMode && !cloudDataEnabled), retry: false });
  const trashQuery = trpc.trash.list.useQuery(undefined, { enabled: Boolean(user && user.role !== "user" && capabilities.has("team.manage") && online && !demoMode && !cloudDataEnabled && location === "/lixeira"), retry: false });
  const teamMembers = trpc.team.list.useQuery(undefined, { enabled: Boolean(user && user.role !== "user" && capabilities.has("team.manage") && !demoMode && !cloudDataEnabled), retry: false });
  const backupAccess = trpc.localBackups.canManage.useQuery(undefined, { enabled: Boolean(user && !demoMode && !cloudDataEnabled), retry: false });
  const backups = trpc.localBackups.list.useQuery(undefined, { enabled: Boolean(backupAccess.data && !cloudDataEnabled), retry: false });
  const createBackup = trpc.localBackups.create.useMutation({ onSuccess: async () => { await utils.localBackups.list.invalidate(); setToast("Backup manual criado e verificado."); }, onError: error => setToast(error.message) });
  const restoreBackup = (id: string, groups: LocalBackupRestoreGroups) => {
    const scope = groups.database && groups.media ? "o banco e as fotos" : groups.database ? "somente o banco (as fotos atuais serão mantidas)" : "somente as fotos (o banco atual será mantido)";
    setRestoreConfirmationText("");
    setBackupRestoreRequest({ id, groups, scope });
  };
  const confirmBackupRestore = async () => {
    if (!backupRestoreRequest || restoreConfirmationText !== "RESTAURAR") return;
    const { id, groups } = backupRestoreRequest;
    setBackupRestoreRequest(null);
    setBackupRestorePending(true);
    try {
      const response = await fetch(`/api/local-backups/${encodeURIComponent(id)}/restore`, {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-AgroHub-Action": "restore" },
        body: JSON.stringify({ confirmation: "RESTAURAR", groups: [groups.database && "database", groups.media && "media"].filter(Boolean) }),
      });
      if (!response.ok) throw new Error((await response.text()) || `Falha HTTP ${response.status}`);
      const result = await response.json() as { preRestoreBackupId: string };
      setToast(`Restauração preparada. O serviço vai reiniciar; pré-backup ${result.preRestoreBackupId} preservado.`);
    } catch (error) {
      setBackupRestorePending(false);
      setToast(error instanceof Error ? error.message : "Não foi possível preparar a restauração.");
    }
  };

  useEffect(() => {
    if (!demoMode && !user) {
      setLoaded(false); setLoadedScopeKey(null); setStorageAvailable(false);
      return;
    }
    let active = true;
    setLoaded(false); setLoadedScopeKey(null); setStorageAvailable(false);
    loadFarmState(scopeKey, demoMode).then(value => { if (active) { setState(value); setLoadedScopeKey(scopeKey); setStorageAvailable(true); setStorageError(""); setLoaded(true); } }).catch(() => { if (active) { setLoadedScopeKey(null); setStorageAvailable(false); setStorageError("Não foi possível abrir o armazenamento local. Não registre dados críticos neste dispositivo até liberar o IndexedDB e recarregar."); setLoaded(true); } });
    return () => { active = false; };
  }, [scopeKey, demoMode, user]);
  useEffect(() => {
    if (cloudDataEnabled && cloudMeQuery.data) {
      const profile = cloudUser!;
      localStorage.setItem("agrohub-cloud-profile", JSON.stringify(profile));
      setCloudCachedUser(profile);
    } else if (!cloudDataEnabled && meQuery.data) {
      const profile = { id: meQuery.data.id, name: meQuery.data.name, email: "", role: meQuery.data.role, farmId: meQuery.data.farmId, workspaceId: meQuery.data.workspaceId } as LocalAgroUser;
      localStorage.setItem("agrohub-local-profile", JSON.stringify(profile));
      setCachedUser(profile);
      void validateOfflineFarmAccess(farmScopeKey(profile, false));
    } else if ((!cloudDataEnabled && meQuery.isSuccess || cloudDataEnabled && cloudMeQuery.isSuccess) && navigator.onLine) {
      localStorage.removeItem("agrohub-local-profile");
      localStorage.removeItem("agrohub-cloud-profile");
      setCachedUser(null);
      setCloudCachedUser(null);
      setUnlockedScopeKey(null);
      lockOfflineFarmAccess(scopeKey);
    }
  }, [cloudDataEnabled, cloudMeQuery.data, cloudMeQuery.isSuccess, meQuery.data, meQuery.isSuccess, scopeKey, cloudUser]);
  useEffect(() => {
    if (cloudDataEnabled || !cachedUser?.email) return;
    const minimized = { ...cachedUser, email: "" };
    localStorage.setItem("agrohub-local-profile", JSON.stringify(minimized));
    setCachedUser(minimized);
  }, [cachedUser, cloudDataEnabled]);
  useEffect(() => {
    const onOnline = () => { setOnline(true); setSessionRevalidateFailed(false); setSessionRevalidatePending(true); };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline); window.addEventListener("offline", onOffline);
    return () => { window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); };
  }, [scopeKey]);
  useEffect(() => {
    if (online || !capabilityScope) return;
    let current = true;
    void loadFarmAccess(scopeKey).then(snapshot => {
      if (current) setCachedAccess(previous => cachedFarmAccess(capabilityScope, previous) === undefined ? snapshot : previous);
    }).catch(() => { if (current) setAccessStorageError(true); });
    return () => { current = false; };
  }, [scopeKey, capabilityScope, online]);
  useEffect(() => {
    if (!liveAccess) return;
    setCachedAccess(liveAccess);
    let current = true;
    void saveFarmAccess(scopeKey, liveAccess)
      .then(() => { if (current) setAccessStorageError(false); })
      .catch(() => { if (current) setAccessStorageError(true); });
    return () => { current = false; };
  }, [scopeKey, liveAccess]);
  useEffect(() => {
    if (online || !offlineUnlocked) return;
    const metadata = getOfflineFarmAccess(scopeKey);
    if (!metadata) return;
    const expiresAt = Date.parse(metadata.lastValidatedAt) + metadata.validityDays * 86_400_000;
    const remaining = expiresAt - Date.now();
    const expire = () => {
      lockOfflineFarmAccess(scopeKey);
      setUnlockedScopeKey(null);
      setLoaded(false); setLoadedScopeKey(null);
    };
    if (remaining <= 0) { expire(); return; }
    const timer = window.setTimeout(expire, remaining);
    return () => window.clearTimeout(timer);
  }, [online, offlineUnlocked, scopeKey]);
  useEffect(() => {
    if (!online || !sessionRevalidatePending) return;
    if (cloudDataEnabled) {
      void cloudMeQuery.refetch().then(result => {
        if (result.isError) { setSessionRevalidateFailed(true); setOnline(false); }
        else if (!result.data) {
          localStorage.removeItem("agrohub-cloud-profile");
          setCloudCachedUser(null);
          setUnlockedScopeKey(null);
          lockOfflineFarmAccess(scopeKey);
        }
      }).finally(() => setSessionRevalidatePending(false));
    } else {
      void meQuery.refetch().then(result => {
        if (result.isError) { setSessionRevalidateFailed(true); setOnline(false); }
        else if (!result.data) {
          localStorage.removeItem("agrohub-local-profile");
          setCachedUser(null);
          setUnlockedScopeKey(null);
          lockOfflineFarmAccess(scopeKey);
        }
      }).finally(() => setSessionRevalidatePending(false));
    }
  }, [online, sessionRevalidatePending, cloudDataEnabled, meQuery.refetch, cloudMeQuery.refetch, scopeKey]);
  useEffect(() => {
    if (demoMode) sessionStorage.setItem("agrohub-demo", "1"); else sessionStorage.removeItem("agrohub-demo");
  }, [demoMode]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 3600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const updateState = useCallback((change: (previous: AgroState) => AgroState) => {
    setState(previous => change(previous));
  }, []);
  useEffect(() => {
    if (!loaded || !storageAvailable || loadedScopeKey !== scopeKey) return;
    let active = true;
    void saveFarmState(scopeKey, state).then(() => {
      if (active) setStorageError("");
    }).catch(() => {
      if (active) setStorageError("Falha ao gravar dados no dispositivo. Mantenha esta página aberta e verifique espaço/permissão de armazenamento antes de sair.");
    });
    return () => { active = false; };
  }, [scopeKey, state, loaded, loadedScopeKey, storageAvailable]);

  useEffect(() => {
    if (!loaded || loadedScopeKey !== scopeKey || !state.localTrash.length) return;
    const pruned = purgeExpiredLocalTrash(state);
    if (pruned !== state) updateState(() => pruned);
  }, [loaded, loadedScopeKey, scopeKey, state, updateState]);

  useEffect(() => {
    if (!user || demoMode || loadedScopeKey !== scopeKey || !serverFields.data) return;
    const hidden = new Set(state.localTrash.filter(entry => entry.type === "field" && entry.pendingAction === "delete").map(entry => entry.record.id));
    const restoring = new Set(state.localTrash.filter(entry => entry.type === "field" && entry.pendingAction === "restore").map(entry => entry.record.id));
    const mapped: Field[] = serverFields.data.filter(field => !hidden.has(field.id)).map(field => {
      const boundary = Array.isArray(field.coordinates) ? field.coordinates : [];
      const center = boundary.length ? boundary.reduce((sum, point) => [sum[0] + point[0] / boundary.length, sum[1] + point[1] / boundary.length] as [number, number], [0, 0] as [number, number]) : [0, 0] as [number, number];
      return { id: field.id, name: field.name, crop: field.crop, area: Number(field.areaHectares), status: field.status, lastVisit: field.lastVisitAt?.toISOString() ?? null, boundary, center, syncStatus: "synced" };
    });
    updateState(previous => ({ ...previous, fields: mergeServerRecords(mapped, previous.fields, restoring, field => field.syncStatus === "pending" || field.syncStatus === "conflict") }));
  }, [user, demoMode, scopeKey, loadedScopeKey, serverFields.data, state.localTrash, updateState]);
  useEffect(() => {
    if (!user || demoMode || loadedScopeKey !== scopeKey || !serverOccurrences.data) return;
    const hidden = new Set(state.localTrash.filter(entry => entry.type === "occurrence" && entry.pendingAction === "delete").map(entry => entry.record.id));
    const restoring = new Set(state.localTrash.filter(entry => entry.type === "occurrence" && entry.pendingAction === "restore").map(entry => entry.record.id));
    const mapped: Observation[] = serverOccurrences.data.filter(item => !hidden.has(item.id)).map(item => ({
      id: item.id, fieldId: item.fieldId, title: item.notes?.slice(0, 72) || "Ocorrência registrada",
      severity: ({ low: "Baixa", medium: "Média", high: "Alta", critical: "Crítica" } as const)[item.severity],
      phenology: item.phenology, symptoms: item.symptoms ?? [], date: item.capturedAt.toISOString(), author: "Equipe AgroHub",
      latitude: item.latitude, longitude: item.longitude, notes: item.notes ?? "", syncStatus: "synced", photos: item.photos ?? [], documents: item.documents ?? [], resolved: item.resolved,
    }));
    updateState(previous => {
      const localCache = new globalThis.Map<string, Record<string, string> | undefined>(previous.observations.map(item => [item.id, item.offlinePhotoCache]));
      const mergedServer: Observation[] = mapped.map(item => {
        const offlinePhotoCache = localCache.get(item.id);
        const localDocuments = previous.observations.find(local => local.id === item.id)?.documents ?? [];
        const documents = mergeOccurrenceDocumentData(item.documents ?? [], localDocuments);
        return { ...item, documents, ...(offlinePhotoCache ? { offlinePhotoCache } : {}) };
      });
      return applyLocalDocumentTrash(applyLocalPhotoTrash({ ...previous, observations: mergeServerRecords(mergedServer, previous.observations, restoring, item => item.syncStatus !== "synced") }));
    });
  }, [user, demoMode, scopeKey, loadedScopeKey, serverOccurrences.data, state.localTrash, updateState]);
  useEffect(() => {
    if (!user || demoMode || loadedScopeKey !== scopeKey || !serverTreatments.data) return;
    const hidden = new Set(state.localTrash.filter(entry => entry.type === "treatment" && entry.pendingAction === "delete").map(entry => entry.record.id));
    const restoring = new Set(state.localTrash.filter(entry => entry.type === "treatment" && entry.pendingAction === "restore").map(entry => entry.record.id));
    const mapped: Treatment[] = serverTreatments.data.filter(item => !hidden.has(item.id)).map(item => ({
      id: item.id, fieldId: item.fieldId, occurrenceId: item.occurrenceId, product: item.product,
      dose: String(item.dosePerHectare), sprayVolume: String(item.volumeSpray), deadline: item.deadline?.toISOString() ?? "",
      status: item.status, plannedBy: "Equipe AgroHub", executedAt: item.executedAt?.toISOString(),
      weather: item.weather ?? undefined, quantity: item.quantityUsed === null ? undefined : String(item.quantityUsed), syncStatus: "synced",
    }));
    updateState(previous => {
      const pendingById = new globalThis.Map(previous.treatments.filter(item => item.pendingPlan || item.pendingExecution).map(item => [item.id, item]));
      const merged = mapped.map(item => {
        const pending = pendingById.get(item.id);
        return pending ? { ...item, ...pending, syncStatus: "pending" as const } : item;
      });
      return { ...previous, treatments: mergeServerRecords(merged, previous.treatments, restoring, item => item.syncStatus === "pending" || Boolean(item.pendingPlan || item.pendingExecution)) };
    });
  }, [user, demoMode, scopeKey, loadedScopeKey, serverTreatments.data, state.localTrash, updateState]);
  useEffect(() => {
    if (!user || !capabilities.has("finance.read") || demoMode || loadedScopeKey !== scopeKey || !serverFinance.data) return;
    const hidden = new Set(state.localTrash.filter(entry => entry.type === "finance" && entry.pendingAction === "delete").map(entry => entry.record.id));
    const restoring = new Set(state.localTrash.filter(entry => entry.type === "finance" && entry.pendingAction === "restore").map(entry => entry.record.id));
    const mapped: FinanceEntry[] = serverFinance.data.filter(item => !hidden.has(item.id)).map(item => ({
      id: item.id, kind: item.kind, category: item.category, description: item.description,
      amountCents: item.amountCents, occurredAt: item.occurredAt.toISOString(),
      dueAt: item.dueAt?.toISOString() ?? null, settledAt: item.settledAt?.toISOString() ?? null,
      fieldId: item.fieldId, seasonId: item.seasonId, updatedAt: item.updatedAt.toISOString(),
      voidedAt: item.voidedAt?.toISOString() ?? null, voidReason: item.voidReason, syncStatus: "synced",
    }));
    updateState(previous => {
      return { ...previous, financeEntries: mergeServerRecords(mapped, previous.financeEntries, restoring, item => item.syncStatus !== "synced") };
    });
  }, [user, capabilities, demoMode, scopeKey, loadedScopeKey, serverFinance.data, state.localTrash, updateState]);
  useEffect(() => {
    if (!user || demoMode || loadedScopeKey !== scopeKey || !serverSeasons.data) return;
    const hidden = new Set(state.localTrash.filter(entry => entry.type === "season" && entry.pendingAction === "delete").map(entry => entry.record.id));
    const restoring = new Set(state.localTrash.filter(entry => entry.type === "season" && entry.pendingAction === "restore").map(entry => entry.record.id));
    const mapped: Season[] = serverSeasons.data.filter(item => !hidden.has(item.id)).map(item => ({ id: item.id, fieldId: item.fieldId, crop: item.crop, name: item.name, startedAt: item.startedAt.toISOString(), endedAt: item.endedAt?.toISOString() ?? null, updatedAt: item.updatedAt.toISOString(), syncStatus: "synced" }));
    updateState(previous => {
      return { ...previous, seasons: mergeServerRecords(mapped, previous.seasons, restoring, item => item.syncStatus !== "synced") };
    });
  }, [user, demoMode, scopeKey, loadedScopeKey, serverSeasons.data, state.localTrash, updateState]);
  useEffect(() => {
    if (!user || demoMode || loadedScopeKey !== scopeKey || !serverHarvests.data) return;
    const hidden = new Set(state.localTrash.filter(entry => entry.type === "harvest" && entry.pendingAction === "delete").map(entry => entry.record.id));
    const restoring = new Set(state.localTrash.filter(entry => entry.type === "harvest" && entry.pendingAction === "restore").map(entry => entry.record.id));
    const mapped: Harvest[] = serverHarvests.data.filter(item => !hidden.has(item.id)).map(item => ({ id: item.id, seasonId: item.seasonId, fieldId: item.fieldId, quantityKg: item.quantityKg, areaHectares: item.areaHectares, harvestedAt: item.harvestedAt.toISOString(), notes: item.notes, updatedAt: item.updatedAt.toISOString(), syncStatus: "synced" }));
    updateState(previous => {
      return { ...previous, harvests: mergeServerRecords(mapped, previous.harvests, restoring, item => item.syncStatus !== "synced") };
    });
  }, [user, demoMode, scopeKey, loadedScopeKey, serverHarvests.data, state.localTrash, updateState]);
  useEffect(() => {
    if (!user || demoMode || loadedScopeKey !== scopeKey || !serverTasks.data) return;
    const hidden = new Set(state.localTrash.filter(entry => entry.type === "task" && entry.pendingAction === "delete").map(entry => entry.record.id));
    const restoring = new Set(state.localTrash.filter(entry => entry.type === "task" && entry.pendingAction === "restore").map(entry => entry.record.id));
    const mapped: Task[] = serverTasks.data.filter(item => !hidden.has(item.id)).map(item => ({ id: item.id, fieldId: item.fieldId, assignedTo: item.assignedTo, title: item.title, description: item.description, dueAt: item.dueAt?.toISOString() ?? null, status: item.status, createdAt: item.createdAt.toISOString(), completedAt: item.completedAt?.toISOString() ?? null, completionHistory: item.completionHistory, updatedAt: item.updatedAt.toISOString(), repeatGroupId: item.repeatGroupId, repeatRule: item.repeatRule, repeatStartAt: item.repeatStartAt?.toISOString() ?? null, repeatIndex: item.repeatIndex, repeatCount: item.repeatCount, syncStatus: "synced" }));
    updateState(previous => ({ ...previous, tasks: mergeServerRecords(mapped, previous.tasks, restoring, item => item.syncStatus !== "synced") }));
  }, [user, demoMode, scopeKey, loadedScopeKey, serverTasks.data, state.localTrash, updateState]);
  useEffect(() => {
    if (!cloudDataEnabled || !user || demoMode || loadedScopeKey !== scopeKey || !cloudFieldsQuery.data) return;
    const mapped: Field[] = cloudFieldsQuery.data.map(field => {
      const boundary = Array.isArray(field.coordinates) ? field.coordinates : [];
      const center = boundary.length ? boundary.reduce((sum, point) => [sum[0] + point[0] / boundary.length, sum[1] + point[1] / boundary.length] as [number, number], [0, 0] as [number, number]) : [0, 0] as [number, number];
      return { id: field.id, name: field.name, crop: field.crop, area: Number(field.area_hectares), status: field.status, lastVisit: field.last_visit_at, boundary, center, syncStatus: "synced" };
    });
    updateState(previous => ({ ...previous, fields: [...mapped, ...previous.fields.filter(field => field.syncStatus === "pending" || field.syncStatus === "conflict")] }));
  }, [cloudDataEnabled, user, demoMode, scopeKey, loadedScopeKey, cloudFieldsQuery.data, updateState]);
  useEffect(() => {
    if (!cloudDataEnabled || !user || demoMode || loadedScopeKey !== scopeKey || !cloudOccurrencesQuery.data) return;
    const mapped: Observation[] = cloudOccurrencesQuery.data.map(item => ({
      id: item.id, fieldId: item.field_id, title: item.notes?.slice(0, 72) || "Ocorrência registrada",
      severity: ({ low: "Baixa", medium: "Média", high: "Alta", critical: "Crítica" } as const)[item.severity],
      phenology: item.phenology, symptoms: item.symptoms ?? [], date: item.captured_at, author: user.name,
      latitude: item.latitude, longitude: item.longitude, notes: item.notes ?? "", syncStatus: "synced", photos: item.photos, resolved: item.resolved,
    }));
    updateState(previous => ({ ...previous, observations: [...mapped, ...previous.observations.filter(item => item.syncStatus === "pending")] }));
  }, [cloudDataEnabled, user, demoMode, scopeKey, loadedScopeKey, cloudOccurrencesQuery.data, updateState]);

  const syncPending = useCallback(async () => {
    if (!user || demoMode || !navigator.onLine || syncBusy.current || !loaded || loadedScopeKey !== scopeKey) return;
    if (!cloudDataEnabled && (!online || !liveAccess || !capabilities.has("farms.read"))) return;
    const outbound = restrictToAssignedFields(state, workerFields, capabilities.has("fields.create"));
    syncBusy.current = true;
    let sent = 0;
    let seasonNeedsReview = false;
    try {
      const blockedFieldIds = new Set(state.fields.filter(field => field.syncStatus === "pending" || field.syncStatus === "conflict").map(field => field.id));
      const queuedFields = outbound.fields.filter(field => field.syncStatus === "pending");
      for (const field of queuedFields) {
        try {
          if (field.syncOperation === "update") {
            if (cloudDataEnabled) throw new Error("A edição de talhões não está disponível no provider cloud.");
            if (!field.pendingMutationId || !field.expectedCoordinates) throw new Error("A edição local está incompleta e foi preservada para recuperação.");
            await fieldsUpdate.mutateAsync({ id: field.id, mutationId: field.pendingMutationId, expectedCoordinates: field.expectedCoordinates, coordinates: field.boundary });
          } else if (cloudDataEnabled) {
            if (!cloudMeQuery.data) throw new Error("Entre novamente para sincronizar.");
            await supabaseBrowser.createField(cloudMeQuery.data, field);
          } else {
            await fieldsCreate.mutateAsync({ id: field.id, name: field.name, crop: field.crop, areaHectares: field.area, coordinates: field.boundary });
          }
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : "O identificador do talhão já está em uso.";
          const geometryConflict = field.syncOperation === "update" && cause instanceof TRPCClientError && cause.data?.code === "CONFLICT";
          if (geometryConflict) {
            await utils.fields.list.invalidate();
            const remote = await utils.fields.list.fetch();
            const current = remote.find(item => item.id === field.id);
            const boundary = current?.coordinates ?? [];
            const center = polygonCenter(boundary);
            updateState(previous => ({ ...previous, fields: previous.fields.map(item => item.id !== field.id ? item : {
              ...item, syncStatus: "conflict", syncConflictReason: message,
              serverVersion: current ? { name: current.name, crop: current.crop, area: current.areaHectares, status: current.status, lastVisit: current.lastVisitAt?.toISOString() ?? null, center, boundary } : undefined,
            }) }));
            setToast(`O perímetro de “${field.name}” mudou no servidor. Escolha uma versão para continuar.`);
            continue;
          }
          if (!isFieldCreateConflict(message)) throw cause;
          updateState(previous => ({ ...previous, fields: previous.fields.map(item => item.id === field.id ? { ...item, syncStatus: "conflict", syncConflictReason: message } : item) }));
          setToast(`Talhão “${field.name}” em conflito. O rascunho e seus registros dependentes continuam neste dispositivo.`);
          continue;
        }
        updateState(previous => ({ ...previous, fields: previous.fields.map(item => item.id === field.id ? { ...item, syncStatus: "synced", syncOperation: undefined, pendingMutationId: undefined, expectedCoordinates: undefined, serverVersion: undefined, syncConflictReason: undefined } : item) }));
        blockedFieldIds.delete(field.id);
        sent += 1;
      }
      const queuedOccurrences = outbound.observations.filter(item => item.syncStatus === "pending");
      for (const item of queuedOccurrences) {
        if (blockedFieldIds.has(item.fieldId)) continue;
        if (!isUuid(item.fieldId)) {
          updateState(previous => ({
            ...previous,
            observations: previous.observations.map(value => value.id === item.id
              ? { ...value, syncStatus: "conflict", syncConflictReason: INVALID_OCCURRENCE_FIELD_ID }
              : value),
          }));
          continue;
        }
        const occurrenceInput = {
          id: item.id, fieldId: item.fieldId,
          severity: ({ Baixa: "low", Média: "medium", Alta: "high", Crítica: "critical" } as const)[item.severity],
          phenology: item.phenology, symptoms: item.symptoms, latitude: item.latitude, longitude: item.longitude,
          notes: item.notes, capturedAt: new Date(item.date).toISOString(), photos: item.photos,
          documents: (item.documents ?? []).flatMap(document => document.dataUrl ? [{ displayName: document.displayName, dataUrl: document.dataUrl }] : []),
        };
        try {
          let resolved = item.resolved ?? false;
          let offlinePhotoCache: Record<string, string> = {};
          let syncedDocuments = item.documents ?? [];
          if (cloudDataEnabled) {
            if (item.documents?.length) throw new Error("PDFs de vistoria ficam somente no AgroHub local; não envie arquivos ao provider cloud.");
            if (!cloudMeQuery.data) throw new Error("Entre novamente para sincronizar.");
            await supabaseBrowser.createOccurrence(cloudMeQuery.data, occurrenceInput);
          } else {
            const saved = await occurrenceCreate.mutateAsync(occurrenceInput);
            resolved = saved.resolved;
            offlinePhotoCache = await cacheOccurrencePhotosOffline(item.id, item.photos);
            const localDocumentData = new globalThis.Map<string, string>();
            for (const document of item.documents ?? []) {
              if (!document.dataUrl) continue;
              const payload = document.dataUrl.split(",", 2)[1];
              if (!payload) continue;
              const bytes = Uint8Array.from(atob(payload), char => char.charCodeAt(0));
              const digest = [...new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes))]
                .map(byte => byte.toString(16).padStart(2, "0")).join("");
              localDocumentData.set(digest, document.dataUrl);
            }
            syncedDocuments = (saved.documents ?? []).map(document => ({ ...document, dataUrl: localDocumentData.get(document.sha256) }));
          }
          updateState(previous => ({ ...previous, observations: previous.observations.map(value => value.id === item.id ? {
            ...value, resolved, syncStatus: "synced", syncConflictReason: undefined,
            offlinePhotoCache: { ...value.offlinePhotoCache, ...offlinePhotoCache },
            documents: syncedDocuments,
          } : value) }));
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : "O identificador da ocorrência entrou em conflito.";
          if (!/UUID já está associado|já existe com outros dados|na lixeira e não pode ser reutilizada|pertence a outra conta\/fazenda/i.test(message)) throw cause;
          updateState(previous => ({ ...previous, observations: previous.observations.map(value => value.id === item.id ? { ...value, syncStatus: "conflict", syncConflictReason: message } : value) }));
          continue;
        }
        sent += 1;
      }
      const queuedTreatments = outbound.treatments.filter(item => item.pendingPlan || (canExecuteTreatment && item.pendingExecution));
      if (cloudDataEnabled && queuedTreatments.length) throw new Error("Manejos ainda não sincronizam com o provider cloud.");
      for (const item of queuedTreatments) {
        if (blockedFieldIds.has(item.fieldId)) continue;
        if (item.pendingPlan) {
          if (item.occurrenceId && state.observations.some(occurrence => occurrence.id === item.occurrenceId && occurrence.syncStatus !== "synced")) continue;
          await treatmentPlan.mutateAsync({ id: item.id, fieldId: item.fieldId, occurrenceId: item.occurrenceId, product: item.product, dosePerHectare: Number(item.dose), volumeSpray: Number(item.sprayVolume), deadline: item.deadline });
          updateState(previous => ({ ...previous, treatments: previous.treatments.map(value => value.id === item.id ? { ...value, pendingPlan: undefined, syncStatus: value.pendingExecution ? "pending" : "synced" } : value) }));
          sent += 1;
        }
        if (canExecuteTreatment && item.pendingExecution && !item.pendingPlan) {
          await treatmentExecute.mutateAsync({ id: item.id, weather: item.pendingExecution.weather, quantityUsed: item.pendingExecution.quantityUsed, executedAt: item.pendingExecution.executedAt });
          updateState(previous => ({ ...previous, treatments: previous.treatments.map(value => value.id === item.id ? { ...value, pendingExecution: undefined, syncStatus: "synced" } : value) }));
          sent += 1;
        }
      }
      const queuedFinance = outbound.financeEntries.filter(item => item.syncStatus === "pending");
      const pendingSeasonIds = new Set(state.seasons.filter(item => item.syncStatus !== "synced").map(item => item.id));
      for (const item of queuedFinance) {
        if (item.fieldId && blockedFieldIds.has(item.fieldId)) continue;
        if (item.seasonId && pendingSeasonIds.has(item.seasonId)) continue;
        if (cloudDataEnabled) throw new Error("O módulo financeiro ainda não está disponível no provider cloud.");
        try {
          let saved: { updatedAt: Date; voidedAt?: Date | null; voidReason?: string | null };
          if (item.pendingOperation === "create" || !item.pendingOperation) {
            saved = await financeCreate.mutateAsync({ id: item.id, kind: item.kind, category: item.category, description: item.description, amountCents: item.amountCents, occurredAt: item.occurredAt, dueAt: item.dueAt, settledAt: item.settledAt, fieldId: item.fieldId, seasonId: item.seasonId ?? null });
            if (item.voidedAt) saved = await financeVoid.mutateAsync({ id: item.id, mutationId: item.pendingMutationId ?? crypto.randomUUID(), expectedUpdatedAt: saved.updatedAt.toISOString(), reason: item.voidReason ?? "Estorno solicitado offline" });
          } else if (item.pendingOperation === "update") {
            if (!item.updatedAt || !item.pendingMutationId) throw new Error("A versão-base desta edição financeira está ausente; atualize os dados antes de sincronizar.");
            saved = await financeUpdate.mutateAsync({ id: item.id, mutationId: item.pendingMutationId, expectedUpdatedAt: item.updatedAt, kind: item.kind, category: item.category, description: item.description, amountCents: item.amountCents, occurredAt: item.occurredAt, dueAt: item.dueAt, settledAt: item.settledAt, fieldId: item.fieldId, seasonId: item.seasonId ?? null });
          } else {
            if (!item.updatedAt || !item.pendingMutationId) throw new Error("A versão-base deste estorno financeiro está ausente; atualize os dados antes de sincronizar.");
            let expectedUpdatedAt = item.updatedAt;
            if (item.pendingPriorUpdate) {
              const update = await financeUpdate.mutateAsync({ id: item.id, mutationId: item.pendingPriorUpdate.mutationId, expectedUpdatedAt: item.pendingPriorUpdate.expectedUpdatedAt, kind: item.pendingPriorUpdate.kind, category: item.pendingPriorUpdate.category, description: item.pendingPriorUpdate.description, amountCents: item.pendingPriorUpdate.amountCents, occurredAt: item.pendingPriorUpdate.occurredAt, dueAt: item.pendingPriorUpdate.dueAt, settledAt: item.pendingPriorUpdate.settledAt, fieldId: item.pendingPriorUpdate.fieldId, seasonId: item.pendingPriorUpdate.seasonId });
              expectedUpdatedAt = update.updatedAt.toISOString();
            }
            saved = await financeVoid.mutateAsync({ id: item.id, mutationId: item.pendingMutationId, expectedUpdatedAt, reason: item.voidReason ?? "Estorno solicitado offline" });
          }
          updateState(previous => ({ ...previous, financeEntries: previous.financeEntries.map(value => value.id === item.id ? { ...value, updatedAt: saved.updatedAt.toISOString(), voidedAt: saved.voidedAt?.toISOString() ?? value.voidedAt ?? null, voidReason: saved.voidReason ?? value.voidReason ?? null, pendingOperation: undefined, pendingMutationId: undefined, pendingPriorUpdate: undefined, serverVersion: undefined, syncStatus: "synced" } : value) }));
        } catch (cause) {
          const versionConflict = cause instanceof Error && cause.message.includes("alterado no servidor");
          const createCollision = cause instanceof Error && cause.message.includes("chave deste lançamento já foi usada");
          if (versionConflict || ((item.pendingOperation === "create" || !item.pendingOperation) && createCollision)) {
            const latest = await serverFinance.refetch(); const remote = latest.data?.find(value => value.id === item.id);
            updateState(previous => ({ ...previous, financeEntries: previous.financeEntries.map(value => value.id !== item.id ? value : { ...value, syncStatus: "conflict", serverVersion: remote ? { kind: remote.kind, category: remote.category, description: remote.description, amountCents: remote.amountCents, occurredAt: remote.occurredAt.toISOString(), dueAt: remote.dueAt?.toISOString() ?? null, settledAt: remote.settledAt?.toISOString() ?? null, fieldId: remote.fieldId, seasonId: remote.seasonId, updatedAt: remote.updatedAt.toISOString(), voidedAt: remote.voidedAt?.toISOString() ?? null, voidReason: remote.voidReason } : undefined }) }));
          }
          throw cause;
        }
        sent += 1;
      }
      if (cloudDataEnabled && (state.seasons.some(item => item.syncStatus === "pending") || state.harvests.some(item => item.syncStatus === "pending"))) throw new Error("Safras e colheitas ainda não sincronizam com o provider cloud.");
      const blockedSeasonIds = new Set(state.seasons.filter(item => item.syncStatus !== "synced").map(item => item.id));
      for (const item of outbound.seasons.filter(value => value.syncStatus === "pending")) {
        if (blockedFieldIds.has(item.fieldId)) continue;
        const update = item.pendingOperation === "update";
        const rejectSeason = (reason: string, serverVersion?: Season["serverVersion"]) => {
          updateState(previous => ({ ...previous, seasons: previous.seasons.map(value => value === item
            ? { ...value, syncStatus: "conflict", syncConflictReason: reason, serverVersion }
            : value) }));
          seasonNeedsReview = true;
        };
        const { pendingMutationId, updatedAt } = item;
        if (update && (!pendingMutationId || !updatedAt)) {
          rejectSeason("A edição local está sem a versão original da safra. Consulte a versão do servidor antes de reenviar.");
          continue;
        }
        let saved;
        try {
          saved = update && pendingMutationId && updatedAt
            ? await seasonUpdate.mutateAsync({ id: item.id, mutationId: pendingMutationId, expectedUpdatedAt: updatedAt, crop: item.crop, name: item.name, startedAt: item.startedAt, endedAt: item.endedAt })
            : await seasonCreate.mutateAsync({ id: item.id, fieldId: item.fieldId, crop: item.crop, name: item.name, startedAt: item.startedAt, endedAt: item.endedAt });
        } catch (cause) {
          const code = cause instanceof TRPCClientError ? cause.data?.code : undefined;
          if (update && code === "CONFLICT") {
            const latest = await serverSeasons.refetch();
            const remote = latest.data?.find(value => value.id === item.id);
            rejectSeason("A edição não pôde ser conciliada com a versão do servidor.", remote ? {
              crop: remote.crop, name: remote.name, startedAt: remote.startedAt.toISOString(),
              endedAt: remote.endedAt?.toISOString() ?? null, updatedAt: remote.updatedAt.toISOString(),
            } : undefined);
          } else if (["BAD_REQUEST", "FORBIDDEN", "NOT_FOUND", "CONFLICT", "PRECONDITION_FAILED"].includes(code ?? "")) {
            const detail = cause instanceof Error && cause.message.startsWith("O período da safra deve incluir")
              ? cause.message : "O servidor não aceitou estes dados ou o vínculo da safra mudou.";
            rejectSeason(detail);
          } else {
            throw cause;
          }
          continue;
        }
        updateState(previous => ({ ...previous, seasons: previous.seasons.map(value => value === item
          ? { ...value, updatedAt: saved.updatedAt.toISOString(), pendingOperation: undefined, pendingMutationId: undefined, syncStatus: "synced", syncConflictReason: undefined }
          : value) }));
        blockedSeasonIds.delete(item.id); sent += 1;
      }
      for (const item of outbound.harvests.filter(value => value.syncStatus === "pending")) {
        if (blockedFieldIds.has(item.fieldId) || blockedSeasonIds.has(item.seasonId)) continue;
        let saved;
        try {
          if (item.pendingOperation === "update" && (!item.pendingMutationId || !item.updatedAt)) throw new Error("A versão-base desta edição de colheita está ausente; atualize os dados antes de sincronizar.");
          saved = item.pendingOperation === "update"
            ? await harvestUpdate.mutateAsync({ id: item.id, mutationId: item.pendingMutationId!, expectedUpdatedAt: item.updatedAt!, quantityKg: item.quantityKg, areaHectares: item.areaHectares, harvestedAt: item.harvestedAt, notes: item.notes })
            : await harvestCreate.mutateAsync({ id: item.id, seasonId: item.seasonId, fieldId: item.fieldId, quantityKg: item.quantityKg, areaHectares: item.areaHectares, harvestedAt: item.harvestedAt, notes: item.notes });
        } catch (cause) {
          if (item.pendingOperation === "update" && cause instanceof Error && cause.message.includes("alterada no servidor")) {
            const latest = await serverHarvests.refetch(); const remote = latest.data?.find(value => value.id === item.id);
            updateState(previous => ({ ...previous, harvests: previous.harvests.map(value => value.id !== item.id ? value : { ...value, syncStatus: "conflict", serverVersion: remote ? { quantityKg: remote.quantityKg, areaHectares: remote.areaHectares, harvestedAt: remote.harvestedAt.toISOString(), notes: remote.notes, updatedAt: remote.updatedAt.toISOString() } : undefined }) }));
          }
          throw cause;
        }
        updateState(previous => ({ ...previous, harvests: previous.harvests.map(value => value.id === item.id ? { ...value, updatedAt: saved.updatedAt.toISOString(), pendingOperation: undefined, pendingMutationId: undefined, syncStatus: "synced" } : value) })); sent += 1;
      }
      if (cloudDataEnabled && state.tasks.some(item => item.syncStatus !== "synced")) throw new Error("Tarefas ainda não sincronizam com o provider cloud.");
      for (const item of outbound.tasks.filter(value => value.syncStatus === "pending_create")) {
        if (blockedFieldIds.has(item.fieldId)) continue;
        const saved = await taskCreate.mutateAsync({ id: item.id, fieldId: item.fieldId, assignedTo: item.assignedTo, title: item.title, description: item.description, dueAt: item.dueAt, status: item.status, repeatGroupId: item.repeatGroupId ?? null, repeatRule: item.repeatRule ?? null, repeatStartAt: item.repeatStartAt ?? null, repeatIndex: item.repeatIndex ?? null, repeatCount: item.repeatCount ?? null });
        updateState(previous => ({ ...previous, tasks: previous.tasks.map(value => value.id === item.id ? { ...value, updatedAt: saved.updatedAt.toISOString(), syncStatus: "synced" } : value) })); sent += 1;
      }
      for (const item of outbound.tasks.filter(value => value.syncStatus === "pending_update")) {
        if (blockedFieldIds.has(item.fieldId)) continue;
        if (!item.updatedAt || !item.pendingMutationId) throw new Error("A versão-base desta tarefa está ausente; atualize os dados antes de sincronizar.");
        try {
          const saved = await taskUpdate.mutateAsync({ id: item.id, mutationId: item.pendingMutationId, expectedUpdatedAt: item.updatedAt, fieldId: item.fieldId, assignedTo: item.assignedTo, title: item.title, description: item.description, dueAt: item.dueAt, status: item.status, completedAt: item.completedAt ?? null });
          updateState(previous => ({ ...previous, tasks: previous.tasks.map(value => value.id === item.id ? { ...value, updatedAt: saved.updatedAt.toISOString(), pendingMutationId: undefined, serverVersion: undefined, syncStatus: "synced" } : value) })); sent += 1;
        } catch (cause) {
          if (cause instanceof Error && cause.message.includes("alterada no servidor")) {
            const latest = await serverTasks.refetch(); const remote = latest.data?.find(value => value.id === item.id);
            updateState(previous => ({ ...previous, tasks: previous.tasks.map(value => value.id !== item.id ? value : { ...value, syncStatus: "conflict", serverVersion: remote ? { fieldId: remote.fieldId, assignedTo: remote.assignedTo, title: remote.title, description: remote.description, dueAt: remote.dueAt?.toISOString() ?? null, status: remote.status, completedAt: remote.completedAt?.toISOString() ?? null, updatedAt: remote.updatedAt.toISOString() } : undefined }) }));
          }
          throw cause;
        }
      }
      const removeOrder: LocalTrashEntry["type"][] = ["task", "finance", "harvest", "photo", "document", "occurrence", "treatment", "reference", "season", "field"];
      const restoreOrder: LocalTrashEntry["type"][] = ["field", "season", "reference", "treatment", "occurrence", "photo", "document", "harvest", "finance", "task"];
      const queuedDeletes = outbound.localTrash.filter(entry => entry.serverBacked && entry.pendingAction === "delete" && entry.mutationId)
        .sort((left, right) => removeOrder.indexOf(left.type) - removeOrder.indexOf(right.type));
      const queuedRestores = outbound.localTrash.filter(entry => entry.serverBacked && entry.pendingAction === "restore" && entry.mutationId)
        .sort((left, right) => restoreOrder.indexOf(left.type) - restoreOrder.indexOf(right.type));
      const queuedTrash = [...queuedDeletes, ...queuedRestores];
      for (const entry of queuedTrash) {
        try {
          if (entry.pendingAction === "delete") {
            const result = await trashRemove.mutateAsync({ type: entry.type, id: entry.record.id, mutationId: entry.mutationId! });
            const deletedAt = result.deletedAt?.toISOString() ?? entry.deletedAt;
            const expiresAt = new Date(new Date(deletedAt).getTime() + TRASH_RETENTION_MS).toISOString();
            updateState(previous => ({ ...previous, localTrash: previous.localTrash.map(item => item.type === entry.type && item.record.id === entry.record.id ? { ...item, deletedAt, expiresAt, serverState: "deleted", pendingAction: null } : item) }));
          } else if (entry.pendingAction === "restore") {
            await trashRestore.mutateAsync({ type: entry.type, id: entry.record.id, mutationId: entry.mutationId! });
            updateState(previous => ({ ...previous, localTrash: previous.localTrash.filter(item => !(item.type === entry.type && item.record.id === entry.record.id)) }));
          }
        } catch (error) {
          const permanent = error instanceof TRPCClientError && ["FORBIDDEN", "NOT_FOUND", "CONFLICT", "BAD_REQUEST", "PRECONDITION_FAILED"].includes(error.data?.code ?? "");
          if (!permanent) throw error;
          if (entry.pendingAction === "delete") updateState(previous => {
            const current = previous.localTrash.find(item => item.type === entry.type && item.record.id === entry.record.id);
            return current ? restoreFromLocalTrash(previous, current) : previous;
          });
          else updateState(previous => {
            const current = previous.localTrash.find(item => item.type === entry.type && item.record.id === entry.record.id);
            if (!current) return previous;
            const moved = moveToLocalTrash(previous, current.type, current.record.id, { deletedAt: current.deletedAt, mutationId: null, serverBacked: true });
            return { ...moved.state, localTrash: moved.state.localTrash.map(item => item.type === entry.type && item.record.id === entry.record.id ? { ...item, deletedAt: current.deletedAt, expiresAt: current.expiresAt, serverState: "deleted", pendingAction: null } : item) };
          });
          setToast(error.message);
          continue;
        }
        sent += 1;
      }
      for (const operation of outbound.trashOperations) {
        try {
          await trashRestore.mutateAsync({ type: operation.type, id: operation.id, mutationId: operation.mutationId });
          updateState(previous => ({ ...previous, trashOperations: previous.trashOperations.filter(item => item.mutationId !== operation.mutationId) }));
          sent += 1;
        } catch (error) {
          const permanent = error instanceof TRPCClientError && ["FORBIDDEN", "NOT_FOUND", "CONFLICT", "BAD_REQUEST", "PRECONDITION_FAILED"].includes(error.data?.code ?? "");
          if (!permanent) throw error;
          updateState(previous => ({ ...previous, trashOperations: previous.trashOperations.filter(item => item.mutationId !== operation.mutationId) }));
          setToast(error.message);
        }
      }
      if (sent) {
        updateState(previous => ({ ...previous, lastSyncAt: new Date().toISOString() }));
        if (cloudDataEnabled) await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["supabase", "fields"] }),
          queryClient.invalidateQueries({ queryKey: ["supabase", "occurrences"] }),
        ]);
        else await Promise.all([utils.fields.list.invalidate(), utils.occurrences.list.invalidate(), utils.treatments.list.invalidate(), utils.finance.list.invalidate(), utils.production.seasons.invalidate(), utils.production.harvests.invalidate(), utils.tasks.list.invalidate(), utils.trash.list.invalidate()]);
        if (!seasonNeedsReview) setToast(`${sent} registro${sent === 1 ? "" : "s"} sincronizado${sent === 1 ? "" : "s"}.`);
      }
    } catch {
      setToast("A sincronização ficou pendente. Os dados continuam salvos neste dispositivo.");
    } finally {
      syncBusy.current = false;
      if (seasonNeedsReview) setToast("Uma safra precisa de revisão. Abra Safras para conferir os dados salvos neste dispositivo.");
    }
  }, [user, demoMode, online, liveAccess, capabilities, workerFields, loaded, loadedScopeKey, scopeKey, state, fieldsCreate, fieldsUpdate, occurrenceCreate, canExecuteTreatment, treatmentPlan, treatmentExecute, financeCreate, financeUpdate, financeVoid, serverFinance, seasonCreate, seasonUpdate, harvestCreate, harvestUpdate, taskCreate, taskUpdate, serverTasks, trashRemove, trashRestore, updateState, utils, cloudDataEnabled, cloudMeQuery.data, queryClient]);
  const runAutoSync = useEffectEvent(() => { void syncPending(); });
  const autoSyncReady = online && !demoMode && !!user && loaded && loadedScopeKey === scopeKey &&
    (cloudDataEnabled || (!!liveAccess && capabilities.has("farms.read")));
  useEffect(() => {
    if (!autoSyncReady) return;
    // Mutation status and toast renders are not new work for the queue.
    const timer = window.setTimeout(runAutoSync, 350);
    return () => { window.clearTimeout(timer); };
  }, [autoSyncReady, scopeKey, capabilities, workerFields, state.fields, state.observations, state.treatments, state.financeEntries, state.seasons, state.harvests, state.tasks, state.localTrash, state.trashOperations]);

  const readableState = useMemo(() => {
    const scoped = restrictToAssignedFields(loadedScopeKey === scopeKey ? state : EMPTY_STATE, workerFields, capabilities.has("fields.create"));
    return readableFarmState(scoped, capabilities, workerFields?.userId);
  }, [state, loadedScopeKey, scopeKey, workerFields, capabilities]);
  const displayState = useMemo(() => deriveAgroState(readableState), [readableState]);
  const localTrashLabels: Record<LocalTrashEntry["type"], (entry: LocalTrashEntry) => string> = {
    field: entry => entry.type === "field" ? entry.record.name : "Talhão",
    occurrence: entry => entry.type === "occurrence" ? entry.record.title : "Ocorrência",
    photo: entry => entry.type === "photo" ? "Foto da ocorrência" : "Foto",
    document: entry => entry.type === "document" ? entry.record.displayName : "Documento PDF",
    treatment: entry => entry.type === "treatment" ? entry.record.product : "Manejo",
    reference: entry => entry.type === "reference" ? entry.record.title : "Referência",
    finance: entry => entry.type === "finance" ? entry.record.description : "Lançamento financeiro",
    season: entry => entry.type === "season" ? entry.record.name : "Safra",
    harvest: entry => entry.type === "harvest" ? entry.record.notes || `${entry.record.quantityKg} kg` : "Colheita",
    task: entry => entry.type === "task" ? entry.record.title : "Tarefa",
  };
  const remoteTrash = online ? (trashQuery.data ?? []).filter(item => canReadFarmTrash(item.type, capabilities)) : [];
  const remoteTrashIds = new Set(remoteTrash.map(item => `${item.type}:${item.id}`));
  const localTrashItems: TrashDisplayEntry[] = readableState.localTrash.filter(entry => entry.pendingAction !== "restore")
    .filter(entry => !remoteTrashIds.has(`${entry.type}:${entry.record.id}`))
    .map(entry => ({ type: entry.type, id: entry.record.id, label: localTrashLabels[entry.type](entry), deletedAt: new Date(entry.deletedAt), expiresAt: entry.expiresAt, restorable: Date.now() < new Date(entry.expiresAt).getTime(), pending: entry.serverBacked && entry.pendingAction !== null }));
  const trashItems: TrashDisplayEntry[] = [...remoteTrash, ...localTrashItems];
  const localTrashKeys = new Set(readableState.localTrash.map(entry => `${entry.type}:${entry.record.id}`));

  const signOut = async () => {
    if (demoMode) { setDemoMode(false); setLocation("/"); return; }
    lockOfflineFarmAccess(scopeKey);
    setUnlockedScopeKey(null);
    setState(EMPTY_STATE);
    setLoaded(false); setLoadedScopeKey(null);
    try {
      if (cloudDataEnabled) { await supabaseBrowser.signOut(); await queryClient.invalidateQueries({ queryKey: ["supabase", "profile"] }); }
      else await utils.client.agroAuth.logout.mutate();
    } catch { /* local sign-out still works while offline */ }
    finally {
      if (cloudDataEnabled) { localStorage.removeItem("agrohub-cloud-profile"); setCloudCachedUser(null); }
      else { localStorage.removeItem("agrohub-local-profile"); setCachedUser(null); await utils.agroAuth.me.invalidate(); }
    }
  };
  const submitOfflineAccess = async (pin: string, validityDays: number, setup: boolean) => {
    if (setup) await setupOfflineFarmAccess(scopeKey, pin, validityDays);
    else await unlockOfflineFarmAccess(scopeKey, pin, !online);
    setOfflineFarmValidity(scopeKey, validityDays);
    setUnlockedScopeKey(scopeKey);
  };
  const resetOfflineAccess = async () => {
    if (!online || !verifiedUser) return;
    const confirmed = window.confirm("Apagar os dados e o PIN local deste dispositivo? Alterações ainda não sincronizadas serão perdidas.");
    if (!confirmed) return;
    await clearOfflineFarmCache(scopeKey);
    setState(EMPTY_STATE); setLoaded(false); setLoadedScopeKey(null); setUnlockedScopeKey(null);
  };
  const startDemo = () => { setDemoMode(true); setLocation("/"); };
  if (!cloudDataEnabled && invitationToken) return <InviteAcceptScreen token={invitationToken} onAccepted={async () => { setInvitationToken(""); window.history.replaceState({}, "", window.location.pathname + window.location.search); await Promise.all([utils.agroAuth.me.invalidate(), utils.agroAuth.status.invalidate(), utils.workspace.current.invalidate()]); }} />;
  if (!demoMode && sessionRevalidatePending) return <div className="auth-screen"><div className="auth-form-side"><div className="auth-card" role="status">Validando novamente a sessão…</div></div></div>;
  const offlineVaultMetadata = vaultIdentity ? getOfflineFarmAccess(scopeKey) : null;
  if (!demoMode && vaultIdentity && !user && (!online || verifiedUser)) {
    return <OfflineAccessGate identityName={vaultIdentity.name} online={online} metadata={offlineVaultMetadata} onUnlock={submitOfflineAccess} onReset={resetOfflineAccess} canReset={Boolean(online && verifiedUser)} />;
  }
  if (!demoMode && !user) {
    if (online && (cloudMeQuery.isLoading || !cloudDataEnabled && meQuery.isLoading)) return <div className="auth-screen"><div className="auth-form-side"><div className="auth-card" role="status">Validando a sessão…</div></div></div>;
    return <AuthScreen ownerExists={Boolean(statusQuery.data?.ownerExists)} serviceReady={cloudDataEnabled ? supabaseBrowser.configured : statusQuery.data?.ready ?? false} emailReady={Boolean(statusQuery.data?.emailReady)} verifyError={verificationError} resetToken={passwordResetToken} onClearResetToken={() => setPasswordResetToken("")} cloudMode={cloudDataEnabled} onDemo={startDemo} />;
  }
  if (!loaded) return <div className="auth-screen"><div className="auth-form-side"><div className="auth-card">Carregando dados locais do campo…</div></div></div>;

  const navCapability: Record<string, AgroCapability | null> = { "/": null, "/talhoes": "fields.read", "/ocorrencias": "occurrences.read", "/manejos": "treatments.read", "/tarefas": "tasks.read", "/financeiro": "finance.read", "/safras": "seasons.read", "/biblioteca": "library.read", "/assistente": "assistant.use", "/relatorios": "reports.read", "/administracao": "team.manage", "/lixeira": "team.manage" };
  const visibleNav = NAV.filter(item => !navCapability[item.path] || capabilities.has(navCapability[item.path]!));
  const current = NAV.find(item => item.path === location) ?? NAV[0];
  const accessDenied = Boolean(!demoMode && user && navCapability[current.path] && !capabilities.has(navCapability[current.path]!));
  const accessUnconfirmed = Boolean(user && !cloudDataEnabled && localCapabilities === undefined);
  const trashCapability: Record<TrashEntry["type"], AgroCapability> = { field: "fields.create", occurrence: "occurrences.create", photo: "occurrences.create", document: "occurrences.create", reference: "library.create", treatment: "treatments.plan", finance: "finance.update", season: "seasons.update", harvest: "harvests.update", task: "tasks.create" };
  const canTrashType = (type: TrashEntry["type"]) => canReadFarmTrash(type, capabilities) && capabilities.has(trashCapability[type]) && !demoMode && !cloudDataEnabled;
  const pendingCount = state.fields.filter(field => field.syncStatus === "pending" || field.syncStatus === "conflict").length + state.observations.filter(item => item.syncStatus !== "synced").length + state.treatments.filter(item => item.syncStatus === "pending" || item.pendingPlan || item.pendingExecution).length + state.financeEntries.filter(item => item.syncStatus !== "synced").length + state.seasons.filter(item => item.syncStatus !== "synced").length + state.harvests.filter(item => item.syncStatus !== "synced").length + state.tasks.filter(item => item.syncStatus !== "synced").length + state.localTrash.filter(item => item.serverBacked && item.pendingAction !== null).length + state.trashOperations.length;
  const actor = user?.name ?? "Equipe de campo";
  const roleLabel = user?.role === "owner" ? "Proprietário" : user?.role === "admin" ? "Administrador" : user ? "Usuário de campo" : "Modo demonstração";

  const addField = async (draft: Omit<Field, "id" | "status" | "syncStatus">) => {
    const id = crypto.randomUUID();
    const newField: Field = { ...draft, id, status: "unvisited", syncStatus: demoMode ? "synced" : "pending" };
    updateState(previous => ({ ...previous, fields: [newField, ...previous.fields] }));
    if (!demoMode && online) { void syncPending(); }
    setModal(null); setToast("Talhão salvo neste dispositivo.");
  };
  const saveFieldBoundary = async (draft: Omit<Field, "id" | "status" | "syncStatus">) => {
    const selected = fieldEditing;
    if (!selected) return;
    updateState(previous => ({ ...previous, fields: previous.fields.map(field => field.id === selected.id ? stageFieldBoundaryUpdate(field, draft.boundary, crypto.randomUUID()) : field) }));
    setFieldEditing(null); setModal(null);
    setToast("Perímetro salvo criptografado neste dispositivo; aguardando sincronização.");
    if (online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const resolveFieldGeometry = (id: string, resolution: "server" | "reapply") => {
    updateState(previous => resolveFieldBoundaryConflict(previous, id, resolution, resolution === "reapply" ? crypto.randomUUID() : undefined));
    setToast(resolution === "server" ? "A versão do servidor foi aplicada neste dispositivo." : "Seu perímetro foi reaplicado sobre a versão atual e será sincronizado.");
    if (resolution === "reapply" && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const addOccurrence = (item: Observation) => {
    updateState(previous => ({
      ...previous,
      fields: previous.fields.map(field => field.id !== item.fieldId ? field : {
        ...field,
        lastVisit: item.date,
        status: (item.severity === "Alta" || item.severity === "Crítica") ? "critical" : item.severity === "Média" || item.severity === "Baixa" ? "attention" : "healthy",
      }),
      observations: [item, ...previous.observations],
    }));
    setModal(null); setToast("Vistoria registrada. A gravação local será confirmada pelo armazenamento do dispositivo.");
    if (!demoMode && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const retryOccurrenceWithNewId = (id: string) => {
    const nextId = crypto.randomUUID();
    updateState(previous => ({
      ...previous,
      observations: previous.observations.map(item => item.id === id ? { ...item, id: nextId, syncStatus: "pending", syncConflictReason: undefined } : item),
      treatments: previous.treatments.map(item => item.occurrenceId === id ? { ...item, occurrenceId: nextId } : item),
      localTrash: previous.localTrash.map(entry => entry.type === "occurrence" && entry.record.id === id ? { ...entry, record: { ...entry.record, id: nextId } } : entry),
    }));
    setToast("A vistoria local foi mantida e será enviada com um novo identificador.");
    if (online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const reassignOccurrenceField = (id: string, fieldId: string) => {
    const targetField = state.fields.find(field => field.id === fieldId);
    const occurrence = state.observations.find(item => item.id === id);
    if (!targetField || !isUuid(fieldId) || !occurrence || occurrence.syncStatus !== "conflict") return;
    updateState(previous => reassignConflictedOccurrenceField(previous, id, fieldId));
    setToast("Talhão vinculado. A vistoria e as fotos locais foram preservadas e serão sincronizadas.");
    if (online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const retryFieldWithNewId = (id: string) => {
    const newId = crypto.randomUUID();
    updateState(previous => retryConflictedFieldWithNewId(previous, id, newId));
    setToast("Talhão e registros dependentes ainda não enviados receberam um novo identificador.");
    if (online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const addReference = (item: ReferenceItem) => {
    if (cloudDataEnabled && !demoMode) {
      setModal(null);
      setToast("A biblioteca visual ainda não sincroniza com a nuvem. Nenhuma referência foi registrada.");
      return;
    }
    updateState(previous => ({ ...previous, references: [item, ...previous.references] }));
    setModal(null); setToast("Referência salva para consulta neste dispositivo.");
  };
  const addFinanceEntry = (item: Omit<FinanceEntry, "syncStatus">) => {
    if (cloudDataEnabled && !demoMode) {
      setModal(null);
      setToast("O módulo financeiro não está habilitado no provider cloud; nenhum lançamento foi registrado.");
      return;
    }
    updateState(previous => ({ ...previous, financeEntries: [{ ...item, pendingOperation: demoMode ? undefined : "create", syncStatus: demoMode ? "synced" : "pending" }, ...previous.financeEntries] }));
    setModal(null);
    setToast(demoMode ? "Exemplo adicionado somente nesta demonstração." : online ? "Lançamento salvo localmente; sincronização iniciada." : "Lançamento salvo neste dispositivo para sincronizar quando houver conexão.");
    if (!demoMode && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const updateFinanceEntry = (item: FinanceEntry) => {
    updateState(previous => ({ ...previous, financeEntries: previous.financeEntries.map(current => {
      if (current.id !== item.id) return current;
      const queuedCreate = current.syncStatus === "pending" && current.pendingOperation === "create";
      return { ...item, updatedAt: current.updatedAt, pendingOperation: demoMode ? undefined : queuedCreate ? "create" : "update", pendingMutationId: demoMode || queuedCreate ? undefined : crypto.randomUUID(), serverVersion: undefined, syncStatus: demoMode ? "synced" : "pending" };
    }) }));
    setFinanceEditing(null); setModal(null);
    setToast(demoMode ? "Exemplo atualizado nesta demonstração." : "Alteração salva neste dispositivo e enfileirada para sincronização.");
    if (!demoMode && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const voidFinanceEntry = (id: string, reason: string) => {
    updateState(previous => ({ ...previous, financeEntries: previous.financeEntries.map(item => {
      if (item.id !== id) return item;
      const queuedCreate = item.syncStatus === "pending" && item.pendingOperation === "create";
      const pendingPriorUpdate = !demoMode && item.pendingOperation === "update" && item.pendingMutationId && item.updatedAt ? { mutationId: item.pendingMutationId, expectedUpdatedAt: item.updatedAt, kind: item.kind, category: item.category, description: item.description, amountCents: item.amountCents, occurredAt: item.occurredAt, dueAt: item.dueAt, settledAt: item.settledAt, fieldId: item.fieldId, seasonId: item.seasonId ?? null } : undefined;
      return { ...item, voidedAt: new Date().toISOString(), voidReason: reason, pendingOperation: demoMode ? undefined : queuedCreate ? "create" : "void", pendingMutationId: demoMode ? undefined : crypto.randomUUID(), pendingPriorUpdate, syncStatus: demoMode ? "synced" : "pending" };
    }) }));
    setFinanceVoiding(null); setToast(demoMode ? "Exemplo estornado nesta demonstração." : "Estorno registrado localmente e enfileirado para sincronização.");
    if (!demoMode && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const resolveFinanceConflict = (id: string, useLocal: boolean) => {
    updateState(previous => ({ ...previous, financeEntries: previous.financeEntries.map(item => {
      if (item.id !== id || !item.serverVersion) return item;
      if (!useLocal) return { ...item, ...item.serverVersion, serverVersion: undefined, pendingOperation: undefined, pendingMutationId: undefined, pendingPriorUpdate: undefined, syncStatus: "synced" };
      const expectedUpdatedAt = item.serverVersion.updatedAt ?? "";
      const rebasedPrior = item.voidedAt
        ? { mutationId: crypto.randomUUID(), expectedUpdatedAt, kind: item.kind, category: item.category, description: item.description, amountCents: item.amountCents, occurredAt: item.occurredAt, dueAt: item.dueAt, settledAt: item.settledAt, fieldId: item.fieldId, seasonId: item.seasonId ?? null }
        : item.pendingPriorUpdate ? { ...item.pendingPriorUpdate, expectedUpdatedAt, mutationId: crypto.randomUUID() } : undefined;
      return { ...item, updatedAt: expectedUpdatedAt, serverVersion: undefined, pendingPriorUpdate: rebasedPrior, pendingOperation: item.voidedAt || item.pendingOperation === "void" ? "void" : "update", pendingMutationId: crypto.randomUUID(), syncStatus: "pending" };
    }) }));
    setToast(useLocal ? "Versão local mantida para reaplicar sobre a versão atual do servidor." : "Versão do servidor aplicada; alteração local descartada.");
    if (useLocal && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const addSeason = (item: Omit<Season, "syncStatus">) => {
    if (cloudDataEnabled && !demoMode) { setToast("Safras ainda não sincronizam com o provider cloud. Nenhuma safra foi registrada."); return; }
    updateState(previous => ({ ...previous, seasons: [{ ...item, pendingOperation: demoMode ? undefined : "create", syncStatus: demoMode ? "synced" : "pending" }, ...previous.seasons] }));
    setToast(demoMode ? "Safra de demonstração adicionada localmente." : "Safra salva neste dispositivo e enfileirada para sincronização.");
    if (!demoMode && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const addHarvest = (item: Omit<Harvest, "syncStatus">) => {
    if (cloudDataEnabled && !demoMode) { setToast("Colheitas ainda não sincronizam com o provider cloud. Nenhuma colheita foi registrada."); return; }
    updateState(previous => ({ ...previous, harvests: [{ ...item, pendingOperation: demoMode ? undefined : "create", syncStatus: demoMode ? "synced" : "pending" }, ...previous.harvests] }));
    setToast(demoMode ? "Colheita de demonstração adicionada localmente." : "Colheita salva neste dispositivo e enfileirada para sincronização.");
    if (!demoMode && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const updateSeason = (item: Season) => {
    updateState(previous => ({ ...previous, seasons: previous.seasons.map(current => {
      if (current.id !== item.id) return current;
      const isQueuedCreate = current.syncStatus !== "synced" && (current.pendingOperation ?? "create") === "create";
      return { ...item, updatedAt: current.updatedAt, pendingOperation: demoMode ? undefined : isQueuedCreate ? "create" : "update",
        pendingMutationId: demoMode || isQueuedCreate ? undefined : crypto.randomUUID(), serverVersion: undefined,
        syncConflictReason: undefined, syncStatus: demoMode ? "synced" : "pending" };
    }) }));
    setToast(demoMode ? "Safra de demonstração atualizada." : online ? "Alteração da safra salva neste dispositivo e enfileirada." : "Alteração da safra salva offline; será sincronizada ao reconectar.");
    if (!demoMode && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const updateHarvest = (item: Harvest) => {
    updateState(previous => ({ ...previous, harvests: previous.harvests.map(current => {
      if (current.id !== item.id) return current;
      const isQueuedCreate = current.syncStatus === "pending" && (current.pendingOperation ?? "create") === "create";
      return { ...item, updatedAt: current.updatedAt, pendingOperation: demoMode ? undefined : isQueuedCreate ? "create" : "update", pendingMutationId: demoMode || isQueuedCreate ? undefined : current.pendingMutationId ?? crypto.randomUUID(), syncStatus: demoMode ? "synced" : "pending" };
    }) }));
    setToast(demoMode ? "Colheita de demonstração atualizada." : online ? "Alteração da colheita salva neste dispositivo e enfileirada." : "Alteração da colheita salva offline; será sincronizada ao reconectar.");
    if (!demoMode && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const resolveSeasonConflict = (id: string, useLocal: boolean) => {
    updateState(previous => ({ ...previous, seasons: previous.seasons.map(item => {
      if (item.id !== id || item.syncStatus !== "conflict" || !item.serverVersion) return item;
      if (!useLocal) return { ...item, ...item.serverVersion, serverVersion: undefined, pendingOperation: undefined, pendingMutationId: undefined, syncConflictReason: undefined, syncStatus: "synced" };
      return { ...item, updatedAt: item.serverVersion.updatedAt, serverVersion: undefined, pendingOperation: "update", pendingMutationId: crypto.randomUUID(), syncConflictReason: undefined, syncStatus: "pending" };
    }) }));
    setToast(useLocal ? "Sua versão local será aplicada ao servidor." : "A versão do servidor foi carregada.");
    if (useLocal && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const resolveHarvestConflict = (id: string, useLocal: boolean) => {
    updateState(previous => ({ ...previous, harvests: previous.harvests.map(item => {
      if (item.id !== id || item.syncStatus !== "conflict" || !item.serverVersion) return item;
      if (!useLocal) return { ...item, ...item.serverVersion, serverVersion: undefined, pendingOperation: undefined, pendingMutationId: undefined, syncStatus: "synced" };
      return { ...item, updatedAt: item.serverVersion.updatedAt, serverVersion: undefined, pendingOperation: "update", pendingMutationId: crypto.randomUUID(), syncStatus: "pending" };
    }) }));
    setToast(useLocal ? "Sua versão local será aplicada ao servidor." : "A versão do servidor foi carregada.");
    if (useLocal && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const addTask = (items: Array<Omit<Task, "syncStatus" | "status" | "createdAt">>) => {
    if (cloudDataEnabled && !demoMode) { setToast("Tarefas ainda não sincronizam com o provider cloud. Nenhuma tarefa foi registrada."); return; }
    const createdAt = new Date().toISOString();
    updateState(previous => ({ ...previous, tasks: [...items.map(item => ({ ...item, status: "open" as const, createdAt, syncStatus: demoMode ? "synced" as const : "pending_create" as const })), ...previous.tasks] }));
    setToast(demoMode ? `${items.length} tarefa(s) de exemplo adicionada(s) localmente.` : `${items.length} tarefa(s) salva(s) no dispositivo e enfileirada(s) para sincronização.`);
    if (!demoMode && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const changeTaskStatus = (taskId: string, status: Task["status"]) => {
    if (cloudDataEnabled && !demoMode) { setToast("Tarefas ainda não sincronizam com o provider cloud."); return; }
    const completedAt = status === "completed" ? new Date().toISOString() : null;
    updateState(previous => ({ ...previous, tasks: previous.tasks.map(item => {
      if (item.id !== taskId) return item;
      const newCompletion = status === "completed" && item.status !== "completed" ? completedAt : null;
      return { ...item, status, completedAt: newCompletion ?? item.completedAt ?? null,
        completionHistory: newCompletion ? [...(item.completionHistory ?? []), newCompletion] : item.completionHistory,
        pendingMutationId: item.syncStatus === "pending_create" || demoMode ? item.pendingMutationId : crypto.randomUUID(), syncStatus: item.syncStatus === "pending_create" ? "pending_create" : demoMode ? "synced" : "pending_update" };
    }) }));
    if (!demoMode && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const updateTask = (item: Task) => {
    if (cloudDataEnabled && !demoMode) { setToast("Tarefas ainda não sincronizam com o provider cloud."); return; }
    updateState(previous => ({ ...previous, tasks: previous.tasks.map(current => {
      if (current.id !== item.id) return current;
      const newCompletion = item.status === "completed" && current.status !== "completed"
        ? item.completedAt ?? new Date().toISOString() : null;
      return { ...item, completedAt: newCompletion ?? item.completedAt,
        completionHistory: newCompletion ? [...(current.completionHistory ?? []), newCompletion] : current.completionHistory,
        syncStatus: current.syncStatus === "pending_create" ? "pending_create" : demoMode ? "synced" : "pending_update",
        updatedAt: current.updatedAt, pendingMutationId: current.syncStatus === "pending_create" || demoMode ? undefined : crypto.randomUUID(), serverVersion: undefined };
    }) }));
    setToast(demoMode ? "Tarefa de exemplo atualizada." : "Edição salva neste dispositivo e enfileirada para sincronização.");
    if (!demoMode && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const resolveTaskConflict = (id: string, useLocal: boolean) => {
    updateState(previous => ({ ...previous, tasks: previous.tasks.map(item => {
      if (item.id !== id || item.syncStatus !== "conflict" || !item.serverVersion) return item;
      if (!useLocal) return { ...item, ...item.serverVersion, serverVersion: undefined, pendingMutationId: undefined, syncStatus: "synced" };
      return { ...item, updatedAt: item.serverVersion.updatedAt, serverVersion: undefined, pendingMutationId: crypto.randomUUID(), syncStatus: "pending_update" };
    }) }));
    setToast(useLocal ? "Sua versão local será reaplicada sobre a versão atual do servidor." : "A versão do servidor foi carregada.");
    if (useLocal && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const resolveOccurrence = async (id: string) => {
    const item = state.observations.find(value => value.id === id);
    if (!item) return;
    try {
      if (!demoMode) {
        if (cloudDataEnabled) {
          await supabaseBrowser.resolveOccurrence(id);
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["supabase", "occurrences"] }),
            queryClient.invalidateQueries({ queryKey: ["supabase", "fields"] }),
          ]);
        } else {
          await occurrenceResolve.mutateAsync({ id });
          await Promise.all([utils.occurrences.list.invalidate(), utils.fields.list.invalidate()]);
        }
      }
      updateState(previous => ({ ...previous, observations: previous.observations.map(value => value.id === id ? { ...value, resolved: true } : value) }));
      setToast("Ocorrência encerrada; o semáforo foi atualizado.");
    } catch (cause) { setToast(cause instanceof Error ? cause.message : "Não foi possível encerrar a ocorrência."); }
  };
  const executeTreatment = async (item: Treatment, details: { weather: string; quantity: string; quantityUsed: number }) => {
    if (cloudDataEnabled && !demoMode) {
      setToast("Manejos ainda não sincronizam com a nuvem. Nenhuma baixa foi registrada.");
      return;
    }
    const executedAt = new Date().toISOString();
    const next = { ...state, treatments: state.treatments.map(treatment => treatment.id === item.id ? { ...treatment, status: "executed" as const, executedAt, weather: details.weather, quantity: details.quantity, pendingExecution: demoMode ? undefined : { weather: details.weather, quantityUsed: details.quantityUsed, executedAt }, syncStatus: demoMode ? "synced" as const : "pending" as const } : treatment) };
    try { await saveFarmState(scopeKey, next); }
    catch { setToast("A baixa não foi aplicada porque a fila não pôde ser salva neste dispositivo."); return; }
    updateState(() => next);
    setToast(demoMode ? "Baixa de exemplo registrada localmente." : online ? "Baixa salva neste dispositivo e enfileirada para sincronização." : "Baixa salva offline; será sincronizada ao reconectar.");
    if (!demoMode && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const planTreatment = async (draft: { fieldId: string; occurrenceId: string | null; product: string; dose: number; sprayVolume: number; deadline: string }) => {
    const item: Treatment = { id: crypto.randomUUID(), fieldId: draft.fieldId, occurrenceId: draft.occurrenceId, product: draft.product, dose: String(draft.dose), sprayVolume: String(draft.sprayVolume), deadline: draft.deadline, status: "planned", plannedBy: actor, pendingPlan: !demoMode, syncStatus: demoMode ? "synced" : "pending" };
    const next = { ...state, treatments: [item, ...state.treatments] };
    try { await saveFarmState(scopeKey, next); }
    catch { setToast("O planejamento não foi aplicado porque a fila não pôde ser salva neste dispositivo."); return; }
    updateState(() => next);
    setToast(demoMode ? "Manejo de exemplo salvo neste dispositivo." : online ? "Manejo salvo neste dispositivo e enfileirado para sincronização." : "Manejo salvo offline; será sincronizado ao reconectar.");
    if (!demoMode && online) window.setTimeout(() => { void syncPending(); }, 50);
  };
  const exportData = () => {
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), state: readableState }, null, 2)], { type: "application/json" });
    const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = `agrohub-export-${new Date().toISOString().slice(0, 10)}.json`; link.click(); URL.revokeObjectURL(link.href);
  };

  return (
    <DemoMapContext.Provider value={demoMode}>
    <div className="app-shell">
      {storageError && <div className="storage-warning" role="alert">{storageError}</div>}
      {accessStorageError && !demoMode && !cloudDataEnabled && <div className="storage-warning" role="alert">Não foi possível guardar ou ler as permissões deste perfil. Valide o acesso online antes de usar outra sessão offline.</div>}
      <aside className="sidebar">
        <div className="brand-lockup"><div className="brand-mark"><img src="/agrohub-mark.svg" alt="" /></div><div className="brand-text"><div className="brand-name">AgroHub</div><div className="brand-sub">Caderno de campo</div></div></div>
        <div className="nav-caption">Operação</div>
        <nav className="side-nav" aria-label="Navegação principal">
          {visibleNav.map(item => <a key={item.path} href={item.path} aria-label={item.label} aria-current={current.path === item.path ? "page" : undefined} onClick={event => { event.preventDefault(); setLocation(item.path); }} className={cx("nav-link", current.path === item.path && "active")}><item.icon /><span className="nav-label--desktop">{item.label}</span><span className="nav-label--mobile">{"mobileLabel" in item ? item.mobileLabel : item.label}</span>{item.path === "/ocorrencias" && state.observations.some(value => !value.resolved && (value.severity === "Alta" || value.severity === "Crítica")) && <span className="nav-count">{state.observations.filter(value => !value.resolved && (value.severity === "Alta" || value.severity === "Crítica")).length}</span>}</a>)}
          <button className={cx("nav-link", "mobile-more-toggle", mobileMoreOpen && "active")} aria-expanded={mobileMoreOpen} onClick={() => setMobileMoreOpen(value => !value)}><MoreHorizontal /><span>Mais</span></button>
          {mobileMoreOpen && <div className="mobile-more-menu">{visibleNav.filter(item => !["/", "/talhoes", "/ocorrencias", "/financeiro", "/assistente"].includes(item.path)).map(item => <a key={item.path} href={item.path} aria-label={item.label} aria-current={current.path === item.path ? "page" : undefined} onClick={event => { event.preventDefault(); setLocation(item.path); setMobileMoreOpen(false); }} className={cx("nav-link", current.path === item.path && "active")}><item.icon /><span className="nav-label--desktop">{item.label}</span><span className="nav-label--mobile">{"mobileLabel" in item ? item.mobileLabel : item.label}</span></a>)}</div>}
        </nav>
        <div className="sidebar-grow" />
        <PwaInstallControl />
        <div className="sync-card">
          <div className="sync-title"><span>{demoMode ? "Armazenamento local" : "Fila de sincronização"}</span>{online ? <Wifi size={14} color="#9cdda7" /> : <WifiOff size={14} color="#efb067" />}</div>
          <div className="sync-sub">{demoMode ? "Demonstração isolada neste navegador." : pendingCount ? `${pendingCount} registro${pendingCount === 1 ? "" : "s"} aguardando envio.` : state.lastSyncAt ? `Última sincronização ${fmtDate(state.lastSyncAt)}.` : "Sem ações pendentes neste dispositivo."}</div>
          {!demoMode && pendingCount > 0 && <button className="button small secondary" style={{ width: "100%", marginTop: 10 }} onClick={() => void syncPending()}><CloudUpload size={13} /> Sincronizar agora</button>}
        </div>
        <div className="user-chip"><div className="avatar-circle">{(user?.name ?? "D").slice(0, 1).toUpperCase()}</div><div className="user-text"><div className="user-name">{user?.name ?? "Demonstração AgroHub"}</div><div className="user-role">{roleLabel}</div></div><button className="signout" title={demoMode ? "Sair da demonstração" : "Encerrar sessão"} onClick={() => void signOut()}><LogOut size={15} /></button></div>
      </aside>
      <main className="main-wrap">
        <header className="topbar">
          {membershipsQuery.data && membershipsQuery.data.length > 1 && <label className="farm-select" style={{ padding: "4px 8px" }}><select aria-label="Espaço de trabalho selecionado" value={user?.workspaceId ?? ""} onChange={event => selectWorkspace.mutate({ workspaceId: event.target.value })} disabled={!online || selectWorkspace.isPending} style={{ border: 0, background: "transparent", color: "inherit", font: "inherit", maxWidth: 190 }}><option value="" disabled>Selecione o espaço</option>{membershipsQuery.data.map(space => <option key={space.id} value={space.id}>{space.name}</option>)}</select><ChevronDown size={13} /></label>}
          {demoMode || cloudDataEnabled ? <button className="farm-select" onClick={() => setLocation("/administracao")}><Sprout size={15} color="#477b52" /> Fazenda {demoMode ? "· Boa Esperança (amostra)" : "· Propriedade"}<ChevronDown size={13} /></button> : <label className="farm-select" style={{ padding: "4px 8px" }}><Sprout size={15} color="#477b52" /><select aria-label="Fazenda selecionada" value={user?.farmId ?? ""} onChange={event => selectFarm.mutate({ farmId: event.target.value })} disabled={!workspaceQuery.data || !online || selectFarm.isPending} style={{ border: 0, background: "transparent", color: "inherit", font: "inherit", maxWidth: 210 }}><option value="" disabled>Selecione a fazenda</option>{workspaceQuery.data?.farms.map(farm => <option key={farm.id} value={farm.id}>{farm.name}</option>)}</select><ChevronDown size={13} /></label>}
          <div className="topbar-right">
            <div className="connection-pill"><span className="connection-dot" style={{ background: online ? undefined : "#d68a37" }} />{online ? "Rede disponível" : "Sem conexão"}</div>
            {setPreference && <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="icon-button theme-toggle" type="button" aria-label="Tema" title="Tema">
                  {theme === "dark" ? <Moon size={16} /> : <Sun size={16} />}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup value={preference} onValueChange={value => setPreference(value as ThemePreference)}>
                  <DropdownMenuRadioItem value="light">Claro</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="dark">Escuro</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="system">Acompanhar dispositivo</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>}
            <button className="icon-button" aria-label="Ajuda" onClick={() => setToast("Dados de campo são salvos primeiro neste dispositivo.")}><CircleHelp size={16} /></button>
            <button className="avatar-circle" style={{ border: 0 }} title={roleLabel}>{(user?.name ?? "D").slice(0, 1).toUpperCase()}</button>
          </div>
        </header>
        <section className="content-area">
          {demoMode && <div className="demo-banner"><AlertTriangle size={15} /><span><strong>Modo demonstração.</strong> Estes dados são exemplos locais e não representam uma fazenda real nem sincronizam com servidor.</span><button onClick={() => { setDemoMode(false); setLocation("/"); }}>Acessar conta</button></div>}
          {!demoMode && (!online || sessionRevalidateFailed) && <div className="disclaimer" role="note"><WifiOff size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />{sessionRevalidateFailed ? "O servidor não conseguiu validar a sessão. Os dados continuam apenas no modo local protegido; revogações remotas só são confirmadas quando o servidor responde." : "Offline: alterações ficam criptografadas neste dispositivo e só sincronizam ao reconectar. Revogações e limpezas remotas também só são recebidas na reconexão."} O acesso local expira em {offlineVaultMetadata?.validityDays ?? DEFAULT_OFFLINE_VALIDITY_DAYS} dias.{sessionRevalidateFailed && <button className="button secondary small" type="button" style={{ marginLeft: 10 }} onClick={() => { setSessionRevalidateFailed(false); setOnline(true); setSessionRevalidatePending(true); }}>Tentar validar sessão</button>}</div>}
          {accessUnconfirmed ? <section className="panel"><EmptyState icon={<LockKeyhole />} title="Permissões não confirmadas" detail="Conecte-se ao AgroHub para validar as permissões deste perfil. Os registros locais continuam guardados." /></section>
            : accessDenied || !capabilities.has("farms.read") ? <section className="panel"><EmptyState icon={<LockKeyhole />} title="Acesso restrito" detail="Seu perfil não possui acesso a esta área. Fale com o proprietário ou administrador da fazenda." /></section> : <>
          <PageHeading page={current.path} allowFieldAdd={capabilities.has("fields.create")} allowOccurrenceAdd={capabilities.has("occurrences.create")} allowReferenceAdd={false} onAdd={() => setModal(current.path === "/talhoes" ? "field" : "occurrence")} />
          {current.path === "/" && <Dashboard state={displayState} farmBoundary={farmBoundary} onNavigate={setLocation} />}
          {current.path === "/talhoes" && <FieldsPage state={displayState} farmBoundary={farmBoundary} online={online} canReadSeasons={capabilities.has("seasons.read")} canReadHarvests={capabilities.has("harvests.read")} canReadOccurrences={capabilities.has("occurrences.read")} canReadTasks={capabilities.has("tasks.read")} canReadTreatments={capabilities.has("treatments.read")} canReadFinance={capabilities.has("finance.read")} canReadDocuments={capabilities.has("occurrences.read") && capabilities.has("farms.read")} canManageFields={capabilities.has("fields.create")} canEditFields={capabilities.has("fields.update") && !demoMode && !cloudDataEnabled} canTrash={canTrashType("field")} onTrash={id => requestTrashRemoval("field", id, "talhão")} onRetryConflict={retryFieldWithNewId} onResolveGeometryConflict={resolveFieldGeometry} onEdit={field => { setFieldEditing(field); setModal("field"); }} onAdd={() => setModal("field")} />}
          {current.path === "/ocorrencias" && <OccurrencesPage state={displayState} online={online} canCreate={capabilities.has("occurrences.create")} onReassignField={reassignOccurrenceField} cachingPhotoId={cachingPhotoId} replacingDocumentId={replacingDocumentId} onCachePhotoOffline={id => void cachePhotoOffline(id)} onReplaceDocument={(occurrenceId, documentId, file) => void replaceOccurrenceDocument(occurrenceId, documentId, file)} canTrash={canTrashType("occurrence")} onTrash={id => requestTrashRemoval("occurrence", id, "ocorrência")} canTrashPhoto={canTrashType("photo")} onTrashPhoto={id => requestTrashRemoval("photo", id, "foto")} canTrashDocument={canTrashType("document")} onTrashDocument={id => requestTrashRemoval("document", id, "documento PDF")} canResolve={Boolean(capabilities.has("occurrences.resolve") && online)} onResolve={id => void resolveOccurrence(id)} onRetryConflict={retryOccurrenceWithNewId} onAdd={() => setModal("occurrence")} />}
          {current.path === "/manejos" && <TreatmentsPage state={displayState} cloudMode={cloudDataEnabled} canPlan={capabilities.has("treatments.plan")} canExecute={canExecuteTreatment} canTrash={canTrashType("treatment")} onPlan={planTreatment} onTrash={id => requestTrashRemoval("treatment", id, "manejo")} onExecute={executeTreatment} />}
          {current.path === "/tarefas" && <TasksPage state={displayState} demoMode={demoMode} cloudMode={cloudDataEnabled} userId={user?.id ?? null} canManage={capabilities.has("tasks.create")} canDelete={canTrashType("task")} canUpdate={capabilities.has("tasks.update")} members={teamMembers.data?.map(member => ({ id: member.id, name: member.name })) ?? []} onAdd={addTask} onUpdate={updateTask} onStatus={changeTaskStatus} onResolveConflict={resolveTaskConflict} onTrash={id => requestTrashRemoval("task", id, "tarefa")} />}
          {current.path === "/financeiro" && <FinancePage state={displayState} seasons={displayState.seasons} demoMode={demoMode} cloudMode={cloudDataEnabled} canCreate={capabilities.has("finance.create")} canUpdate={capabilities.has("finance.update")} canTrash={canTrashType("finance")} onTrash={id => requestTrashRemoval("finance", id, "lançamento")} onAdd={() => setModal("finance")} onEdit={item => { setFinanceEditing(item); setModal("finance-edit"); }} onVoid={setFinanceVoiding} onResolveConflict={resolveFinanceConflict} />}
      {current.path === "/safras" && <ProductionPage state={displayState} demoMode={demoMode} cloudMode={cloudDataEnabled} online={online} canManage={capabilities.has("seasons.create")} canUpdateSeason={capabilities.has("seasons.update")} canRecordHarvest={capabilities.has("harvests.create")} canUpdateHarvest={capabilities.has("harvests.update")} canTrashSeason={canTrashType("season")} canTrashHarvest={canTrashType("harvest")} onTrashSeason={id => requestTrashRemoval("season", id, "safra")} onTrashHarvest={id => requestTrashRemoval("harvest", id, "colheita")} onAddSeason={addSeason} onAddHarvest={addHarvest} onUpdateSeason={updateSeason} onUpdateHarvest={updateHarvest} onResolveSeasonConflict={resolveSeasonConflict} onResolveHarvestConflict={resolveHarvestConflict} />}
          {current.path === "/biblioteca" && <LibraryPage state={displayState} cloudMode={cloudDataEnabled} online={online} canReadDocuments={capabilities.has("occurrences.read") && capabilities.has("farms.read")} canCreateReference={capabilities.has("library.create")} canTrash={canTrashType("reference")} onTrash={id => requestTrashRemoval("reference", id, "referência")} onAdd={() => setModal("reference")} />}
          {current.path === "/assistente" && <AssistantPage demoMode={demoMode} cloudMode={cloudDataEnabled} online={online} />}
          {current.path === "/relatorios" && <ReportsPage
            state={displayState}
            onExport={exportData}
            sourceDescription={describeReportSource({ demo: demoMode, online: online && !sessionRevalidateFailed, cloud: cloudDataEnabled })}
          />}
          {current.path === "/lixeira" && <TrashPage items={trashItems} loading={trashQuery.isLoading && !state.localTrash.length} online={online} localKeys={localTrashKeys} onRestore={item => void restoreTrashRecord(item)} />}
          {current.path === "/administracao" && (user?.role === "user" ? <section className="panel"><EmptyState icon={<LockKeyhole />} title="Acesso restrito" detail="A administração está disponível apenas para Proprietário e Administrador." /></section> : <AdminPage user={user} workspace={workspaceQuery.data} canCreateFarm={capabilities.has("farms.create")} canUpdateFarm={capabilities.has("farms.update")} canManageMembers={capabilities.has("team.manage")} canCreateWorkspace={user?.role === "owner"} instanceOwner={Boolean(backupAccess.data)} backups={backups.data ?? []} backupLoading={backups.isLoading} backupCreating={createBackup.isPending} backupError={backups.error?.message ?? ""} backupRestoring={backupRestorePending} onCreateBackup={() => createBackup.mutate()} onRestoreBackup={restoreBackup} state={displayState} online={online} pendingCount={pendingCount} cloudMode={cloudDataEnabled} onExport={exportData} onClear={async () => { if (window.confirm("Apagar os dados locais deste dispositivo? Esta ação não pode ser desfeita.")) { await clearFarmState(scopeKey); setState(demoMode ? DEMO_STATE : EMPTY_STATE); setToast("Dados locais removidos."); } }} />)}
          </>}
        </section>
        <footer className="panel-note" style={{ padding: "0 24px 12px", textAlign: "center" }}><a href="/THIRD_PARTY_NOTICES.txt" target="_blank" rel="noreferrer">Licenças de software de terceiros</a></footer>
      </main>
      {modal === "field" && capabilities.has("fields.read") && capabilities.has(fieldEditing ? "fields.update" : "fields.create") && <FieldModal key={fieldEditing?.id ?? "new"} fields={displayState.fields} initial={fieldEditing ?? undefined} onClose={() => { setFieldEditing(null); setModal(null); }} onSave={fieldEditing ? saveFieldBoundary : addField} />}
      {modal === "occurrence" && capabilities.has("occurrences.create") && <OccurrenceModal fields={displayState.fields} author={actor} demoMode={demoMode} allowDocuments={!cloudDataEnabled} onClose={() => setModal(null)} onSave={addOccurrence} />}
      {modal === "reference" && capabilities.has("library.create") && <ReferenceModal onClose={() => setModal(null)} onSave={addReference} />}
      {modal === "finance" && capabilities.has("finance.create") && <FinanceModal fields={displayState.fields} seasons={displayState.seasons} onClose={() => setModal(null)} onSave={addFinanceEntry} />}
      {modal === "finance-edit" && financeEditing && capabilities.has("finance.read") && capabilities.has("finance.update") && <FinanceModal fields={displayState.fields} seasons={displayState.seasons} initial={financeEditing} onClose={() => { setFinanceEditing(null); setModal(null); }} onSave={item => updateFinanceEntry({ ...item, syncStatus: financeEditing.syncStatus })} />}
      {financeVoiding && capabilities.has("finance.read") && capabilities.has("finance.update") && <FinanceVoidModal entry={financeVoiding} onClose={() => setFinanceVoiding(null)} onSubmit={reason => voidFinanceEntry(financeVoiding.id, reason)} />}
      {pendingTrash && canTrashType(pendingTrash.type) && <Modal title="Mover para a lixeira?" subtitle={`${pendingTrash.label} ficará disponível para restauração por até 30 dias.`} onClose={closeTrashConfirmation}>
        <p className="page-subtitle" style={{ margin: "0 0 16px" }}>O registro sairá da lista ativa e poderá ser restaurado pela Lixeira durante esse prazo.</p>
        <div className="modal-actions"><button className="button secondary" type="button" autoFocus onClick={closeTrashConfirmation}>Cancelar</button><button className="button danger" type="button" onClick={() => void confirmTrashRemoval()}>Mover para a lixeira</button></div>
      </Modal>}
      {backupRestoreRequest && <Modal title="Confirmar restauração" subtitle="A operação substituirá os dados selecionados e reiniciará o serviço." onClose={() => { setBackupRestoreRequest(null); setRestoreConfirmationText(""); }}>
        <p className="page-subtitle" style={{ margin: "0 0 16px" }}>Você escolheu restaurar {backupRestoreRequest.scope}. Um backup completo de segurança será criado antes da substituição.</p>
        <form onSubmit={event => { event.preventDefault(); void confirmBackupRestore(); }}>
          <label className="form-field"><span className="form-label">Digite RESTAURAR para confirmar</span><input className="input-field" autoComplete="off" autoFocus required pattern="RESTAURAR" title="Digite exatamente RESTAURAR para confirmar." value={restoreConfirmationText} onChange={event => setRestoreConfirmationText(event.target.value)} /></label>
          <div className="modal-actions"><button className="button secondary" type="button" onClick={() => { setBackupRestoreRequest(null); setRestoreConfirmationText(""); }}>Cancelar</button><button className="button danger" type="submit" disabled={restoreConfirmationText !== "RESTAURAR" || backupRestorePending}>Restaurar selecionados</button></div>
        </form>
      </Modal>}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
    </DemoMapContext.Provider>
  );
}

function InviteAcceptScreen({ token, onAccepted }: { token: string; onAccepted: () => Promise<void> }) {
  const accept = trpc.agroAuth.acceptInvite.useMutation();
  const [name, setName] = useState(""); const [sector, setSector] = useState(""); const [password, setPassword] = useState(""); const [error, setError] = useState("");
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setError("");
    try { await accept.mutateAsync({ token, name, sector, password }); await onAccepted(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível aceitar o convite."); }
  };
  return <div className="auth-screen"><div className="auth-story"><div className="auth-brand"><div className="brand-mark"><img src="/agrohub-mark.svg" alt="" /></div><div><div className="brand-name">AgroHub</div><div className="brand-sub">Caderno de campo inteligente</div></div></div><div><div className="eyebrow" style={{ color: "#a9d4a8" }}>Convite para sua equipe</div><h1 className="auth-headline">Seu campo, conectado.</h1><p className="auth-copy">Crie sua conta para acessar o espaço AgroHub que convidou você.</p></div><div className="auth-bottom">OBSERVAR · REGISTRAR · MANEJAR</div></div><div className="auth-form-side"><div className="auth-card"><h2>Aceitar convite</h2><p className="auth-intro">Defina seu nome e uma senha para concluir o cadastro. O convite é de uso único.</p>{error && <div className="auth-error" role="alert">{error}</div>}<form className="auth-fields" onSubmit={submit}><label className="form-field"><span className="form-label">Nome completo *</span><input className="input-field" autoComplete="name" required minLength={2} maxLength={160} value={name} onChange={event => setName(event.target.value)} /></label><label className="form-field"><span className="form-label">Setor *</span><input className="input-field" autoComplete="organization-title" required pattern={".*\\S.*"} title="Informe um setor com pelo menos um caractere diferente de espaço." maxLength={120} value={sector} onChange={event => setSector(event.target.value)} /></label><label className="form-field"><span className="form-label">Senha · mínimo 12 caracteres</span><input className="input-field" type="password" autoComplete="new-password" required minLength={12} maxLength={200} value={password} onChange={event => setPassword(event.target.value)} /></label><button className="button" type="submit" style={{ width: "100%" }} disabled={accept.isPending}>{accept.isPending ? <LoaderCircle size={15} className="spin" /> : <Users size={15} />} Criar conta e entrar</button></form><div className="auth-footnote"><ShieldCheck size={13} style={{ verticalAlign: "middle", marginRight: 5 }} />O convite expira em 7 dias. A senha é protegida por hash bcrypt.</div></div></div></div>;
}

function PwaInstallControl({ compact = false }: { compact?: boolean }) {
  const [, setRevision] = useState(0);
  const [installed, setInstalled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [status, setStatus] = useState("");
  const guide = typeof navigator === "undefined" ? null : getPwaInstallInstructions(navigator.userAgent, navigator.maxTouchPoints);
  const canInstall = supportsNativePwaInstall() || canPromptPwaInstall();
  const instructionsId = `pwa-install-help${compact ? "-auth" : "-sidebar"}`;

  useEffect(() => {
    const refresh = () => { setRevision(value => value + 1); setInstalled(isPwaInstalled()); };
    const unsubscribe = subscribeToPwaInstall(refresh);
    const displayMode = window.matchMedia?.("(display-mode: standalone)");
    displayMode?.addEventListener("change", refresh);
    refresh();
    return () => { unsubscribe(); displayMode?.removeEventListener("change", refresh); };
  }, []);

  const handleClick = async () => {
    if (busy) return;
    if (!canInstall) { setInstructionsOpen(value => !value); return; }
    setBusy(true); setStatus("");
    try {
      const outcome = await requestPwaInstall();
      if (outcome === "accepted") setInstalled(true);
      else if (outcome === "dismissed") setStatus("A instalação não foi concluída. Você pode tentar novamente pelo menu do navegador.");
      else setStatus("A instalação não está disponível neste navegador agora.");
      if (outcome !== "accepted" && guide) setInstructionsOpen(true);
    } catch {
      setStatus("Não foi possível abrir a instalação. Tente pelo menu do navegador.");
      if (guide) setInstructionsOpen(true);
    } finally {
      setBusy(false);
      setRevision(value => value + 1);
    }
  };

  if (installed || (!canInstall && !guide)) return null;
  return <div className={cx("pwa-install-control", compact && "pwa-install-control--compact")}>
    <button className="button secondary small pwa-install-button" type="button" aria-controls={guide ? instructionsId : undefined} aria-expanded={guide ? instructionsOpen : undefined} aria-disabled={busy} onClick={() => void handleClick()}>
      <Download size={14} /> {busy ? "Abrindo instalação…" : canInstall ? "Instalar aplicativo" : "Como instalar"}
    </button>
    {instructionsOpen && guide && <div className="pwa-install-help" id={instructionsId} role="region" aria-label="Instruções para instalar o AgroHub">
      <p>{guide}</p>
      <button className="pwa-install-close" type="button" onClick={() => setInstructionsOpen(false)}>Fechar instruções</button>
    </div>}
    {status && <p className="pwa-install-status" role="status">{status}</p>}
  </div>;
}

function OfflineAccessGate({ identityName, online, metadata, onUnlock, onReset, canReset }: {
  identityName: string;
  online: boolean;
  metadata: ReturnType<typeof getOfflineFarmAccess>;
  onUnlock: (pin: string, validityDays: number, setup: boolean) => Promise<void>;
  onReset: () => Promise<void>;
  canReset: boolean;
}) {
  const [pin, setPin] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [validityDays, setValidityDays] = useState(metadata?.validityDays ?? DEFAULT_OFFLINE_VALIDITY_DAYS);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const setup = !metadata;
  const expired = Boolean(!online && metadata && isOfflineVaultExpired(metadata));
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setError("");
    const pinError = validateOfflinePin(pin);
    if (pinError) { setError(pinError); return; }
    if (setup && pin !== confirmation) { setError("Os PINs não conferem."); return; }
    setBusy(true);
    try { await onUnlock(pin, validityDays, setup); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível abrir o cache local."); }
    finally { setBusy(false); }
  };
  return <div className="auth-screen">
    <div className="auth-story">
      <div className="auth-brand"><div className="brand-mark"><img src="/agrohub-mark.svg" alt="" /></div><div><div className="brand-name">AgroHub</div><div className="brand-sub">Acesso local protegido</div></div></div>
      <div><div className="eyebrow" style={{ color: "#a9d4a8" }}>Dados neste dispositivo</div><h1 className="auth-headline">A fazenda continua guardada.</h1><p className="auth-copy">Os registros locais são criptografados neste navegador. O PIN não é enviado ao servidor.</p></div>
      <div className="auth-bottom">PROTEGER · DESBLOQUEAR · SINCRONIZAR</div>
    </div>
    <div className="auth-form-side"><div className="auth-card">
      <h2>{expired ? "Acesso offline expirado" : setup ? "Configure o PIN offline" : "Desbloqueie seus dados"}</h2>
      <p className="auth-intro">{identityName ? `Perfil local: ${identityName}. ` : ""}{expired ? "Conecte-se para validar novamente a sessão antes de abrir os dados deste dispositivo." : setup && !online ? "Conecte-se para confirmar a sessão e configurar o primeiro PIN local." : setup ? "Crie um PIN de uso exclusivo neste dispositivo para criptografar o cache existente e os próximos registros." : "Digite o PIN local para abrir os registros criptografados neste dispositivo."}</p>
      {expired && <div className="auth-error" role="alert">O acesso offline expirou. A conexão é necessária para renovar o prazo.</div>}
      {(!online && setup || expired) && <div className="auth-fields"><div className="disclaimer" role="note">Sem rede, uma revogação ou limpeza remota ainda não chega a este dispositivo. O acesso offline termina após o prazo configurado.</div></div>}
      {error && <div className="auth-error" role="alert">{error}</div>}
      {!(expired || !online && setup) && <form className="auth-fields" onSubmit={submit}>
        <label className="form-field"><span className="form-label">PIN local · 8 a 12 dígitos</span><input className="input-field" type="password" inputMode="numeric" autoComplete="off" pattern="[0-9]{8,12}" required minLength={8} maxLength={12} value={pin} onChange={event => setPin(event.target.value)} autoFocus /></label>
        {setup && <label className="form-field"><span className="form-label">Confirme o PIN local</span><input className="input-field" type="password" inputMode="numeric" autoComplete="off" pattern="[0-9]{8,12}" required minLength={8} maxLength={12} value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label>}
        <details className="form-field full optional-fields"><summary>Opcionais · validade do acesso offline</summary><label className="form-field" style={{ marginTop: 10 }}><span className="form-label">Validade do acesso offline após validação online</span><select className="input-field" value={validityDays} onChange={event => setValidityDays(Number(event.target.value))}>{OFFLINE_VALIDITY_OPTIONS.map(days => <option key={days} value={days}>{days} {days === 1 ? "dia" : "dias"}</option>)}</select></label></details>
        <div className="disclaimer">Prazo atual: {metadata?.validityDays ?? DEFAULT_OFFLINE_VALIDITY_DAYS} dias. A sessão é revalidada ao reconectar; uma revogação remota só é conhecida depois que o dispositivo volta à rede.</div>
        <button className="button" type="submit" style={{ width: "100%" }} disabled={busy || !online && setup}>{busy ? <LoaderCircle size={15} className="spin" /> : <LockKeyhole size={15} />}{setup ? "Ativar PIN e criptografar dados" : "Desbloquear dados locais"}</button>
        {canReset && metadata && <button className="auth-mode-btn" type="button" onClick={() => void onReset()}>Esqueci o PIN · apagar cache local e configurar outro</button>}
      </form>}
      <div className="auth-footnote"><ShieldCheck size={13} style={{ verticalAlign: "middle", marginRight: 5 }} />O conteúdo do IndexedDB fica criptografado com AES-GCM; a chave é derivada localmente do PIN.</div>
      <div className="auth-footnote"><a href="/THIRD_PARTY_NOTICES.txt" target="_blank" rel="noreferrer">Licenças de software de terceiros</a></div>
    </div></div>
  </div>;
}

function AuthScreen({ ownerExists, serviceReady, emailReady, verifyError, resetToken, onClearResetToken, cloudMode, onDemo }: { ownerExists: boolean; serviceReady: boolean; emailReady: boolean; verifyError: string; resetToken: string; onClearResetToken: () => void; cloudMode: boolean; onDemo: () => void }) {
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();
  const [name, setName] = useState(""); const [email, setEmail] = useState(""); const [password, setPassword] = useState(""); const [farmName, setFarmName] = useState(""); const [error, setError] = useState("");
  const [cloudRegisterMode, setCloudRegisterMode] = useState(true);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [pendingEmail, setPendingEmail] = useState(""); const [verificationNotice, setVerificationNotice] = useState("");
  const [forgotMode, setForgotMode] = useState(false); const [newPassword, setNewPassword] = useState(""); const [confirmPassword, setConfirmPassword] = useState(""); const [resetComplete, setResetComplete] = useState(false); const [resetNotice, setResetNotice] = useState("");
  const login = trpc.agroAuth.login.useMutation({ onSuccess: async () => { await utils.agroAuth.me.invalidate(); } });
  const register = trpc.agroAuth.registerOwner.useMutation({ onSuccess: async () => { await utils.agroAuth.me.invalidate(); } });
  const resend = trpc.agroAuth.resendVerification.useMutation({ onSuccess: () => setVerificationNotice("Pedido processado. Confira o Mailpit; se a mensagem acabou de ser solicitada, aguarde um minuto antes de pedir outra.") });
  const requestReset = trpc.agroAuth.requestPasswordReset.useMutation({ onSuccess: () => { setResetNotice("Se houver uma conta ativa e confirmada para esse endereço, enviaremos um link ao Mailpit."); setError(""); } });
  const completeReset = trpc.agroAuth.resetPassword.useMutation({ onSuccess: () => { setResetComplete(true); onClearResetToken(); setError(""); } });
  const registering = cloudMode ? cloudRegisterMode : !ownerExists;
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setError("");
    try {
      if (cloudMode) {
        setCloudBusy(true);
        if (registering) await supabaseBrowser.registerOwner({ name, email, password, farmName });
        else await supabaseBrowser.signIn(email, password);
        await queryClient.invalidateQueries({ queryKey: ["supabase", "profile"] });
      } else if (ownerExists) await login.mutateAsync({ email, password });
      else {
        await register.mutateAsync({ name, email, password, farmName });
        setPendingEmail(email.trim().toLowerCase()); setVerificationNotice("Solicitação registrada. Confirme o endereço pelo link enviado ao Mailpit para ativar o primeiro proprietário."); setPassword("");
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível entrar. Tente novamente."); }
    finally { setCloudBusy(false); }
  };
  const submitResetRequest = async (event: React.FormEvent) => { event.preventDefault(); setError(""); setResetNotice(""); try { await requestReset.mutateAsync({ email }); } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível processar a solicitação."); } };
  const submitNewPassword = async (event: React.FormEvent) => { event.preventDefault(); setError(""); if (newPassword !== confirmPassword) { setError("As senhas não conferem."); return; } try { await completeReset.mutateAsync({ token: resetToken, password: newPassword }); setNewPassword(""); setConfirmPassword(""); } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível redefinir a senha."); } };
  const resetFlow = Boolean(resetToken) || resetComplete;
  const busy = login.isPending || register.isPending || cloudBusy || requestReset.isPending || completeReset.isPending;
  return <div className="auth-screen">
    <div className="auth-story">
      <div className="auth-brand"><div className="brand-mark"><img src="/agrohub-mark.svg" alt="" /></div><div><div className="brand-name">AgroHub</div><div className="brand-sub">Caderno de campo inteligente</div></div></div>
      <div><div className="eyebrow" style={{ color: "#a9d4a8" }}>Manejo integrado · Campo conectado</div><h1 className="auth-headline">O campo está no mapa.</h1><p className="auth-copy">Vistorias, talhões e manejos em um só lugar — com registros salvos no dispositivo mesmo quando o sinal some.</p></div>
      <div className="auth-bottom">OBSERVAR · REGISTRAR · MANEJAR</div>
    </div>
    <div className="auth-form-side"><div className="auth-card">
      <h2>{resetFlow ? resetComplete ? "Senha atualizada" : "Crie uma nova senha" : forgotMode ? "Recuperar acesso" : registering ? "Configure sua propriedade" : "Entre na sua propriedade"}</h2>
      <p className="auth-intro">{resetFlow ? resetComplete ? "Entre novamente com sua nova senha. As sessões anteriores foram encerradas." : "Escolha uma senha nova para sua conta AgroHub." : forgotMode ? "Informe seu e-mail. Se houver uma conta ativa e confirmada, enviaremos um link ao Mailpit." : registering ? "Cadastre o primeiro proprietário para iniciar o AgroHub desta fazenda." : "Acesse seu caderno de campo AgroHub."}</p>
      {!serviceReady && <div className="auth-error" role="alert">{cloudMode ? "Autenticação Supabase não configurada neste Preview." : "Banco ainda indisponível. Você pode explorar a demonstração ou tentar novamente quando o servidor estiver conectado."}</div>}
      {error && <div className="auth-error" role="alert">{error}</div>}
      {verifyError && <div className="auth-error" role="alert">{verifyError}</div>}
      {registering && !cloudMode && !emailReady && <div className="auth-error" role="alert">Verificação de e-mail indisponível. Inicie o serviço Mailpit pelo Docker Compose e recarregue esta tela.</div>}
      {verificationNotice && <div className="sync-tag pending" role="status" style={{ display: "block", lineHeight: 1.6, padding: 10 }}>{verificationNotice}{pendingEmail && <div style={{ marginTop: 8 }}><button className="button secondary small" type="button" onClick={() => resend.mutate({ email: pendingEmail })} disabled={resend.isPending}><Mail size={13} /> Reenviar confirmação</button></div>}</div>}
      {resetFlow && resetComplete ? <div className="auth-fields"><div className="sync-tag pending" role="status">Senha redefinida. Entre novamente para continuar.</div><button className="button" type="button" onClick={() => { onClearResetToken(); setResetComplete(false); setForgotMode(false); setPassword(""); setError(""); }}>Voltar para entrar</button></div> : resetFlow ? <form className="auth-fields" onSubmit={submitNewPassword}>
        <label className="form-field"><span className="form-label">Nova senha · mínimo 12 caracteres</span><input className="input-field" type="password" autoComplete="new-password" required minLength={12} maxLength={200} value={newPassword} onChange={e => setNewPassword(e.target.value)} /></label>
        <label className="form-field"><span className="form-label">Confirme a nova senha</span><input className="input-field" type="password" autoComplete="new-password" required minLength={12} maxLength={200} value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} /></label>
        <button className="button" type="submit" style={{ width: "100%" }} disabled={busy || !serviceReady}>{busy ? <LoaderCircle size={15} className="spin" /> : <LockKeyhole size={15} />}Salvar nova senha</button>
      </form> : forgotMode ? <form className="auth-fields" onSubmit={submitResetRequest}>
        <label className="form-field"><span className="form-label">E-mail</span><input className="input-field" type="email" autoComplete="email" required maxLength={320} value={email} onChange={e => setEmail(e.target.value)} placeholder="voce@fazenda.com.br" /></label>
        {resetNotice && <div className="sync-tag pending" role="status">{resetNotice}</div>}
        <button className="button" type="submit" style={{ width: "100%" }} disabled={busy || !serviceReady || !emailReady}>{busy ? <LoaderCircle size={15} className="spin" /> : <Mail size={15} />}Enviar link de recuperação</button>
        <button className="auth-mode-btn" type="button" onClick={() => { setForgotMode(false); setError(""); }}>Voltar para entrar</button>
      </form> : <form className="auth-fields" onSubmit={submit}>
        {registering && <><label className="form-field"><span className="form-label">Nome completo</span><input className="input-field" autoComplete="name" required minLength={2} value={name} onChange={e => setName(e.target.value)} placeholder="Ex.: Marina Costa" /></label><label className="form-field"><span className="form-label">Nome da fazenda</span><input className="input-field" required minLength={2} value={farmName} onChange={e => setFarmName(e.target.value)} placeholder="Ex.: Fazenda Santa Clara" /></label></>}
        <label className="form-field"><span className="form-label">E-mail</span><input className="input-field" type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="voce@fazenda.com.br" /></label>
        <label className="form-field"><span className="form-label">Senha {registering ? "· mínimo 12 caracteres" : ""}</span><input className="input-field" type="password" autoComplete={registering ? "new-password" : "current-password"} required minLength={registering ? 12 : 1} value={password} onChange={e => setPassword(e.target.value)} placeholder={registering ? "Crie uma senha forte" : "Sua senha"} /></label>
        <button className="button" type="submit" style={{ width: "100%", marginTop: 3 }} disabled={busy || !serviceReady || (registering && !cloudMode && !emailReady)}>{busy ? <LoaderCircle size={15} className="spin" /> : registering ? <Sprout size={15} /> : <LockKeyhole size={15} />}{registering ? "Criar conta de proprietário" : "Entrar com segurança"}</button>
      </form>}
      <div className="auth-footnote"><ShieldCheck size={13} style={{ verticalAlign: "middle", marginRight: 5 }} />{cloudMode ? "Sessão Supabase Auth; as permissões dos dados são aplicadas no PostgreSQL por RLS." : "Senha protegida por hash bcrypt; sessão de aplicação com token opaco e cookie HttpOnly."}</div>
      <div className="auth-divider" />
      {cloudMode ? <button className="auth-mode-btn" onClick={() => { setCloudRegisterMode(value => !value); setError(""); }}>{registering ? "Já tenho uma conta" : "Cadastrar o primeiro proprietário"}</button> : null}
      {!cloudMode && ownerExists && !forgotMode && !resetFlow && <button className="auth-mode-btn" type="button" onClick={() => { setForgotMode(true); setError(""); setResetNotice(""); }}>Esqueci minha senha</button>}
      <button className="auth-mode-btn" onClick={onDemo}>Explorar demonstração local</button>
      <div className="auth-footnote">A demonstração usa dados de exemplo neste navegador. Não é uma sessão autenticada nem sincroniza com a fazenda.</div>
      <div className="auth-footnote"><a href="/THIRD_PARTY_NOTICES.txt" target="_blank" rel="noreferrer">Licenças de software de terceiros</a></div>
    </div><PwaInstallControl compact /></div>
  </div>;
}

function PageHeading({ page, onAdd, allowFieldAdd = true, allowOccurrenceAdd = true, allowReferenceAdd = true }: { page: string; onAdd: () => void; allowFieldAdd?: boolean; allowOccurrenceAdd?: boolean; allowReferenceAdd?: boolean }) {
  const copy: Record<string, [string, string, string]> = {
    "/": [new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "2-digit", month: "long", year: "numeric" }).format(new Date()), "Visão geral", "Acompanhe os sinais do campo e priorize as próximas ações."],
    "/talhoes": ["MAPA DA PROPRIEDADE", "Talhões", "Localização, cultura, estágio e condição de cada área."],
    "/ocorrencias": ["VISTORIAS DE CAMPO", "Ocorrências", "Sinais observados, severidade e registros georreferenciados."],
    "/manejos": ["PLANO OPERACIONAL", "Manejos", "Acompanhe recomendações e registre a execução em campo."],
    "/tarefas": ["ROTINA DE CAMPO", "Tarefas", "Distribua atividades por talhão e acompanhe o andamento."],
    "/financeiro": ["CONTROLE FINANCEIRO", "Financeiro", "Acompanhe receitas, custos, valores em aberto e resultado da fazenda."],
    "/safras": ["CICLO PRODUTIVO", "Safras e colheitas", "Registre produção medida e acompanhe produtividade por talhão."],
    "/biblioteca": ["REFERÊNCIAS E DOCUMENTOS", "Biblioteca", "Consulte referências visuais e PDFs vinculados às vistorias."],
    "/assistente": ["APOIO TÉCNICO", "Assistente técnico", "Tire dúvidas e analise ocorrências com apoio de IA consultiva."],
    "/relatorios": ["SAÚDE DA LAVOURA", "Relatórios", "Indicadores de vistorias, severidade e andamento operacional."],
    "/administracao": ["CONTROLE DA PROPRIEDADE", "Administração", "Conta, acesso, armazenamento local e exportação de dados."],
    "/lixeira": ["RETENÇÃO DE DADOS", "Lixeira", "Restaure registros removidos nos 30 dias seguintes."],
  };
  const [eyebrow, title, description] = copy[page] ?? copy["/"];
  const showAction = (page === "/talhoes" && allowFieldAdd) || (page === "/ocorrencias" && allowOccurrenceAdd) || (page === "/biblioteca" && allowReferenceAdd);
  const action = page === "/talhoes" ? "Novo talhão" : page === "/biblioteca" ? "Adicionar referência" : "Registrar vistoria";
  return <div className="page-heading"><div><div className="eyebrow">{eyebrow}</div><h1 className="page-title">{title}</h1><p className="page-subtitle">{description}</p></div>{showAction && <button className="button" onClick={onAdd}><Plus size={15} />{action}</button>}</div>;
}

function Dashboard({ state, farmBoundary, onNavigate }: { state: AgroState; farmBoundary: GeoPoint[] | null; onNavigate: (path: string) => void }) {
  const [mapCollapsed, setMapCollapsed] = useState(false);
  const openOccurrences = state.observations.filter(item => !item.resolved && (item.severity === "Alta" || item.severity === "Crítica")).length;
  const planned = state.treatments.filter(item => item.status === "planned").length;
  const finance = calculateFinanceSummary(state.financeEntries);
  const harvest = calculateHarvestSummary(state.harvests.map(item => ({ quantityKg: item.quantityKg, areaHectares: item.areaHectares })));
  const activeSeason = state.seasons.find(item => !item.endedAt);
  return <>
    <div className="kpi-grid">
      <Kpi icon={<Gauge />} label="PRODUTIVIDADE" value={harvest.productivityKgPerHectare === null ? "—" : `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(harvest.productivityKgPerHectare)} kg/ha`} foot={harvest.productivityKgPerHectare === null ? "Informe a área efetivamente colhida" : `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(harvest.quantityKg)} kg em ${harvest.areaHectares} ha`} />
      <Kpi icon={<ArrowUpRight />} label="RECEITAS" value={money(finance.revenueCents)} foot={state.financeEntries.length ? "Total dos lançamentos carregados" : "Sem lançamentos financeiros"} />
      <Kpi icon={<ArrowDownRight />} label="CUSTOS" value={money(finance.expenseCents)} foot={state.financeEntries.length ? "Total dos lançamentos carregados" : "Sem lançamentos financeiros"} color="#ad5147" />
      <Kpi icon={<FlaskConical />} label="TRATAMENTOS PENDENTES" value={String(planned)} foot={openOccurrences ? `${openOccurrences} ocorrência(s) alta(s) em aberto` : "Próximas atividades programadas"} />
    </div>
    <div className="dashboard-grid">
      <section className="panel">
        <div className="panel-heading dashboard-map-heading"><div><h2 className="panel-title">Mapa da propriedade</h2><div className="panel-note">Talhões coloridos conforme a última vistoria</div></div><button className="panel-link" onClick={() => onNavigate("/talhoes")}>Abrir mapa completo <ChevronRight size={13} /></button><button type="button" className="button secondary small map-collapse-toggle" aria-expanded={!mapCollapsed} aria-controls="dashboard-map-content" onClick={() => setMapCollapsed(value => !value)}><ChevronDown size={14} />{mapCollapsed ? "Mostrar mapa" : "Recolher mapa"}</button></div>
        <div id="dashboard-map-content" hidden={mapCollapsed} style={{ position: "relative" }}><MapLegend inline /><FarmMap fields={state.fields} farmBoundary={farmBoundary} /></div>
      </section>
      <section className="panel side-panel">
        <div className="panel-heading"><div><h2 className="panel-title">Atenção no campo</h2><div className="panel-note">Sinais que merecem acompanhamento</div></div><button className="icon-button" aria-label="Mais opções"><MoreHorizontal size={16} /></button></div>
        <div className="alert-list">{state.observations.filter(item => !item.resolved).slice().sort((a, b) => severityRank(b.severity) - severityRank(a.severity)).slice(0, 4).map(item => <AlertRow key={item.id} item={item} field={fieldById(state, item.fieldId)} />)}{!state.observations.length && <EmptyState icon={<CheckCircle2 />} title="Tudo tranquilo" detail="Ainda não há ocorrências registradas." />}</div>
        <div className="side-panel-footer"><button className="button secondary" style={{ width: "100%" }} onClick={() => onNavigate("/ocorrencias")}>Ver todas as ocorrências <ChevronRight size={14} /></button></div>
      </section>
    </div>
    <div className="two-col" style={{ marginTop: 15 }}>
      <section className="panel"><div className="panel-heading"><div><h2 className="panel-title">Safra em acompanhamento</h2><div className="panel-note">Produção medida por talhão</div></div><button className="panel-link" onClick={() => onNavigate("/safras")}>Ver safras <ChevronRight size={13} /></button></div>{activeSeason ? <div className="field-card"><div className="field-status-bar" style={{ "--field-color": "#528862" } as React.CSSProperties} /><div className="field-card-main"><div className="field-name">{activeSeason.name}</div><div className="field-meta">{fieldById(state, activeSeason.fieldId)?.name ?? "Talhão"} · {activeSeason.crop}</div><div className="metric-row"><span>Produção registrada</span><b>{new Intl.NumberFormat("pt-BR").format(state.harvests.filter(item => item.seasonId === activeSeason.id).reduce((total, item) => total + item.quantityKg, 0))} kg</b></div></div></div> : <EmptyState icon={<Tractor />} title="Nenhuma safra ativa" detail="Cadastre uma safra para acompanhar a produção por talhão." />}</section>
      <section className="panel"><div className="panel-heading"><div><h2 className="panel-title">Talhões por condição</h2><div className="panel-note">Semáforo de vistoria e severidade ativa</div></div><button className="panel-link" onClick={() => onNavigate("/talhoes")}>Ver talhões <ChevronRight size={13} /></button></div><div className="field-list">{state.fields.slice(0, 4).map(field => <FieldCard key={field.id} field={field} />)}</div>{!state.fields.length && <EmptyState icon={<Map />} title="Cadastre o primeiro talhão" detail="Desenhe a área no mapa ou importe suas coordenadas." />}</section>
      <section className="panel"><div className="panel-heading"><div><h2 className="panel-title">Próximos manejos</h2><div className="panel-note">Planejado pela equipe técnica</div></div><button className="panel-link" onClick={() => onNavigate("/manejos")}>Ver planejamento <ChevronRight size={13} /></button></div><div className="treatment-list">{state.treatments.filter(item => item.status === "planned").slice(0, 3).map(item => <TreatmentCompact key={item.id} state={state} item={item} />)}</div>{!planned && <EmptyState icon={<CheckCircle2 />} title="Nenhum manejo pendente" detail="Novas recomendações aparecerão aqui." />}</section>
    </div>
  </>;
}
function severityRank(value: Severity) { return ({ Baixa: 1, Média: 2, Alta: 3, Crítica: 4 })[value]; }
function Kpi({ icon, label, value, foot, color }: { icon: React.ReactNode; label: string; value: string; foot: React.ReactNode; color?: string }) { return <div className="kpi-card"><div className="kpi-top"><div className="kpi-label">{label}</div><div className="kpi-icon">{icon}</div></div><div className="kpi-value" style={{ color }}>{value}</div><div className="kpi-foot">{foot}</div></div>; }
function MapLegend({ inline = false }: { inline?: boolean } = {}) { return <div className={`map-legend${inline ? " map-legend--inline" : ""}`}>{(["healthy", "attention", "critical", "unvisited"] as FieldStatus[]).map(status => <div className="legend-item" key={status}><span className="legend-dot" style={{ background: STATUS_COLOR[status], outline: status === "unvisited" ? `1px dashed ${STATUS_COLOR[status]}` : undefined }} />{STATUS_LABEL[status]}</div>)}</div>; }
function AlertRow({ item, field }: { item: Observation; field?: Field }) { const high = item.severity === "Alta" || item.severity === "Crítica"; const med = item.severity === "Média"; return <div className="alert-row"><span className="alert-mark" style={{ background: severityColor(item.severity) }} /><div className="alert-main"><div className="alert-title">{item.title}</div><div className="alert-meta">{field?.name ?? "Talhão"} · {fmtDate(item.date)}</div></div><span className={`alert-severity ${high ? "high" : med ? "medium" : "low"}`}>{item.severity}</span></div>; }
function FieldCard({ field, canTrash = false, onTrash, onRetryConflict, onEdit, onDetails, onResolveGeometryConflict }: { field: Field; canTrash?: boolean; onTrash?: () => void; onRetryConflict?: () => void; onEdit?: () => void; onDetails?: () => void; onResolveGeometryConflict?: (resolution: "server" | "reapply") => void }) {
  const geometryConflict = field.syncStatus === "conflict" && field.syncOperation === "update";
  return <div className="field-card"><div className="field-status-bar" style={{ "--field-color": STATUS_COLOR[field.status] } as React.CSSProperties} /><div className="field-card-main"><div className="field-name">{field.name}</div><div className="field-meta">{field.crop} · vistoria {field.lastVisit ? fmtDay(field.lastVisit) : "pendente"}</div>{field.syncStatus === "conflict" && <div className="disclaimer" role="alert" style={{ marginTop: 8 }}>{geometryConflict ? "O perímetro deste talhão mudou em outro dispositivo. Seu rascunho local está preservado." : "Este talhão não foi enviado porque o identificador já está associado a outro registro. Seus dados locais foram preservados; os registros dependentes aguardam a resolução."}{field.syncConflictReason && <div className="field-meta">{field.syncConflictReason}</div>}{geometryConflict && onResolveGeometryConflict && field.serverVersion && <div className="chip-row" style={{ marginTop: 8 }}><button className="button small secondary" type="button" onClick={() => onResolveGeometryConflict("server")}>Usar versão do servidor</button><button className="button small" type="button" onClick={() => onResolveGeometryConflict("reapply")}>Reaplicar meu perímetro</button></div>}{!geometryConflict && onRetryConflict && <button className="button small" type="button" style={{ marginTop: 8 }} onClick={onRetryConflict}>Gerar novo identificador e reenviar</button>}</div>}</div><div className="field-right"><span className="status-tag" style={{ "--status-color": STATUS_COLOR[field.status] } as React.CSSProperties}>{STATUS_LABEL[field.status]}</span><div className="field-meta">{field.area.toFixed(1).replace(".", ",")} ha</div>{onDetails && <button className="button small secondary" type="button" onClick={onDetails}>Ver detalhes</button>}{onEdit && field.syncStatus === "synced" && <button className="button small secondary" type="button" onClick={onEdit}>Editar perímetro</button>}{canTrash && onTrash && <button className="button small secondary" type="button" onClick={onTrash}>Mover para a lixeira</button>}</div></div>;
}
function EmptyState({ icon, title, detail }: { icon: React.ReactNode; title: string; detail: string }) { return <div className="empty-state">{icon}<div style={{ fontWeight: 800, color: "#59685d", marginBottom: 4 }}>{title}</div>{detail}</div>; }
function TreatmentCompact({ state, item }: { state: AgroState; item: Treatment }) { const field = fieldById(state, item.fieldId); return <div className="metric-row"><span><strong style={{ color: "#405046" }}>{field?.name ?? "Talhão"}</strong> · {item.product}</span><span>{fmtDay(item.deadline)}</span></div>; }

function FieldsPage({ state, farmBoundary, online, canReadSeasons, canReadHarvests, canReadOccurrences, canReadTasks, canReadTreatments, canReadFinance, canReadDocuments, onAdd, onEdit, canManageFields, canEditFields, canTrash, onTrash, onRetryConflict, onResolveGeometryConflict }: { state: AgroState; farmBoundary: GeoPoint[] | null; online: boolean; canReadSeasons: boolean; canReadHarvests: boolean; canReadOccurrences: boolean; canReadTasks: boolean; canReadTreatments: boolean; canReadFinance: boolean; canReadDocuments: boolean; onAdd: () => void; onEdit: (field: Field) => void; canManageFields: boolean; canEditFields: boolean; canTrash: boolean; onTrash: (id: string) => void; onRetryConflict: (id: string) => void; onResolveGeometryConflict: (id: string, resolution: "server" | "reapply") => void }) {
  const [query, setQuery] = useState(""); const [status, setStatus] = useState("all");
  const [selectedFieldId, setSelectedFieldId] = useState<string | null>(null);
  const filtered = state.fields.filter(field => `${field.name} ${field.crop}`.toLowerCase().includes(query.toLowerCase()) && (status === "all" || field.status === status));
  const [mode, setMode] = useState<"map" | "list">("map");
  return <><div className="filters-row"><div className="search-wrap"><Search /><input className="search-field" aria-label="Buscar talhão ou cultura" value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar talhão ou cultura" /></div><select className="select-field" aria-label="Filtrar talhões por status" value={status} onChange={e => setStatus(e.target.value)}><option value="all">Todos os status</option><option value="healthy">Saudável</option><option value="attention">Atenção</option><option value="critical">Alerta crítico</option><option value="unvisited">Sem vistoria</option></select><div style={{ flex: 1 }} /><button className={cx("button", "small", mode === "map" ? "" : "secondary")} type="button" aria-pressed={mode === "map"} onClick={() => setMode("map")}><Map size={14} /> Mapa</button><button className={cx("button", "small", mode === "list" ? "" : "secondary")} type="button" aria-pressed={mode === "list"} onClick={() => setMode("list")}><ClipboardList size={14} /> Lista</button>{canManageFields && <button className="button small secondary" type="button" onClick={onAdd}><Plus size={14} /> Novo talhão</button>}</div>
    {mode === "map" && <section className="panel" style={{ marginBottom: 13 }}><div className="panel-heading"><div><h2 className="panel-title">Mapa de talhões</h2><div className="panel-note">O mapa enquadra as áreas cadastradas. Busque e selecione um talhão para aproximar.</div></div><MapLegend /></div><div className="filters-row"><div className="search-wrap"><Search /><input className="search-field" aria-label="Buscar talhão no mapa" value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar talhão nesta fazenda" /></div><select className="select-field" aria-label="Ir para talhão no mapa" value={selectedFieldId ?? ""} onChange={e => setSelectedFieldId(e.target.value || null)}><option value="">Todos os talhões</option>{filtered.map(field => <option key={field.id} value={field.id}>{field.name} · {field.crop} · {field.area.toLocaleString("pt-BR")} ha{field.boundary.length < 3 ? " · Sem perímetro no mapa" : ""}</option>)}</select></div><FarmMap fields={state.fields} farmBoundary={farmBoundary} selectedFieldId={selectedFieldId} /></section>}
    <section className="field-list">{filtered.map(field => <FieldCard key={field.id} field={field} canTrash={canTrash && field.syncStatus === "synced"} onTrash={() => onTrash(field.id)} onDetails={() => setSelectedFieldId(field.id)} onEdit={canEditFields && field.syncStatus === "synced" ? () => onEdit(field) : undefined} onRetryConflict={canManageFields && field.syncStatus === "conflict" && field.syncOperation !== "update" ? () => onRetryConflict(field.id) : undefined} onResolveGeometryConflict={field.syncOperation === "update" ? resolution => onResolveGeometryConflict(field.id, resolution) : undefined} />)}{!filtered.length && <div className="panel" style={{ gridColumn: "1/-1" }}><EmptyState icon={<Map />} title="Nenhum talhão encontrado" detail="Ajuste os filtros ou cadastre uma nova área." /></div>}</section>
    {selectedFieldId && state.fields.some(field => field.id === selectedFieldId) && <FieldDetailModal field={state.fields.find(field => field.id === selectedFieldId)!} state={state} online={online} access={{ seasons: canReadSeasons, harvests: canReadHarvests, occurrences: canReadOccurrences, tasks: canReadTasks, treatments: canReadTreatments, finance: canReadFinance, farms: canReadDocuments }} canEdit={canEditFields} onEdit={field => { setSelectedFieldId(null); onEdit(field); }} onClose={() => setSelectedFieldId(null)} />}
  </>;
}

function FieldDetailModal({ field, state, online, access, canEdit, onEdit, onClose }: { field: Field; state: AgroState; online: boolean; access: { seasons: boolean; harvests: boolean; occurrences: boolean; tasks: boolean; treatments: boolean; finance: boolean; farms: boolean }; canEdit: boolean; onEdit: (field: Field) => void; onClose: () => void }) {
  const prefix = useId();
  const tabsRef = useRef<HTMLDivElement>(null);
  const [requestedTab, setRequestedTab] = useState<FieldDetailTab>("summary");
  const tabs = getFieldDetailTabs(access);
  const activeTab = tabs.includes(requestedTab) ? requestedTab : tabs[0]!;
  const records = getFieldDetailRecords(state, field.id);
  const labels: Record<FieldDetailTab, string> = { summary: "Resumo", cultures: "Culturas", history: "Histórico", treatments: "Tratamentos", finance: "Financeiro", documents: "Documentos" };
  const selectTab = (tab: FieldDetailTab) => setRequestedTab(tab);
  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const currentIndex = tabs.indexOf(activeTab);
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabs.length;
    if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = tabs.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = tabs[nextIndex]!;
    selectTab(nextTab);
    tabsRef.current?.querySelector<HTMLButtonElement>(`[data-field-tab="${nextTab}"]`)?.focus();
  };
  const financeEntries = records.financeEntries;
  const activeFinanceEntries = financeEntries.filter(item => !item.voidedAt);
  const financeTotals = {
    revenue: activeFinanceEntries.filter(item => item.kind === "revenue").reduce((total, item) => total + item.amountCents, 0),
    expense: activeFinanceEntries.filter(item => item.kind === "expense").reduce((total, item) => total + item.amountCents, 0),
  };
  const formatBRL = (amountCents: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(amountCents / 100);
  const panelId = `${prefix}-panel-${activeTab}`;

  return <Modal title={`Talhão · ${field.name}`} subtitle={`${field.crop} · detalhes e registros vinculados`} width={820} onClose={onClose}>
    <div className="field-detail-tabs" role="tablist" aria-label={`Seções do talhão ${field.name}`} ref={tabsRef}>
      {tabs.map(tab => <button key={tab} id={`${prefix}-tab-${tab}`} data-field-tab={tab} className="button small secondary" type="button" role="tab" aria-selected={activeTab === tab} aria-controls={`${prefix}-panel-${tab}`} tabIndex={activeTab === tab ? 0 : -1} onClick={() => selectTab(tab)} onKeyDown={handleTabKeyDown}>{labels[tab]}</button>)}
    </div>
    {tabs.filter(tab => tab !== activeTab).map(tab => <div key={tab} id={`${prefix}-panel-${tab}`} role="tabpanel" aria-labelledby={`${prefix}-tab-${tab}`} hidden />)}
    <section className="field-detail-panel" id={panelId} role="tabpanel" aria-labelledby={`${prefix}-tab-${activeTab}`} tabIndex={0}>
      {activeTab === "summary" && <>
        <div className="field-detail-summary">
          <div><span>Cultura atual</span><strong>{field.crop}</strong></div>
          <div><span>Área</span><strong>{field.area.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} ha</strong></div>
          <div><span>Situação</span><strong>{STATUS_LABEL[field.status]}</strong></div>
          <div><span>Última vistoria</span><strong>{field.lastVisit ? fmtDay(field.lastVisit) : "Ainda não vistoriado"}</strong></div>
          <div><span>Vértices do perímetro</span><strong>{field.boundary.length}</strong></div>
        </div>
        {canEdit && field.syncStatus === "synced" && <button className="button secondary small" type="button" onClick={() => onEdit(field)}>Editar perímetro</button>}
      </>}
      {activeTab === "cultures" && <div className="field-detail-sections">
        {access.seasons && <section><h3>Safras</h3><div className="field-detail-list">{records.seasons.map(season => <article className="field-detail-item" key={season.id}><strong>{season.name}</strong><span>{season.crop} · início {fmtDay(season.startedAt)} · {season.endedAt ? `fim ${fmtDay(season.endedAt)}` : "em andamento"}</span></article>)}{!records.seasons.length && <p className="panel-note">Nenhuma safra vinculada a este talhão.</p>}</div></section>}
        {access.harvests && <section><h3>Colheitas</h3><div className="field-detail-list">{records.harvests.map(harvest => <article className="field-detail-item" key={harvest.id}><strong>{harvest.quantityKg.toLocaleString("pt-BR")} kg</strong><span>{fmtDay(harvest.harvestedAt)} · área colhida {harvest.areaHectares === null ? "não informada" : `${harvest.areaHectares.toLocaleString("pt-BR")} ha`}</span></article>)}{!records.harvests.length && <p className="panel-note">Nenhuma colheita vinculada a este talhão.</p>}</div></section>}
      </div>}
      {activeTab === "history" && <div className="field-detail-sections">
        {access.occurrences && <section><h3>Vistorias e ocorrências</h3><div className="field-detail-list">{[...records.observations].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).map(item => <article className="field-detail-item" key={item.id}><strong>{item.title} · {item.severity}</strong><span>{fmtDate(item.date)} · {item.resolved ? "Encerrada" : "Em acompanhamento"}</span>{item.notes && <p>{item.notes}</p>}</article>)}{!records.observations.length && <p className="panel-note">Nenhuma vistoria registrada neste talhão.</p>}</div></section>}
        {access.tasks && <section><h3>Tarefas</h3><div className="field-detail-list">{[...records.tasks].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).map(task => <article className="field-detail-item" key={task.id}><strong>{task.title}</strong><span>{task.status === "completed" ? "Concluída" : task.status === "in_progress" ? "Em andamento" : "Aberta"} · prazo {fmtDay(task.dueAt)}</span>{task.description && <p>{task.description}</p>}</article>)}{!records.tasks.length && <p className="panel-note">Nenhuma tarefa vinculada a este talhão.</p>}</div></section>}
      </div>}
      {activeTab === "treatments" && <div className="field-detail-list">{records.treatments.map(item => <article className="field-detail-item" key={item.id}><strong>{item.product}</strong><span>{item.status === "executed" ? "Aplicado" : "Planejado"} · prazo {fmtDay(item.deadline)} · dose {item.dose} · volume {item.sprayVolume}</span>{item.executedAt && <span>Aplicado em {fmtDate(item.executedAt)}{item.weather ? ` · ${item.weather}` : ""}</span>}</article>)}{!records.treatments.length && <EmptyState icon={<FlaskConical />} title="Nenhum tratamento registrado" detail="Os manejos vinculados a este talhão aparecerão aqui." />}</div>}
      {activeTab === "finance" && <div className="field-detail-sections">
        <div className="field-detail-summary"><div><span>Receitas ativas</span><strong>{formatBRL(financeTotals.revenue)}</strong></div><div><span>Despesas ativas</span><strong>{formatBRL(financeTotals.expense)}</strong></div><div><span>Saldo</span><strong>{formatBRL(financeTotals.revenue - financeTotals.expense)}</strong></div></div>
        <div className="field-detail-list">{[...financeEntries].sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt)).map(item => <article className="field-detail-item" key={item.id}><strong>{item.description} · {formatBRL(item.amountCents)}</strong><span>{item.kind === "revenue" ? "Receita" : "Despesa"} · {item.category} · {fmtDay(item.occurredAt)}{item.voidedAt ? ` · Estornado em ${fmtDay(item.voidedAt)}` : item.settledAt ? " · Liquidado" : " · Pendente"}</span></article>)}{!financeEntries.length && <p className="panel-note">Nenhum lançamento financeiro vinculado a este talhão.</p>}</div>
      </div>}
      {activeTab === "documents" && <div className="field-detail-list">{records.documents.map((item, index) => {
        const href = getOccurrenceDocumentHref(item.document, online);
        return <article className="field-detail-item field-detail-document" key={item.document.id ?? `${item.occurrenceId}-${index}`}><div><strong>{item.document.displayName}</strong><span>{item.occurrenceTitle} · {fmtDate(item.capturedAt)}</span></div>{href ? <a className="button small secondary" href={href} download={item.document.displayName} aria-label={`Baixar ${item.document.displayName}, ${item.occurrenceTitle}`}>Baixar PDF</a> : <span className="panel-note">Arquivo não disponível offline; conecte-se para baixar.</span>}</article>;
      })}{!records.documents.length && <EmptyState icon={<FileText />} title="Nenhum documento encontrado" detail="Os PDFs anexados às vistorias deste talhão aparecerão aqui." />}</div>}
    </section>
  </Modal>;
}

function OccurrencesPage({ state, online, canCreate, onReassignField, cachingPhotoId, replacingDocumentId, onCachePhotoOffline, onReplaceDocument, onAdd, canResolve, onResolve, canTrash, onTrash, canTrashPhoto, onTrashPhoto, canTrashDocument, onTrashDocument, onRetryConflict }: { state: AgroState; online: boolean; canCreate: boolean; onReassignField: (occurrenceId: string, fieldId: string) => void; cachingPhotoId: string | null; replacingDocumentId: string | null; onCachePhotoOffline: (id: string) => void; onReplaceDocument: (occurrenceId: string, documentId: string, file: File) => void; onAdd: () => void; canResolve: boolean; onResolve: (id: string) => void; canTrash: boolean; onTrash: (id: string) => void; canTrashPhoto: boolean; onTrashPhoto: (id: string) => void; canTrashDocument: boolean; onTrashDocument: (id: string) => void; onRetryConflict: (id: string) => void }) {
  const [query, setQuery] = useState(""); const [severity, setSeverity] = useState("all");
  const records = state.observations.filter(item => `${item.title} ${fieldById(state, item.fieldId)?.name ?? ""} ${item.symptoms.join(" ")}`.toLowerCase().includes(query.toLowerCase()) && (severity === "all" || item.severity === severity));
  return <><div className="filters-row"><div className="search-wrap"><Search /><input className="search-field" aria-label="Buscar ocorrência por sintoma ou talhão" value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar sintoma ou talhão" /></div><select className="select-field" aria-label="Filtrar ocorrências por severidade" value={severity} onChange={e => setSeverity(e.target.value)}><option value="all">Todas as severidades</option>{(["Baixa", "Média", "Alta", "Crítica"] as Severity[]).map(item => <option key={item}>{item}</option>)}</select><div style={{ flex: 1 }} /><span className="sync-tag">{state.observations.filter(item => item.syncStatus !== "synced").length} pendentes de sync</span><button className="button small" onClick={onAdd}><Plus size={14} /> Registrar vistoria</button></div><div className="occurrence-list">{records.map(item => <OccurrenceCard key={item.id} item={item} fields={state.fields} canCreate={canCreate} onReassignField={fieldId => onReassignField(item.id, fieldId)} field={fieldById(state, item.fieldId)} online={online} cachingPhotoId={cachingPhotoId} replacingDocumentId={replacingDocumentId} onCachePhotoOffline={onCachePhotoOffline} onReplaceDocument={file => onReplaceDocument(item.id, file.documentId, file.file)} canTrash={canTrash && item.syncStatus === "synced"} onTrash={() => onTrash(item.id)} canTrashPhoto={canTrashPhoto && item.syncStatus === "synced"} onTrashPhoto={onTrashPhoto} canTrashDocument={canTrashDocument && item.syncStatus === "synced"} onTrashDocument={onTrashDocument} onResolve={canResolve && item.syncStatus === "synced" && !item.resolved ? () => onResolve(item.id) : undefined} onRetryConflict={item.syncStatus === "conflict" ? () => onRetryConflict(item.id) : undefined} />)}{!records.length && <div className="panel"><EmptyState icon={<ClipboardList />} title="Nenhuma ocorrência encontrada" detail="Registre os sinais observados durante a vistoria." /></div>}</div></>;
}
function OccurrenceCard({ item, fields, canCreate = false, onReassignField, field, online = true, cachingPhotoId = null, replacingDocumentId = null, onCachePhotoOffline, onReplaceDocument, onResolve, canTrash = false, onTrash, canTrashPhoto = false, onTrashPhoto, canTrashDocument = false, onTrashDocument, onRetryConflict }: { item: Observation; fields: Field[]; canCreate?: boolean; onReassignField?: (fieldId: string) => void; field?: Field; online?: boolean; cachingPhotoId?: string | null; replacingDocumentId?: string | null; onCachePhotoOffline?: (id: string) => void; onReplaceDocument?: (input: { documentId: string; file: File }) => void; onResolve?: () => void; canTrash?: boolean; onTrash?: () => void; canTrashPhoto?: boolean; onTrashPhoto?: (id: string) => void; canTrashDocument?: boolean; onTrashDocument?: (id: string) => void; onRetryConflict?: () => void }) {
  const isHigh = item.severity === "Alta" || item.severity === "Crítica";
  return <div className="record-card">
    <div className="record-rail" style={{ background: severityColor(item.severity) }} />
    <div className="record-content">
      <div className="record-title-row"><div><div className="record-title">{item.title}</div><div className="record-meta">
        <span><MapPin size={11} style={{ verticalAlign: "middle" }} /> {field?.name ?? "Talhão"}</span>
        <span><CalendarDays size={11} style={{ verticalAlign: "middle" }} /> {fmtDate(item.date)}</span>
        <span>{item.phenology}</span><span>{item.author}</span>
      </div></div><span className={`alert-severity ${isHigh ? "high" : item.severity === "Média" ? "medium" : "low"}`}>{item.severity}</span></div>
      {item.photos.length > 0 && <div className="record-photos" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
        {item.photos.map((photo, index) => {
          const photoId = photoIdFromSource(photo);
          const localPhoto = offlinePhotoSource(item, photo);
          const displaySource = online ? photo : localPhoto;
          const hasOfflineCopy = Boolean(photoId && item.offlinePhotoCache?.[photoId]);
          return <div key={`${item.id}-${photoId ?? index}`} style={{ display: "grid", gap: 4, justifyItems: "start" }}>
            {displaySource
              ? <img src={displaySource} alt={`Foto ${index + 1} da ocorrência`} loading="lazy" style={{ width: 76, height: 58, objectFit: "cover", borderRadius: 7, border: "1px solid #e2e8df" }} />
              : <div className="photo-offline-placeholder" role="img" aria-label={`Foto ${index + 1} indisponível offline`}>Foto indisponível offline</div>}
            {online && photoId && !hasOfflineCopy && onCachePhotoOffline && <button type="button" className="button small secondary" disabled={cachingPhotoId === photoId} onClick={() => onCachePhotoOffline(photoId)} aria-label={`Salvar foto ${index + 1} desta ocorrência para acesso offline`}>{cachingPhotoId === photoId ? "Salvando cópia…" : "Salvar offline"}</button>}
            {canTrashPhoto && photoId && <button type="button" className="button small secondary" onClick={() => onTrashPhoto?.(photoId)} aria-label={`Mover foto ${index + 1} da ocorrência para a lixeira`}>Mover para lixeira</button>}
          </div>;
        })}
      </div>}
      {Boolean(item.documents?.length) && <div className="chip-row" aria-label="Documentos anexados à vistoria" style={{ marginTop: 9 }}>{item.documents?.map((document, index) => {
        const href = getOccurrenceDocumentHref(document, online);
        return <span className="chip-row" key={document.id ?? `${document.displayName}-${index}`}>{href
          ? <a className="button small secondary" href={href} download={document.displayName}>{document.displayName} · PDF ({((document.sizeBytes ?? 0) / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 0 })} KB)</a>
          : <span className="panel-note">{document.displayName} · disponível ao reconectar</span>}{canTrashDocument && document.id && <><FileInputButton label={replacingDocumentId === document.id ? "Substituindo…" : "Substituir PDF"} accessibleName={`Selecionar substituto para ${document.displayName}`} icon={<Upload size={13} />} accept=".pdf,application/pdf" disabled={!online || replacingDocumentId !== null} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) onReplaceDocument?.({ documentId: document.id!, file }); }} /><button type="button" className="button small secondary" onClick={() => onTrashDocument?.(document.id!)} aria-label={`Mover documento ${document.displayName} para a lixeira`}>Mover para lixeira</button></>}</span>;
      })}</div>}
      {item.syncStatus === "conflict" && <div className="disclaimer" role="alert" style={{ marginTop: 10 }}>{item.syncConflictReason ?? "O identificador desta vistoria já está associado a outros dados."} A vistoria local continua preservada. {item.syncConflictReason === INVALID_OCCURRENCE_FIELD_ID && canCreate && <label className="form-field" style={{ display: "block", marginTop: 10 }}><span className="form-label">Talhão correto para esta vistoria</span><select className="select-field" defaultValue="" aria-label={`Selecionar talhão correto para ${item.title}`} onChange={event => { const value = event.target.value; if (value) onReassignField?.(value); }}><option value="">Selecione o talhão correto</option>{fields.filter(candidate => isUuid(candidate.id)).map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}</select></label>}{onRetryConflict && item.syncConflictReason !== INVALID_OCCURRENCE_FIELD_ID && <button className="button small" type="button" onClick={onRetryConflict}>Reenviar como nova vistoria</button>}</div>}
      <div className="record-foot"><div className="chip-row">{item.symptoms.map(symptom => <span className="symptom-chip" key={symptom}>{symptom}</span>)}{item.latitude !== null && item.longitude !== null && <span className="symptom-chip">GPS {item.latitude.toFixed(4)}, {item.longitude.toFixed(4)}</span>}{item.photos.length > 0 && <span className="symptom-chip"><Camera size={10} style={{ verticalAlign: "middle" }} /> {item.photos.length} foto(s)</span>}{item.resolved && <span className="sync-tag done">ENCERRADA</span>}</div><div style={{ display: "flex", gap: 7, alignItems: "center" }}><span className={`sync-tag ${item.syncStatus === "synced" ? "done" : ""}`}>{item.syncStatus === "synced" ? "SINCRONIZADO" : item.syncStatus === "conflict" ? "CONFLITO" : "PENDENTE_SYNC"}</span>{onResolve && <button className="button small secondary" onClick={onResolve}>Encerrar alerta</button>}{canTrash && onTrash && <button className="button small secondary" onClick={onTrash}>Mover para lixeira</button>}</div></div>
    </div>
  </div>;
}

function TreatmentsPage({ state, cloudMode, canPlan, canExecute, canTrash, onPlan, onTrash, onExecute }: { state: AgroState; cloudMode: boolean; canPlan: boolean; canExecute: boolean; canTrash: boolean; onPlan: (draft: { fieldId: string; occurrenceId: string | null; product: string; dose: number; sprayVolume: number; deadline: string }) => void; onTrash: (id: string) => void; onExecute: (item: Treatment, details: { weather: string; quantity: string; quantityUsed: number }) => void }) {
  const [showExecuted, setShowExecuted] = useState(false); const [active, setActive] = useState<Treatment | null>(null); const [planning, setPlanning] = useState(false);
  const list = state.treatments.filter(item => showExecuted ? item.status === "executed" : item.status === "planned");
  if (cloudMode) return <section className="panel"><EmptyState icon={<FlaskConical />} title="Manejos ainda não estão disponíveis no Preview cloud" detail="O módulo ainda não lê nem grava no Supabase. Nenhuma execução será registrada até a sincronização cloud ser implementada." /></section>;
  return <>{!canExecute && state.treatments.some(item => item.pendingExecution) && <p className="disclaimer" role="status" style={{ marginBottom: 13 }}>Há uma baixa preservada neste dispositivo. Este perfil não tem permissão para enviá-la.</p>}
    <div className="filters-row"><button className={cx("button", "small", showExecuted ? "secondary" : "")} onClick={() => setShowExecuted(false)}>Planejados ({state.treatments.filter(x => x.status === "planned").length})</button><button className={cx("button", "small", showExecuted ? "" : "secondary")} onClick={() => setShowExecuted(true)}>Executados ({state.treatments.filter(x => x.status === "executed").length})</button><div style={{ flex: 1 }} /><span className="disclaimer" style={{ padding: "7px 10px" }}>Confirme rótulo, receituário e validação do responsável.</span>{canPlan && !showExecuted && <button className="button small" onClick={() => setPlanning(true)} disabled={!state.fields.length}><Plus size={14} /> Planejar manejo</button>}</div><div className="treatment-list">{list.map(item => <TreatmentCard key={item.id} state={state} item={item} canExecute={canExecute} canTrash={canTrash && item.syncStatus === "synced"} onTrash={() => onTrash(item.id)} onExecute={() => setActive(item)} />)}{!list.length && <div className="panel"><EmptyState icon={<FlaskConical />} title={showExecuted ? "Nenhum manejo baixado" : "Sem manejos pendentes"} detail={state.fields.length ? "Planejamentos aprovados aparecerão neste quadro." : "Cadastre um talhão antes de planejar um manejo."} /></div>}</div>{planning && <PlanTreatmentModal state={state} onClose={() => setPlanning(false)} onSubmit={draft => { onPlan(draft); setPlanning(false); }} />}{active && canExecute && <ExecuteTreatmentModal item={active} onClose={() => setActive(null)} onSubmit={details => { onExecute(active, details); setActive(null); }} />}</>;
}
const money = (amountCents: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(amountCents / 100);
function TasksPage({ state, demoMode, cloudMode, userId, canManage, canDelete, canUpdate, members, onAdd, onUpdate, onStatus, onResolveConflict, onTrash }: {
  state: AgroState; demoMode: boolean; cloudMode: boolean; userId: string | null; canManage: boolean; canDelete: boolean; canUpdate: boolean;
  members: Array<{ id: string; name: string }>;
  onAdd: (tasks: Array<Omit<Task, "syncStatus" | "status" | "createdAt">>) => void;
  onUpdate: (task: Task) => void; onStatus: (id: string, status: Task["status"]) => void;
  onResolveConflict: (id: string, useLocal: boolean) => void;
  onTrash: (id: string) => void;
}) {
  const [adding, setAdding] = useState(false); const [editing, setEditing] = useState<Task | null>(null);
  const [filter, setFilter] = useState<Task["status"] | "all">("open"); const [error, setError] = useState("");
  const [validationFields, setValidationFields] = useState<Array<"dueDate" | "repeatCount">>([]); const [optionalsOpen, setOptionalsOpen] = useState(false);
  const [fieldId, setFieldId] = useState(state.fields[0]?.id ?? ""); const [assignedTo, setAssignedTo] = useState("");
  const [title, setTitle] = useState(""); const [description, setDescription] = useState(""); const [dueDate, setDueDate] = useState("");
  const [repeating, setRepeating] = useState(false); const [repeatRule, setRepeatRule] = useState<TaskRepeatRule>("weekly"); const [repeatCount, setRepeatCount] = useState("4");
  const tasks = state.tasks.filter(item => (filter === "all" || item.status === filter) && (canManage || !userId || item.assignedTo === userId));
  const resetEditor = () => { setAdding(false); setEditing(null); setError(""); setValidationFields([]); setOptionalsOpen(false); setTitle(""); setDescription(""); setDueDate(""); setAssignedTo(""); setRepeating(false); setRepeatRule("weekly"); setRepeatCount("4"); };
  const openNew = () => { resetEditor(); setFieldId(state.fields[0]?.id ?? ""); setAdding(true); };
  const openEdit = (task: Task) => { setAdding(false); setError(""); setValidationFields([]); setEditing(task); setFieldId(task.fieldId); setAssignedTo(task.assignedTo ?? ""); setTitle(task.title); setDescription(task.description ?? ""); setDueDate(task.dueAt ? task.dueAt.slice(0, 10) : ""); };
  const save = (event: React.FormEvent) => {
    event.preventDefault(); setError(""); setValidationFields([]); if (!fieldId) return;
    const dueAt = dueDate ? new Date(`${dueDate}T12:00:00.000Z`).toISOString() : null;
    if (editing) {
      onUpdate({ ...editing, fieldId, assignedTo: assignedTo || null, title: title.trim(), description: description.trim() || null, dueAt });
      resetEditor(); return;
    }
    try {
      const dueDates = repeating ? generateTaskDueDates(dueAt ?? "", repeatRule, Number(repeatCount)) : dueAt ? [dueAt] : [null];
      const groupId = repeating ? crypto.randomUUID() : null;
      onAdd(dueDates.map((date, index) => ({ id: crypto.randomUUID(), fieldId, assignedTo: assignedTo || null, title: title.trim(), description: description.trim() || null, dueAt: date, repeatGroupId: groupId, repeatRule: groupId ? repeatRule : null, repeatStartAt: groupId ? dueDates[0]! : null, repeatIndex: groupId ? index + 1 : null, repeatCount: groupId ? dueDates.length : null })));
      resetEditor();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Não foi possível gerar a recorrência.";
      setError(message); setValidationFields(message.includes("365 dias") ? ["dueDate", "repeatCount"] : ["repeatCount"]); setOptionalsOpen(true);
    }
  };
  if (cloudMode && !demoMode) return <section className="panel"><EmptyState icon={<CheckCircle2 />} title="Tarefas indisponíveis neste provider" detail="As tarefas são armazenadas no SQLite local. Não há gravação na integração cloud conectada." /></section>;
  const repeatLabels: Record<TaskRepeatRule, string> = { daily: "Diária", weekly: "Semanal", biweekly: "Quinzenal", monthly: "Mensal" };
  return <><div className="filters-row"><select className="select-field" aria-label="Filtrar tarefas" value={filter} onChange={event => setFilter(event.target.value as typeof filter)}><option value="open">Abertas</option><option value="in_progress">Em andamento</option><option value="completed">Concluídas</option><option value="all">Todas</option></select><div style={{ flex: 1 }} /><span className="panel-note">{state.tasks.filter(item => item.syncStatus !== "synced").length} tarefa(s) aguardando sync</span>{canManage && <button className="button small" onClick={openNew} disabled={!state.fields.length}><Plus size={14} /> Nova tarefa</button>}</div>
    {!demoMode && <div className="disclaimer" style={{ marginBottom: 12 }}>Tarefas e edições ficam salvas neste dispositivo e sincronizam ao reconectar. Conflitos preservam a versão local para decisão explícita.</div>}
    {(adding || editing) && <form onSubmit={save} className="panel" style={{ marginBottom: 14 }}><div className="panel-heading"><h2 className="panel-title">{editing ? "Editar esta tarefa" : "Nova tarefa"}</h2></div><div className="form-grid"><label className="form-field full"><span className="form-label">Atividade *</span><input className="input-field" required minLength={2} maxLength={180} value={title} onChange={event => setTitle(event.target.value)} placeholder="Ex.: vistoriar sistema de irrigação" /></label><label className="form-field full"><span className="form-label">Talhão *</span><select className="select-field" required value={fieldId} onChange={event => setFieldId(event.target.value)}>{state.fields.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><details className="form-field full optional-fields" open={optionalsOpen} onToggle={event => setOptionalsOpen(event.currentTarget.open)}><summary>Responsável, prazo e detalhes</summary><div className="form-grid" style={{ marginTop: 12 }}><label className="form-field"><span className="form-label">Responsável</span><select className="select-field" value={assignedTo} onChange={event => setAssignedTo(event.target.value)}><option value="">Sem responsável definido</option>{members.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label><label className="form-field"><span className="form-label">Prazo</span><input className="input-field" type="date" value={dueDate} aria-invalid={validationFields.includes("dueDate") && !!error} aria-describedby={validationFields.includes("dueDate") && error ? "task-form-error" : undefined} onChange={event => { setDueDate(event.target.value); if (validationFields.includes("dueDate")) { setError(""); setValidationFields([]); } }} required={repeating && !editing} /></label><label className="form-field full"><span className="form-label">Detalhes</span><textarea className="textarea-field" maxLength={1000} value={description} onChange={event => setDescription(event.target.value)} /></label>{!editing && <><label className="symptom-chip form-field full"><input type="checkbox" checked={repeating} onChange={event => setRepeating(event.target.checked)} /> Repetir esta tarefa</label>{repeating && <><label className="form-field"><span className="form-label">Frequência</span><select className="select-field" value={repeatRule} onChange={event => setRepeatRule(event.target.value as TaskRepeatRule)}><option value="daily">Diária</option><option value="weekly">Semanal</option><option value="biweekly">Quinzenal</option><option value="monthly">Mensal</option></select></label><label className="form-field"><span className="form-label">Total de tarefas</span><input className="input-field" type="number" min={2} max={52} step={1} required value={repeatCount} aria-invalid={validationFields.includes("repeatCount") && !!error} aria-describedby={validationFields.includes("repeatCount") && error ? "task-form-error" : undefined} onChange={event => { setRepeatCount(event.target.value); if (validationFields.includes("repeatCount")) { setError(""); setValidationFields([]); } }} /></label><div className="panel-note form-field full">Serão criadas de 2 a 52 tarefas, no máximo até 365 dias da primeira data. Cada ocorrência pode depois ser editada individualmente.</div></>}</>}</div></details></div>{error && <div id="task-form-error" className="auth-error" role="alert">{error}</div>}{editing?.repeatGroupId && <div className="panel-note" style={{ marginTop: 10 }}>Esta alteração se aplica somente à ocorrência {editing.repeatIndex} de {editing.repeatCount}; as demais permanecem como estão.</div>}<div className="modal-actions"><button className="button secondary" type="button" onClick={resetEditor}>Cancelar</button><button className="button" type="submit">{editing ? "Salvar edição" : "Salvar tarefa"}</button></div></form>}
    <div className="treatment-list">{tasks.map(task => <article className="treatment-card" key={task.id}><div className={`treatment-status ${task.status === "completed" ? "done" : ""}`}>{task.status === "completed" ? <Check size={16} /> : <ClipboardList size={16} />}</div><div className="treatment-main"><div className="record-title-row"><div><div className="treatment-title">{task.title}</div><div className="record-meta">{fieldById(state, task.fieldId)?.name ?? "Talhão"} · {task.assignedTo ? members.find(member => member.id === task.assignedTo)?.name ?? (demoMode ? "Equipe de campo (exemplo)" : "Responsável atribuído") : "Sem responsável"}{task.dueAt ? ` · prazo ${fmtDay(task.dueAt)}` : ""}{task.repeatRule ? ` · ${repeatLabels[task.repeatRule]} ${task.repeatIndex}/${task.repeatCount}` : ""}</div></div><span className={`sync-tag ${task.syncStatus === "synced" ? "done" : ""}`}>{demoMode ? "EXEMPLO LOCAL" : task.syncStatus === "synced" ? "SINCRONIZADA" : task.syncStatus === "conflict" ? "CONFLITO" : "AGUARDANDO SYNC"}</span></div>{task.description && <div className="panel-note" style={{ marginTop: 8 }}>{task.description}</div>}{task.syncStatus === "conflict" && task.serverVersion && <div className="sync-tag pending" role="alert" style={{ display: "block", margin: "10px 0", padding: 10 }}>O servidor tem “{task.serverVersion.title}”, status {task.serverVersion.status === "open" ? "aberta" : task.serverVersion.status === "in_progress" ? "em andamento" : "concluída"}. Sua versão local: “{task.title}”.<div className="chip-row" style={{ marginTop: 8 }}><button className="button small secondary" onClick={() => onResolveConflict(task.id, false)}>Usar servidor</button><button className="button small" onClick={() => onResolveConflict(task.id, true)}>Reaplicar minha versão</button></div></div>}<div className="treatment-details"><span>Status: <b>{task.status === "open" ? "Aberta" : task.status === "in_progress" ? "Em andamento" : "Concluída"}</b></span>{task.completedAt && <span>Última conclusão: <b>{fmtDay(task.completedAt)}</b></span>}</div><div className="chip-row">{canManage && <button className="button small secondary" onClick={() => openEdit(task)} disabled={task.syncStatus === "conflict"}>Editar</button>}{canDelete && !demoMode && task.syncStatus === "synced" && <button className="button small secondary" onClick={() => onTrash(task.id)}>Mover para lixeira</button>}{canUpdate && canManage && task.status !== "open" && <button className="button small secondary" onClick={() => onStatus(task.id, "open")}>Reabrir</button>}{canUpdate && task.status === "open" && (canManage || task.assignedTo === userId || demoMode) && <button className="button small secondary" onClick={() => onStatus(task.id, "in_progress")}>Iniciar</button>}{canUpdate && task.status !== "completed" && (canManage || task.assignedTo === userId || demoMode) && <button className="button small" onClick={() => onStatus(task.id, "completed")}>Concluir tarefa</button>}</div></div></article>)}{!tasks.length && <div className="panel"><EmptyState icon={<CheckCircle2 />} title="Nenhuma tarefa nesta lista" detail={state.fields.length ? "Tarefas atribuídas aparecerão aqui; gestores podem criar uma para um talhão." : "Cadastre um talhão antes de criar uma tarefa."} /></div>}</div>
  </>;
}
function TrashPage({ items, loading, online, localKeys, onRestore }: { items: TrashDisplayEntry[]; loading: boolean; online: boolean; localKeys: Set<string>; onRestore: (item: TrashDisplayEntry) => void }) {
  const labels: Record<TrashEntry["type"], string> = { field: "Talhão", occurrence: "Ocorrência", photo: "Foto", document: "Documento PDF", reference: "Referência", treatment: "Manejo", finance: "Movimentação financeira", season: "Safra", harvest: "Colheita", task: "Tarefa" };
  if (loading) return <section className="panel"><div className="panel-note">Carregando itens da lixeira…</div></section>;
  return <><section className="disclaimer" style={{ marginBottom: 12 }}>Registros sincronizados são recuperáveis por 30 dias no servidor. Itens locais ficam neste dispositivo; exclusões sincronizadas aguardam conexão.</section>{!items.length ? <section className="panel"><EmptyState icon={<Archive />} title="A lixeira está vazia" detail="Registros removidos aparecerão aqui para restauração." /></section> : <div className="field-list">{items.map(item => <article className="field-card" key={`${item.type}:${item.id}`}><div className="field-status-bar" style={{ "--field-color": item.restorable ? "#89918a" : "#bd4940" } as React.CSSProperties} /><div className="field-card-main"><div className="field-name">{item.label}</div><div className="field-meta">{labels[item.type]} · removido em {new Date(item.deletedAt).toLocaleString("pt-BR")} · {item.restorable ? `restaurar até ${new Date(item.expiresAt).toLocaleString("pt-BR")}` : "prazo de restauração encerrado"}{item.pending ? " · aguardando sincronização" : ""}</div></div><button className="button secondary small" type="button" onClick={() => onRestore(item)} disabled={!item.restorable || !online && !localKeys.has(`${item.type}:${item.id}`)}>Restaurar</button></article>)}</div>}</>;
}

function ProductionPage({ state, demoMode, cloudMode, online, canManage, canUpdateSeason, canRecordHarvest, canUpdateHarvest, canTrashSeason, canTrashHarvest, onTrashSeason, onTrashHarvest, onAddSeason, onAddHarvest, onUpdateSeason, onUpdateHarvest, onResolveSeasonConflict, onResolveHarvestConflict }: {
  state: AgroState; demoMode: boolean; cloudMode: boolean; online: boolean; canManage: boolean; canUpdateSeason: boolean; canRecordHarvest: boolean; canUpdateHarvest: boolean; canTrashSeason: boolean; canTrashHarvest: boolean;
  onTrashSeason: (id: string) => void; onTrashHarvest: (id: string) => void;
  onAddSeason: (item: Omit<Season, "syncStatus">) => void; onAddHarvest: (item: Omit<Harvest, "syncStatus">) => void;
  onUpdateSeason: (item: Season) => void; onUpdateHarvest: (item: Harvest) => void;
  onResolveSeasonConflict: (id: string, useLocal: boolean) => void; onResolveHarvestConflict: (id: string, useLocal: boolean) => void;
}) {
  const [seasonOpen, setSeasonOpen] = useState(false); const [seasonEditing, setSeasonEditing] = useState<Season | null>(null);
  const [seasonError, setSeasonError] = useState("");
  const seasonErrorId = "season-form-error";
  const [harvestOpen, setHarvestOpen] = useState(false); const [harvestEditing, setHarvestEditing] = useState<Harvest | null>(null);
  const [seasonField, setSeasonField] = useState(""); const [crop, setCrop] = useState(""); const [name, setName] = useState("");
  const [startedAt, setStartedAt] = useState(new Date().toISOString().slice(0, 10)); const [endedAt, setEndedAt] = useState("");
  const [selectedSeason, setSelectedSeason] = useState(""); const [quantity, setQuantity] = useState(""); const [area, setArea] = useState("");
  const [harvestDate, setHarvestDate] = useState(new Date().toISOString().slice(0, 10)); const [notes, setNotes] = useState("");
  const summary = calculateHarvestSummary(state.harvests.map(item => ({ quantityKg: item.quantityKg, areaHectares: item.areaHectares })));
  const activeSeasons = state.seasons.filter(item => !item.endedAt);
  const openNewSeason = () => { const field = state.fields[0]; if (!field) return; setSeasonEditing(null); setSeasonError(""); setSeasonField(field.id); setCrop(field.crop.split(" · ")[0]); setName(""); setStartedAt(new Date().toISOString().slice(0, 10)); setEndedAt(""); setSeasonOpen(true); };
  const openSeasonEditor = (season: Season) => {
    setSeasonError("");
    setSeasonEditing(season); setSeasonField(season.fieldId); setCrop(season.crop); setName(season.name);
    setStartedAt(season.startedAt.slice(0, 10)); setEndedAt(season.endedAt?.slice(0, 10) ?? ""); setSeasonOpen(true);
  };
  const openHarvestEditor = (harvest: Harvest) => {
    setHarvestEditing(harvest); setSelectedSeason(harvest.seasonId); setQuantity(String(harvest.quantityKg));
    setArea(harvest.areaHectares === null ? "" : String(harvest.areaHectares)); setHarvestDate(harvest.harvestedAt.slice(0, 10)); setNotes(harvest.notes ?? ""); setHarvestOpen(true);
  };
  const saveSeason = (event: React.FormEvent) => {
    event.preventDefault(); setSeasonError(""); if (!seasonField) return;
    if (endedAt && endedAt < startedAt) { setSeasonError("A data final não pode anteceder o início da safra."); return; }
    const nextPeriod = { startedAt, endedAt: endedAt || null };
    const outOfRangeFinance = state.financeEntries.some(entry => entry.seasonId === seasonEditing?.id && !entry.voidedAt && !isDateWithinSeasonPeriod(entry.occurredAt, nextPeriod));
    if (outOfRangeFinance) { setSeasonError("O novo período precisa incluir as datas dos lançamentos financeiros válidos vinculados."); return; }
    const values = { fieldId: seasonField, crop: crop.trim(), name: name.trim(), startedAt: new Date(`${startedAt}T12:00:00`).toISOString(), endedAt: endedAt ? new Date(`${endedAt}T12:00:00`).toISOString() : null };
    if (seasonEditing) onUpdateSeason({ ...seasonEditing, ...values });
    else onAddSeason({ id: crypto.randomUUID(), ...values });
    setSeasonEditing(null); setSeasonOpen(false);
  };
  const saveHarvest = (event: React.FormEvent) => {
    event.preventDefault(); const season = state.seasons.find(item => item.id === selectedSeason); if (!season) return;
    const values = { seasonId: season.id, fieldId: season.fieldId, quantityKg: Number(quantity), areaHectares: area ? Number(area) : null, harvestedAt: new Date(`${harvestDate}T12:00:00`).toISOString(), notes: notes.trim() || null };
    if (harvestEditing) onUpdateHarvest({ ...harvestEditing, ...values });
    else onAddHarvest({ id: crypto.randomUUID(), ...values });
    setHarvestEditing(null); setQuantity(""); setArea(""); setNotes(""); setHarvestOpen(false);
  };
  if (cloudMode && !demoMode) return <section className="panel"><EmptyState icon={<Tractor />} title="Safras indisponíveis neste provider" detail="Este módulo usa a persistência local SQLite. A integração cloud não está habilitada; nenhum dado será enviado ou gravado no provider conectado." /></section>;
  return <>
    {!demoMode && <div className="disclaimer" role="status" style={{ marginBottom: 13 }}>Os registros são salvos primeiro no dispositivo. Em offline, ficam na fila e sincronizam com o servidor local ao reconectar.</div>}
    <div className="kpi-grid"><Kpi icon={<Tractor />} label="PRODUÇÃO REGISTRADA" value={`${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(summary.quantityKg)} kg`} foot={`${state.harvests.length} registro(s) de colheita`} /><Kpi icon={<Gauge />} label="PRODUTIVIDADE MEDIDA" value={summary.productivityKgPerHectare === null ? "—" : `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(summary.productivityKgPerHectare)} kg/ha`} foot={summary.areaHectares === null ? "Informe a área colhida para calcular" : `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(summary.areaHectares)} ha medidos`} /></div>
    <section className="panel"><div className="panel-heading"><div><h2 className="panel-title">Safras por talhão</h2><div className="panel-note">A produção e a produtividade usam os valores de colheita registrados.</div></div>{canManage && <button className="button small" onClick={openNewSeason} disabled={!state.fields.length}><Plus size={14} /> Nova safra</button>}</div>
      {seasonOpen && <form onSubmit={saveSeason} className="panel" style={{ marginBottom: 14, background: "var(--panel-muted, #f5f7f2)" }}><div className="panel-heading"><h3 className="panel-title">{seasonEditing ? "Editar safra" : "Nova safra"}</h3></div>{seasonError && <div id={seasonErrorId} className="auth-error" role="alert">{seasonError}</div>}<div className="form-grid"><label className="form-field"><span className="form-label">Talhão *</span><select required className="select-field" value={seasonField} onChange={event => setSeasonField(event.target.value)} disabled={Boolean(seasonEditing)}>{state.fields.map(field => <option key={field.id} value={field.id}>{field.name}</option>)}</select></label><label className="form-field"><span className="form-label">Cultura *</span><input className="input-field" required maxLength={100} value={crop} onChange={event => setCrop(event.target.value)} /></label><label className="form-field"><span className="form-label">Nome da safra *</span><input className="input-field" required maxLength={120} value={name} onChange={event => setName(event.target.value)} placeholder="Ex.: Safra 2026/27" /></label><label className="form-field"><span className="form-label">Início *</span><input className="input-field" type="date" required value={startedAt} aria-invalid={!!seasonError} aria-describedby={seasonError ? seasonErrorId : undefined} onChange={event => { setStartedAt(event.target.value); setSeasonError(""); }} /></label><details className="form-field full optional-fields"><summary>{endedAt ? "Opcionais · data de encerramento preenchida" : "Opcionais · encerramento da safra"}</summary><label className="form-field" style={{ marginTop: 12 }}><span className="form-label">Encerramento</span><input className="input-field" type="date" value={endedAt} aria-invalid={!!seasonError} aria-describedby={seasonError ? seasonErrorId : undefined} onChange={event => { setEndedAt(event.target.value); setSeasonError(""); }} /><span className="panel-note">Deixe vazio para manter ou reabrir a safra.</span></label></details></div><div className="modal-actions"><button className="button secondary" type="button" onClick={() => { setSeasonOpen(false); setSeasonEditing(null); }}>Cancelar</button><button className="button" type="submit">Salvar safra</button></div></form>}
      {!state.seasons.length && <EmptyState icon={<Tractor />} title="Nenhuma safra registrada" detail={state.fields.length ? "Cadastre a safra de um talhão para começar a acompanhar a produção." : "Cadastre um talhão antes de criar uma safra."} />}
      <div className="field-list">{state.seasons.map(season => {
        const field = fieldById(state, season.fieldId); const harvests = state.harvests.filter(item => item.seasonId === season.id);
        const totals = calculateHarvestSummary(harvests.map(item => ({ quantityKg: item.quantityKg, areaHectares: item.areaHectares })));
        return <article className="field-card" key={season.id} style={{ alignItems: "flex-start" }}><div className="field-status-bar" style={{ "--field-color": "#528862" } as React.CSSProperties} /><div className="field-card-main"><div className="record-title-row"><div className="field-name">{season.name}</div><span className={`sync-tag ${season.syncStatus === "synced" ? "done" : ""}`}>{season.syncStatus === "conflict" ? "CONFLITO" : demoMode ? "EXEMPLO LOCAL" : season.syncStatus === "synced" ? "SINCRONIZADA" : "PENDENTE SYNC"}</span><span className="status-tag" style={{ "--status-color": season.endedAt ? "#89918a" : "#528862" } as React.CSSProperties}>{season.endedAt ? "Encerrada" : "Ativa"}</span></div><div className="field-meta">{field?.name ?? "Talhão"} · {season.crop} · início {fmtDay(season.startedAt)}{season.endedAt ? ` · fim ${fmtDay(season.endedAt)}` : ""}</div>
          {season.syncStatus === "conflict" && <div className="disclaimer" style={{ marginTop: 8 }}>
            {season.syncConflictReason ?? "Outra pessoa alterou esta safra."} Sua versão local continua salva neste dispositivo.
            {season.serverVersion && <div className="chip-row" style={{ marginTop: 8 }}>
              <button className="button secondary small" type="button" onClick={() => onResolveSeasonConflict(season.id, false)}>Usar versão do servidor</button>
              {canUpdateSeason && <button className="button small" type="button" disabled={!online} onClick={() => onResolveSeasonConflict(season.id, true)}>Aplicar minha versão</button>}
            </div>}
          </div>}
          <div className="metric-row"><span>Produção</span><b>{new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(totals.quantityKg)} kg</b></div><div className="metric-row"><span>Produtividade</span><b>{totals.productivityKgPerHectare === null ? "— (área não informada)" : `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(totals.productivityKgPerHectare)} kg/ha`}</b></div>
          {harvests.map(item => <div className="metric-row" key={item.id}><span>Colheita · {fmtDay(item.harvestedAt)}{item.notes ? ` · ${item.notes}` : ""} · {new Intl.NumberFormat("pt-BR").format(item.quantityKg)} kg{item.areaHectares ? ` · ${item.areaHectares} ha` : ""}{item.syncStatus === "conflict" ? " · CONFLITO" : ""}</span><div className="chip-row">{item.syncStatus === "conflict" && item.serverVersion && <><button className="button secondary small" type="button" onClick={() => onResolveHarvestConflict(item.id, false)}>Usar servidor</button><button className="button small" type="button" disabled={!online} onClick={() => onResolveHarvestConflict(item.id, true)}>Aplicar local</button></>}{canUpdateHarvest && <button className="button small secondary" type="button" onClick={() => openHarvestEditor(item)} disabled={item.syncStatus === "conflict"}>Editar</button>}{canTrashHarvest && item.syncStatus === "synced" && <button className="button small secondary" type="button" onClick={() => onTrashHarvest(item.id)}>Mover para lixeira</button>}</div></div>)}
          {(season.pendingOperation === "create" ? canManage : canUpdateSeason) && !season.serverVersion && <button className="button small secondary" type="button" style={{ marginTop: 8 }} onClick={() => openSeasonEditor(season)}>{season.syncStatus === "conflict" ? "Revisar safra" : "Editar safra"}</button>}{canTrashSeason && season.syncStatus === "synced" && <button className="button small secondary" type="button" style={{ margin: "8px 0 0 6px" }} onClick={() => onTrashSeason(season.id)}>Mover safra para lixeira</button>}
        </div><button className="button small secondary" disabled={!canRecordHarvest || cloudMode && !demoMode || !field || Boolean(season.endedAt)} onClick={() => { setHarvestEditing(null); setSelectedSeason(season.id); setQuantity(""); setArea(""); setNotes(""); setHarvestOpen(true); }}>{season.endedAt ? "Safra encerrada" : "Registrar colheita"}</button></article>;
      })}</div>
      {harvestOpen && <Modal title={harvestEditing ? "Editar colheita" : "Registrar colheita"} subtitle="Informe os valores medidos; a área colhida é necessária para calcular kg/ha." onClose={() => { setHarvestOpen(false); setHarvestEditing(null); }}><form onSubmit={saveHarvest}><div className="form-grid"><label className="form-field full"><span className="form-label">Safra *</span><select className="select-field" required value={selectedSeason} onChange={event => setSelectedSeason(event.target.value)} disabled={Boolean(harvestEditing)}>{state.seasons.map(item => <option key={item.id} value={item.id}>{item.name} · {fieldById(state, item.fieldId)?.name}{item.endedAt ? " · encerrada" : ""}</option>)}</select></label><label className="form-field"><span className="form-label">Quantidade colhida (kg) *</span><input className="input-field" type="number" min="0.01" step="0.01" required value={quantity} onChange={event => setQuantity(event.target.value)} /></label><label className="form-field"><span className="form-label">Data da colheita *</span><input className="input-field" type="date" required value={harvestDate} onChange={event => setHarvestDate(event.target.value)} /></label><details className="form-field full optional-fields"><summary>Opcionais</summary><div className="form-grid" style={{ marginTop: 12 }}><label className="form-field"><span className="form-label">Área efetivamente colhida (ha)</span><input className="input-field" type="number" min="0.01" step="0.01" value={area} onChange={event => setArea(event.target.value)} /></label><label className="form-field"><span className="form-label">Observações</span><input className="input-field" maxLength={1000} value={notes} onChange={event => setNotes(event.target.value)} /></label></div></details></div><div className="modal-actions"><button className="button secondary" type="button" onClick={() => { setHarvestOpen(false); setHarvestEditing(null); }}>Cancelar</button><button className="button" type="submit">{harvestEditing ? "Salvar alterações" : "Salvar colheita"}</button></div></form></Modal>}
    </section>
  </>;
}
function FinancePage({ state, seasons, demoMode, cloudMode, canCreate, canUpdate, canTrash, onTrash, onAdd, onEdit, onVoid, onResolveConflict }: { state: AgroState; seasons: Season[]; demoMode: boolean; cloudMode: boolean; canCreate: boolean; canUpdate: boolean; canTrash: boolean; onTrash: (id: string) => void; onAdd: () => void; onEdit: (item: FinanceEntry) => void; onVoid: (item: FinanceEntry) => void; onResolveConflict: (id: string, useLocal: boolean) => void }) {
  const [filter, setFilter] = useState<"all" | "revenue" | "expense" | "open" | "voided">("all");
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [fieldId, setFieldId] = useState(""); const [seasonId, setSeasonId] = useState("");
  const entries = state.financeEntries.filter(item => {
    if (filter === "revenue" && item.kind !== "revenue" || filter === "expense" && item.kind !== "expense") return false;
    if (filter === "open" && (item.settledAt || item.voidedAt) || filter === "voided" && !item.voidedAt) return false;
    if (fieldId && item.fieldId !== fieldId || seasonId && item.seasonId !== seasonId) return false;
    const date = item.occurredAt.slice(0, 10);
    return (!from || date >= from) && (!to || date <= to);
  });
  const summary = calculateFinanceSummary(entries);
  const seasonNames = new globalThis.Map<string, string>(seasons.map(season => [season.id, season.name]));
  if (cloudMode && !demoMode) return <section className="panel"><EmptyState icon={<CircleDollarSign />} title="Financeiro indisponível neste provider" detail="Os lançamentos deste módulo não sincronizam com o provider cloud configurado. Nenhuma alteração será enviada ou gravada aqui." /></section>;
  return <>
    {!demoMode && <div className="disclaimer" role="status" style={{ marginBottom: 13 }}>Lançamentos e alterações são guardados neste dispositivo primeiro. Em modo offline, entram na fila e serão enviados ao servidor local ao reconectar. Estornos preservam o registro e sua auditoria.</div>}
    <div className="kpi-grid">
      <Kpi icon={<ArrowUpRight />} label="RECEITAS" value={money(summary.revenueCents)} foot="No período filtrado; estornos excluídos" />
      <Kpi icon={<ArrowDownRight />} label="DESPESAS" value={money(summary.expenseCents)} foot="No período filtrado; estornos excluídos" color="#b44b40" />
      <Kpi icon={<CircleDollarSign />} label="SALDO" value={money(summary.netCents)} foot="Receitas menos despesas" color={summary.netCents < 0 ? "#b44b40" : undefined} />
      <Kpi icon={<Clock3 />} label="EM ABERTO" value={money(summary.receivablesCents + summary.payablesCents)} foot={`${money(summary.receivablesCents)} a receber · ${money(summary.payablesCents)} a pagar`} />
    </div>
    <section className="panel">
      <div className="panel-heading"><div><h2 className="panel-title">Lançamentos</h2><div className="panel-note">Valores em reais · {entries.length} registro(s){demoMode ? " sintéticos da demonstração" : " nesta fazenda"}</div></div>{canCreate && <button className="button small" onClick={onAdd}><Plus size={14} /> Novo lançamento</button>}</div>
      <div className="filters-row" style={{ marginBottom: 12, flexWrap: "wrap" }}><select aria-label="Filtrar lançamentos" className="select-field" value={filter} onChange={event => setFilter(event.target.value as typeof filter)}><option value="all">Todos</option><option value="revenue">Receitas</option><option value="expense">Despesas</option><option value="open">Em aberto</option><option value="voided">Estornados</option></select><select aria-label="Filtrar por talhão" className="select-field" value={fieldId} onChange={event => { setFieldId(event.target.value); if (seasonId && seasons.find(season => season.id === seasonId)?.fieldId !== event.target.value) setSeasonId(""); }}><option value="">Todos os talhões</option>{state.fields.map(field => <option key={field.id} value={field.id}>{field.name}</option>)}</select><select aria-label="Filtrar por safra" className="select-field" value={seasonId} onChange={event => setSeasonId(event.target.value)}><option value="">Todas as safras</option>{seasons.filter(season => !fieldId || season.fieldId === fieldId).map(season => <option key={season.id} value={season.id}>{season.name} · {season.crop}</option>)}</select><label className="panel-note">De <input aria-label="Data inicial do período" className="input-field" type="date" value={from} onChange={event => setFrom(event.target.value)} /></label><label className="panel-note">Até <input aria-label="Data final do período" className="input-field" type="date" value={to} onChange={event => setTo(event.target.value)} /></label><span className="panel-note">Pendentes: {state.financeEntries.filter(item => item.syncStatus !== "synced").length}</span></div>
      {entries.length ? <div className="finance-list">{entries.map(item => <article className="finance-row" key={item.id}>
        <span className={`finance-mark ${item.kind}`} aria-hidden="true">{item.kind === "revenue" ? <ArrowUpRight size={16} /> : <ArrowDownRight size={16} />}</span>
        <div className="finance-main"><strong>{item.description}</strong><span>{item.category}{item.fieldId ? ` · ${fieldById(state, item.fieldId)?.name ?? "Talhão"}` : " · Fazenda"}{item.seasonId ? ` · ${seasonNames.get(item.seasonId) ?? "Safra"}` : ""} · {fmtDay(item.occurredAt)}</span>{item.voidedAt && <span className="expense-value">Estornado {fmtDay(item.voidedAt)} · {item.voidReason}</span>}</div>
        <div className="finance-meta"><strong className={item.kind === "expense" ? "expense-value" : ""}>{item.kind === "expense" ? "−" : "+"}{money(item.amountCents)}</strong><span>{item.voidedAt ? "Fora dos totais" : item.settledAt ? `Liquidado ${fmtDay(item.settledAt)}` : `Em aberto${item.dueAt ? ` · vence ${fmtDay(item.dueAt)}` : ""}`}</span></div>
        <div className="finance-actions"><span className={`sync-tag ${item.syncStatus === "synced" ? "done" : ""}`}>{demoMode ? "EXEMPLO LOCAL" : item.syncStatus === "conflict" ? "CONFLITO" : item.syncStatus === "synced" ? "SALVO NO SERVIDOR" : "AGUARDANDO SYNC"}</span>
          {canUpdate && item.syncStatus === "conflict" && item.serverVersion && <div className="chip-row"><button className="button secondary small" onClick={() => onResolveConflict(item.id, false)}>Usar servidor</button><button className="button secondary small" disabled={Boolean(item.serverVersion.voidedAt)} onClick={() => onResolveConflict(item.id, true)}>Reaplicar local</button></div>}
          {canUpdate && !item.voidedAt && item.syncStatus !== "conflict" && <div className="chip-row"><button className="button secondary small" onClick={() => onEdit(item)}>Editar</button><button className="button secondary small" onClick={() => onVoid(item)}>Estornar</button></div>}{canTrash && item.syncStatus === "synced" && <button className="button secondary small" onClick={() => onTrash(item.id)}>Mover para lixeira</button>}
        </div>
      </article>)}</div> : <EmptyState icon={<CircleDollarSign />} title="Nenhum lançamento neste filtro" detail="Ajuste o período ou adicione receitas e despesas para acompanhar o resultado da fazenda." />}
    </section>
  </>;
}
function TreatmentCard({ state, item, canExecute = true, canTrash = false, onTrash, onExecute }: { state: AgroState; item: Treatment; canExecute?: boolean; canTrash?: boolean; onTrash?: () => void; onExecute: () => void }) { const field = fieldById(state, item.fieldId); return <div className="treatment-card"><div className={`treatment-status ${item.status === "executed" ? "done" : ""}`}>{item.status === "executed" ? <Check size={16} /> : <Clock3 size={16} />}</div><div className="treatment-main"><div className="record-title-row"><div><div className="treatment-title">{item.product}</div><div className="record-meta">{field?.name ?? "Talhão"} · prazo {fmtDay(item.deadline)} · planejado por {item.plannedBy}</div></div>{item.status === "planned" && canExecute && <button className="button small" onClick={onExecute}>Registrar execução <ChevronRight size={13} /></button>}{item.status === "executed" && <span className="status-tag" style={{ "--status-color": "#4f885d" } as React.CSSProperties}>Executado</span>}</div><div className="treatment-details"><span>Dose: <b>{item.dose}</b></span><span>Volume: <b>{item.sprayVolume}</b></span>{item.executedAt && <span>Aplicado: <b>{fmtDate(item.executedAt)}</b></span>}{item.weather && <span>Clima: <b>{item.weather}</b></span>}{item.quantity && <span>Quantidade: <b>{item.quantity}</b></span>}{item.syncStatus === "pending" && <span className="sync-tag pending">AGUARDANDO SYNC</span>}{canTrash && onTrash && <button className="button small secondary" onClick={onTrash}>Mover para lixeira</button>}</div></div></div>; }

function PlanTreatmentModal({ state, onClose, onSubmit }: { state: AgroState; onClose: () => void; onSubmit: (draft: { fieldId: string; occurrenceId: string | null; product: string; dose: number; sprayVolume: number; deadline: string }) => void }) {
  const [fieldId, setFieldId] = useState(state.fields[0]?.id ?? ""); const [occurrenceId, setOccurrenceId] = useState("");
  const [product, setProduct] = useState(""); const [dose, setDose] = useState(""); const [sprayVolume, setSprayVolume] = useState(""); const [deadline, setDeadline] = useState(new Date().toISOString().slice(0, 10)); const [error, setError] = useState("");
  const [validationField, setValidationField] = useState<"field" | "deadline" | "product" | "dose" | "sprayVolume" | null>(null);
  const fieldRef = useRef<HTMLSelectElement>(null); const deadlineRef = useRef<HTMLInputElement>(null); const productRef = useRef<HTMLInputElement>(null); const doseRef = useRef<HTMLInputElement>(null); const sprayVolumeRef = useRef<HTMLInputElement>(null);
  const invalidEventHandled = useRef(false);
  const occurrences = state.observations.filter(item => item.fieldId === fieldId && !item.resolved);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const doseValue = Number(dose.replace(",", ".")); const volumeValue = Number(sprayVolume.replace(",", "."));
    const reject = (field: typeof validationField, message: string, focus: () => void) => { setValidationField(field); setError(message); window.requestAnimationFrame(focus); };
    setValidationField(null); setError("");
    if (!fieldId) { reject("field", "Selecione um talhão.", () => fieldRef.current?.focus()); return; }
    if (!deadline) { reject("deadline", "Informe um prazo válido.", () => deadlineRef.current?.focus()); return; }
    if (!product.trim()) { reject("product", "Informe um produto ou manejo válido.", () => productRef.current?.focus()); return; }
    if (!Number.isFinite(doseValue) || doseValue <= 0) { reject("dose", "Informe uma dose maior que zero.", () => doseRef.current?.focus()); return; }
    if (!Number.isFinite(volumeValue) || volumeValue <= 0) { reject("sprayVolume", "Informe um volume de calda maior que zero.", () => sprayVolumeRef.current?.focus()); return; }
    onSubmit({ fieldId, occurrenceId: occurrenceId || null, product: product.trim(), dose: doseValue, sprayVolume: volumeValue, deadline: new Date(`${deadline}T12:00:00`).toISOString() });
  };
  const handleInvalid = (event: React.FormEvent<HTMLFormElement>) => {
    if (invalidEventHandled.current) return;
    invalidEventHandled.current = true;
    const field = (event.target as HTMLInputElement | HTMLSelectElement).name as typeof validationField;
    const messages: Record<Exclude<typeof validationField, null>, string> = { field: "Selecione um talhão.", deadline: "Informe um prazo válido.", product: "Informe um produto ou manejo válido.", dose: "Informe uma dose maior que zero.", sprayVolume: "Informe um volume de calda maior que zero." };
    const focusByField: Record<Exclude<typeof validationField, null>, () => void> = { field: () => fieldRef.current?.focus(), deadline: () => deadlineRef.current?.focus(), product: () => productRef.current?.focus(), dose: () => doseRef.current?.focus(), sprayVolume: () => sprayVolumeRef.current?.focus() };
    if (field && field in messages) { setValidationField(field); setError(messages[field]); window.requestAnimationFrame(focusByField[field]); }
  };
  const clearError = () => { invalidEventHandled.current = false; setError(""); setValidationField(null); };
  const errorProps = (field: typeof validationField) => validationField === field ? { "aria-invalid": true as const, "aria-describedby": "treatment-plan-error" } : {};
  return <Modal title="Planejar manejo" subtitle="Registre uma orientação validada pelo responsável técnico. O formulário não recomenda produtos ou doses." onClose={onClose}><form onSubmit={submit} onInvalid={handleInvalid}><div className="form-grid">
    <label className="form-field"><span className="form-label">Talhão *</span><select ref={fieldRef} name="field" className="select-field" required aria-required={true} value={fieldId} onChange={event => { setFieldId(event.target.value); setOccurrenceId(""); clearError(); }} {...errorProps("field")}>{state.fields.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label className="form-field"><span className="form-label">Prazo *</span><input ref={deadlineRef} name="deadline" className="input-field" type="date" required aria-required={true} value={deadline} onChange={event => { setDeadline(event.target.value); clearError(); }} {...errorProps("deadline")} /></label>
    <label className="form-field full"><span className="form-label">Produto ou manejo *</span><input ref={productRef} name="product" className="input-field" required aria-required={true} pattern={".*\\S.*"} maxLength={180} value={product} onChange={event => { setProduct(event.target.value); clearError(); }} placeholder="Informe conforme receituário" {...errorProps("product")} /></label>
    <label className="form-field"><span className="form-label">Dose por hectare *</span><input ref={doseRef} name="dose" className="input-field" type="number" min="0.0001" step="any" required aria-required={true} value={dose} onChange={event => { setDose(event.target.value); clearError(); }} {...errorProps("dose")} /></label>
    <label className="form-field"><span className="form-label">Volume de calda *</span><input ref={sprayVolumeRef} name="sprayVolume" className="input-field" type="number" min="0.0001" step="any" required aria-required={true} value={sprayVolume} onChange={event => { setSprayVolume(event.target.value); clearError(); }} {...errorProps("sprayVolume")} /></label>
    <details className="form-field full optional-fields"><summary>Opcionais</summary><label className="form-field" style={{ marginTop: 10 }}><span className="form-label">Ocorrência vinculada</span><select className="select-field" value={occurrenceId} onChange={event => setOccurrenceId(event.target.value)}><option value="">Sem ocorrência vinculada</option>{occurrences.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label></details>
  </div>{error && <div className="auth-error" id="treatment-plan-error" role="alert">{error}</div>}<div className="disclaimer" style={{ marginTop: 12 }}>Confirme rótulo, receituário agronômico e condições de aplicação antes de executar.</div><div className="modal-actions"><button className="button secondary" type="button" onClick={onClose}>Cancelar</button><button className="button" type="submit"><Check size={14} /> Salvar planejamento</button></div></form></Modal>;
}

function LibraryPage({ state, cloudMode, online, canReadDocuments, canCreateReference, canTrash, onTrash, onAdd }: { state: AgroState; cloudMode: boolean; online: boolean; canReadDocuments: boolean; canCreateReference: boolean; canTrash: boolean; onTrash: (id: string) => void; onAdd: () => void }) {
  const [section, setSection] = useState<"visual" | "documents">("visual");
  const [query, setQuery] = useState("");
  const visualItems = state.references.filter(item => `${item.title} ${item.scientificName} ${item.culture}`.toLocaleLowerCase("pt-BR").includes(query.toLocaleLowerCase("pt-BR")));
  const documents = searchOccurrenceDocuments(listOccurrenceDocuments(state), query);
  const showDocuments = section === "documents" && canReadDocuments && !cloudMode;
  return <>
    <div className="filters-row" role="group" aria-label="Seções da biblioteca">
      <button className={cx("button", "small", section === "visual" ? "" : "secondary")} type="button" aria-pressed={section === "visual"} onClick={() => { setSection("visual"); setQuery(""); }}>Referências visuais</button>
      {canReadDocuments && !cloudMode && <button className={cx("button", "small", section === "documents" ? "" : "secondary")} type="button" aria-pressed={section === "documents"} onClick={() => { setSection("documents"); setQuery(""); }}>Documentos PDF</button>}
      <div className="search-wrap" style={{ flex: "1 1 220px" }}><Search /><input className="search-field" aria-label={showDocuments ? "Buscar documentos PDF" : "Buscar por praga, doença ou cultura"} value={query} onChange={event => setQuery(event.target.value)} placeholder={showDocuments ? "Buscar documento, vistoria ou talhão" : "Buscar por praga, doença ou cultura"} /></div>
      <div style={{ flex: 1 }} /><span className="sync-tag">{cloudMode ? "SOMENTE NESTE DISPOSITIVO" : "CATÁLOGO LOCAL"}</span>
      {!showDocuments && !cloudMode && canCreateReference && <button className="button small" type="button" onClick={onAdd}><Plus size={14} /> Adicionar referência</button>}
    </div>
    {cloudMode && <div className="disclaimer" style={{ marginBottom: 12 }}>Referências e PDFs desta biblioteca são locais. Não são sincronizados com o provider cloud nem enviados a serviços externos.</div>}
    {showDocuments ? <div className="library-grid" aria-label="Documentos das vistorias">
      {documents.map(({ occurrenceId, occurrenceTitle, capturedAt, fieldName, document }, index) => {
        const href = getOccurrenceDocumentHref(document, online);
        return <article className="library-card" key={document.id ?? `${occurrenceId}-${document.displayName}-${index}`}>
          <div className="library-photo" aria-hidden="true"><FileText size={28} /></div>
          <div className="library-body"><div className="library-title">{document.displayName}</div>
            <div className="library-latin">{fieldName} · {fmtDate(capturedAt)}</div>
            <span className="library-culture">{occurrenceTitle}</span>
            <p className="library-desc">PDF · {document.sizeBytes ? `${(document.sizeBytes / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 0 })} KB` : "tamanho indisponível"}</p>
            {href ? <a className="button small secondary" href={href} download={document.displayName} aria-label={`Baixar ${document.displayName}, ${occurrenceTitle}, ${fieldName}`}>Baixar PDF</a>
              : <span className="panel-note">Arquivo indisponível neste dispositivo; reconecte para baixar.</span>}
          </div>
        </article>;
      })}
      {!documents.length && <div className="panel" style={{ gridColumn: "1/-1" }}><EmptyState icon={<FileText />} title="Nenhum documento encontrado" detail={query ? "Revise a busca ou os filtros." : "Os PDFs anexados às vistorias autorizadas aparecerão aqui."} /></div>}
    </div> : <div className="library-grid">
      {visualItems.map(item => <ReferenceCard key={item.id} item={item} canTrash={canTrash} onTrash={() => onTrash(item.id)} />)}
      {!visualItems.length && <div className="panel" style={{ gridColumn: "1/-1" }}><EmptyState icon={<BookOpen />} title="Biblioteca visual vazia" detail={cloudMode ? "A sincronização deste módulo não está ativa." : "Adicione uma foto de referência e suas observações para consulta no campo."} /></div>}
    </div>}
  </>;
}
function ReferenceCard({ item, canTrash = false, onTrash }: { item: ReferenceItem; canTrash?: boolean; onTrash?: () => void }) { return <article className="library-card"><div className="library-photo">{item.photo ? <img src={item.photo} alt={item.title} /> : <Flower2 />}</div><div className="library-body"><div className="library-title">{item.title}</div><div className="library-latin">{item.scientificName || "Nome científico não informado"}</div><span className="library-culture">{item.culture}</span><p className="library-desc">{item.description}</p>{canTrash && onTrash && <button className="button small secondary" type="button" onClick={onTrash}>Mover para lixeira</button>}</div></article>; }

function AssistantPage({
  demoMode,
  cloudMode,
  online,
}: {
  demoMode: boolean;
  cloudMode: boolean;
  online: boolean;
}) {
  const [messages, setMessages] = useState<
    {
      role: "user" | "assistant" | "info";
      content: string;
      imageDataUrl?: string;
    }[]
  >([]);
  const [input, setInput] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [pendingImage, setPendingImage] = useState("");
  const [textQuotaPaused, setTextQuotaPaused] = useState(false);
  const [visionQuotaPaused, setVisionQuotaPaused] = useState(false);
  const chat = trpc.assistant.chat.useMutation();
  const vision = trpc.assistant.diagnose.useMutation();
  const aiStatus = trpc.assistant.status.useQuery(undefined, {
    enabled: !demoMode && !cloudMode,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: 0,
  });
  const selectImage = async (file: File) => {
    try {
      setPendingImage(await compressImage(file));
      setErrorMessage("");
    } catch (cause) {
      setErrorMessage(
        cause instanceof Error
          ? cause.message
          : "Não foi possível preparar a imagem."
      );
    }
  };
  const send = async (text = input, includeSelectedImage = true) => {
    const clean = text.trim();
    const imageDataUrl = includeSelectedImage ? pendingImage : "";
    if ((!clean && !imageDataUrl) || chat.isPending || vision.isPending) return;
    if (demoMode) {
      if (imageDataUrl) {
        setErrorMessage(
          "A demonstração local não envia fotos nem usa IA visual."
        );
        return;
      }
      if (!clean) return;
      setInput("");
      setErrorMessage("");
      setMessages(previous => [
        ...previous,
        { role: "user", content: clean },
        { role: "assistant", content: getDemoAgroAssistantResponse() },
      ]);
      return;
    }
    if (!REMOTE_AI_ENABLED) {
      setErrorMessage(REMOTE_AI_DISABLED_MESSAGE);
      return;
    }
    if (!online) {
      setErrorMessage(
        "O assistente precisa de internet. Nenhuma pergunta ou foto foi enviada."
      );
      return;
    }
    if (cloudMode) {
      setErrorMessage(
        "IA indisponível no Preview cloud: nenhuma pergunta ou foto foi enviada."
      );
      return;
    }
    if (imageDataUrl && !photoEnabled) {
      setErrorMessage(photoDisabledReason);
      return;
    }
    setErrorMessage("");
    if (imageDataUrl) {
      if (clean.length > 1000) {
        setErrorMessage(
          "Para enviar uma foto, limite a pergunta a 1.000 caracteres."
        );
        return;
      }
      try {
        const result = await vision.mutateAsync({
          imageDataUrl,
          context: clean || "Triagem visual solicitada pelo usuário.",
        });
        setInput("");
        setPendingImage("");
        setMessages(previous => [
          ...previous,
          {
            role: "user",
            content: clean || "Imagem enviada para triagem visual",
            imageDataUrl,
          },
          { role: "assistant", content: result.answer },
        ]);
      } catch (error) {
        if (error instanceof Error && error.message.includes("HTTP 429")) {
          setVisionQuotaPaused(true);
        }
        setErrorMessage(
          error instanceof Error
            ? error.message
            : "Não foi possível analisar a imagem."
        );
      }
      return;
    }
    if (!clean) return;
    setInput("");
    setMessages(previous => [...previous, { role: "user", content: clean }]);
    try {
      const result = await chat.mutateAsync({
        messages: [
          ...messages.filter(item => item.role !== "info"),
          { role: "user", content: clean },
        ].map(item => ({
          role: item.role as "user" | "assistant",
          content: item.content,
        })),
      });
      setMessages(previous => [
        ...previous,
        { role: "assistant", content: result.answer },
      ]);
    } catch (error) {
      if (error instanceof Error && error.message.includes("HTTP 429")) {
        setTextQuotaPaused(true);
      }
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Não foi possível conectar ao assistente técnico."
      );
    }
  };
  const suggestions = [
    "Como diferenciar sintoma de deficiência e doença?",
    "Quais informações registrar em uma vistoria?",
    "O que considerar antes de um manejo integrado?",
  ];
  const providerLabel = cloudMode
    ? "PAUSADO NO PREVIEW"
    : demoMode
      ? "DEMO"
      : !REMOTE_AI_ENABLED
        ? "PAUSADO · CUSTO ZERO"
        : !online
          ? "GROQ · OFFLINE"
          : aiStatus.isLoading
            ? "VERIFICANDO IA"
            : aiStatus.data?.textAvailable
              ? "GROQ CONFIGURADA"
              : "GROQ INDISPONÍVEL";
  const disabledReason = demoMode
    ? "Demonstração local: respostas sintéticas geradas neste dispositivo; nenhuma pergunta é enviada."
    : cloudMode
      ? "Integração de IA ainda não habilitada neste Preview."
      : !REMOTE_AI_ENABLED
        ? REMOTE_AI_DISABLED_MESSAGE
        : !online
          ? "O assistente precisa de internet; nenhuma pergunta ou foto será enviada."
          : aiStatus.isLoading
            ? "Verificando a configuração local da IA."
            : !aiStatus.data?.textAvailable
              ? (aiStatus.data?.textUnavailableReason ??
                "Não foi possível verificar a configuração da IA; nenhum conteúdo será enviado.")
              : textQuotaPaused
                ? "Assistente de texto indisponível após HTTP 429; novas chamadas foram pausadas."
                : "";
  const aiDisabled =
    cloudMode ||
    (!demoMode &&
      (!REMOTE_AI_ENABLED ||
        !online ||
        aiStatus.isLoading ||
        !aiStatus.data?.textAvailable ||
        textQuotaPaused));
  const photoEnabled =
    !demoMode &&
    !cloudMode &&
    REMOTE_AI_ENABLED &&
    online &&
    aiStatus.data?.visionAvailable === true &&
    !visionQuotaPaused;
  const photoDisabledReason = demoMode
    ? "A demonstração local não envia fotos."
    : cloudMode
      ? "A visão está desativada no Preview cloud."
      : !REMOTE_AI_ENABLED
        ? REMOTE_VISION_DISABLED_MESSAGE
        : !online
          ? "A análise por foto precisa de internet. A imagem permanece neste dispositivo."
          : aiStatus.isLoading
            ? "Verificando a configuração local da IA."
            : visionQuotaPaused
              ? "Análise por foto indisponível após HTTP 429; novas imagens foram pausadas."
              : (aiStatus.data?.visionUnavailableReason ??
                "Não foi possível verificar a configuração da IA; a foto não será enviada.");
  const busy = chat.isPending || vision.isPending;
  const textIntegrationState = demoMode
    ? "resposta sintética local"
    : cloudMode || !REMOTE_AI_ENABLED || !online
      ? "indisponível"
      : aiStatus.data?.textAvailable && !textQuotaPaused
        ? "credencial configurada; modelo não testado"
        : (aiStatus.data?.textUnavailableReason ??
          "configuração não verificada");
  const visionIntegrationState =
    demoMode || cloudMode || !REMOTE_AI_ENABLED || !online
      ? "indisponível"
      : photoEnabled
        ? "credencial configurada; modelo não testado"
        : visionQuotaPaused
          ? "pausada após HTTP 429"
          : (aiStatus.data?.visionUnavailableReason ??
            "configuração não verificada");
  return (
    <div className="assistant-layout">
      <section className="panel chat-panel">
        <div className="chat-header">
          <div className="ai-avatar">
            <Flower2 size={18} />
          </div>
          <div>
            <div className="panel-title">Assistente AgroHub</div>
            <div className="panel-note">
              Apoio agronômico · respostas consultivas
            </div>
          </div>
          <span className="sync-tag" style={{ marginLeft: "auto" }}>
            {providerLabel}
          </span>
        </div>
        <div
          className="panel-note"
          role="note"
          style={{ margin: "0 12px 10px" }}
        >
          {demoMode
            ? "Na demonstração, nenhuma pergunta sai deste dispositivo."
            : REMOTE_AI_ENABLED
              ? "Texto e fotos só são enviados quando você envia a mensagem. E-mails, CPF/CNPJ, telefones, valores e coordenadas em formatos reconhecidos são mascarados; outros identificadores ainda podem permanecer."
              : "A IA remota está desligada; perguntas não são enviadas."}
        </div>
        <div className="chat-scroll" aria-live="polite">
          {!messages.length && (
            <div style={{ margin: "auto", textAlign: "center", maxWidth: 420 }}>
              <div
                className="ai-avatar"
                style={{ margin: "0 auto 12px", width: 48, height: 48 }}
              >
                <Flower2 size={23} />
              </div>
              <div className="panel-title" style={{ fontSize: 15 }}>
                Como posso ajudar no campo?
              </div>
              <div className="panel-note" style={{ lineHeight: 1.7 }}>
                Pergunte sobre manejo integrado, sintomas ou organização de
                vistorias. Respostas exigem validação do profissional
                responsável.
              </div>
            </div>
          )}
          {messages.map((item, index) => (
            <div
              className={`chat-msg ${item.role === "user" ? "user" : "ai"}`}
              key={index}
            >
              {item.role === "assistant" && (
                <div className="chat-label">
                  {demoMode
                    ? "Sugestão Técnica Consultiva · DEMO"
                    : "Sugestão Técnica Consultiva"}
                </div>
              )}
              {item.imageDataUrl && (
                <img
                  className="chat-msg-image"
                  src={item.imageDataUrl}
                  alt="Imagem enviada pelo usuário para triagem visual"
                />
              )}
              {item.content}
            </div>
          ))}
          {(chat.isPending || vision.isPending) && (
            <div className="chat-msg ai">
              <LoaderCircle className="spin" size={15} />{" "}
              {vision.isPending
                ? "Analisando imagem consultivamente…"
                : "Consultando material técnico…"}
            </div>
          )}
        </div>
        {(errorMessage || disabledReason) && (
          <div
            className="disclaimer"
            style={{ margin: "0 12px 10px" }}
            role={errorMessage ? "alert" : "note"}
          >
            {errorMessage || disabledReason}
          </div>
        )}
        <div className="chat-composer">
          <div className="chat-composer-row">
            <input
              className="input-field"
              aria-label="Pergunta para o Assistente AgroHub"
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={event => {
                if (event.key === "Enter") void send();
              }}
              placeholder={
                demoMode
                  ? "Pergunte para ver uma resposta local sintética"
                  : aiDisabled
                    ? "Assistente pausado"
                    : "Pergunte sobre manejo ou sintomas"
              }
              disabled={aiDisabled}
            />
            <AssistantPhotoControls
              enabled={photoEnabled}
              disabledReason={photoDisabledReason}
              busy={busy}
              onSelectImage={file => void selectImage(file)}
            />
            <button
              className="button"
              aria-label="Enviar pergunta"
              onClick={() => void send()}
              disabled={
                (aiDisabled && !demoMode) ||
                busy ||
                (!input.trim() && !pendingImage)
              }
            >
              <Send size={15} />
            </button>
          </div>
          {pendingImage && (
            <div className="assistant-photo-preview">
              <img
                src={pendingImage}
                alt="Prévia da imagem selecionada para análise"
              />
              <div className="panel-note">
                Prévia local. Ao enviar a mensagem (botão ou Enter), a foto e a
                pergunta opcional vão para a Groq. Metadados são removidos;
                rostos, placas e texto visíveis não são ocultados.
              </div>
              <button
                className="button secondary small"
                type="button"
                onClick={() => setPendingImage("")}
                disabled={busy}
              >
                Remover imagem
              </button>
            </div>
          )}
          {photoEnabled && (
            <p className="panel-note" style={{ margin: "0 2px" }}>
              Fotos não saem do aparelho ao selecionar; só no envio explícito da
              mensagem. Revise os dados visíveis antes.
            </p>
          )}
        </div>
        {!photoEnabled && !demoMode && !cloudMode && (
          <p
            className="panel-note"
            role="status"
            style={{ margin: "0 12px 10px" }}
          >
            {PHOTO_ANALYSIS_UNAVAILABLE}: {photoDisabledReason}
          </p>
        )}
      </section>
      <aside className="assistant-sidebar">
        <div className="panel">
          <div className="panel-title">Sugestões para começar</div>
          <div className="panel-note">
            Use perguntas específicas e informe cultura/estádio quando puder.
          </div>
          <div className="suggestion-list">
            {suggestions.map(item => (
              <button
                className="suggestion"
                key={item}
                onClick={() => void send(item, false)}
                disabled={aiDisabled || busy}
              >
                {item}
              </button>
            ))}
          </div>
        </div>
        <VisionCard demoMode={demoMode} cloudMode={cloudMode} />
        <div className="disclaimer" style={{ marginTop: 12 }}>
          <ShieldCheck
            size={14}
            style={{ verticalAlign: "middle", marginRight: 5 }}
          />
          <b>Sugestão Técnica Consultiva.</b> Toda recomendação deve ser
          validada por profissional responsável. Aplicações químicas de alto
          risco exigem conferência prévia e receituário aplicável.
        </div>
        <div className="panel" style={{ marginTop: 12 }}>
          <div className="panel-title">Estado da integração</div>
          <div className="metric-row">
            <span>Provedor</span>
            <b>{providerLabel}</b>
          </div>
          <div className="metric-row">
            <span>Texto</span>
            <b
              style={{
                fontFamily:
                  'ui-monospace, "SFMono-Regular", Consolas, "Liberation Mono", monospace',
                fontSize: 8,
              }}
            >
              {textIntegrationState}
            </b>
          </div>
          <div className="metric-row">
            <span>Visão</span>
            <b
              style={{
                fontFamily:
                  'ui-monospace, "SFMono-Regular", Consolas, "Liberation Mono", monospace',
                fontSize: 8,
              }}
            >
              {visionIntegrationState}
            </b>
          </div>
          <div className="panel-note" style={{ marginTop: 8 }}>
            {demoMode
              ? "Chat local determinístico; visão indisponível. Nenhum texto ou imagem é enviado."
              : cloudMode
                ? "Nenhuma chamada de IA é enviada pelo Preview."
                : "Conexão ao modelo não é testada automaticamente; a disponibilidade só é verificada em um envio explícito."}
          </div>
        </div>
      </aside>
    </div>
  );
}


function VisionCard({ demoMode, cloudMode }: { demoMode: boolean; cloudMode: boolean }) {
  const vision = trpc.assistant.diagnose.useMutation();
  const [imageDataUrl, setImageDataUrl] = useState(""); const [context, setContext] = useState("");
  const [answer, setAnswer] = useState(""); const [error, setError] = useState("");
  const selectImage = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]; if (!file) return;
    try { setImageDataUrl(await compressImage(file)); setAnswer(""); setError(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível preparar a imagem."); }
  };
  const analyze = async () => {
    if (!REMOTE_AI_ENABLED) { setError(REMOTE_VISION_DISABLED_MESSAGE); return; }
    if (demoMode) { setError("Demonstração local: a foto não foi enviada. Configure a credencial Groq e entre em uma conta para usar a visão."); return; }
    if (cloudMode) { setError("A análise visual está desativada no Preview cloud. Nenhuma foto foi enviada."); return; }
    if (!imageDataUrl) { setError("Selecione uma foto primeiro."); return; }
    setError(""); setAnswer("");
    try { const result = await vision.mutateAsync({ imageDataUrl, context }); setAnswer(result.answer); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível analisar a foto."); }
  };
  return <div className="panel" style={{ marginTop: 12 }}><div className="panel-heading"><div><h3 className="panel-title">Triagem visual</h3><div className="panel-note">Análise assistida por foto · consultiva</div></div><Camera size={16} color="#6f9078" /></div>
    <FileInputButton label="Selecionar foto" accessibleName="Selecionar foto do talhão" icon={<ImagePlus size={13} />} accept="image/*" capture="environment" disabled={cloudMode || !REMOTE_AI_ENABLED} onChange={selectImage} />
    <div className="panel-note" style={{ marginTop: 9 }}>{demoMode || !REMOTE_AI_ENABLED ? "A IA remota está desligada; nenhuma foto sai deste dispositivo." : "Ao analisar, a foto e o contexto são enviados à Groq. A imagem é recomposta sem metadados, mas dados visíveis como rostos, placas e documentos não são ocultados; revise a foto antes do envio. Formatos PII reconhecidos no contexto são mascarados."}</div>
    {imageDataUrl && <img src={imageDataUrl} alt="Prévia da imagem selecionada" style={{ display: "block", width: "100%", maxHeight: 135, objectFit: "cover", borderRadius: 8, marginTop: 9 }} />}
    <input className="input-field" style={{ marginTop: 9 }} aria-label="Cultura e estádio da planta (opcional)" value={context} onChange={event => setContext(event.target.value)} placeholder="Cultura e estádio (opcional)" />
    {!REMOTE_AI_ENABLED && <div className="panel-note" style={{ marginTop: 9 }}><strong>{PHOTO_ANALYSIS_UNAVAILABLE}</strong>. IA remota pausada para manter o custo do projeto em R$ 0,00.</div>}
    <button className="button small" style={{ width: "100%", marginTop: 9 }} onClick={() => void analyze()} disabled={cloudMode || !REMOTE_AI_ENABLED || vision.isPending}>{vision.isPending ? <LoaderCircle size={13} className="spin" /> : <Flower2 size={13} />} Analisar imagem</button>
    {error && <div className="auth-error" role="alert">{error}</div>}{answer && <div className="disclaimer" style={{ marginTop: 10, whiteSpace: "pre-wrap" }}><b>Sugestão Técnica Consultiva</b><br />{answer}</div>}
  </div>;
}

function ReportsPage({ state, onExport, sourceDescription }: { state: AgroState; onExport: () => void; sourceDescription: string }) {
  const today = new Date();
  const defaultTo = reportDayKey(today.toISOString());
  const firstDay = new Date(today);
  firstDay.setDate(firstDay.getDate() - 29);
  const [from, setFrom] = useState(() => reportDayKey(firstDay.toISOString()));
  const [to, setTo] = useState(() => defaultTo);
  const [financeAllocationMode, setFinanceAllocationMode] = useState<"exclude" | "area">("exclude");
  const invalidRange = !isReportRangeValid(from, to);
  const withinPeriod = (value: string | null | undefined) => isWithinReportPeriod(value, from, to);
  const observations = invalidRange ? [] : state.observations.filter(item => withinPeriod(item.date));
  const counts = ["Baixa", "Média", "Alta", "Crítica"].map(severity => observations.filter(item => item.severity === severity).length);
  const maxCount = Math.max(1, ...counts);
  const visitedFieldIds = new Set(observations.map(item => item.fieldId));
  const visited = visitedFieldIds.size;
  const planned = state.treatments.filter(item => item.status === "planned" && withinPeriod(item.deadline)).length;
  const financeReport = calculateFinanceReport(
    state.financeEntries,
    state.fields.map(field => ({ id: field.id, name: field.name, areaHectares: field.area })),
    state.seasons.map(season => ({ id: season.id, fieldId: season.fieldId, name: season.name, crop: season.crop })),
    from,
    to,
    financeAllocationMode,
  );
  const financeRows = financeReport.rows;
  const productionReport = calculateProductionReport(
    state.harvests,
    state.fields.map(field => ({ id: field.id, name: field.name })),
    state.seasons.map(season => ({ id: season.id, fieldId: season.fieldId, name: season.name, crop: season.crop })),
    from,
    to,
  );
  const operationsReport = calculateOperationsReport(
    state.tasks,
    state.treatments,
    state.fields.map(field => ({ id: field.id, name: field.name })),
    from,
    to,
  );
  const formatRangeDay = (value: string, fallback: string) => value ? new Date(`${value}T12:00:00`).toLocaleDateString("pt-BR") : fallback;
  const rangeLabel = `${formatRangeDay(from, "início aberto")} — ${formatRangeDay(to, "fim aberto")}`;
  return <>
    <div className="filters-row" style={{ flexWrap: "wrap" }}>
      <label className="panel-note">De <input aria-label="Data inicial do relatório" className="input-field" type="date" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)} /></label>
      <label className="panel-note">Até <input aria-label="Data final do relatório" className="input-field" type="date" value={to} min={from || undefined} onChange={event => setTo(event.target.value)} /></label>
      <span className="sync-tag done">{from || to ? `PERÍODO · ${rangeLabel}` : "PERÍODO · TODAS AS DATAS"}</span>
      <div style={{ flex: 1 }} />
      <button className="button secondary small" title="Exporta todos os dados locais, sem aplicar o período" onClick={onExport}><Download size={14} /> Exportar base JSON</button>
      <button className="button secondary small" disabled={invalidRange} onClick={() => exportCsv(state, observations, from, to, sourceDescription)}><Download size={14} /> Exportar ocorrências CSV</button>
    </div>
    <p className="panel-note" role={invalidRange ? "alert" : "status"} style={{ margin: "-4px 0 12px" }}>
      {invalidRange ? "A data inicial deve ser anterior ou igual à data final." : `Fonte: ${sourceDescription} O período filtra ocorrências pela data observada, colheitas pela data registrada, tarefas pelo prazo (estado atual), manejos planejados pelo prazo e aplicados pela data de execução, e lançamentos financeiros pela data do lançamento.`}
    </p>
    <div className="report-grid">
      <section className="panel"><div className="panel-heading"><div><h2 className="panel-title">Ocorrências por severidade</h2><div className="panel-note">{observations.length} registro(s) no período selecionado</div></div><BarChart3 size={17} color="#6f9078" /></div>{observations.length ? <div className="chart-bars">{counts.map((count, index) => <div className="bar-group" key={index}><div className={`chart-bar ${index > 1 ? "red" : index === 1 ? "amber" : ""}`} style={{ height: `${Math.max(7, count / maxCount * 100)}%` }} title={`${count} ocorrências`} /><div className="chart-label">{["Baixa", "Média", "Alta", "Crítica"][index]}</div><div className="panel-note">{count}</div></div>)}</div> : <EmptyState icon={<BarChart3 />} title="Sem ocorrências neste período" detail="Ajuste o intervalo ou registre uma vistoria." />}</section>
      <section className="panel"><div className="panel-heading"><div><h2 className="panel-title">Cobertura de vistoria</h2><div className="panel-note">Talhões com ao menos uma ocorrência no período</div></div><Activity size={17} color="#6f9078" /></div><div style={{ display: "flex", alignItems: "center", gap: 18, padding: "18px 4px" }}><div style={{ width: 112, height: 112, borderRadius: "50%", background: `conic-gradient(#528862 ${state.fields.length ? visited / state.fields.length * 360 : 0}deg,#e8ece4 0deg)`, display: "grid", placeItems: "center" }}><div style={{ width: 82, height: 82, borderRadius: "50%", background: "#fffefa", display: "grid", placeItems: "center", font: "600 19px ui-monospace", color: "#365341" }}>{state.fields.length ? Math.round(visited / state.fields.length * 100) : 0}%</div></div><div><div className="panel-title">{visited} de {state.fields.length} talhões</div><div className="panel-note" style={{ lineHeight: 1.6, maxWidth: 220 }}>com ocorrência no período selecionado.</div></div></div><div className="metric-row"><span>Talhões com alerta crítico (estado atual)</span><b>{state.fields.filter(field => field.status === "critical").length}</b></div><div className="metric-row"><span>Manejos planejados no período</span><b>{planned}</b></div></section>
      <section className="panel" style={{ gridColumn: "1/-1" }}><div className="panel-heading"><div><h2 className="panel-title">Atividade recente</h2><div className="panel-note">Ocorrências no intervalo · {observations.length} registro(s)</div></div><FileText size={17} color="#6f9078" /></div><div className="occurrence-list">{observations.slice(0, 5).map(item => <OccurrenceCard key={item.id} item={item} fields={state.fields} field={fieldById(state, item.fieldId)} />)}</div>{observations.length > 5 && <div className="panel-note">Exibindo 5 de {observations.length} ocorrências filtradas.</div>}{!observations.length && <EmptyState icon={<FileText />} title="Sem atividade neste período" detail="Amplie o intervalo para encontrar registros." />}</section>
      <section className="panel" style={{ gridColumn: "1/-1" }}><div className="panel-heading"><div><h2 className="panel-title">Produção medida por talhão/safra</h2><div className="panel-note">Colheitas pela data registrada · produtividade usa somente áreas efetivamente medidas.</div></div><div style={{ display: "flex", alignItems: "center", gap: 10 }}><Sprout size={17} color="#6f9078" /><button className="button secondary small" disabled={invalidRange || !productionReport.rows.length} onClick={() => exportProductionCsv(productionReport, from, to, sourceDescription)}><Download size={14} /> Exportar produção CSV</button></div></div>{productionReport.rows.length ? <div className="field-list">{productionReport.rows.map(row => { const number = (value: number) => new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(value); return <div className="metric-row" key={row.key} style={{ alignItems: "flex-start", flexDirection: "column", gap: 5 }}><strong>{row.fieldName} · {row.scopeLabel}</strong><span className="field-meta">Produção {number(row.quantityKg)} kg · Área colhida {row.areaHectares !== null ? `${number(row.areaHectares)} ha` : "incompleta ou não informada"} · Produtividade {row.productivityKgPerHectare !== null ? `${number(row.productivityKgPerHectare)} kg/ha` : "não calculada"} · {row.harvestCount} colheita(s)</span></div>; })}</div> : <EmptyState icon={<Sprout />} title="Sem colheitas no período" detail="Amplie o intervalo ou registre uma colheita para consultar a produção." />}<p className="panel-note" role="note" style={{ marginTop: 10 }}>{productionReport.unlinkedCount} colheita(s) com talhão inexistente não entraram no cálculo. Área faltante em qualquer registro do grupo impede o cálculo de kg/ha; área cadastral não substitui área colhida.{productionReport.invalidDateCount ? ` ${productionReport.invalidDateCount} colheita(s) têm data inválida.` : ""}{productionReport.invalidAmountCount ? ` ${productionReport.invalidAmountCount} colheita(s) têm quantidade inválida ou excedem o limite numérico.` : ""}{productionReport.invalidAreaCount ? ` ${productionReport.invalidAreaCount} colheita(s) têm área medida inválida ou excedem o limite numérico.` : ""}{productionReport.mismatchedSeasonCount ? ` ${productionReport.mismatchedSeasonCount} vínculo(s) de safra incompatíveis foram agrupados no nível do talhão.` : ""}</p></section>
      <section className="panel" style={{ gridColumn: "1/-1" }}><div className="panel-heading"><div><h2 className="panel-title">Tarefas e manejos no período</h2><div className="panel-note">Tarefas pela data de prazo e estado atual; manejos planejados pelo prazo e aplicados pela data de execução.</div></div><div style={{ display: "flex", alignItems: "center", gap: 10 }}><ClipboardList size={17} color="#6f9078" /><button className="button secondary small" disabled={invalidRange || !operationsReport.rows.length} onClick={() => exportOperationsCsv(operationsReport, from, to, sourceDescription)}><Download size={14} /> Exportar operações CSV</button></div></div><div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 18 }}><div><strong>Tarefas com prazo no intervalo · estado atual</strong><div className="metric-row"><span>Em aberto</span><b>{operationsReport.taskCounts.open}</b></div><div className="metric-row"><span>Em andamento</span><b>{operationsReport.taskCounts.inProgress}</b></div><div className="metric-row"><span>Concluídas · estado atual</span><b>{operationsReport.taskCounts.completed}</b></div><div className="metric-row"><span>Conclusões no período</span><b>{operationsReport.taskCompletionCount}</b></div></div><div><strong>Manejos</strong><div className="metric-row"><span>Planejados pelo prazo</span><b>{operationsReport.treatmentCounts.planned}</b></div><div className="metric-row"><span>Aplicados pela data de execução</span><b>{operationsReport.treatmentCounts.executed}</b></div><div className="panel-note">{operationsReport.rows.length} registro(s) de operação no período.</div></div></div><p className="panel-note" role="note" style={{ marginTop: 10 }}>{operationsReport.undatedTaskCount} tarefa(s) sem prazo não entram na contagem de estado atual. O estado da tarefa é o atual. Conclusões no período incluem todos os ciclos disponíveis no histórico; tarefas legadas concluídas sem evento registrado aparecem separadamente.{operationsReport.legacyCompletedWithoutDateCount ? ` ${operationsReport.legacyCompletedWithoutDateCount} tarefa(s) concluída(s) legadas não têm data de conclusão registrada.` : ""}{operationsReport.invalidDateCount ? ` ${operationsReport.invalidDateCount} prazo(s)/data(s) de execução inválidos foram excluídos.` : ""}{operationsReport.unlinkedFieldCount ? ` ${operationsReport.unlinkedFieldCount} registro(s) com talhão ausente foram identificados no CSV.` : ""}</p></section>
      <section className="panel" style={{ gridColumn: "1/-1" }}><div className="panel-heading"><div><h2 className="panel-title">Resultado financeiro por talhão/safra</h2><div className="panel-note">Lançamentos ativos no período. Os indicadores por hectare usam a área cadastrada do talhão.</div></div><div style={{ display: "flex", alignItems: "center", gap: 10 }}><CircleDollarSign size={17} color="#6f9078" /><button className="button secondary small" disabled={invalidRange || !financeRows.length} onClick={() => exportFinanceCsv(financeReport, from, to, sourceDescription)}><Download size={14} /> Exportar financeiro CSV</button></div></div>
        <label className="form-field" style={{ maxWidth: 440, margin: "10px 0" }}><span className="form-label">Despesas sem talhão</span><select className="select-field" aria-label="Método para despesas sem talhão" value={financeAllocationMode} onChange={event => setFinanceAllocationMode(event.target.value as "exclude" | "area")}><option value="exclude">Excluir do relatório (padrão)</option><option value="area">Ratear proporcionalmente à área cadastrada</option></select></label>
        <p className="panel-note" role="note">O rateio é uma estimativa somente deste relatório: divide despesas gerais proporcionalmente entre todos os talhões atuais, preserva centavos e não altera lançamentos. Receitas sem talhão continuam excluídas; para ratear, todas as áreas cadastradas precisam ser válidas e positivas.</p>
        {financeRows.length ? <div className="field-list">{financeRows.map(row => {
          const areaValid = Number.isFinite(row.areaHectares) && row.areaHectares > 0;
          const areaLabel = areaValid ? new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(row.areaHectares) : null;
          return <div className="metric-row" key={row.key} style={{ alignItems: "flex-start", flexDirection: "column", gap: 5 }}>
            <strong>{row.fieldName} · {row.scopeLabel}</strong>
            <span className="field-meta">
              Receitas {money(row.revenueCents)} · Despesas vinculadas {money(row.directExpenseCents)}
              {row.allocatedExpenseCents ? ` · Rateio ${money(row.allocatedExpenseCents)}` : ""}
              {" · "}Despesas totais {money(row.expenseCents)} · Saldo {money(row.balanceCents)}
            </span>
            <span className="field-meta">
              Receita/ha {row.revenueCentsPerHectare !== null ? money(row.revenueCentsPerHectare) : "—"}
              {" · "}Custo/ha {row.expenseCentsPerHectare !== null ? money(row.expenseCentsPerHectare) : "—"}
              {" · "}Saldo/ha {row.balanceCentsPerHectare !== null ? money(row.balanceCentsPerHectare) : "—"}
              {" · "}{areaLabel === null ? "Área cadastrada indisponível" : `Base: ${areaLabel} ha`}
            </span>
          </div>;
        })}</div> : <EmptyState icon={<CircleDollarSign />} title="Sem lançamentos vinculados no período" detail="Vincule receitas e despesas a um talhão ou safra para calcular os indicadores por hectare." />}
        <p className="panel-note" role="note" style={{ marginTop: 10 }}>{financeReport.unlinkedCount} lançamento(s) sem talhão ou com vínculo indisponível.{financeReport.allocationMode === "area" ? ` ${financeReport.allocatedExpenseCount} despesa(s) gerais rateadas (${money(financeReport.allocatedExpenseCents)} no total); ${financeReport.unallocatedExpenseCount} despesa(s) não rateadas (${money(financeReport.unallocatedExpenseCents)}).` : " Despesas gerais e receitas sem talhão ficam fora do cálculo."} Estornos são excluídos. O saldo é receita menos despesa registrada e não substitui apuração contábil.{financeReport.invalidDateCount ? ` ${financeReport.invalidDateCount} lançamento(s) com data inválida não podem ser classificados no período.` : ""}{financeReport.invalidAmountCount ? ` ${financeReport.invalidAmountCount} lançamento(s) com valor inválido ou total excedido foram ignorados.` : ""}{financeReport.mismatchedSeasonCount ? ` ${financeReport.mismatchedSeasonCount} vínculo(s) de safra não compatíveis com o talhão foram agrupados no nível do talhão.` : ""}</p></section>
    </div>
  </>;
}

function exportProductionCsv(report: ProductionReport, from: string, to: string, sourceDescription: string) {
  const rows = buildProductionReportCsvRows(report, from, to, sourceDescription);
  const csv = serializeCsvRows(rows);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }));
  link.download = `agrohub-producao-${from || "inicio-aberto"}-${to || "sem-fim"}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function exportFinanceCsv(report: ReturnType<typeof calculateFinanceReport>, from: string, to: string, sourceDescription: string) {
  const rows = buildFinanceReportCsvRows(report, from, to, sourceDescription);
  const csv = serializeCsvRows(rows);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }));
  link.download = `agrohub-financeiro-${from || "inicio-aberto"}-${to || "sem-fim"}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function exportOperationsCsv(report: OperationsReport, from: string, to: string, sourceDescription: string) {
  const rows = buildOperationsReportCsvRows(report, from, to, sourceDescription);
  const csv = serializeCsvRows(rows);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }));
  link.download = `agrohub-operacoes-${from || "inicio-aberto"}-${to || "sem-fim"}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function exportCsv(state: AgroState, observations = state.observations, from = "", to = "", sourceDescription = "") {
  const records = observations.map(item => ({
    id: item.id, fieldName: fieldById(state, item.fieldId)?.name ?? "", severity: item.severity,
    phenology: item.phenology, symptoms: item.symptoms, observedAt: item.date,
    latitude: item.latitude, longitude: item.longitude, syncStatus: item.syncStatus,
  }));
  const rows = buildOccurrenceReportCsvRows(records, from, to, sourceDescription);
  const csv = serializeCsvRows(rows);
  const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" })); link.download = `agrohub-ocorrencias-${from || "inicio-aberto"}-${to || "sem-fim"}.csv`; link.click(); URL.revokeObjectURL(link.href);
}

function AdminPage({ user, workspace, canCreateFarm, canUpdateFarm, canManageMembers, canCreateWorkspace, instanceOwner, backups, backupLoading, backupCreating, backupError, backupRestoring, onCreateBackup, onRestoreBackup, state, online, pendingCount, cloudMode, onExport, onClear }: { user: { id: string; name: string; email: string; role: string; farmId: string | null; workspaceId?: string | null } | null; workspace: { id: string; name: string; farms: { id: string; name: string; region: string | null; coordinates: GeoPoint[] | null }[]; archivedFarms: { id: string; name: string; region: string | null; coordinates: GeoPoint[] | null; archivedAt: Date | null }[] } | undefined; canCreateFarm: boolean; canUpdateFarm: boolean; canManageMembers: boolean; canCreateWorkspace: boolean; instanceOwner: boolean; backups: { id: string; kind: "manual" | "automatic"; createdAt: string; databaseBytes: number; databaseSha256: string; mediaBytes: number; mediaSha256: string; legacy?: boolean }[]; backupLoading: boolean; backupCreating: boolean; backupError: string; backupRestoring: boolean; onCreateBackup: () => void; onRestoreBackup: (id: string, groups: { database: boolean; media: boolean }) => void; state: AgroState; online: boolean; pendingCount: number; cloudMode: boolean; onExport: () => void; onClear: () => void }) {
  return <div className="two-col"><WorkspacePanel workspace={workspace} canCreateFarm={canCreateFarm && !cloudMode} canUpdateFarm={canUpdateFarm && !cloudMode} canManageMembers={canManageMembers && !cloudMode} canCreateWorkspace={canCreateWorkspace && !cloudMode} /><OfflineMapPackageManager canManage={canManageMembers} cloudMode={cloudMode} /><section className="panel"><div className="panel-heading"><div><h2 className="panel-title">Conta e propriedade</h2><div className="panel-note">Identidade e permissões desta sessão</div></div><ShieldCheck size={17} color="#6f9078" /></div><div className="metric-row"><span>Usuário</span><b>{user?.name ?? "Demonstração local"}</b></div><div className="metric-row"><span>E-mail</span><b>{user?.email ?? "—"}</b></div><div className="metric-row"><span>Perfil</span><b>{user?.role === "owner" ? "Proprietário" : user?.role === "admin" ? "Administrador" : user ? "Usuário" : "Somente demonstração"}</b></div><div className="metric-row"><span>Fazenda selecionada</span><b>{workspace?.farms.find(farm => farm.id === user?.farmId)?.name ?? (user?.farmId ? "Propriedade vinculada" : "Dados de amostra")}</b></div><div className="disclaimer" style={{ marginTop: 14 }}>Permissões são verificadas no servidor para ações online. No modo offline, alterações ficam neste perfil local até a sincronização.</div></section><section className="panel"><div className="panel-heading"><div><h2 className="panel-title">Armazenamento e sincronização</h2><div className="panel-note">Estado deste dispositivo</div></div>{online ? <Wifi size={17} color="#528862" /> : <WifiOff size={17} color="#bd862b" />}</div><div className="metric-row"><span>Conectividade</span><b>{online ? "Rede disponível" : "Offline"}</b></div><div className="metric-row"><span>Registros locais</span><b>{state.fields.length + state.observations.length + state.treatments.length + state.references.length}</b></div><div className="metric-row"><span>Aguardando sincronização</span><b>{pendingCount}</b></div><div className="metric-row"><span>IA</span><b>{cloudMode ? "Desativada no Preview" : !REMOTE_AI_ENABLED ? "Desativada para manter custo zero" : "Groq API"}</b></div><button className="button secondary small" style={{ marginTop: 13 }} onClick={onExport}><Download size={14} /> Exportar dados JSON</button></section><section className="panel"><div className="panel-heading"><div><h2 className="panel-title">Acesso da equipe</h2><div className="panel-note">Níveis de acesso definidos no AgroHub</div></div><Users size={17} color="#6f9078" /></div>{[["Proprietário", "Acesso total; usuários, backups, chaves e todos os registros."], ["Administrador", "Gestão de talhões, atribuições, equipe, manejos e relatórios; sem chaves da API."], ["Usuário", "Apenas talhões atribuídos; vistorias, fotos, manejos designados e assistente técnico."]].map(([role, text]) => <div className="metric-row" key={role}><span><b style={{ color: "#405046" }}>{role}</b><br /><span style={{ fontSize: 9 }}>{text}</span></span><LockKeyhole size={14} color="#6e8b73" /></div>)}</section>{user && user.role !== "user" && (cloudMode ? <section className="panel" style={{ gridColumn: "1/-1" }}><div className="panel-title">Equipe cloud ainda não habilitada</div><div className="panel-note">Cadastro e convites permanecem desativados até a validação do fluxo de identidade e permissões no Supabase. Nenhum usuário ou e-mail será criado/enviado.</div></section> : <TeamPanel key={workspace?.id ?? user.workspaceId ?? "workspace-pending"} user={user} fields={state.fields.filter(field => field.syncStatus !== "pending")} />)}
    {instanceOwner && !cloudMode && <section className="panel" style={{ gridColumn: "1/-1" }}><div className="panel-heading"><div><h2 className="panel-title">Backups desta instalação</h2><div className="panel-note">Cópia íntegra do banco e das fotos; backups automáticos diários, com retenção de 7 cópias automáticas. Restaurar tudo substitui banco e fotos; as opções parciais mantêm o grupo não selecionado, que pode ficar incompatível com a cópia restaurada. Cada operação cria um pré-backup completo e reinicia o serviço.</div></div><Archive size={17} color="#6f9078" /></div><button className="button secondary small" type="button" onClick={onCreateBackup} disabled={backupCreating || backupRestoring}><Download size={14} /> {backupCreating ? "Criando e verificando…" : "Criar backup manual"}</button>{backupRestoring && <p className="panel-note" role="status" style={{ marginTop: 12 }}>Restauração preparada; o serviço está reiniciando. Um pré-backup foi preservado.</p>}{backupError && <div className="auth-error" role="alert" style={{ marginTop: 12 }}>{backupError}</div>}{backupLoading ? <p className="panel-note" style={{ marginTop: 12 }}>Carregando backups…</p> : backups.length === 0 ? <p className="panel-note" style={{ marginTop: 12 }}>Nenhum backup encontrado. Um backup diário é criado localmente na primeira inicialização do serviço.</p> : <div className="field-list backup-list" style={{ marginTop: 12 }}>{backups.map(backup => <div className="metric-row backup-row" key={backup.id}><div className="backup-details"><b>{backup.legacy ? "Manual legado (sem manifesto original)" : backup.kind === "manual" ? "Manual" : "Automático"} · {new Date(backup.createdAt).toLocaleString("pt-BR")}</b><div className="panel-note">Banco {(backup.databaseBytes / 1024 / 1024).toFixed(2)} MB · SHA-256 {backup.databaseSha256}</div><div className="panel-note">Fotos {(backup.mediaBytes / 1024 / 1024).toFixed(2)} MB · SHA-256 {backup.mediaSha256}</div></div><div className="backup-actions"><a className="button secondary small" href={`/api/local-backups/${encodeURIComponent(backup.id)}/database`} download><Download size={13} /> Banco</a><a className="button secondary small" href={`/api/local-backups/${encodeURIComponent(backup.id)}/media`} download><Download size={13} /> Fotos</a><button className="button danger small" type="button" onClick={() => onRestoreBackup(backup.id, { database: true, media: true })} disabled={backupCreating || backupRestoring}>Restaurar tudo</button><button className="button secondary small" type="button" onClick={() => onRestoreBackup(backup.id, { database: true, media: false })} disabled={backupCreating || backupRestoring}>Somente banco</button><button className="button secondary small" type="button" onClick={() => onRestoreBackup(backup.id, { database: false, media: true })} disabled={backupCreating || backupRestoring}>Somente fotos</button></div></div>)}</div>}</section>}
    <section className="panel"><div className="panel-heading"><div><h2 className="panel-title">Dados locais</h2><div className="panel-note">Limpe apenas se tiver uma cópia/exportação.</div></div><MoreHorizontal size={17} color="#6f9078" /></div><p className="page-subtitle" style={{ marginBottom: 15 }}>Removerá o cache IndexedDB deste perfil neste navegador. Registros que ainda não foram sincronizados não estarão disponíveis em outros dispositivos.</p><button className="button danger small" onClick={onClear}><X size={13} /> Limpar dados deste dispositivo</button></section></div>;
}

function WorkspacePanel({ workspace, canCreateFarm, canUpdateFarm, canManageMembers, canCreateWorkspace }: { workspace: { id: string; name: string; farms: { id: string; name: string; region: string | null; coordinates: GeoPoint[] | null }[]; archivedFarms: { id: string; name: string; region: string | null; coordinates: GeoPoint[] | null; archivedAt: Date | null }[] } | undefined; canCreateFarm: boolean; canUpdateFarm: boolean; canManageMembers: boolean; canCreateWorkspace: boolean }) {
  const utils = trpc.useUtils();
  const create = trpc.workspace.createFarm.useMutation({ onSuccess: async () => { await utils.workspace.current.invalidate(); } });
  const update = trpc.workspace.updateFarm.useMutation({ onSuccess: async () => { await utils.workspace.current.invalidate(); } });
  const archive = trpc.workspace.archiveFarm.useMutation({ onSuccess: async () => { await Promise.all([utils.agroAuth.me.invalidate(), utils.access.myFarmAccess.invalidate(), utils.workspace.current.invalidate(), utils.workspace.list.invalidate(), utils.fields.list.invalidate(), utils.occurrences.list.invalidate(), utils.finance.list.invalidate(), utils.production.seasons.invalidate(), utils.production.harvests.invalidate(), utils.tasks.list.invalidate(), utils.team.list.invalidate()]); } });
  const restore = trpc.workspace.restoreFarm.useMutation({ onSuccess: async () => { await utils.workspace.current.invalidate(); } });
  const createWorkspace = trpc.workspace.create.useMutation({ onSuccess: async () => { await Promise.all([utils.agroAuth.me.invalidate(), utils.access.myFarmAccess.invalidate(), utils.workspace.current.invalidate(), utils.workspace.list.invalidate(), utils.team.list.invalidate(), utils.team.invitations.invalidate()]); } });
  const addMember = trpc.workspace.addMember.useMutation({ onSuccess: async () => { await Promise.all([utils.workspace.list.invalidate(), utils.workspace.current.invalidate(), utils.team.list.invalidate()]); } });
  const [name, setName] = useState(""); const [region, setRegion] = useState(""); const [error, setError] = useState("");
  const [newWorkspaceName, setNewWorkspaceName] = useState(""); const [newFarmName, setNewFarmName] = useState("");
  const [memberEmail, setMemberEmail] = useState(""); const [memberSector, setMemberSector] = useState(""); const [memberRole, setMemberRole] = useState<"admin" | "user">("user"); const [memberFarmId, setMemberFarmId] = useState("");
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setError("");
    try { await create.mutateAsync({ name, region: region.trim() || null }); setName(""); setRegion(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível cadastrar a fazenda."); }
  };
  return <section className="panel"><div className="panel-heading"><div><h2 className="panel-title">Espaço de trabalho</h2><div className="panel-note">{workspace?.name ?? "Carregando espaço…"} · {workspace?.farms.length ?? 0} fazenda(s) acessível(is)</div></div><Sprout size={17} color="#6f9078" /></div><div className="field-list">{workspace?.farms.map(farm => <div className="metric-row" key={farm.id} style={{ alignItems: "flex-start" }}><div style={{ flex: 1 }}><b>{farm.name}</b><div className="panel-note">{farm.region || "Sem região"}</div>{canUpdateFarm && <FarmEditor farm={farm} update={update} archive={archive} />}</div></div>)}</div>{canUpdateFarm && Boolean(workspace?.archivedFarms.length) && <details className="optional-fields" style={{ marginTop: 12 }}><summary>Fazendas arquivadas ({workspace?.archivedFarms.length ?? 0})</summary>{workspace?.archivedFarms.map(farm => <div className="metric-row" key={farm.id}><div><b>{farm.name}</b><div className="panel-note">Arquivada{farm.archivedAt ? ` em ${new Date(farm.archivedAt).toLocaleDateString("pt-BR")}` : ""}</div></div><button className="button secondary small" type="button" onClick={() => restore.mutate({ farmId: farm.id })} disabled={restore.isPending}><RotateCcw size={13} /> Restaurar</button></div>)}</details>}{canCreateFarm && <form onSubmit={submit} className="form-grid" style={{ marginTop: 14, borderTop: "1px solid #e8ece5", paddingTop: 13 }}><label className="form-field full"><span className="form-label">Nova fazenda *</span><input className="input-field" required minLength={2} maxLength={180} value={name} onChange={event => setName(event.target.value)} /></label><details className="form-field full optional-fields"><summary>Opcionais</summary><label className="form-field" style={{ marginTop: 10 }}><span className="form-label">Região</span><input className="input-field" maxLength={180} value={region} onChange={event => setRegion(event.target.value)} /></label></details>{error && <div className="auth-error" role="alert">{error}</div>}<div className="form-field full"><button className="button" type="submit" disabled={create.isPending}><Plus size={14} /> Cadastrar fazenda</button></div></form>}
    {canCreateWorkspace && <details className="optional-fields" style={{ marginTop: 14, borderTop: "1px solid #e8ece5", paddingTop: 12 }}><summary>Criar outro espaço independente</summary><form className="form-grid" style={{ marginTop: 10 }} onSubmit={async event => { event.preventDefault(); setError(""); try { await createWorkspace.mutateAsync({ name: newWorkspaceName, farmName: newFarmName }); setNewWorkspaceName(""); setNewFarmName(""); } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível criar o espaço."); } }}><label className="form-field full"><span className="form-label">Nome do espaço *</span><input className="input-field" required minLength={2} maxLength={180} value={newWorkspaceName} onChange={event => setNewWorkspaceName(event.target.value)} /></label><label className="form-field full"><span className="form-label">Fazenda inicial *</span><input className="input-field" required minLength={2} maxLength={180} value={newFarmName} onChange={event => setNewFarmName(event.target.value)} /></label>{error && <div className="auth-error" role="alert">{error}</div>}<div className="form-field full"><button className="button secondary small" type="submit" disabled={createWorkspace.isPending}><Plus size={13} /> Criar espaço</button></div></form></details>}
    {canManageMembers && <details className="optional-fields" style={{ marginTop: 12 }}><summary>Adicionar conta local existente a este espaço</summary><form className="form-grid" style={{ marginTop: 10 }} onSubmit={async event => { event.preventDefault(); setError(""); try { await addMember.mutateAsync({ email: memberEmail, role: memberRole, farmId: memberFarmId || workspace?.farms[0]?.id || "", sector: memberSector }); setMemberEmail(""); setMemberSector(""); } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível adicionar a conta."); } }}><label className="form-field full"><span className="form-label">E-mail da conta *</span><input className="input-field" required type="email" maxLength={254} value={memberEmail} onChange={event => setMemberEmail(event.target.value)} /></label><details className="form-field full optional-fields"><summary>Opcionais · perfil</summary><label className="form-field" style={{ marginTop: 10 }}><span className="form-label">Papel neste espaço</span><select className="input-field" value={memberRole} onChange={event => setMemberRole(event.target.value as "admin" | "user")}><option value="user">Usuário</option><option value="admin">Administrador</option></select></label></details><label className="form-field"><span className="form-label">Setor *</span><input className="input-field" required pattern={".*\\S.*"} title="Informe um setor com pelo menos um caractere diferente de espaço." maxLength={120} value={memberSector} onChange={event => setMemberSector(event.target.value)} /></label><label className="form-field"><span className="form-label">Fazenda inicial</span><select className="input-field" required value={memberFarmId || workspace?.farms[0]?.id || ""} onChange={event => setMemberFarmId(event.target.value)}>{workspace?.farms.map(farm => <option key={farm.id} value={farm.id}>{farm.name}</option>)}</select></label>{error && <div className="auth-error" role="alert">{error}</div>}<div className="form-field full"><button className="button secondary small" type="submit" disabled={addMember.isPending || !workspace?.farms.length}><Users size={13} /> Adicionar conta</button></div></form><p className="panel-note">A conta precisa já existir neste AgroHub. O papel e a fazenda padrão são próprios deste espaço; o vínculo não envia e-mail.</p></details>}</section>;
}

function FarmEditor({ farm, update, archive }: { farm: { id: string; name: string; region: string | null; coordinates: GeoPoint[] | null }; update: ReturnType<typeof trpc.workspace.updateFarm.useMutation>; archive: ReturnType<typeof trpc.workspace.archiveFarm.useMutation> }) {
  const [name, setName] = useState(farm.name);
  const [region, setRegion] = useState(farm.region ?? "");
  const [boundary, setBoundary] = useState<GeoPoint[]>(farm.coordinates ?? []);
  const [boundaryText, setBoundaryText] = useState(() => JSON.stringify(farm.coordinates ?? []));
  const [error, setError] = useState("");
  const mapCenter: GeoPoint = boundary[0] ?? [-14.235, -51.925];
  const areaHectares = boundary.length >= 3 ? polygonAreaHectares(boundary) : 0;
  const replaceBoundary = (next: GeoPoint[]) => {
    setBoundary(next);
    setBoundaryText(JSON.stringify(next));
  };
  const applyBoundaryText = () => {
    setError("");
    try {
      const parsed = parseBoundaryImport(boundaryText);
      if (!isSimplePolygon(parsed)) throw new Error("O perímetro precisa ter vértices distintos e não pode se cruzar.");
      setBoundary(parsed);
      setBoundaryText(JSON.stringify(parsed));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível interpretar essas coordenadas.");
    }
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (boundary.length > 0 && boundary.length < 3) { setError("Use pelo menos três vértices ou limpe o limite da fazenda."); return; }
    if (boundary.length >= 3 && !isSimplePolygon(boundary)) { setError("O perímetro não pode se cruzar e precisa ter vértices distintos."); return; }
    try {
      await update.mutateAsync({ farmId: farm.id, name, region: region.trim() || null, coordinates: boundary.length ? boundary : null });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível editar a fazenda."); }
  };
  return <details className="optional-fields" style={{ marginTop: 8 }}><summary>Editar fazenda</summary><form className="form-grid" style={{ marginTop: 8 }} onSubmit={save}>
    <label className="form-field full"><span className="form-label">Nome *</span><input className="input-field" required minLength={2} maxLength={180} value={name} onChange={event => setName(event.target.value)} /></label>
    <label className="form-field full"><span className="form-label">Região</span><input className="input-field" maxLength={180} value={region} onChange={event => setRegion(event.target.value)} /></label>
    <div className="form-field full" role="group" aria-labelledby={`farm-boundary-${farm.id}`} aria-describedby={`farm-boundary-help-${farm.id}`}><span className="form-label" id={`farm-boundary-${farm.id}`}>Limite da fazenda · {boundary.length} vértices · {areaHectares > 0 ? `≈ ${areaHectares.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} ha` : "área ainda não calculada"}</span><p className="panel-note" id={`farm-boundary-help-${farm.id}`}>Clique no mapa para registrar o contorno ou informe coordenadas manualmente. Sem pacote local, os tiles visíveis vêm online do OpenStreetMap e revelam a área do mapa ao serviço; o perímetro permanece no AgroHub. Hectares são uma estimativa geométrica, não a área cadastral.</p><FieldBoundaryEditor label="Mapa para desenhar o limite da fazenda" descriptionId={`farm-boundary-help-${farm.id}`} points={boundary} center={mapCenter} onAdd={point => replaceBoundary([...boundary, point])} /><div className="chip-row" style={{ marginTop: 8 }}><button className="button secondary small" type="button" onClick={() => replaceBoundary(boundary.slice(0, -1))} disabled={!boundary.length}>Desfazer vértice</button><button className="button secondary small" type="button" onClick={() => replaceBoundary([])} disabled={!boundary.length}>Limpar limite</button></div><details className="optional-fields" style={{ marginTop: 8 }}><summary>Informar coordenadas sem usar o mapa</summary><label className="form-field full"><span className="form-label">Pares [latitude, longitude]</span><textarea className="textarea-field" value={boundaryText} onChange={event => setBoundaryText(event.target.value)} aria-label="Coordenadas do limite da fazenda em pares latitude e longitude" placeholder="[[-15.1234, -56.1234], [-15.1240, -56.1220], [-15.1220, -56.1210]]" /></label><button className="button secondary small" type="button" onClick={applyBoundaryText}>Aplicar coordenadas</button></details></div>
    {error && <div className="auth-error" role="alert">{error}</div>}
    <div className="form-field full"><button className="button secondary small" type="submit" disabled={update.isPending}><Check size={13} /> Salvar alterações</button><button className="button danger small" type="button" onClick={async () => { if (!window.confirm(`Arquivar “${farm.name}”? O histórico fica preservado. Sessões e fazendas padrão serão movidas para outra fazenda ativa acessível; a operação será recusada se algum membro perder acesso.`)) return; setError(""); try { await archive.mutateAsync({ farmId: farm.id }); } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível arquivar a fazenda."); } }} disabled={archive.isPending}><Archive size={13} /> Arquivar fazenda</button></div>
  </form></details>;
}

function TeamPanel({ user, fields }: { user: { id: string; role: string }; fields: Field[] }) {
  const utils = trpc.useUtils();
  const team = trpc.team.list.useQuery(undefined, { retry: false });
  const invitations = trpc.team.invitations.useQuery(undefined, { retry: false });
  const workspace = trpc.workspace.current.useQuery(undefined, { retry: false });
  const refresh = async () => { await Promise.all([utils.team.list.invalidate(), utils.team.invitations.invalidate()]); };
  const invite = trpc.team.invite.useMutation({ onSuccess: refresh });
  const resend = trpc.team.resendInvitation.useMutation({ onSuccess: refresh });
  const revoke = trpc.team.revokeInvitation.useMutation({ onSuccess: refresh });
  const remove = trpc.team.removeMembership.useMutation({ onSuccess: refresh });
  const sectorMutation = trpc.team.setSector.useMutation({ onSuccess: async (_result, variables) => {
    setSectorDrafts(previous => ({ ...previous, [variables.userId]: variables.sector }));
    await refresh();
  } });
  const [transferTarget, setTransferTarget] = useState(""); const [transferEmail, setTransferEmail] = useState("");
  const transfer = trpc.team.transferOwnership.useMutation({ onSuccess: async () => {
    await Promise.all([utils.workspace.current.invalidate(), utils.workspace.list.invalidate(), utils.team.list.invalidate(), utils.agroAuth.me.invalidate(), utils.access.myFarmAccess.invalidate()]);
    setTransferTarget(""); setTransferEmail(""); setMessage("Titularidade principal transferida. Seu vínculo de proprietário foi mantido.");
  } });
  const [email, setEmail] = useState(""); const [farmId, setFarmId] = useState(""); const [role, setRole] = useState<"admin" | "user">("user");
  const [error, setError] = useState(""); const [message, setMessage] = useState(""); const [selected, setSelected] = useState<Record<string, string[]>>({}); const [sectorDrafts, setSectorDrafts] = useState<Record<string, string>>({});
  const [assignmentBaselines, setAssignmentBaselines] = useState<Record<string, string[]>>({});
  const [selectedCapabilities, setSelectedCapabilities] = useState<Record<string, AgroCapability[]>>({});
  const [permissionBaselines, setPermissionBaselines] = useState<Record<string, AgroCapability[]>>({});
  useEffect(() => {
    if (!team.data) return;
    setSectorDrafts(previous => { const next = { ...previous }; for (const member of team.data) if (!(member.id in next)) next[member.id] = member.sector ?? ""; return next; });
    setSelected(previous => { const next = { ...previous }; for (const member of team.data) if (!next[member.id]) next[member.id] = member.fieldIds; return next; });
    setAssignmentBaselines(previous => { const next = { ...previous }; for (const member of team.data) if (!next[member.id]) next[member.id] = member.fieldIds; return next; });
    setSelectedCapabilities(previous => { const next = { ...previous }; for (const member of team.data) if (!next[member.id]) next[member.id] = member.capabilities; return next; });
    setPermissionBaselines(previous => { const next = { ...previous }; for (const member of team.data) if (!next[member.id]) next[member.id] = member.capabilities; return next; });
  }, [team.data]);
  const assign = trpc.team.assignFields.useMutation({
    onSuccess: async (_result, variables) => {
      setAssignmentBaselines(previous => ({ ...previous, [variables.userId]: variables.fieldIds }));
      await refresh();
    },
  });
  const setPermissions = trpc.team.setPermissions.useMutation({
    onSuccess: async (_result, variables) => {
      setPermissionBaselines(previous => ({
        ...previous,
        [variables.userId]: variables.permissions.filter(item => item.allowed).map(item => item.capability),
      }));
      await Promise.all([utils.team.list.invalidate(), utils.access.myFarmAccess.invalidate()]);
    },
  });
  useEffect(() => { if (!farmId && workspace.data?.farms[0]) setFarmId(workspace.data.farms[0].id); }, [farmId, workspace.data]);
  const submitInvite = async (event: React.FormEvent) => {
    event.preventDefault(); setError(""); setMessage("");
    try { const result = await invite.mutateAsync({ email, farmId, role }); setEmail(""); setMessage(result.emailSent ? `Convite enviado para ${result.email}. A pessoa definirá a própria senha pelo link do Mailpit.` : `Convite registrado para ${result.email}, mas o e-mail não foi enviado. Inicie o Mailpit e use Reenviar convite.`); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível criar o convite."); }
  };
  const toggle = (userId: string, fieldId: string) => setSelected(previous => { const current = previous[userId] ?? []; return { ...previous, [userId]: current.includes(fieldId) ? current.filter(id => id !== fieldId) : [...current, fieldId] }; });
  const toggleCapability = (userId: string, capability: AgroCapability) => setSelectedCapabilities(previous => { const current = previous[userId] ?? []; return { ...previous, [userId]: current.includes(capability) ? current.filter(value => value !== capability) : [...current, capability] }; });
  const saveMemberSector = async (event: React.FormEvent, member: NonNullable<typeof team.data>[number]) => {
    event.preventDefault(); setError(""); setMessage("");
    try { await sectorMutation.mutateAsync({ userId: member.id, sector: sectorDrafts[member.id] ?? member.sector ?? "" }); setMessage(`Setor de ${member.name} atualizado.`); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível atualizar o setor."); }
  };
  const saveMemberAssignments = async (member: NonNullable<typeof team.data>[number]) => {
    setError(""); setMessage("");
    const fieldIds = selected[member.id] ?? member.fieldIds;
    try {
      await assign.mutateAsync({
        userId: member.id,
        expectedFieldIds: assignmentBaselines[member.id] ?? member.fieldIds,
        fieldIds,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar as atribuições.");
    }
  };
  const saveMemberPermissions = async (member: NonNullable<typeof team.data>[number]) => {
    setError(""); setMessage("");
    const capabilities = selectedCapabilities[member.id] ?? member.capabilities;
    try {
      await setPermissions.mutateAsync({
        userId: member.id,
        expectedCapabilities: permissionBaselines[member.id] ?? member.capabilities,
        permissions: AGRO_CAPABILITIES.map(capability => ({ capability, allowed: capabilities.includes(capability) })),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar as permissões.");
    }
  };
  const statusLabel: Record<string, string> = { pending: "Pendente", expired: "Expirado", accepted: "Aceito", revoked: "Revogado" };
  const isPrimaryOwner = workspace.data?.primaryOwnerId === user.id;
  const submitTransfer = async (event: React.FormEvent, member: NonNullable<typeof team.data>[number]) => {
    event.preventDefault(); setError(""); setMessage("");
    try { await transfer.mutateAsync({ userId: member.id, confirmationEmail: transferEmail }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível transferir a titularidade."); }
  };
  return <section className="panel" style={{ gridColumn: "1/-1" }}><div className="panel-heading"><div><h2 className="panel-title">Equipe e acessos</h2><div className="panel-note">Convites são de uso único e expiram em 7 dias. A remoção afeta somente este espaço.</div></div><Users size={17} color="#6f9078" /></div>
    {team.error && <div className="auth-error" role="alert">{team.error.message}</div>}{invitations.error && <div className="auth-error" role="alert">{invitations.error.message}</div>}
    {message && <div className="sync-tag pending" role="status" style={{ display: "block", margin: "10px 0", padding: 10 }}>{message}</div>}{error && <div className="auth-error" role="alert">{error}</div>}
    <div className="field-list">{team.data?.map(member => {
      const isPrimaryMember = member.id === workspace.data?.primaryOwnerId;
      const canRemoveMember = member.id !== user.id && (member.role === "owner" ? isPrimaryOwner : user.role === "owner" || member.role === "user");
      const canReceiveOwnership = isPrimaryOwner && member.id !== user.id && member.active && Boolean(member.emailVerifiedAt);
      return <div className="field-card" key={member.id} style={{ alignItems: "flex-start" }}><div className="field-status-bar" style={{ "--field-color": member.active ? "#4e895c" : "#89918a" } as React.CSSProperties} /><div className="field-card-main"><div className="field-name">{member.name} <span className="sync-tag done">{isPrimaryMember ? "TITULAR PRINCIPAL" : member.role === "owner" ? "PROPRIETÁRIO" : member.role === "admin" ? "ADMINISTRADOR" : "USUÁRIO"}</span></div><div className="field-meta">{member.email} · {member.active ? "Ativo" : member.emailVerifiedAt ? "Desativado" : "Aguardando confirmação de e-mail"}</div>{member.role === "user" && <form className="form-grid" style={{ marginTop: 8 }} onSubmit={event => void saveMemberSector(event, member)}><label className="form-field"><span className="form-label">Setor do funcionário *</span><input className="input-field" required pattern={".*\\S.*"} title="Informe um setor com pelo menos um caractere diferente de espaço." maxLength={120} value={sectorDrafts[member.id] ?? member.sector ?? ""} onChange={event => setSectorDrafts(previous => ({ ...previous, [member.id]: event.target.value }))} /></label><button className="button secondary small" type="submit" disabled={sectorMutation.isPending || (sectorDrafts[member.id] ?? member.sector ?? "").trim() === (member.sector ?? "")}>Salvar setor</button></form>}{member.role !== "owner" && <><div className="panel-note" style={{ marginTop: 10 }}>Talhões atribuídos</div><div className="chip-row" style={{ marginTop: 6 }}>{fields.map(field => <label className="symptom-chip" key={field.id}><input type="checkbox" checked={(selected[member.id] ?? member.fieldIds).includes(field.id)} onChange={() => toggle(member.id, field.id)} /> {field.name}</label>)}</div><details style={{ marginTop: 10 }}><summary className="button secondary small" style={{ display: "inline-flex", cursor: "pointer" }}>Permissões de acesso</summary><div className="chip-row" style={{ marginTop: 8 }}>{AGRO_CAPABILITIES.filter(capability => !(member.role === "admin" && user.role !== "owner") && capability !== "team.manage").map(capability => <label className="symptom-chip" key={capability}><input type="checkbox" checked={(selectedCapabilities[member.id] ?? member.capabilities).includes(capability)} onChange={() => toggleCapability(member.id, capability)} /> {AGRO_CAPABILITY_LABELS[capability]}</label>)}</div><button className="button secondary small" style={{ marginTop: 8 }} onClick={() => void saveMemberPermissions(member)} disabled={setPermissions.isPending || member.id === user.id || (member.role === "admin" && user.role !== "owner")}>Salvar permissões</button></details></>}</div><div style={{ display: "flex", flexDirection: "column", gap: 6 }}>{member.role !== "owner" && <button className="button secondary small" onClick={() => void saveMemberAssignments(member)} disabled={assign.isPending}>Salvar atribuições</button>}{canReceiveOwnership && <button className="button secondary small" type="button" onClick={() => { setTransferTarget(transferTarget === member.id ? "" : member.id); setTransferEmail(""); }}>Transferir titularidade</button>}{canRemoveMember && <button className="button danger small" onClick={async () => { if (!window.confirm(`Remover ${member.name} deste espaço? Registros históricos permanecem e outras associações da conta não são afetadas.`)) return; setError(""); try { const result = await remove.mutateAsync({ userId: member.id }); setMessage(result.deactivated ? "Acesso removido deste espaço; a conta não possui outros espaços e foi desativada." : "Acesso removido somente deste espaço. Outros espaços da conta continuam disponíveis."); } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível remover o acesso."); } }} disabled={remove.isPending}>Remover deste espaço</button>}</div>{transferTarget === member.id && <form className="form-grid full" style={{ marginTop: 10, padding: 12, border: "1px solid #e3b85f", borderRadius: 8 }} onSubmit={event => void submitTransfer(event, member)}><p className="panel-note form-field full" style={{ margin: 0 }}>A pessoa escolhida passará a controlar novas transferências e remoções de proprietários. Seu vínculo de proprietário será mantido.</p><label className="form-field full"><span className="form-label">Digite o e-mail de {member.name} para confirmar</span><input className="input-field" type="email" autoComplete="off" required maxLength={254} value={transferEmail} onChange={event => setTransferEmail(event.target.value)} /></label><div className="form-field full" style={{ display: "flex", gap: 8 }}><button className="button" type="submit" disabled={transfer.isPending}>{transfer.isPending ? "Transferindo…" : "Confirmar transferência"}</button><button className="button secondary" type="button" onClick={() => { setTransferTarget(""); setTransferEmail(""); }}>Cancelar</button></div></form>}</div>;
    })}</div>
    <h3 style={{ margin: "18px 0 8px", fontSize: 14 }}>Convites</h3><div className="field-list">{invitations.data?.map(item => <div className="field-card" key={item.id}><div className="field-status-bar" style={{ "--field-color": item.status === "pending" ? "#d7a33d" : "#89918a" } as React.CSSProperties} /><div className="field-card-main"><div className="field-name">{item.email} <span className="sync-tag">{statusLabel[item.status]}</span></div><div className="field-meta">{item.role === "admin" ? "Administrador" : "Usuário"} · vence {fmtDate(item.expiresAt.toISOString())}</div></div>{(item.status === "pending" || item.status === "expired") && <div style={{ display: "flex", gap: 6 }}><button className="button secondary small" onClick={() => void resend.mutateAsync({ invitationId: item.id }).catch(cause => setError(cause instanceof Error ? cause.message : "Falha ao reenviar convite."))} disabled={resend.isPending}><Mail size={13} /> Reenviar</button>{item.status === "pending" && <button className="button danger small" onClick={() => void revoke.mutateAsync({ invitationId: item.id }).catch(cause => setError(cause instanceof Error ? cause.message : "Falha ao revogar convite."))} disabled={revoke.isPending}>Revogar</button>}</div>}</div>)}</div>
    <form onSubmit={submitInvite} className="form-grid" style={{ marginTop: 16, borderTop: "1px solid #e8ece5", paddingTop: 15 }}><label className="form-field"><span className="form-label">E-mail do convite</span><input className="input-field" type="email" autoComplete="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} /></label><label className="form-field"><span className="form-label">Fazenda inicial</span><select className="select-field" style={{ width: "100%" }} required value={farmId} onChange={event => setFarmId(event.target.value)}>{workspace.data?.farms.map(farm => <option key={farm.id} value={farm.id}>{farm.name}</option>)}</select></label><details className="form-field full optional-fields"><summary>Opcionais · perfil</summary><label className="form-field" style={{ marginTop: 10 }}><span className="form-label">Perfil</span><select className="select-field" style={{ width: "100%" }} value={role} onChange={event => setRole(event.target.value as "admin" | "user")}><option value="user">Usuário operacional</option>{user.role === "owner" && <option value="admin">Administrador</option>}</select></label></details><div className="form-field full"><div className="panel-note">A pessoa cria a própria senha pelo convite enviado ao Mailpit. Nenhuma mensagem sai para fora da máquina local.</div><button className="button" type="submit" disabled={invite.isPending || !farmId}><Plus size={14} /> Criar convite</button></div></form>
  </section>;
}

const modalFocusableSelector = 'a[href], button:not([disabled]), input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

function Modal({ title, subtitle, onClose, children, width }: { title: string; subtitle: string; onClose: () => void; children: React.ReactNode; width?: number }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const mountGeneration = useRef(0);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const didCaptureFocus = useRef(false);
  if (!didCaptureFocus.current && typeof document !== "undefined") {
    didCaptureFocus.current = true;
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) previousFocusRef.current = document.activeElement;
  }

  useEffect(() => {
    const generation = ++mountGeneration.current;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const candidates = Array.from(dialog.querySelectorAll<HTMLElement>(modalFocusableSelector)).filter(element =>
      element.tabIndex >= 0 && !element.closest("[inert]") && element.getAttribute("aria-hidden") !== "true" && element.getClientRects().length > 0,
    );
    const initialFocus = candidates.find(element => element === document.activeElement)
      ?? candidates.find(element => element.hasAttribute("data-modal-initial-focus") || element.hasAttribute("autofocus"))
      ?? candidates.find(element => element.matches('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])'))
      ?? candidates[0];
    (initialFocus ?? dialog).focus();

    return () => {
      window.requestAnimationFrame(() => {
        const previousFocus = previousFocusRef.current;
        if (mountGeneration.current === generation && !document.querySelector('[role="dialog"][aria-modal="true"]') && previousFocus?.isConnected) {
          previousFocus.focus();
        }
      });
    };
  }, []);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;

    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(modalFocusableSelector)).filter(element =>
      element.tabIndex >= 0 && !element.closest("[inert]") && element.getAttribute("aria-hidden") !== "true" && element.getClientRects().length > 0,
    );
    if (!focusable.length) {
      event.preventDefault();
      dialog.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !dialog.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  };

  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div ref={dialogRef} className="modal" style={{ maxWidth: width ?? 560 }} role="dialog" aria-modal="true" aria-labelledby="modal-title" aria-describedby="modal-subtitle" tabIndex={-1} onKeyDown={handleKeyDown}>
      <div className="modal-head"><div><h2 className="modal-title" id="modal-title">{title}</h2><div className="modal-sub" id="modal-subtitle">{subtitle}</div></div><button className="modal-close" type="button" onClick={onClose} aria-label="Fechar"><X size={15} /></button></div>
      {children}
    </div>
  </div>;
}
function FieldModal({ fields, initial, onClose, onSave }: { fields: Field[]; initial?: Field; onClose: () => void; onSave: (field: Omit<Field, "id" | "status" | "syncStatus">) => Promise<void> }) {
  const [name, setName] = useState(initial?.name ?? ""); const [crop, setCrop] = useState(initial?.crop ?? ""); const [area, setArea] = useState(initial ? String(initial.area) : "");
  const [coordsText, setCoordsText] = useState(""); const [boundary, setBoundary] = useState<[number, number][]>(initial?.boundary ?? []);
  const [mapCenter, setMapCenter] = useState<[number, number]>(initial?.center ?? fields[0]?.center ?? [-14.235, -51.925]); const [error, setError] = useState("");
  const [validationField, setValidationField] = useState<"name" | "crop" | "area" | "boundary" | "coordinates" | null>(null);
  const [optionalsOpen, setOptionalsOpen] = useState(false);
  const clearValidation = (field: typeof validationField) => {
    if (validationField === field) { setError(""); setValidationField(null); }
  };
  const importFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]; if (!file) return;
    try { const points = parseBoundaryImport(await file.text()); setBoundary(points); setCoordsText(""); setError(""); setValidationField(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível ler esse arquivo de coordenadas."); setValidationField("coordinates"); setOptionalsOpen(true); }
    finally { event.target.value = ""; }
  };
  const centerOnGps = () => {
    if (!navigator.geolocation) { setError("GPS não está disponível neste dispositivo."); return; }
    navigator.geolocation.getCurrentPosition(position => { setMapCenter([position.coords.latitude, position.coords.longitude]); setError(""); }, () => setError("Não foi possível centralizar pelo GPS. Verifique as permissões do dispositivo."), { enableHighAccuracy: true, timeout: 12_000 });
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setError(""); setValidationField(null);
    const areaValue = Number(area.replace(",", "."));
    if (!name.trim()) { setValidationField("name"); setError("Informe o nome do talhão."); return; }
    if (!crop.trim()) { setValidationField("crop"); setError("Informe a cultura ou o estádio."); return; }
    if (!Number.isFinite(areaValue) || areaValue <= 0) { setValidationField("area"); setError("Informe uma área em hectares maior que zero."); return; }
    let points = boundary;
    if (coordsText.trim()) {
      try { points = parseBoundaryImport(coordsText); }
      catch (cause) { setValidationField("coordinates"); setOptionalsOpen(true); setError(cause instanceof Error ? cause.message : "Coordenadas inválidas."); return; }
    }
    if (points.length < 3) { setValidationField("boundary"); setError("Desenhe o perímetro clicando em pelo menos três pontos do mapa, ou importe coordenadas reais."); return; }
    if (!isSimplePolygon(points)) { setValidationField("boundary"); setError("O perímetro não pode se cruzar e precisa ter vértices distintos."); return; }
    const center = polygonCenter(points);
    try { await onSave({ name: name.trim(), crop: crop.trim(), area: areaValue, lastVisit: null, center, boundary: points }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível salvar o talhão."); }
  };
  return <Modal title={initial ? "Editar perímetro do talhão" : "Cadastrar talhão"} subtitle={initial ? "Altere somente a geometria; nome, cultura e área permanecem preservados." : "Desenhe o perímetro real no mapa ou importe coordenadas; o sistema não inventa a localização da fazenda."} onClose={onClose} width={760}>
    <form onSubmit={submit}>
      <div className="form-grid">
        <label className="form-field full"><span className="form-label">Nome do talhão *</span><input className="input-field" required readOnly={Boolean(initial)} value={name} aria-invalid={validationField === "name" && !!error} aria-describedby={validationField === "name" && error ? "field-form-error" : undefined} onChange={event => { setName(event.target.value); clearValidation("name"); }} placeholder="Ex.: Talhão Ipê" /></label>
        <label className="form-field"><span className="form-label">Cultura / estádio *</span><input className="input-field" required readOnly={Boolean(initial)} value={crop} aria-invalid={validationField === "crop" && !!error} aria-describedby={validationField === "crop" && error ? "field-form-error" : undefined} onChange={event => { setCrop(event.target.value); clearValidation("crop"); }} placeholder="Soja · R5" /></label>
        <label className="form-field"><span className="form-label">Área (hectares) *</span><input className="input-field" type="number" min="0.1" step="0.1" required readOnly={Boolean(initial)} value={area} aria-invalid={validationField === "area" && !!error} aria-describedby={validationField === "area" && error ? "field-form-error" : undefined} onChange={event => { setArea(event.target.value); clearValidation("area"); }} /></label>
        <div className="form-field full" role="group" aria-labelledby="field-boundary-label" aria-invalid={validationField === "boundary" && !!error} aria-describedby={validationField === "boundary" && error ? "field-form-error" : undefined}>
          <span className="form-label" id="field-boundary-label">Perímetro do talhão · {boundary.length} vértice{boundary.length === 1 ? "" : "s"} *</span>
          <FieldBoundaryEditor label="Mapa local para desenhar o perímetro do talhão" descriptionId="field-boundary-map-help" points={boundary} center={mapCenter} onAdd={point => setBoundary(current => { const next = [...current, point]; if (next.length >= 3 && validationField === "boundary") { setError(""); setValidationField(null); } return next; })} />
          <div className="chip-row" style={{ marginTop: 8 }}>
            <button className="button secondary small" type="button" onClick={centerOnGps}><LocateFixed size={13} /> Centralizar no GPS</button>
            <button className="button secondary small" type="button" onClick={() => setBoundary(current => current.slice(0, -1))} disabled={!boundary.length}>Desfazer ponto</button>
            <button className="button secondary small" type="button" onClick={() => setBoundary([])} disabled={!boundary.length}>Limpar perímetro</button>
          </div>
          <div id="field-boundary-map-help" className="panel-note" style={{ marginTop: 6 }}>Clique no mapa para adicionar vértices. Sem pacote local, os tiles visíveis vêm online do OpenStreetMap e revelam a área do mapa ao serviço; o perímetro permanece no AgroHub. Para coordenadas pelo teclado, informe pares latitude e longitude na seção opcional. O GPS apenas centraliza a visualização; não é usado como perímetro.</div>
        </div>
        <details className="form-field full optional-fields" open={optionalsOpen} onToggle={event => setOptionalsOpen(event.currentTarget.open)}>
          <summary>Opcionais · importar ou colar coordenadas</summary>
          <div className="form-grid" style={{ marginTop: 12 }}>
            <div className="form-field full"><span className="form-label">Importar GeoJSON</span><FileInputButton label="Escolher arquivo" accessibleName="Importar arquivo GeoJSON" icon={<Upload size={13} />} accept=".geojson,.json,application/geo+json,application/json" onChange={importFile} /></div>
            <label className="form-field full"><span className="form-label">Ou cole pares [latitude, longitude]</span><textarea className="textarea-field" value={coordsText} aria-invalid={validationField === "coordinates" && !!error} aria-describedby={validationField === "coordinates" && error ? "field-form-error" : undefined} onChange={event => { setCoordsText(event.target.value); clearValidation("coordinates"); }} placeholder="[[-15.1234, -56.1234], [-15.1240, -56.1220], [-15.1220, -56.1210]]" /></label>
          </div>
        </details>
      </div>
      {error && <div id="field-form-error" className="auth-error" role="alert">{error}</div>}
      <div className="modal-actions"><button className="button secondary" type="button" onClick={onClose}>Cancelar</button><button className="button" type="submit"><Check size={14} /> {initial ? "Salvar perímetro" : "Salvar talhão"}</button></div>
    </form>
  </Modal>;
}
function OccurrenceModal({ fields, author, demoMode, allowDocuments, onClose, onSave }: { fields: Field[]; author: string; demoMode: boolean; allowDocuments: boolean; onClose: () => void; onSave: (item: Observation) => void }) {
  const [fieldId, setFieldId] = useState(fields.find(field => demoMode || isUuid(field.id))?.id ?? ""); const [severity, setSeverity] = useState<Severity>("Média"); const [phenology, setPhenology] = useState(""); const [symptoms, setSymptoms] = useState<string[]>([]); const [notes, setNotes] = useState(""); const [photos, setPhotos] = useState<string[]>([]); const [documents, setDocuments] = useState<OccurrenceDocument[]>([]); const [position, setPosition] = useState<[number, number] | null>(null); const [error, setError] = useState(""); const [validationField, setValidationField] = useState<"field" | "phenology" | null>(null); const [busy, setBusy] = useState(false); const [optionalsOpen, setOptionalsOpen] = useState(false);
  const fieldSelectRef = useRef<HTMLSelectElement>(null);
  const phenologyInputRef = useRef<HTMLInputElement>(null);
  const choices = ["Clorose", "Necrose", "Pústulas", "Defoliamento"];
  const captureGps = () => { setValidationField(null); setOptionalsOpen(true); if (!navigator.geolocation) { setError("GPS não está disponível neste dispositivo."); return; } navigator.geolocation.getCurrentPosition(position => { setPosition([position.coords.latitude, position.coords.longitude]); setError(""); }, () => setError("Não foi possível obter GPS. Verifique as permissões do dispositivo."), { enableHighAccuracy: true, timeout: 12_000 }); };
  const onFiles = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []).slice(0, Math.max(0, 5 - photos.length));
    if (!files.length) return;
    setOptionalsOpen(true); setBusy(true); setError(""); setValidationField(null);
    try { const optimized = await Promise.all(files.map(compressImage)); setPhotos(current => [...current, ...optimized].slice(0, 5)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível comprimir a foto."); }
    finally { setBusy(false); event.target.value = ""; }
  };
  const onDocumentFiles = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []).slice(0, Math.max(0, 2 - documents.length));
    if (!files.length) return;
    setOptionalsOpen(true); setBusy(true); setError(""); setValidationField(null);
    try {
      const added = await Promise.all(files.map(async file => {
        if (!file.name.toLowerCase().endsWith(".pdf") || (file.type && file.type !== "application/pdf")) throw new Error("Escolha somente arquivos PDF.");
        if (file.size < 1 || file.size > 1024 * 1024) throw new Error("Cada PDF precisa ter até 1 MiB.");
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") throw new Error("O conteúdo do arquivo não é um PDF válido.");
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Não foi possível ler o PDF."));
          reader.onerror = () => reject(new Error("Não foi possível ler o PDF."));
          reader.readAsDataURL(file);
        });
        return { displayName: file.name, sizeBytes: file.size, dataUrl };
      }));
      setDocuments(current => [...current, ...added].slice(0, 2));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível preparar o documento PDF."); }
    finally { setBusy(false); event.target.value = ""; }
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault(); setError(""); setValidationField(null);
    if (!fieldId || !fields.some(field => field.id === fieldId) || (!demoMode && !isUuid(fieldId))) { setValidationField("field"); setError("Selecione um talhão válido antes de registrar uma ocorrência."); window.requestAnimationFrame(() => fieldSelectRef.current?.focus()); return; }
    if (!phenology.trim()) { setValidationField("phenology"); setError("Informe o estádio fenológico observado."); window.requestAnimationFrame(() => phenologyInputRef.current?.focus()); return; }
    onSave({ id: crypto.randomUUID(), fieldId, title: notes.trim().slice(0, 90) || `Ocorrência ${symptoms[0] ? `· ${symptoms[0]}` : "fitossanitária"}`, severity, phenology: phenology.trim(), symptoms, date: new Date().toISOString(), author, latitude: position?.[0] ?? null, longitude: position?.[1] ?? null, notes, syncStatus: "pending", photos, documents });
  };
  return <Modal title="Registrar vistoria" subtitle="Data e hora são capturadas agora; coordenadas só são salvas após obter GPS real." onClose={onClose}>
    <form onSubmit={submit}>
      <div className="form-grid">
        <label className="form-field"><span className="form-label">Talhão *</span><select ref={fieldSelectRef} className="select-field" style={{ width: "100%" }} value={fieldId} aria-required={true} aria-invalid={validationField === "field" && !!error} aria-describedby={validationField === "field" && error ? "occurrence-form-error" : undefined} onChange={event => { setFieldId(event.target.value); if (validationField === "field") { setError(""); setValidationField(null); } }}><option value="">Selecione</option>{fields.filter(field => demoMode || isUuid(field.id)).map(field => <option value={field.id} key={field.id}>{field.name}</option>)}</select></label>
        <label className="form-field"><span className="form-label">Estádio fenológico *</span><input ref={phenologyInputRef} className="input-field" value={phenology} aria-required={true} aria-invalid={validationField === "phenology" && !!error} aria-describedby={validationField === "phenology" && error ? "occurrence-form-error" : undefined} onChange={event => { setPhenology(event.target.value); if (validationField === "phenology") { setError(""); setValidationField(null); } }} placeholder="Ex.: R5.5, V8" /></label>
        <details className="form-field full optional-fields" open={optionalsOpen} onToggle={event => setOptionalsOpen(event.currentTarget.open)}>
          <summary>Opcionais · severidade, sintomas, notas, GPS e fotos</summary>
          <div className="form-grid" style={{ marginTop: 12 }}>
            <div className="form-field full"><span className="form-label" id="occurrence-severity-label">Severidade</span><div className="chip-row" role="group" aria-labelledby="occurrence-severity-label">{(["Baixa", "Média", "Alta", "Crítica"] as Severity[]).map(item => <button type="button" key={item} aria-pressed={severity === item} className={cx("chip-button", severity === item && "selected")} style={severity === item ? { borderColor: severityColor(item), color: severityColor(item) } : undefined} onClick={() => setSeverity(item)}>{item}</button>)}</div></div>
            <div className="form-field full"><span className="form-label" id="occurrence-symptoms-label">Sintomas observados</span><div className="chip-row" role="group" aria-labelledby="occurrence-symptoms-label">{choices.map(item => <button type="button" aria-pressed={symptoms.includes(item)} className={cx("chip-button", symptoms.includes(item) && "selected")} key={item} onClick={() => setSymptoms(old => old.includes(item) ? old.filter(value => value !== item) : [...old, item])}>{item}</button>)}</div></div>
            <label className="form-field full"><span className="form-label">Notas de campo</span><textarea className="textarea-field" value={notes} onChange={event => setNotes(event.target.value)} placeholder="Descreva a distribuição, evolução ou contexto observado…" /></label>
            <div className="form-field full"><span className="form-label">Posição GPS</span><div style={{ display: "flex", alignItems: "center", gap: 9 }}><button className="button secondary small" type="button" onClick={captureGps}><LocateFixed size={14} /> Capturar GPS</button><span className="panel-note">{position ? `${position[0].toFixed(5)}, ${position[1].toFixed(5)}` : "Sem GPS capturado; as coordenadas ficarão em branco."}</span></div></div>
            <div className="form-field full"><span className="form-label">Fotos · máximo 5 · comprimidas neste dispositivo</span><FileInputButton label="Adicionar fotos" accessibleName="Adicionar fotos à vistoria" icon={<ImagePlus size={14} />} accept="image/*" capture="environment" multiple disabled={photos.length >= 5 || busy} onChange={onFiles} /><div className="chip-row">{photos.map((photo, index) => <div key={index} style={{ position: "relative" }}><img src={photo} alt={`Foto ${index + 1} da ocorrência`} style={{ width: 64, height: 54, objectFit: "cover", borderRadius: 7 }} /><button type="button" aria-label="Remover foto" onClick={() => setPhotos(old => old.filter((_, i) => i !== index))} style={{ position: "absolute", top: -6, right: -6, width: 20, height: 20, borderRadius: "50%", border: 0, background: "#bd4940", color: "white" }}><X size={12} /></button></div>)}{busy && <span className="panel-note">Comprimindo…</span>}</div></div>
            <div className="form-field full"><span className="form-label">Documentos PDF · até 2 arquivos de 1 MiB cada</span>{allowDocuments ? <><FileInputButton label="Adicionar PDF" accessibleName="Adicionar documento PDF à vistoria" icon={<FileText size={14} />} accept=".pdf,application/pdf" multiple disabled={documents.length >= 2 || busy} onChange={onDocumentFiles} /><div className="chip-row" style={{ marginTop: 8 }}>{documents.map((document, index) => <span className="symptom-chip" key={`${document.displayName}-${index}`}>{document.displayName} · {((document.sizeBytes ?? 0) / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 0 })} KB <button type="button" aria-label={`Remover ${document.displayName}`} onClick={() => setDocuments(current => current.filter((_, itemIndex) => itemIndex !== index))}>×</button></span>)}</div><p className="panel-note">O PDF fica neste AgroHub, é sincronizado com a vistoria e não é enviado ao provider cloud.</p></> : <p className="panel-note">Documentos são aceitos somente no AgroHub local. Desative o modo cloud para anexar.</p>}</div>
          </div>
        </details>
      </div>
      {error && <div id="occurrence-form-error" className="auth-error" role="alert">{error}</div>}
      <div className="modal-actions"><button className="button secondary" type="button" onClick={onClose}>Cancelar</button><button className="button" type="submit" disabled={busy}><Check size={14} /> Salvar vistoria</button></div>
    </form>
  </Modal>;
}
function ReferenceModal({ onClose, onSave }: { onClose: () => void; onSave: (item: ReferenceItem) => void }) {
  const [title, setTitle] = useState(""); const [scientificName, setScientificName] = useState(""); const [culture, setCulture] = useState(""); const [description, setDescription] = useState(""); const [photo, setPhoto] = useState<string | null>(null); const [error, setError] = useState(""); const [optionalsOpen, setOptionalsOpen] = useState(false);
  const fileChange = async (event: React.ChangeEvent<HTMLInputElement>) => { const file = event.target.files?.[0]; if (!file) return; setOptionalsOpen(true); try { setPhoto(await compressImage(file)); setError(""); } catch (cause) { setError(cause instanceof Error ? cause.message : "Erro ao preparar imagem."); } };
  const submit = (event: React.FormEvent) => { event.preventDefault(); onSave({ id: crypto.randomUUID(), title: title.trim(), scientificName: scientificName.trim(), culture: culture.trim(), description: description.trim(), photo, createdAt: new Date().toISOString() }); };
  return <Modal title="Nova referência visual" subtitle="Registre sinais locais para consulta da equipe, mesmo sem internet." onClose={onClose}><form onSubmit={submit}><div className="form-grid"><label className="form-field"><span className="form-label">Título / nome popular *</span><input className="input-field" required value={title} onChange={e => setTitle(e.target.value)} placeholder="Ex.: Mancha foliar" /></label><label className="form-field"><span className="form-label">Cultura atingida *</span><input className="input-field" required value={culture} onChange={e => setCulture(e.target.value)} placeholder="Soja" /></label><label className="form-field full"><span className="form-label">Descrição dos sintomas *</span><textarea className="textarea-field" required value={description} onChange={e => setDescription(e.target.value)} placeholder="Características observadas nesta propriedade…" /></label><details className="form-field full optional-fields" open={optionalsOpen} onToggle={event => setOptionalsOpen(event.currentTarget.open)}><summary>Opcionais · nome científico e foto</summary><div className="form-grid" style={{ marginTop: 12 }}><label className="form-field full"><span className="form-label">Nome científico</span><input className="input-field" value={scientificName} onChange={e => setScientificName(e.target.value)} placeholder="Ex.: espécie" /></label><div className="form-field full"><FileInputButton label="Anexar foto" accessibleName="Anexar foto à biblioteca visual" icon={<ImagePlus size={14} />} accept="image/*" onChange={fileChange} />{photo && <img src={photo} alt="Prévia da referência" style={{ display: "block", maxHeight: 130, borderRadius: 8, marginTop: 8 }} />}</div></div></details></div>{error && <div className="auth-error" role="alert">{error}</div>}<div className="modal-actions"><button className="button secondary" type="button" onClick={onClose}>Cancelar</button><button className="button" type="submit"><Check size={14} /> Salvar referência</button></div></form></Modal>;
}
function FinanceVoidModal({ entry, onClose, onSubmit }: { entry: FinanceEntry; onClose: () => void; onSubmit: (reason: string) => void }) {
  const [reason, setReason] = useState(""); const [error, setError] = useState(""); const [invalidReason, setInvalidReason] = useState(false);
  const [focusAttempt, setFocusAttempt] = useState(0); const reasonRef = useRef<HTMLTextAreaElement>(null);
  const reasonError = "Informe o motivo para manter a trilha de auditoria.";
  const showReasonError = () => { setInvalidReason(true); setError(reasonError); setFocusAttempt(attempt => attempt + 1); };
  const submit = (event: React.FormEvent<HTMLFormElement>) => { event.preventDefault(); if (!reason.trim()) { showReasonError(); return; } onSubmit(reason.trim()); };
  const handleInvalid = () => showReasonError();
  const updateReason = (value: string) => { setReason(value); setError(""); setInvalidReason(false); };
  useEffect(() => { if (focusAttempt > 0 && invalidReason && error) reasonRef.current?.focus(); }, [focusAttempt, invalidReason, error]);
  return <Modal title="Estornar lançamento" subtitle="O registro será preservado na auditoria e excluído dos totais financeiros." onClose={onClose}>
    <div className="disclaimer" style={{ marginBottom: 12 }}>{entry.description} · {money(entry.amountCents)} · {fmtDay(entry.occurredAt)}</div>
    <form onSubmit={submit} onInvalid={handleInvalid}><label className="form-field"><span className="form-label">Motivo do estorno *</span><textarea ref={reasonRef} name="reason" className="textarea-field" required aria-required={true} maxLength={240} value={reason} aria-invalid={invalidReason && !!error} aria-describedby={invalidReason && error ? "finance-void-error" : undefined} onChange={event => updateReason(event.target.value)} /></label>
    {error && <div id="finance-void-error" className="auth-error" role="alert">{error}</div>}
    <div className="modal-actions"><button className="button secondary" type="button" onClick={onClose}>Cancelar</button><button className="button danger" type="submit">Confirmar estorno</button></div></form>
  </Modal>;
}
function FinanceModal({ fields, seasons, initial, onClose, onSave }: { fields: Field[]; seasons: Season[]; initial?: FinanceEntry; onClose: () => void; onSave: (entry: Omit<FinanceEntry, "syncStatus">) => void }) {
  const [kind, setKind] = useState<FinanceEntry["kind"]>(initial?.kind ?? "expense");
  const [category, setCategory] = useState(initial?.category ?? ""); const [description, setDescription] = useState(initial?.description ?? "");
  const [amount, setAmount] = useState(initial ? (initial.amountCents / 100).toFixed(2).replace(".", ",") : ""); const [occurredDate, setOccurredDate] = useState(initial?.occurredAt.slice(0, 10) ?? new Date().toISOString().slice(0, 10));
  const [dueDate, setDueDate] = useState(initial?.dueAt?.slice(0, 10) ?? ""); const [fieldId, setFieldId] = useState(initial?.fieldId ?? ""); const [seasonId, setSeasonId] = useState(initial?.seasonId ?? ""); const [settled, setSettled] = useState(Boolean(initial?.settledAt));
  const [error, setError] = useState(""); const [validationField, setValidationField] = useState<"amount" | "dueDate" | "occurredDate" | null>(null); const [optionalsOpen, setOptionalsOpen] = useState(false);
  const amountInputRef = useRef<HTMLInputElement>(null); const occurredDateInputRef = useRef<HTMLInputElement>(null); const dueDateInputRef = useRef<HTMLInputElement>(null);
  const submit = (event: React.FormEvent) => {
    event.preventDefault(); setError(""); setValidationField(null);
    const normalized = amount.trim().includes(",") ? amount.trim().replace(/\./g, "").replace(",", ".") : amount.trim();
    const valueCents = Math.round(Number(normalized) * 100);
    if (!Number.isSafeInteger(valueCents) || valueCents < 1) { setValidationField("amount"); setError("Informe um valor positivo com até dois centavos decimais."); window.requestAnimationFrame(() => amountInputRef.current?.focus()); return; }
    if (dueDate && dueDate < occurredDate) { setValidationField("dueDate"); setOptionalsOpen(true); setError("O vencimento não pode anteceder a data do lançamento."); window.requestAnimationFrame(() => dueDateInputRef.current?.focus()); return; }
    const linkedSeason = seasons.find(season => season.id === seasonId);
    if (linkedSeason && !isDateWithinSeasonPeriod(occurredDate, linkedSeason)) { setValidationField("occurredDate"); setOptionalsOpen(true); setError("A data do lançamento deve estar dentro do período da safra vinculada; altere a data ou remova o vínculo."); window.requestAnimationFrame(() => occurredDateInputRef.current?.focus()); return; }
    const asUtcDate = (day: string) => day ? new Date(`${day}T12:00:00.000Z`).toISOString() : null;
    onSave({
      id: initial?.id ?? crypto.randomUUID(), kind, category: category.trim(), description: description.trim(), amountCents: valueCents,
      occurredAt: asUtcDate(occurredDate)!, dueAt: asUtcDate(dueDate), settledAt: settled ? initial?.settledAt ?? new Date().toISOString() : null,
      fieldId: fieldId || null, seasonId: seasonId || null, updatedAt: initial?.updatedAt, voidedAt: initial?.voidedAt, voidReason: initial?.voidReason,
    });
  };
  return <Modal title={initial ? "Editar lançamento" : "Novo lançamento"} subtitle="O valor é guardado como centavos inteiros; talhão, safra, vencimento e liquidação são opcionais." onClose={onClose}>
    <form onSubmit={submit}><div className="form-grid">
      <label className="form-field"><span className="form-label">Tipo *</span><select className="select-field" style={{ width: "100%" }} required value={kind} onChange={event => setKind(event.target.value as FinanceEntry["kind"])}><option value="expense">Despesa</option><option value="revenue">Receita</option></select></label>
      <label className="form-field"><span className="form-label">Categoria *</span><input className="input-field" required maxLength={80} value={category} onChange={event => setCategory(event.target.value)} placeholder="Insumos, colheita…" /></label>
      <label className="form-field full"><span className="form-label">Descrição *</span><input className="input-field" required maxLength={240} value={description} onChange={event => setDescription(event.target.value)} placeholder="Ex.: compra de sementes" /></label>
      <label className="form-field"><span className="form-label">Valor (R$) *</span><input ref={amountInputRef} className="input-field" required inputMode="decimal" value={amount} aria-invalid={validationField === "amount" && !!error} aria-describedby={validationField === "amount" && error ? "finance-form-error" : undefined} onChange={event => { setAmount(event.target.value); if (validationField === "amount") { setError(""); setValidationField(null); } }} placeholder="0,00" /></label>
      <label className="form-field"><span className="form-label">Data do lançamento *</span><input ref={occurredDateInputRef} className="input-field" type="date" required value={occurredDate} aria-invalid={validationField === "occurredDate" && !!error} aria-describedby={validationField === "occurredDate" && error ? "finance-form-error" : undefined} onChange={event => { setOccurredDate(event.target.value); if (validationField === "occurredDate") { setError(""); setValidationField(null); } }} /></label>
      <details className="form-field full optional-fields" open={optionalsOpen} onToggle={event => setOptionalsOpen(event.currentTarget.open)}><summary>Opcionais</summary><div className="form-grid" style={{ marginTop: 12 }}>
        <label className="form-field"><span className="form-label">Talhão</span><select className="select-field" style={{ width: "100%" }} value={fieldId} onChange={event => { setFieldId(event.target.value); const linkedSeason = seasons.find(season => season.id === seasonId); if (linkedSeason && linkedSeason.fieldId !== event.target.value) setSeasonId(""); }}><option value="">Despesa/receita da fazenda</option>{fields.map(field => <option key={field.id} value={field.id}>{field.name}</option>)}</select></label>
        <label className="form-field"><span className="form-label">Safra</span><select className="select-field" style={{ width: "100%" }} value={seasonId} onChange={event => { setSeasonId(event.target.value); const linkedSeason = seasons.find(season => season.id === event.target.value); if (linkedSeason) setFieldId(linkedSeason.fieldId); if (validationField === "occurredDate") { setError(""); setValidationField(null); } }}><option value="">Sem vínculo com safra</option>{seasons.map(season => <option key={season.id} value={season.id}>{season.name} · {season.crop}</option>)}</select></label>
        <label className="form-field"><span className="form-label">Vencimento</span><input ref={dueDateInputRef} className="input-field" type="date" value={dueDate} aria-invalid={validationField === "dueDate" && !!error} aria-describedby={validationField === "dueDate" && error ? "finance-form-error" : undefined} onChange={event => { setDueDate(event.target.value); if (validationField === "dueDate") { setError(""); setValidationField(null); } }} /></label>
      <label className="form-field full optional-check"><input type="checkbox" checked={settled} onChange={event => setSettled(event.target.checked)} /> <span>Já foi liquidado</span></label>
      </div></details>
    </div>{error && <div id="finance-form-error" className="auth-error" role="alert">{error}</div>}<div className="modal-actions"><button className="button secondary" type="button" onClick={onClose}>Cancelar</button><button className="button" type="submit"><Check size={14} /> {initial ? "Salvar alterações" : "Salvar lançamento"}</button></div></form>
  </Modal>;
}
function ExecuteTreatmentModal({ item, onClose, onSubmit }: { item: Treatment; onClose: () => void; onSubmit: (details: { weather: string; quantity: string; quantityUsed: number }) => void }) {
  const [weather, setWeather] = useState(""); const [quantity, setQuantity] = useState(""); const [error, setError] = useState("");
  const quantityInput = useRef<HTMLInputElement>(null);
  const quantityUsed = Number(quantity.replace(",", ".").replace(/[^\d.-]/g, ""));
  const invalidQuantity = !Number.isFinite(quantityUsed) || quantityUsed <= 0;
  const updateWeather = (value: string) => { setWeather(value); if (value.trim() && quantity.trim()) setError(""); };
  const updateQuantity = (value: string) => { setQuantity(value); if (weather.trim() && value.trim()) setError(""); };
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!weather.trim() || !quantity.trim()) { setError("Informe clima e quantidade para registrar a baixa."); return; }
    if (invalidQuantity) {
      setError("Informe uma quantidade numérica maior que zero para a baixa.");
      quantityInput.current?.focus();
      return;
    }
    setError("");
    onSubmit({ weather: weather.trim(), quantity: quantity.trim(), quantityUsed });
  };
  return <Modal title="Registrar execução do manejo" subtitle="Confirme os dados reais da aplicação e do clima no momento da operação." onClose={onClose}><div className="disclaimer" style={{ marginBottom: 14 }}>Produto planejado: <b>{item.product}</b> · dose prevista {item.dose} · volume de calda {item.sprayVolume}. Siga rótulo e receituário aplicável.</div><form onSubmit={submit} onInvalid={() => setError("Informe clima e quantidade para registrar a baixa.")}><div className="form-grid"><label className="form-field"><span className="form-label">Condições climáticas *</span><input className="input-field" required pattern={".*\\S.*"} value={weather} aria-required={true} aria-invalid={!!error && !weather.trim()} aria-describedby={error && !weather.trim() ? "treatment-execution-error" : undefined} onChange={e => updateWeather(e.target.value)} placeholder="Ex.: 22 °C, vento 5 km/h" /></label><label className="form-field"><span className="form-label">Quantidade utilizada *</span><input ref={quantityInput} className="input-field" required pattern={".*\\S.*"} value={quantity} aria-required={true} aria-invalid={!!error && invalidQuantity} aria-describedby={error && invalidQuantity ? "treatment-execution-error" : undefined} onChange={e => updateQuantity(e.target.value)} placeholder="Ex.: 4,7 L" /></label></div>{error && <div id="treatment-execution-error" className="auth-error" role="alert">{error}</div>}<div className="modal-actions"><button className="button secondary" type="button" onClick={onClose}>Cancelar</button><button className="button" type="submit"><Check size={14} /> Confirmar baixa</button></div></form></Modal>;
}
