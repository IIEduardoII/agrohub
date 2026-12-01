import { describe, expect, it, vi } from "vitest";
import { CloudAuthError, createSupabaseBrowserClient } from "./supabase-browser";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    has: (key: string) => values.has(key),
  };
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

describe("Supabase browser client", () => {
  it("logs in with the publishable key and loads the RLS-scoped profile", async () => {
    const storage = memoryStorage();
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/v1/token?grant_type=password")) return json({ access_token: "access", refresh_token: "refresh", expires_in: 3600, user: { id: "user-1", email: "owner@example.test" } });
      if (url.includes("/rest/v1/agrohub_profiles")) {
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer access");
        expect(new Headers(init?.headers).get("apikey")).toBe("publishable");
        return json([{ id: "user-1", name: "Owner", farm_id: "farm-1", role: "owner", active: true }]);
      }
      throw new Error(`Unexpected request ${url}`);
    });
    const client = createSupabaseBrowserClient({ url: "https://project.supabase.co/", publishableKey: "publishable", fetcher, storage });

    const profile = await client.signIn(" OWNER@example.test ", "password");

    expect(profile).toMatchObject({ id: "user-1", farm_id: "farm-1", role: "owner" });
    expect(storage.has("agrohub.supabase.session.v1")).toBe(true);
  });

  it("retains owner setup after email confirmation and claims ownership only through the protected RPC", async () => {
    const storage = memoryStorage();
    let profileReads = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/v1/signup")) return json({ user: { id: "first-user", email: "owner@example.test" } });
      if (url.includes("/auth/v1/token?grant_type=password")) return json({ access_token: "access", refresh_token: "refresh", expires_in: 3600, user: { id: "first-user", email: "owner@example.test" } });
      if (url.includes("/rest/v1/agrohub_profiles")) {
        profileReads += 1;
        return json([{ id: "first-user", name: "Owner", farm_id: profileReads === 1 ? null : "farm-1", role: profileReads === 1 ? "user" : "owner", active: true }]);
      }
      if (url.endsWith("/rest/v1/rpc/agrohub_bootstrap_owner")) return json("farm-1");
      throw new Error(`Unexpected request ${url}`);
    });
    const client = createSupabaseBrowserClient({ url: "https://project.supabase.co", publishableKey: "publishable", fetcher, storage });

    await expect(client.registerOwner({ name: "Owner", email: "owner@example.test", password: "long-password", farmName: "Farm" }))
      .rejects.toThrow("Confirme o e-mail");
    const profile = await client.signIn("owner@example.test", "long-password");

    expect(profile).toMatchObject({ farm_id: "farm-1", role: "owner" });
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("/rest/v1/rpc/agrohub_bootstrap_owner"), expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer access" }),
    }));
  });

  it("does not accept an unlinked authenticated profile", async () => {
    const storage = memoryStorage();
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/auth/v1/token?grant_type=password")) return json({ access_token: "access", refresh_token: "refresh", expires_in: 3600, user: { id: "unlinked", email: "user@example.test" } });
      if (url.includes("/rest/v1/agrohub_profiles")) return json([{ id: "unlinked", name: "User", farm_id: null, role: "user", active: true }]);
      throw new Error(`Unexpected request ${url}`);
    });
    const client = createSupabaseBrowserClient({ url: "https://project.supabase.co", publishableKey: "publishable", fetcher, storage });

    await expect(client.signIn("user@example.test", "password")).rejects.toBeInstanceOf(CloudAuthError);
    expect(storage.has("agrohub.supabase.session.v1")).toBe(false);
  });

  it("retries field creation idempotently by stable UUID", async () => {
    const storage = memoryStorage();
    let saved: Record<string, unknown> | null = null;
    let inserts = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/v1/token?grant_type=password")) return json({ access_token: "access", refresh_token: "refresh", expires_in: 3600, user: { id: "owner-1", email: "owner@example.test" } });
      if (url.includes("/rest/v1/agrohub_profiles")) return json([{ id: "owner-1", name: "Owner", farm_id: "farm-1", role: "owner", active: true }]);
      if (url.includes("/rest/v1/agrohub_fields?id=eq.field-1")) return json(saved ? [saved] : []);
      if (url.includes("/rest/v1/agrohub_fields?select=*") && init?.method === "POST") {
        inserts += 1;
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return json([saved]);
      }
      throw new Error(`Unexpected request ${url}`);
    });
    const client = createSupabaseBrowserClient({ url: "https://project.supabase.co", publishableKey: "publishable", fetcher, storage });
    const profile = await client.signIn("owner@example.test", "password");
    const field = { id: "field-1", name: "Talhão 1", area: 12, crop: "Soja", boundary: [[-25, -50], [-25.1, -50], [-25, -50.1]] as [number, number][] };

    await client.createField(profile, field);
    await client.createField(profile, field);

    expect(inserts).toBe(1);
    expect(saved).toMatchObject({ farm_id: "farm-1", id: "field-1" });
  });

  it("only treats an exact matching occurrence as an idempotent retry", async () => {
    const storage = memoryStorage();
    let saved: Record<string, unknown> | null = null;
    let inserts = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/v1/token?grant_type=password")) return json({ access_token: "access", refresh_token: "refresh", expires_in: 3600, user: { id: "owner-1", email: "owner@example.test" } });
      if (url.includes("/rest/v1/agrohub_profiles")) return json([{ id: "owner-1", name: "Owner", farm_id: "farm-1", role: "owner", active: true }]);
      if (url.includes("/rest/v1/agrohub_occurrences?id=eq.occurrence-1")) return json(saved ? [saved] : []);
      if (url.includes("/rest/v1/agrohub_occurrences?select=id") && init?.method === "POST") {
        inserts += 1;
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return json([{ id: "occurrence-1" }]);
      }
      throw new Error(`Unexpected request ${url}`);
    });
    const client = createSupabaseBrowserClient({ url: "https://project.supabase.co", publishableKey: "publishable", fetcher, storage });
    const profile = await client.signIn("owner@example.test", "password");
    const occurrence = {
      id: "occurrence-1", fieldId: "field-1", severity: "low" as const, phenology: "V4", symptoms: ["mancha"],
      latitude: -25, longitude: -50, notes: "Teste", capturedAt: "2026-11-08T12:00:00.000Z", photos: [],
    };

    await client.createOccurrence(profile, occurrence);
    await client.createOccurrence(profile, occurrence);
    await expect(client.createOccurrence(profile, { ...occurrence, notes: "Outro conteúdo" })).rejects.toThrow("já existe com outros dados");

    expect(inserts).toBe(1);
  });

  it("signs out only the current browser session and clears local tokens", async () => {
    const storage = memoryStorage();
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/v1/token?grant_type=password")) return json({ access_token: "access", refresh_token: "refresh", expires_in: 3600, user: { id: "user-1", email: "owner@example.test" } });
      if (url.includes("/rest/v1/agrohub_profiles")) return json([{ id: "user-1", name: "Owner", farm_id: "farm-1", role: "owner", active: true }]);
      if (url.includes("/auth/v1/logout?scope=local")) {
        expect(init?.method).toBe("POST");
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer access");
        return json({});
      }
      throw new Error(`Unexpected request ${url}`);
    });
    const client = createSupabaseBrowserClient({ url: "https://project.supabase.co", publishableKey: "publishable", fetcher, storage });
    await client.signIn("owner@example.test", "password");

    await client.signOut();

    expect(storage.has("agrohub.supabase.session.v1")).toBe(false);
  });
});
