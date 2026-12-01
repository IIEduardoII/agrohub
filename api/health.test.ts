import { afterEach, describe, expect, it, vi } from "vitest";
import health from "./health";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Vercel cloud health", () => {
  it("returns only a generic status in Preview", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    const response = health.fetch(new Request("https://preview.example/api/health"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("does not report success outside Preview", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const response = health.fetch(new Request("https://production.example/api/health"));

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
  });
});
