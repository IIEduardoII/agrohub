import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storageGetSignedUrl, storagePut } from "./storage";

describe("remote storage cost gate", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubEnv("MANUS_API_URL", "https://storage.invalid");
    vi.stubEnv("MANUS_API_KEY", "synthetic-test-key");
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it("blocks remote uploads before requesting a signed S3 URL", async () => {
    await expect(storagePut("fixtures/test.pdf", new Uint8Array([37, 80, 68, 70])))
      .rejects.toThrow("desativado na Beta local para preservar o custo R$ 0,00");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks signed remote downloads before contacting the storage service", async () => {
    await expect(storageGetSignedUrl("fixtures/test.pdf"))
      .rejects.toThrow("desativado na Beta local para preservar o custo R$ 0,00");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
