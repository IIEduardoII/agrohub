// Platform values are read at use time. See the Webdev service/authentication skills.
const REMOTE_PLATFORM_SERVICES_ENABLED = false;

export const ENV = {
  get appId() { return process.env.MANUS_PROJECT_ID ?? ""; },
  get cookieSecret() { return process.env.MANUS_JWT_SECRET ?? ""; },
  get databaseUrl() { return process.env.DATABASE_URL ?? ""; },
  get oAuthServerUrl() { return process.env.MANUS_OAUTH_API_URL ?? ""; },
  // Preserve the legacy hint when supplied; otherwise roles remain application data.
  get ownerOpenId() { return process.env.OWNER_OPEN_ID ?? ""; },
  get isProduction() { return process.env.NODE_ENV === "production"; },
  get forgeApiUrl() { return REMOTE_PLATFORM_SERVICES_ENABLED ? process.env.MANUS_API_URL ?? "" : ""; },
  get forgeApiKey() { return REMOTE_PLATFORM_SERVICES_ENABLED ? process.env.MANUS_API_KEY ?? "" : ""; },
};
