import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";

const projectRoot = import.meta.dirname;
const clientPackageClosurePlugin = {
  name: "agrohub-client-package-closure",
  apply: "build" as const,
  generateBundle(_options: unknown, bundle: Record<string, { type: string; modules?: Record<string, unknown> }>) {
    const packageRoots = new Map<string, string>();
    const pnpmMarker = "/node_modules/.pnpm/";

    for (const output of Object.values(bundle)) {
      if (output.type !== "chunk") continue;
      for (const moduleId of Object.keys(output.modules ?? {})) {
        const markerIndex = moduleId.indexOf(pnpmMarker);
        if (markerIndex < 0) continue;

        const remainder = moduleId.slice(markerIndex + pnpmMarker.length);
        const nodeModulesIndex = remainder.indexOf("/node_modules/");
        if (nodeModulesIndex < 0) continue;

        const pnpmPackageDirectory = remainder.slice(0, nodeModulesIndex);
        const packagePathParts = remainder
          .slice(nodeModulesIndex + "/node_modules/".length)
          .split("/");
        const packagePath = packagePathParts[0].startsWith("@")
          ? packagePathParts.slice(0, 2).join("/")
          : packagePathParts[0];
        if (!packagePath) continue;

        const packageRoot = path.join(
          projectRoot,
          "node_modules/.pnpm",
          pnpmPackageDirectory,
          "node_modules",
          packagePath,
        );
        try {
          const manifest = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8")) as {
            name?: string;
            version?: string;
          };
          if (manifest.name && manifest.version) {
            packageRoots.set(`${manifest.name}@${manifest.version}`, packageRoot);
          }
        } catch {
          // Virtual modules and packages without a readable manifest are not package records.
        }
      }
    }

    writeFileSync(
      path.join(projectRoot, ".client-package-closure.json"),
      JSON.stringify([...packageRoots.values()]),
      "utf8",
    );
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), clientPackageClosurePlugin],
  resolve: {
    alias: {
      "@": path.resolve(projectRoot, "client", "src"),
      "@shared": path.resolve(projectRoot, "shared"),
      "@assets": path.resolve(projectRoot, "attached_assets"),
    },
  },
  envDir: projectRoot,
  root: path.resolve(projectRoot, "client"),
  publicDir: path.resolve(projectRoot, "client", "public"),
  build: {
    outDir: path.resolve(projectRoot, "dist/public"),
    emptyOutDir: true,
  },
  server: {
    host: true,
    allowedHosts: [
      ".manuspre.computer",
      ".manus.computer",
      ".manus-asia.computer",
      ".manuscomputer.ai",
      ".manusvm.computer",
      "localhost",
      "127.0.0.1",
    ],
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
});
