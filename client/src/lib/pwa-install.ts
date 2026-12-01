export type InstallOutcome = "accepted" | "dismissed" | "unavailable";

type InstallPromptResult = { outcome: "accepted" | "dismissed"; platform?: string };
type BeforeInstallPrompt = Event & {
  prompt: () => Promise<InstallPromptResult | void>;
  userChoice?: Promise<InstallPromptResult>;
};
type InstallNavigator = Navigator & { install?: () => Promise<unknown>; standalone?: boolean };

let deferredPrompt: BeforeInstallPrompt | null = null;
let appInstalled = false;
const listeners = new Set<() => void>();

function notifyInstallState() {
  for (const listener of listeners) listener();
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPrompt;
    notifyInstallState();
  });
  window.addEventListener("appinstalled", () => {
    appInstalled = true;
    deferredPrompt = null;
    notifyInstallState();
  });
}

export function subscribeToPwaInstall(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function supportsNativePwaInstall() {
  return typeof navigator !== "undefined" && typeof (navigator as InstallNavigator).install === "function";
}

export function canPromptPwaInstall() {
  return deferredPrompt !== null;
}

export function isPwaInstalled() {
  if (appInstalled || typeof window === "undefined" || typeof navigator === "undefined") return appInstalled;
  const standalone = (navigator as InstallNavigator).standalone === true;
  return standalone || window.matchMedia?.("(display-mode: standalone)").matches === true;
}

export function getPwaInstallInstructions(userAgent: string, maxTouchPoints = 0): string | null {
  const ios = /iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1);
  if (ios) return "No menu Compartilhar, escolha Adicionar à Tela de Início e confirme em Adicionar. No Safari, abra Compartilhar na barra do navegador.";
  if (/Android/i.test(userAgent)) return "No Chrome ou Samsung Internet, abra o menu ⋮ e escolha Instalar aplicativo ou Adicionar à tela inicial.";
  const safariOnMac = /Macintosh/i.test(userAgent) && /Safari/i.test(userAgent) && !/(Chrome|Chromium|CriOS|Edg|OPR)/i.test(userAgent);
  if (safariOnMac) return "No Safari para macOS Sonoma ou posterior, use Arquivo → Adicionar ao Dock.";
  if (/(Chrome|Chromium|CriOS|Edg|OPR)/i.test(userAgent)) return "Use o ícone Instalar na barra de endereço ou abra o menu do navegador e escolha Instalar AgroHub.";
  return "Este navegador pode não oferecer instalação direta. Procure Instalar ou Adicionar à tela inicial no menu; se a opção não aparecer, abra o AgroHub no Chrome ou Edge.";
}

export async function requestPwaInstall(): Promise<InstallOutcome> {
  const installNavigator = typeof navigator === "undefined" ? null : navigator as InstallNavigator;
  if (typeof installNavigator?.install === "function") {
    await installNavigator.install();
    appInstalled = true;
    deferredPrompt = null;
    notifyInstallState();
    return "accepted";
  }
  if (!deferredPrompt) return "unavailable";

  const prompt = deferredPrompt;
  deferredPrompt = null;
  notifyInstallState();
  const promptResult = await prompt.prompt();
  const result = promptResult && typeof promptResult.outcome === "string"
    ? promptResult
    : await prompt.userChoice;
  if (result?.outcome === "accepted") appInstalled = true;
  notifyInstallState();
  return result?.outcome ?? "unavailable";
}
