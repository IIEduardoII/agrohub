import { afterEach, describe, expect, it, vi } from "vitest";
import { uploadOfflineMapPackage } from "./offline-map-packages";

class FakeUpload extends EventTarget {}

class FakeXMLHttpRequest extends EventTarget {
  static latest: FakeXMLHttpRequest | undefined;
  upload = new FakeUpload();
  status = 201;
  response: unknown = null;
  responseType: XMLHttpRequestResponseType = "json";
  withCredentials = false;
  headers = new Map<string, string>();
  sent: File | null = null;

  constructor() { super(); FakeXMLHttpRequest.latest = this; }
  open() {}
  setRequestHeader(name: string, value: string) { this.headers.set(name, value); }
  send(file: File) { this.sent = file; }
  abort() { this.dispatchEvent(new Event("abort")); }
}

describe("offline map package upload", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports browser upload progress and resolves the validated package", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXMLHttpRequest);
    const progress = vi.fn();
    const controller = new AbortController();
    const file = new Blob(["fixture"]) as File;
    const upload = uploadOfflineMapPackage(file, {
      source: "Fixture", license: "CC0", licenseUrl: "", attribution: "Fonte sintética",
    }, controller.signal, progress);
    const request = FakeXMLHttpRequest.latest!;
    const progressEvent = new Event("progress");
    Object.defineProperties(progressEvent, { loaded: { value: 4 }, total: { value: 8 }, lengthComputable: { value: true } });
    request.upload.dispatchEvent(progressEvent);
    expect(progress).toHaveBeenCalledWith({ loadedBytes: 4, totalBytes: 8, percent: 50 });

    const packageInfo = { id: "fixture-package" };
    request.response = packageInfo;
    request.dispatchEvent(new Event("load"));
    await expect(upload).resolves.toEqual(packageInfo);
    expect(request.sent).toBe(file);
    expect(request.withCredentials).toBe(true);
  });

  it("aborts an in-flight transfer when the user cancels", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXMLHttpRequest);
    const controller = new AbortController();
    const upload = uploadOfflineMapPackage(new Blob(["fixture"]) as File, {
      source: "Fixture", license: "CC0", licenseUrl: "", attribution: "Fonte sintética",
    }, controller.signal, () => undefined);
    controller.abort();
    await expect(upload).rejects.toMatchObject({ name: "AbortError" });
  });
});
