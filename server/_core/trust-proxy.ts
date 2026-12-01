import { isIP } from "node:net";
import type { Express } from "express";

function normalizeAddress(address: string) {
  const normalized = address.toLowerCase();
  return normalized.startsWith("::ffff:") ? normalized.slice(7) : normalized;
}

/** Trust only the configured Nginx peer, even when other Compose peers can reach the app. */
export function trustSingleReverseProxy(app: Express, trustedProxyAddress: string) {
  if (isIP(trustedProxyAddress) === 0) throw new Error("AGROHUB_TRUSTED_PROXY_IP must be a valid IP address.");

  const trustedAddress = normalizeAddress(trustedProxyAddress);
  app.set("trust proxy", (address: string) => normalizeAddress(address) === trustedAddress);
}
