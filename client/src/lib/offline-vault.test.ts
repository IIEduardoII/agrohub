import { afterEach, describe, expect, it } from "vitest";
import {
  createOfflineVault, decryptOfflineState, encryptOfflineState, forgetOfflineVault,
  isOfflineVaultExpired, lockOfflineVault, readOfflineVaultMetadata, unlockOfflineVault,
  updateOfflineValidity, validateOfflinePin,
} from "./offline-vault";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

describe("offline vault", () => {
  const scopeKey = "synthetic-user_synthetic-farm";
  const storage = memoryStorage();

  afterEach(() => { forgetOfflineVault(scopeKey, storage); });

  it("requires a nontrivial local PIN and encrypts state per device scope", async () => {
    expect(validateOfflinePin("12345678")).toMatch(/previsível/);
    expect(validateOfflinePin("11111111")).toMatch(/previsível/);
    expect(validateOfflinePin("12345")).toMatch(/8 a 12/);
    expect(validateOfflinePin("58420619")).toBeNull();
    await createOfflineVault(scopeKey, "58420619", 7, { storage, now: 1_000_000 });
    const secret = { field: "Talhão privado sintético", notes: "Rascunho local" };
    const encrypted = await encryptOfflineState(scopeKey, secret);
    expect(JSON.stringify(encrypted)).not.toContain("Talhão privado sintético");
    await expect(decryptOfflineState(`${scopeKey}-other`, encrypted)).rejects.toThrow(/bloqueados/);
    expect(await decryptOfflineState(scopeKey, encrypted)).toEqual(secret);
  });

  it("locks state after reload, rejects a wrong PIN and enforces the configured offline expiry", async () => {
    const metadata = await createOfflineVault(scopeKey, "58420619", 1, { storage, now: 1_000_000 });
    const saved = await encryptOfflineState(scopeKey, { pending: "preservado" });
    lockOfflineVault(scopeKey);
    await expect(decryptOfflineState(scopeKey, saved)).rejects.toThrow(/bloqueados/);
    await expect(unlockOfflineVault(scopeKey, "11111111", { storage, offline: true, now: 1_000_001 })).rejects.toThrow(/incorreto/);
    await expect(unlockOfflineVault(scopeKey, "58420619", { storage, offline: true, now: 1_000_000 + 86_400_000 })).rejects.toThrow(/prazo de acesso offline terminou/);
    expect(isOfflineVaultExpired(metadata, 1_000_000 + 86_400_000)).toBe(true);
    const renewed = await unlockOfflineVault(scopeKey, "58420619", { storage, offline: false, now: 3_000_000 });
    expect(renewed.lastValidatedAt).toBe(new Date(3_000_000).toISOString());
    expect(await decryptOfflineState(scopeKey, saved)).toEqual({ pending: "preservado" });
  });

  it("lets an unlocked user set one of the supported offline validity periods", async () => {
    await createOfflineVault(scopeKey, "58420619", 7, { storage });
    expect((await updateOfflineValidity(scopeKey, 14, storage)).validityDays).toBe(14);
    await expect(updateOfflineValidity(scopeKey, 2, storage)).rejects.toThrow(/prazo offline/);
    lockOfflineVault(scopeKey);
    await expect(updateOfflineValidity(scopeKey, 7, storage)).rejects.toThrow(/Desbloqueie/);
    expect(readOfflineVaultMetadata(scopeKey, storage)?.validityDays).toBe(14);
  });

  it("detects offline expiry metadata modified without the PIN", async () => {
    await createOfflineVault(scopeKey, "58420619", 7, { storage, now: 1_000_000 });
    const raw = storage.getItem(`agrohub-offline-vault-v1:${scopeKey}`)!;
    const altered = JSON.parse(raw) as { lastValidatedAt: string };
    altered.lastValidatedAt = new Date(1_000_000 + 30 * 86_400_000).toISOString();
    storage.setItem(`agrohub-offline-vault-v1:${scopeKey}`, JSON.stringify(altered));
    await expect(unlockOfflineVault(scopeKey, "58420619", { storage, offline: true, now: 2_000_000 })).rejects.toThrow(/metadados de segurança.*alterados/);
  });
});
