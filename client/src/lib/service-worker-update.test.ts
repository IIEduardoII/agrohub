import { describe, expect, it, vi } from "vitest";
import { reloadOnServiceWorkerUpdate } from "./service-worker-update";

function createServiceWorker(controller: ServiceWorker | null) {
  let controllerChange: EventListener | undefined;
  const serviceWorker = {
    controller,
    addEventListener(type: string, listener: EventListener) {
      if (type === "controllerchange") controllerChange = listener;
    },
  } as unknown as Pick<ServiceWorkerContainer, "controller" | "addEventListener">;

  return {
    serviceWorker,
    dispatchControllerChange() {
      controllerChange?.(new Event("controllerchange"));
    },
  };
}

describe("service worker client updates", () => {
  it("does not reload a first visit with no controlling worker", () => {
    const { serviceWorker, dispatchControllerChange } = createServiceWorker(null);
    const reload = vi.fn();

    reloadOnServiceWorkerUpdate(serviceWorker, reload);
    dispatchControllerChange();

    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads an existing client once when an updated worker takes control", () => {
    const { serviceWorker, dispatchControllerChange } = createServiceWorker({} as ServiceWorker);
    const reload = vi.fn();

    reloadOnServiceWorkerUpdate(serviceWorker, reload);
    dispatchControllerChange();
    dispatchControllerChange();

    expect(reload).toHaveBeenCalledTimes(1);
  });
});
