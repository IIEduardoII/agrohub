import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const workerSource = readFileSync(new URL("../../public/service-worker.js", import.meta.url), "utf8");

function createWorker(fetcher: (input: string) => Promise<Response>, options: { deferCacheOpen?: boolean } = {}) {
  const handlers = new Map<string, (event: any) => void>();
  const stored = new Map<string, Response>();
  const cacheNames = new Set<string>();
  let releaseCacheOpen: (() => void) | undefined;
  const cache = {
    async put(key: string, response: Response) { stored.set(key, response); },
    async addAll(paths: string[]) { for (const path of paths) stored.set(path, new Response(`cached:${path}`)); },
  };
  const scope = {
    location: { origin: "http://localhost:8010" },
    addEventListener(name: string, listener: (event: any) => void) { handlers.set(name, listener); },
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };
  const cachesApi = {
    open(name: string) {
      cacheNames.add(name);
      if (!options.deferCacheOpen) return Promise.resolve(cache);
      return new Promise<typeof cache>(resolve => { releaseCacheOpen = () => resolve(cache); });
    },
    async match(key: string) { return stored.get(key); },
    async keys() { return [...cacheNames]; },
    async delete(name: string) { return cacheNames.delete(name); },
  };
  runInNewContext(workerSource, { self: scope, caches: cachesApi, fetch: fetcher, URL, Response });
  return {
    stored,
    cacheNames,
    releaseCacheOpen() { releaseCacheOpen?.(); },
    dispatch(name: string, input: Record<string, unknown> = {}) {
      let wait: Promise<unknown> = Promise.resolve();
      let response: Promise<Response> | null = null;
      handlers.get(name)?.({
        ...input,
        waitUntil(value: Promise<unknown>) { wait = value; },
        respondWith(value: Promise<Response>) { response = value; },
      });
      return { wait, get response() { return response; } };
    },
  };
}

describe("offline service worker shell", () => {
  it("preloads the app shell, manifest, icons, and built assets", async () => {
    const worker = createWorker(async () => new Response('<link href="/assets/app.css"><script src="/assets/app.js"></script>'));
    await worker.dispatch("install").wait;
    expect([...worker.cacheNames]).toContain("agrohub-shell-v10");
    for (const path of ["/", "/manifest.webmanifest", "/agrohub-mark.svg", "/agrohub-icon-192.png", "/agrohub-icon-512.png", "/assets/app.js", "/assets/app.css"]) {
      expect(worker.stored.has(path)).toBe(true);
    }
  });

  it("replaces the previous shell cache when the updated worker activates", async () => {
    const worker = createWorker(async () => new Response("shell"));
    await worker.dispatch("install").wait;
    worker.cacheNames.add("agrohub-shell-v6");

    await worker.dispatch("activate").wait;

    expect([...worker.cacheNames]).toEqual(["agrohub-shell-v10"]);
  });

  it("serves the cached app shell when a route navigation has no network", async () => {
    const shell = new Response("offline shell");
    const worker = createWorker(async () => { throw new Error("offline"); });
    worker.stored.set("/", shell);
    const request = { method: "GET", mode: "navigate", url: "http://localhost:8010/talhoes" };
    const dispatched = worker.dispatch("fetch", { request });
    expect(await dispatched.response?.then(response => response.text())).toBe("offline shell");
  });

  it("clones a successful navigation before handing the response to the browser", async () => {
    const response = new Response("online shell");
    const clone = response.clone.bind(response);
    let clonedAfterConsumption = false;
    response.clone = () => {
      if (response.bodyUsed) {
        clonedAfterConsumption = true;
        return new Response("late clone");
      }
      return clone();
    };
    const worker = createWorker(async () => response, { deferCacheOpen: true });
    const dispatched = worker.dispatch("fetch", {
      request: { method: "GET", mode: "navigate", url: "http://localhost:8010/talhoes" },
    });

    const networkResponse = await dispatched.response;
    expect(await networkResponse?.text()).toBe("online shell");
    worker.releaseCacheOpen();
    await dispatched.wait;
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(clonedAfterConsumption).toBe(false);
    expect(await worker.stored.get("/")?.text()).toBe("online shell");
  });

  it("leaves API and non-GET requests outside the app-shell cache", () => {
    const worker = createWorker(async () => new Response("network"));
    expect(worker.dispatch("fetch", { request: { method: "POST", mode: "cors", url: "http://localhost:8010/api/trpc" } }).response).toBeNull();
    expect(worker.dispatch("fetch", { request: { method: "GET", mode: "cors", url: "http://localhost:8010/api/health" } }).response).toBeNull();
  });
});
