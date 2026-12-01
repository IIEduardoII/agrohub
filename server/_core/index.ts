import "dotenv/config";
import express from "express";
import { createServer } from "http";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerLocalMediaRoutes } from "../local-media";
import { registerOccurrenceDocumentRoutes } from "../local-documents";
import { applyPendingLocalBackupRestore, createDailyLocalBackupIfDue, registerLocalBackupRoutes } from "../local-backups";
import { registerOfflineMapRoutes } from "../offline-map-packages";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { trustSingleReverseProxy } from "./trust-proxy";
import { serveStatic, setupVite } from "./vite";
import { closeDb, getDb } from "../db";

async function startServer() {
  await applyPendingLocalBackupRestore();
  await getDb();
  const app = express();
  // Trust only Nginx's configured peer; other Compose services can reach the app directly.
  const trustedProxyAddress = process.env.AGROHUB_TRUSTED_PROXY_IP;
  if (process.env.NODE_ENV === "production" && !trustedProxyAddress) {
    throw new Error("AGROHUB_TRUSTED_PROXY_IP is required in production.");
  }
  if (trustedProxyAddress) trustSingleReverseProxy(app, trustedProxyAddress);
  const server = createServer(app);
  // Configure body parser with larger size limit for file uploads
  app.use(express.json({ limit: "8mb" }));
  app.use(express.urlencoded({ limit: "5mb", extended: true }));
  app.get("/api/health", (_req, res) => res.json({ status: "ok", database: "sqlite" }));
  registerLocalMediaRoutes(app);
  registerOccurrenceDocumentRoutes(app);
  registerOfflineMapRoutes(app);
  registerLocalBackupRoutes(app, () => server.close(() => {
    try { closeDb(); process.exit(0); }
    catch (error) { console.error("Falha ao fechar SQLite antes da restauração:", error); process.exit(1); }
  }));
  const dailyBackupTimer = setInterval(() => {
    void createDailyLocalBackupIfDue().catch(error => console.error("Falha no backup diário local:", error instanceof Error ? error.message : "erro desconhecido"));
  }, 60 * 60 * 1000);
  dailyBackupTimer.unref();
  void createDailyLocalBackupIfDue().catch(error => console.error("Falha no backup diário local:", error instanceof Error ? error.message : "erro desconhecido"));
  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const port = Number(process.env.PORT || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  server.on("error", error => { console.error("Server failed:", error.message); process.exit(1); });
  server.listen(port, "0.0.0.0", () => console.log(`Server listening on port ${port}`));
}

startServer().catch(error => { console.error(error); process.exit(1); });
