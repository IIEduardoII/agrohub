import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("remote AI availability and cost gate", () => {
  const fetchMock = vi.fn<typeof fetch>();
  let ai: typeof import("./agrohub-ai");

  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv("GROQ_API_KEY", "synthetic-test-key");
    vi.stubEnv("GROQ_API_KEY_FILE", "");
    vi.stubEnv("AGROHUB_REMOTE_AI_ENABLED", "false");
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "synthetic response" } }],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    ai = await import("./agrohub-ai");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it("does not send chat content remotely when the Groq key exists", async () => {
    await expect(
      ai.askAgroAssistant([{ role: "user", content: "Sintoma sintético" }])
    ).rejects.toBeInstanceOf(ai.AiUnavailableError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not send an image remotely when the Groq key exists", async () => {
    await expect(
      ai.diagnoseAgroImage(
        "data:image/jpeg;base64,/9j/2Q==",
        "fixture sintética"
      )
    ).rejects.toBeInstanceOf(ai.AiUnavailableError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports local readiness without checking the provider or making a request", () => {
    vi.stubEnv("AGROHUB_REMOTE_AI_ENABLED", "true");

    expect(ai.getAgroAiStatus()).toMatchObject({
      enabled: true,
      textAvailable: true,
      visionAvailable: true,
      textUnavailableReason: null,
      visionUnavailableReason: null,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("pauses vision after HTTP 429 and rejects subsequent photo requests locally", async () => {
    vi.stubEnv("AGROHUB_REMOTE_AI_ENABLED", "true");
    fetchMock.mockResolvedValueOnce(
      new Response("quota exhausted", { status: 429 })
    );

    await expect(
      ai.diagnoseAgroImage(
        "data:image/jpeg;base64,/9j/2Q==",
        "fixture sintética"
      )
    ).rejects.toThrow("HTTP 429");
    await expect(
      ai.diagnoseAgroImage(
        "data:image/jpeg;base64,/9j/2Q==",
        "fixture sintética"
      )
    ).rejects.toBeInstanceOf(ai.AiUnavailableError);

    expect(ai.getAgroAiStatus()).toMatchObject({
      visionAvailable: false,
      visionUnavailableReason: expect.stringContaining(
        "Análise por foto indisponível"
      ),
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("pauses text after HTTP 429 without disabling still-available vision", async () => {
    vi.stubEnv("AGROHUB_REMOTE_AI_ENABLED", "true");
    fetchMock.mockResolvedValueOnce(
      new Response("quota exhausted", { status: 429 })
    );

    await expect(
      ai.askAgroAssistant([{ role: "user", content: "Sintoma sintético" }])
    ).rejects.toThrow("HTTP 429");

    expect(ai.getAgroAiStatus()).toMatchObject({
      textAvailable: false,
      textUnavailableReason: expect.stringContaining(
        "Assistente de texto indisponível"
      ),
      visionAvailable: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
