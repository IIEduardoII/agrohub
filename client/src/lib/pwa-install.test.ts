import { afterEach, describe, expect, it, vi } from "vitest";
import { getPwaInstallInstructions } from "./pwa-install";

async function loadPwaInstall(installNavigator: Record<string, unknown> = {}) {
  const listeners = new Map<string, (event: Event) => void>();
  const fakeWindow = {
    addEventListener: (name: string, listener: (event: Event) => void) => listeners.set(name, listener),
    matchMedia: () => ({ matches: false }),
  };
  vi.stubGlobal("window", fakeWindow);
  vi.stubGlobal("navigator", { userAgent: "Firefox", maxTouchPoints: 0, ...installNavigator });
  vi.resetModules();
  const pwaInstall = await import("./pwa-install");
  return {
    pwaInstall,
    dispatch(name: string, event: Event) { listeners.get(name)?.(event); },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("PWA installation guidance", () => {
  it("gives iOS and iPadOS home-screen instructions", () => {
    expect(getPwaInstallInstructions("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"))
      .toContain("Adicionar à Tela de Início");
    expect(getPwaInstallInstructions("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)", 5))
      .toContain("Adicionar à Tela de Início");
  });

  it("gives Android and Safari for macOS instructions", () => {
    expect(getPwaInstallInstructions("Mozilla/5.0 (Linux; Android 15) Chrome/140.0"))
      .toContain("Chrome ou Samsung Internet");
    expect(getPwaInstallInstructions("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Version/17.0 Safari/605.1"))
      .toContain("Adicionar ao Dock");
  });

  it("gives Chromium instructions and a fallback for other browsers", () => {
    expect(getPwaInstallInstructions("Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0"))
      .toContain("barra de endereço");
    expect(getPwaInstallInstructions("Mozilla/5.0 Firefox/140.0"))
      .toContain("Chrome ou Edge");
  });

  it("uses the deferred native prompt and reports acceptance", async () => {
    const { pwaInstall, dispatch } = await loadPwaInstall();
    const listener = vi.fn();
    const preventDefault = vi.fn();
    const prompt = vi.fn().mockResolvedValue({ outcome: "accepted" });
    pwaInstall.subscribeToPwaInstall(listener);
    dispatch("beforeinstallprompt", { preventDefault, prompt } as unknown as Event);

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(pwaInstall.canPromptPwaInstall()).toBe(true);
    expect(listener).toHaveBeenCalledOnce();
    await expect(pwaInstall.requestPwaInstall()).resolves.toBe("accepted");
    expect(prompt).toHaveBeenCalledOnce();
    expect(pwaInstall.canPromptPwaInstall()).toBe(false);
    expect(pwaInstall.isPwaInstalled()).toBe(true);
  });

  it("reports dismissal without marking the app installed", async () => {
    const { pwaInstall, dispatch } = await loadPwaInstall();
    const prompt = vi.fn().mockResolvedValue({ outcome: "dismissed" });
    dispatch("beforeinstallprompt", { preventDefault: vi.fn(), prompt } as unknown as Event);

    await expect(pwaInstall.requestPwaInstall()).resolves.toBe("dismissed");
    expect(pwaInstall.isPwaInstalled()).toBe(false);
    expect(pwaInstall.canPromptPwaInstall()).toBe(false);
  });

  it("uses the native navigator install API when the browser provides it", async () => {
    const install = vi.fn().mockResolvedValue(undefined);
    const { pwaInstall } = await loadPwaInstall({ install });

    expect(pwaInstall.supportsNativePwaInstall()).toBe(true);
    await expect(pwaInstall.requestPwaInstall()).resolves.toBe("accepted");
    expect(install).toHaveBeenCalledOnce();
    expect(pwaInstall.isPwaInstalled()).toBe(true);
  });

  it("marks the app installed when the browser emits appinstalled", async () => {
    const { pwaInstall, dispatch } = await loadPwaInstall();
    dispatch("beforeinstallprompt", { preventDefault: vi.fn(), prompt: vi.fn() } as unknown as Event);
    expect(pwaInstall.canPromptPwaInstall()).toBe(true);

    dispatch("appinstalled", new Event("appinstalled"));

    expect(pwaInstall.canPromptPwaInstall()).toBe(false);
    expect(pwaInstall.isPwaInstalled()).toBe(true);
  });

  it("returns unavailable when no native installation mechanism exists", async () => {
    const { pwaInstall } = await loadPwaInstall();
    await expect(pwaInstall.requestPwaInstall()).resolves.toBe("unavailable");
  });
});
