export const DEFAULT_OFFLINE_VALIDITY_DAYS = 7;
export const OFFLINE_VALIDITY_OPTIONS = [1, 3, 7, 14, 30] as const;
const VAULT_VERSION = 1;
const PBKDF2_ITERATIONS = 600_000;
const CHECK_TEXT = "AgroHub offline vault v1";
type VaultCheck = { text: string; lastValidatedAt: string; validityDays: number };

export type OfflineVaultMetadata = {
  version: 1;
  salt: string;
  checkIv: string;
  checkCiphertext: string;
  lastValidatedAt: string;
  validityDays: number;
  iterations: number;
};

export type EncryptedFarmState = {
  __agrohubEncryptedState: 1;
  iv: string;
  ciphertext: string;
};

type StringStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type CryptoApi = Pick<Crypto, "subtle" | "getRandomValues">;
type VaultOptions = { storage?: StringStorage; cryptoApi?: CryptoApi; now?: number; offline?: boolean };

const unlockedKeys = new Map<string, CryptoKey>();
const metadataKey = (scopeKey: string) => `agrohub-offline-vault-v1:${scopeKey}`;
const scopeAad = (scopeKey: string) => new TextEncoder().encode(`agrohub-offline:${scopeKey}`);
const getStorage = (provided?: StringStorage): StringStorage => {
  if (provided) return provided;
  if (typeof localStorage === "undefined") throw new Error("O armazenamento local seguro não está disponível neste navegador.");
  return localStorage;
};
const getCrypto = (provided?: CryptoApi): CryptoApi => {
  const value = provided ?? globalThis.crypto;
  if (!value?.subtle || !value.getRandomValues) throw new Error("Criptografia Web Crypto indisponível neste navegador seguro.");
  return value;
};
const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};
const base64ToBytes = (value: string) => {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
};
const asBufferSource = (bytes: Uint8Array): ArrayBuffer => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
const validDays = (days: number) => OFFLINE_VALIDITY_OPTIONS.includes(days as typeof OFFLINE_VALIDITY_OPTIONS[number]);

export function validateOfflinePin(pin: string): string | null {
  if (!/^\d{8,12}$/.test(pin)) return "Use um PIN local de 8 a 12 dígitos.";
  if (/^(\d)\1+$/.test(pin) || /^0123456789$|^12345678$|^87654321$/.test(pin)) return "Escolha um PIN menos previsível.";
  return null;
}

export function readOfflineVaultMetadata(scopeKey: string, storage?: StringStorage): OfflineVaultMetadata | null {
  try {
    const value = getStorage(storage).getItem(metadataKey(scopeKey));
    if (!value) return null;
    const metadata = JSON.parse(value) as OfflineVaultMetadata;
    if (metadata.version !== VAULT_VERSION || !metadata.salt || !metadata.checkIv || !metadata.checkCiphertext ||
        !Number.isInteger(metadata.validityDays) || !validDays(metadata.validityDays) || !Number.isFinite(Date.parse(metadata.lastValidatedAt)) ||
        !Number.isInteger(metadata.iterations) || metadata.iterations < PBKDF2_ITERATIONS) return null;
    return metadata;
  } catch { return null; }
}

export function isOfflineVaultExpired(metadata: OfflineVaultMetadata | null, now = Date.now()): boolean {
  if (!metadata) return true;
  const validatedAt = Date.parse(metadata.lastValidatedAt);
  return !Number.isFinite(validatedAt) || now >= validatedAt + metadata.validityDays * 86_400_000;
}

async function deriveKey(pin: string, salt: Uint8Array, iterations: number, cryptoApi: CryptoApi): Promise<CryptoKey> {
  const material = await cryptoApi.subtle.importKey("raw", asBufferSource(new TextEncoder().encode(pin)), "PBKDF2", false, ["deriveKey"]);
  return cryptoApi.subtle.deriveKey({ name: "PBKDF2", salt: asBufferSource(salt), iterations, hash: "SHA-256" }, material,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function encryptBytes(scopeKey: string, key: CryptoKey, plaintext: Uint8Array, cryptoApi: CryptoApi) {
  const iv = cryptoApi.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const ciphertext = await cryptoApi.subtle.encrypt({ name: "AES-GCM", iv: asBufferSource(iv), additionalData: asBufferSource(scopeAad(scopeKey)) }, key, asBufferSource(plaintext));
  return { iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(ciphertext)) };
}

async function decryptBytes(scopeKey: string, key: CryptoKey, iv: string, ciphertext: string, cryptoApi: CryptoApi) {
  const plaintext = await cryptoApi.subtle.decrypt({ name: "AES-GCM", iv: asBufferSource(base64ToBytes(iv)), additionalData: asBufferSource(scopeAad(scopeKey)) }, key, asBufferSource(base64ToBytes(ciphertext)));
  return new Uint8Array(plaintext);
}

export async function createOfflineVault(scopeKey: string, pin: string, validityDays = DEFAULT_OFFLINE_VALIDITY_DAYS, options: VaultOptions = {}): Promise<OfflineVaultMetadata> {
  const error = validateOfflinePin(pin);
  if (error) throw new Error(error);
  if (!validDays(validityDays)) throw new Error("Escolha um prazo offline entre 1 e 30 dias.");
  const storage = getStorage(options.storage);
  const cryptoApi = getCrypto(options.cryptoApi);
  const salt = cryptoApi.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  const key = await deriveKey(pin, salt, PBKDF2_ITERATIONS, cryptoApi);
  const lastValidatedAt = new Date(options.now ?? Date.now()).toISOString();
  const check = await encryptBytes(scopeKey, key, new TextEncoder().encode(JSON.stringify({ text: CHECK_TEXT, lastValidatedAt, validityDays } satisfies VaultCheck)), cryptoApi);
  const metadata: OfflineVaultMetadata = {
    version: VAULT_VERSION, salt: bytesToBase64(salt), checkIv: check.iv,
    checkCiphertext: check.ciphertext, lastValidatedAt,
    validityDays, iterations: PBKDF2_ITERATIONS,
  };
  storage.setItem(metadataKey(scopeKey), JSON.stringify(metadata));
  unlockedKeys.set(scopeKey, key);
  return metadata;
}

export async function unlockOfflineVault(scopeKey: string, pin: string, options: VaultOptions = {}): Promise<OfflineVaultMetadata> {
  const storage = getStorage(options.storage);
  const cryptoApi = getCrypto(options.cryptoApi);
  const metadata = readOfflineVaultMetadata(scopeKey, storage);
  if (!metadata) throw new Error("O acesso offline não está configurado neste dispositivo.");
  if (options.offline && isOfflineVaultExpired(metadata, options.now)) throw new Error("O prazo de acesso offline terminou. Conecte-se para validar novamente a sessão.");
  let plaintext: Uint8Array;
  let key: CryptoKey;
  try {
    key = await deriveKey(pin, base64ToBytes(metadata.salt), metadata.iterations, cryptoApi);
    plaintext = await decryptBytes(scopeKey, key, metadata.checkIv, metadata.checkCiphertext, cryptoApi);
  } catch {
    throw new Error("PIN local incorreto.");
  }
  let check: VaultCheck;
  try { check = JSON.parse(new TextDecoder().decode(plaintext)) as VaultCheck; }
  catch { throw new Error("Os metadados de segurança do cache local estão inválidos."); }
  if (check.text !== CHECK_TEXT) throw new Error("PIN local incorreto.");
  if (check.lastValidatedAt !== metadata.lastValidatedAt || check.validityDays !== metadata.validityDays) {
    throw new Error("Os metadados de segurança do cache local foram alterados; conecte-se para validar a sessão.");
  }
  unlockedKeys.set(scopeKey, key);
  if (!options.offline) {
    const renewed = await sealMetadata(scopeKey, key, { ...metadata, lastValidatedAt: new Date(options.now ?? Date.now()).toISOString() }, cryptoApi);
    storage.setItem(metadataKey(scopeKey), JSON.stringify(renewed));
    return renewed;
  }
  return metadata;
}

export function getUnlockedOfflineKey(scopeKey: string): CryptoKey | null { return unlockedKeys.get(scopeKey) ?? null; }
export function lockOfflineVault(scopeKey: string): void { unlockedKeys.delete(scopeKey); }
export function forgetOfflineVault(scopeKey: string, storage?: StringStorage): void {
  unlockedKeys.delete(scopeKey);
  getStorage(storage).removeItem(metadataKey(scopeKey));
}

export async function updateOfflineValidity(scopeKey: string, validityDays: number, storage?: StringStorage): Promise<OfflineVaultMetadata> {
  if (!validDays(validityDays)) throw new Error("Escolha um prazo offline entre 1 e 30 dias.");
  if (!unlockedKeys.has(scopeKey)) throw new Error("Desbloqueie o acesso offline para alterar o prazo.");
  const target = getStorage(storage);
  const metadata = readOfflineVaultMetadata(scopeKey, target);
  if (!metadata) throw new Error("O acesso offline não está configurado neste dispositivo.");
  const updated = await sealMetadata(scopeKey, unlockedKeys.get(scopeKey)!, { ...metadata, validityDays }, getCrypto());
  target.setItem(metadataKey(scopeKey), JSON.stringify(updated));
  return updated;
}

export async function refreshOfflineValidation(scopeKey: string, now = Date.now(), storage?: StringStorage): Promise<void> {
  const target = getStorage(storage);
  const metadata = readOfflineVaultMetadata(scopeKey, target);
  const key = unlockedKeys.get(scopeKey);
  if (!metadata || !key) return;
  target.setItem(metadataKey(scopeKey), JSON.stringify(await sealMetadata(scopeKey, key, { ...metadata, lastValidatedAt: new Date(now).toISOString() }, getCrypto())));
}

async function sealMetadata(scopeKey: string, key: CryptoKey, metadata: OfflineVaultMetadata, cryptoApi: CryptoApi): Promise<OfflineVaultMetadata> {
  const check = await encryptBytes(scopeKey, key, new TextEncoder().encode(JSON.stringify({
    text: CHECK_TEXT, lastValidatedAt: metadata.lastValidatedAt, validityDays: metadata.validityDays,
  } satisfies VaultCheck)), cryptoApi);
  return { ...metadata, checkIv: check.iv, checkCiphertext: check.ciphertext };
}

export async function encryptOfflineState(scopeKey: string, value: unknown, cryptoApi = getCrypto()): Promise<EncryptedFarmState> {
  const key = getUnlockedOfflineKey(scopeKey);
  if (!key) throw new Error("Desbloqueie o acesso local com seu PIN antes de salvar dados.");
  const encrypted = await encryptBytes(scopeKey, key, new TextEncoder().encode(JSON.stringify(value)), cryptoApi);
  return { __agrohubEncryptedState: 1, ...encrypted };
}

export async function decryptOfflineState(scopeKey: string, value: EncryptedFarmState, cryptoApi = getCrypto()): Promise<unknown> {
  const key = getUnlockedOfflineKey(scopeKey);
  if (!key) throw new Error("Os dados locais estão bloqueados. Desbloqueie com seu PIN.");
  try {
    const plaintext = await decryptBytes(scopeKey, key, value.iv, value.ciphertext, cryptoApi);
    return JSON.parse(new TextDecoder().decode(plaintext)) as unknown;
  } catch { throw new Error("Não foi possível abrir os dados locais criptografados neste dispositivo."); }
}

export function isEncryptedOfflineState(value: unknown): value is EncryptedFarmState {
  return Boolean(value && typeof value === "object" && (value as EncryptedFarmState).__agrohubEncryptedState === 1 &&
    typeof (value as EncryptedFarmState).iv === "string" && typeof (value as EncryptedFarmState).ciphertext === "string");
}
