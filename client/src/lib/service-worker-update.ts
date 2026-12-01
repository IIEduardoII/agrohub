export function reloadOnServiceWorkerUpdate(
  serviceWorker: Pick<ServiceWorkerContainer, "controller" | "addEventListener">,
  reload: () => void,
) {
  if (!serviceWorker.controller) return;

  let reloading = false;
  serviceWorker.addEventListener("controllerchange", () => {
    if (reloading) return;
    reloading = true;
    reload();
  }, { once: true });
}
