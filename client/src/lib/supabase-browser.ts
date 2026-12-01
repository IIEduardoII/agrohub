import type { FieldStatus } from "@/lib/agrohub-data";

/** Minimal browser-only Supabase Auth/Data API client.
 * Uses only the publishable key; database authorization remains enforced by RLS.
 * The local SQLite/tRPC path is deliberately not imported here.
 */
export type CloudProfile = {
  id: string;
  name: string;
  farm_id: string | null;
  role: "owner" | "admin" | "user";
  active: boolean;
  email: string;
};

type Session = {
  access_token: string;
  refresh_token: string;
  expires_at?: number;
  expires_in?: number;
};

type AuthUser = { id: string; email?: string };
type AuthResult = { access_token?: string; refresh_token?: string; expires_at?: number; expires_in?: number; user?: AuthUser };
type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type FetchLike = typeof fetch;

const SESSION_KEY = "agrohub.supabase.session.v1";
const OWNER_SETUP_KEY = "agrohub.supabase.owner-setup.v1";

function browserStorage(): StorageLike | undefined {
  try { return typeof window !== "undefined" ? window.localStorage : undefined; }
  catch { return undefined; }
}

export class CloudAuthError extends Error {
  constructor(message: string, readonly statusCode?: number) {
    super(message);
    this.name = "CloudAuthError";
  }
}

function normalizeBaseUrl(value: string) {
  return value.trim().replace(/\/+$/, "");
}

export function createSupabaseBrowserClient(options: {
  url: string;
  publishableKey: string;
  fetcher?: FetchLike;
  storage?: StorageLike;
}) {
  const baseUrl = normalizeBaseUrl(options.url);
  const key = options.publishableKey.trim();
  const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
  const storage = options.storage ?? browserStorage();

  const configured = Boolean(/^https:\/\//.test(baseUrl) && key && storage);
  let refreshInFlight: Promise<Session> | null = null;
  const requireConfig = () => {
    if (!configured) throw new CloudAuthError("A autenticação online ainda não foi configurada.");
  };
  const readSession = (): Session | null => {
    if (!storage) return null;
    try {
      const value = JSON.parse(storage.getItem(SESSION_KEY) ?? "null") as Session | null;
      return value && typeof value.access_token === "string" && typeof value.refresh_token === "string" ? value : null;
    } catch {
      storage.removeItem(SESSION_KEY);
      return null;
    }
  };
  const saveSession = (value: AuthResult) => {
    if (!storage || !value.access_token || !value.refresh_token) return null;
    const session: Session = {
      access_token: value.access_token,
      refresh_token: value.refresh_token,
      expires_at: value.expires_at ?? (value.expires_in ? Math.floor(Date.now() / 1000) + value.expires_in : undefined),
    };
    storage.setItem(SESSION_KEY, JSON.stringify(session));
    return session;
  };
  const authRequest = async (path: string, body?: unknown, token?: string) => {
    requireConfig();
    const response = await fetcher(`${baseUrl}/auth/v1/${path}`, {
      cache: "no-store",
      method: body === undefined ? "GET" : "POST",
      headers: {
        apikey: key,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const payload = await response.json().catch(() => null) as (Record<string, unknown> & AuthResult) | null;
    if (!response.ok) {
      const description = typeof payload?.msg === "string" ? payload.msg : typeof payload?.message === "string" ? payload.message : "Confira os dados e tente novamente.";
      throw new CloudAuthError(description.slice(0, 240), response.status);
    }
    return payload ?? {};
  };
  const refreshSession = async (session: Session) => {
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = (async () => {
    const result = await authRequest("token?grant_type=refresh_token", { refresh_token: session.refresh_token });
    const next = saveSession(result);
    if (!next) throw new CloudAuthError("A sessão expirou. Entre novamente.");
    return next;
    })();
    try { return await refreshInFlight; }
    finally { refreshInFlight = null; }
  };
  const validAccessToken = async () => {
    let session = readSession();
    if (!session) return null;
    if (session.expires_at && session.expires_at <= Math.floor(Date.now() / 1000) + 60) {
      try {
        session = await refreshSession(session);
      } catch (error) {
        if (error instanceof CloudAuthError && [400, 401, 403].includes(error.statusCode ?? 0)) storage?.removeItem(SESSION_KEY);
        throw error;
      }
    }
    return session.access_token;
  };
  const restRequest = async (path: string, init: RequestInit = {}) => {
    requireConfig();
    const token = await validAccessToken();
    if (!token) throw new CloudAuthError("Entre novamente para sincronizar com a nuvem.");
    const response = await fetcher(`${baseUrl}/rest/v1/${path}`, {
      ...init,
      cache: "no-store",
      headers: {
        apikey: key,
        Authorization: `Bearer ${token}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const code = response.status === 401 ? "Sua sessão expirou. Entre novamente." : response.status === 403 ? "A conta não tem permissão para esta operação." : "Não foi possível sincronizar este registro.";
      throw new CloudAuthError(code, response.status);
    }
    return payload;
  };
  const storageRequest = async (path: string, init: RequestInit = {}) => {
    requireConfig();
    const token = await validAccessToken();
    if (!token) throw new CloudAuthError("Entre novamente para sincronizar com a nuvem.");
    const response = await fetcher(`${baseUrl}/storage/v1/${path}`, {
      ...init,
      cache: "no-store",
      headers: { apikey: key, Authorization: `Bearer ${token}`, ...init.headers },
    });
    if (!response.ok) throw new CloudAuthError(response.status === 403 ? "A conta não pode acessar esta foto." : "Não foi possível sincronizar a foto.");
    return response;
  };
  const digestHex = async (bytes: ArrayBuffer) => {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  };
  const uploadOccurrencePhoto = async (profile: CloudProfile, occurrenceId: string, dataUrl: string, index: number) => {
    const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([a-zA-Z0-9+/=]+)$/);
    if (!match) throw new CloudAuthError("A foto precisa ser JPEG, PNG ou WebP para sincronizar.");
    const mimeType = match[1];
    const binary = globalThis.atob(match[2]);
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    if (!bytes.byteLength || bytes.byteLength > 716800) throw new CloudAuthError("A foto excede o limite gratuito de 700 KiB por arquivo.");
    const hash = await digestHex(bytes.buffer);
    const extension = mimeType === "image/jpeg" ? "jpg" : mimeType.slice("image/".length);
    const id = `${occurrenceId}-${index + 1}`;
    const objectKey = `occurrences/${occurrenceId}/${index + 1}-${hash.slice(0, 16)}.${extension}`;
    const existing = await restRequest(`agrohub_photos?id=eq.${encodeURIComponent(id)}&select=id,object_key,sha256`) as Array<{ id: string; object_key: string; sha256: string }>;
    if (existing[0] && existing[0].sha256 !== hash) throw new CloudAuthError("A foto local mudou depois do início da sincronização.");
    if (!existing[0]) {
      const uploadPath = `object/agrohub-private/${objectKey.split("/").map(encodeURIComponent).join("/")}`;
      const response = await storageRequest(uploadPath, {
        method: "POST",
        headers: { "Content-Type": mimeType, "x-upsert": "false", "cache-control": "3600" },
        body: new Blob([bytes], { type: mimeType }),
      }).catch(async error => {
        if (!(error instanceof CloudAuthError)) throw error;
        // A prior retry may have uploaded the object before its metadata insert committed.
        const downloadPath = `object/authenticated/agrohub-private/${objectKey.split("/").map(encodeURIComponent).join("/")}`;
        const stored = await storageRequest(downloadPath, { method: "GET" }).catch(() => null);
        if (!stored || await digestHex(await stored.arrayBuffer()) !== hash) throw error;
        return null;
      });
      if (response) await response.text().catch(() => undefined);
      await restRequest("agrohub_photos?select=*", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ id, occurrence_id: occurrenceId, object_key: objectKey, sha256: hash, byte_size: bytes.byteLength, mime_type: mimeType, uploaded_by: profile.id }),
      });
    }
    const signed = await storageRequest(`object/sign/agrohub-private/${objectKey.split("/").map(encodeURIComponent).join("/")}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expiresIn: 3600 }),
    });
    const signedPayload = await signed.json() as { signedURL?: string; signedUrl?: string };
    const signedUrl = signedPayload.signedURL ?? signedPayload.signedUrl;
    if (!signedUrl) throw new CloudAuthError("O arquivo foi sincronizado, mas não foi possível criar o link privado temporário.");
    return signedUrl.startsWith("http") ? signedUrl : `${baseUrl}/storage/v1${signedUrl.startsWith("/") ? "" : "/"}${signedUrl}`;
  };
  const profileFor = async (user: AuthUser): Promise<CloudProfile> => {
    const rows = await restRequest(`agrohub_profiles?id=eq.${encodeURIComponent(user.id)}&select=id,name,farm_id,role,active`);
    const profile = Array.isArray(rows) ? rows[0] as Omit<CloudProfile, "email"> | undefined : undefined;
    if (!profile || !profile.active) throw new CloudAuthError("A conta está desativada ou não foi encontrada.");
    return { ...profile, email: user.email ?? "" };
  };
  const bootstrapPendingOwner = async (token: string, profile: CloudProfile) => {
    if (profile.farm_id || !storage) return profile;
    let pending: { name?: string; farmName?: string } | null = null;
    try {
      const parsed = JSON.parse(storage.getItem(OWNER_SETUP_KEY) ?? "null") as unknown;
      if (parsed && typeof parsed === "object") {
        const value = parsed as Record<string, unknown>;
        if (typeof value.name === "string" && typeof value.farmName === "string") pending = { name: value.name, farmName: value.farmName };
      }
    } catch { storage.removeItem(OWNER_SETUP_KEY); }
    if (!pending?.name || !pending.farmName) return profile;
    const response = await fetcher(`${baseUrl}/rest/v1/rpc/agrohub_bootstrap_owner`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ requested_name: pending.name, requested_farm_name: pending.farmName }),
    });
    if (!response.ok) throw new CloudAuthError("A conta não foi vinculada. O cadastro inicial pode já ter sido concluído.");
    await response.json().catch(() => null);
    storage.removeItem(OWNER_SETUP_KEY);
    return await profileFor({ id: profile.id, email: profile.email });
  };

  return {
    configured,
    async signIn(email: string, password: string) {
      const result = await authRequest("token?grant_type=password", { email: email.trim().toLowerCase(), password });
      const session = saveSession(result);
      if (!session || !result.user) throw new CloudAuthError("A autenticação não retornou uma sessão válida.");
      try {
        const profile = await bootstrapPendingOwner(session.access_token, await profileFor(result.user));
        if (!profile.farm_id) throw new CloudAuthError("Esta conta ainda não pertence a uma propriedade AgroHub.");
        return profile;
      } catch (error) {
        storage?.removeItem(SESSION_KEY);
        throw error;
      }
    },
    async registerOwner(input: { name: string; email: string; password: string; farmName: string }) {
      const result = await authRequest("signup", {
        email: input.email.trim().toLowerCase(),
        password: input.password,
        data: { name: input.name.trim() },
      });
      storage?.setItem(OWNER_SETUP_KEY, JSON.stringify({ name: input.name.trim(), farmName: input.farmName.trim() }));
      const session = saveSession(result);
      if (!session || !result.user) {
        throw new CloudAuthError("Conta criada. Confirme o e-mail e entre para concluir o cadastro da propriedade.");
      }
      try {
        return await bootstrapPendingOwner(session.access_token, await profileFor(result.user));
      } catch (error) {
        if (error instanceof CloudAuthError) throw error;
        throw new CloudAuthError("Não foi possível concluir o cadastro online.");
      }
    },
    async currentProfile() {
      const token = await validAccessToken();
      if (!token) return null;
      try {
        const user = await authRequest("user", undefined, token) as AuthUser;
        if (!user?.id) return null;
        const profile = await bootstrapPendingOwner(token, await profileFor(user));
        return profile.farm_id ? profile : null;
      } catch (error) {
        if (error instanceof CloudAuthError && [400, 401, 403].includes(error.statusCode ?? 0)) {
          storage?.removeItem(SESSION_KEY);
          return null;
        }
        throw error;
      }
    },
    async signOut() {
      try {
        const token = await validAccessToken();
        if (token) await authRequest("logout?scope=local", {}, token).catch(() => undefined);
      } finally {
        storage?.removeItem(SESSION_KEY);
        storage?.removeItem(OWNER_SETUP_KEY);
      }
    },
    async select<T>(path: string): Promise<T> {
      return await restRequest(path) as T;
    },
    async insert<T>(table: string, value: Record<string, unknown>): Promise<T> {
      return await restRequest(`${encodeURIComponent(table)}?select=*`, {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(value),
      }) as T;
    },
    async listFields() {
      return await restRequest("agrohub_fields?select=id,farm_id,name,area_hectares,crop,coordinates,status,last_visit_at&order=name.asc") as Array<{
        id: string; farm_id: string; name: string; area_hectares: number; crop: string; coordinates: [number, number][]; status: FieldStatus; last_visit_at: string | null;
      }>;
    },
    async listOccurrences() {
      const rows = await restRequest("agrohub_occurrences?select=id,field_id,severity,phenology,symptoms,latitude,longitude,notes,captured_at,resolved&order=captured_at.desc") as Array<{
        id: string; field_id: string; severity: "low" | "medium" | "high" | "critical"; phenology: string; symptoms: string[]; latitude: number | null; longitude: number | null; notes: string | null; captured_at: string; resolved: boolean;
      }>;
      if (!rows.length) return rows.map(row => ({ ...row, photos: [] as string[] }));
      const photoRows = await restRequest(`agrohub_photos?occurrence_id=in.(${rows.map(row => row.id).join(",")})&select=occurrence_id,object_key&order=created_at.asc`) as Array<{ occurrence_id: string; object_key: string }>;
      const signedUrls = await Promise.all(photoRows.map(async photo => {
        const signed = await storageRequest(`object/sign/agrohub-private/${photo.object_key.split("/").map(encodeURIComponent).join("/")}`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expiresIn: 3600 }),
        });
        const payload = await signed.json() as { signedURL?: string; signedUrl?: string };
        const url = payload.signedURL ?? payload.signedUrl;
        return { occurrenceId: photo.occurrence_id, url: url ? (url.startsWith("http") ? url : `${baseUrl}/storage/v1${url.startsWith("/") ? "" : "/"}${url}`) : "" };
      }));
      return rows.map(row => ({ ...row, photos: signedUrls.filter(photo => photo.occurrenceId === row.id && photo.url).map(photo => photo.url) }));
    },
    async createField(profile: CloudProfile, field: { id: string; name: string; area: number; crop: string; boundary: [number, number][] }) {
      const current = await restRequest(`agrohub_fields?id=eq.${encodeURIComponent(field.id)}&select=id,farm_id,name,area_hectares,crop,coordinates`) as Array<Record<string, unknown>>;
      if (current[0]) {
        const item = current[0];
        if (item.farm_id !== profile.farm_id || item.name !== field.name || item.crop !== field.crop || Number(item.area_hectares) !== field.area || JSON.stringify(item.coordinates) !== JSON.stringify(field.boundary)) {
          throw new CloudAuthError("Este identificador de talhão já existe com outros dados.");
        }
        return item;
      }
      return await restRequest("agrohub_fields?select=*", {
        // The sync caller does not consume a returned row. Asking PostgREST for
        // one makes it re-evaluate the SELECT policy inside the INSERT request.
        method: "POST", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ id: field.id, farm_id: profile.farm_id, name: field.name, area_hectares: field.area, crop: field.crop, coordinates: field.boundary, status: "unvisited" }),
      });
    },
    async createOccurrence(profile: CloudProfile, occurrence: {
      id: string; fieldId: string; severity: "low" | "medium" | "high" | "critical"; phenology: string; symptoms: string[];
      latitude: number | null; longitude: number | null; notes?: string; capturedAt: string; photos: string[];
    }) {
      if (occurrence.photos.length > 5) throw new CloudAuthError("Uma ocorrência pode sincronizar no máximo cinco fotos.");
      const current = await restRequest(`agrohub_occurrences?id=eq.${encodeURIComponent(occurrence.id)}&select=id,farm_id,field_id,user_id,severity,phenology,symptoms,latitude,longitude,notes,captured_at`) as Array<{
        id: string; farm_id: string; field_id: string; user_id: string; severity: string; phenology: string; symptoms: string[];
        latitude: number | null; longitude: number | null; notes: string | null; captured_at: string;
      }>;
      const saved = current[0];
      if (saved && (
        saved.farm_id !== profile.farm_id || saved.field_id !== occurrence.fieldId || saved.user_id !== profile.id ||
        saved.severity !== occurrence.severity || saved.phenology !== occurrence.phenology ||
        JSON.stringify(saved.symptoms) !== JSON.stringify(occurrence.symptoms) || saved.latitude !== occurrence.latitude ||
        saved.longitude !== occurrence.longitude || saved.notes !== (occurrence.notes ?? null) ||
        new Date(saved.captured_at).getTime() !== new Date(occurrence.capturedAt).getTime()
      )) {
        throw new CloudAuthError("Este identificador de ocorrência já existe com outros dados.");
      }
      if (!saved) await restRequest("agrohub_occurrences?select=id", {
        method: "POST", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          id: occurrence.id, farm_id: profile.farm_id, field_id: occurrence.fieldId, user_id: profile.id,
          severity: occurrence.severity, phenology: occurrence.phenology, symptoms: occurrence.symptoms,
          latitude: occurrence.latitude, longitude: occurrence.longitude, notes: occurrence.notes ?? null,
          captured_at: occurrence.capturedAt, resolved: false,
        }),
      });
      const photos = await Promise.all(occurrence.photos.map((photo, index) => uploadOccurrencePhoto(profile, occurrence.id, photo, index)));
      return { id: occurrence.id, photos };
    },
    async resolveOccurrence(id: string) {
      await restRequest(`agrohub_occurrences?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ resolved: true }),
      });
    },
  };
}

const env = import.meta.env;
export const cloudDataEnabled = env.VITE_AGROHUB_DATA_BACKEND === "supabase";
export const supabaseBrowser = createSupabaseBrowserClient({
  url: env.VITE_SUPABASE_URL ?? "",
  publishableKey: env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "",
});
