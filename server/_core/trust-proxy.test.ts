import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { trustSingleReverseProxy } from "./trust-proxy";

describe("trusted reverse proxy identity", () => {
  let server: ReturnType<ReturnType<typeof express>["listen"]> | undefined;

  afterEach(async () => {
    if (!server) return;
    await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    server = undefined;
  });

  it("uses the client address appended by the configured Nginx peer", async () => {
    const app = express();
    trustSingleReverseProxy(app, "127.0.0.1");
    app.get("/ip", (req, res) => res.json({ ip: req.ip }));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const { port } = server.address() as AddressInfo;

    const response = await fetch(`http://127.0.0.1:${port}/ip`, {
      headers: { "x-forwarded-for": "203.0.113.90, 192.0.2.41" },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ip: "192.0.2.41" });
  });

  it("ignores X-Forwarded-For when the direct peer is not the configured Nginx", async () => {
    const app = express();
    trustSingleReverseProxy(app, "192.0.2.10");
    app.get("/ip", (req, res) => res.json({ ip: req.ip }));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const { port } = server.address() as AddressInfo;

    const response = await fetch(`http://127.0.0.1:${port}/ip`, {
      headers: { "x-forwarded-for": "203.0.113.90" },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ip: "127.0.0.1" });
  });

  it("rejects invalid proxy addresses", () => {
    expect(() => trustSingleReverseProxy(express(), "not-an-ip")).toThrow("AGROHUB_TRUSTED_PROXY_IP");
  });
});
