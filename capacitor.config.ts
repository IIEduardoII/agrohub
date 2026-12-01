import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "br.com.agrohub.campo",
  appName: "AgroHub",
  webDir: "dist/public",
  bundledWebRuntime: false,
  android: { allowMixedContent: false },
};
export default config;
