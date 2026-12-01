import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(readFileSync(new URL("../../public/manifest.webmanifest", import.meta.url), "utf8")) as {
  id: string;
  start_url: string;
  display: string;
  icons: { src: string; sizes: string; type: string }[];
};

describe("PWA manifest", () => {
  it("declares a stable install identity and standalone launch", () => {
    expect(manifest.id).toBe("/");
    expect(manifest.start_url).toBe("/");
    expect(manifest.display).toBe("standalone");
  });

  it("provides real 192 and 512 pixel PNG icons", () => {
    for (const size of [192, 512]) {
      const icon = manifest.icons.find(entry => entry.sizes === `${size}x${size}`);
      expect(icon?.type).toBe("image/png");
      const bytes = readFileSync(new URL(`../../public/${icon!.src.slice(1)}`, import.meta.url));
      expect(bytes.subarray(1, 4).toString()).toBe("PNG");
      expect(bytes.readUInt32BE(16)).toBe(size);
      expect(bytes.readUInt32BE(20)).toBe(size);
    }
  });
});
