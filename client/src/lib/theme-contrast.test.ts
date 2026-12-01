import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../index.css", import.meta.url), "utf8");

function variables(selector: ":root" | ":root.dark") {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`CSS token block not found: ${selector}`);
  const bodyStart = css.indexOf("{", start) + 1;
  const bodyEnd = css.indexOf("}", bodyStart);
  const body = css.slice(bodyStart, bodyEnd);
  return Object.fromEntries(
    [...body.matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})/g)].map(([, name, value]) => [name, value]),
  ) as Record<string, string>;
}

function channels(hex: string) {
  return [1, 3, 5].map(index => Number.parseInt(hex.slice(index, index + 2), 16));
}

function luminance(hex: string) {
  const [red, green, blue] = channels(hex).map(channel => {
    const normalized = channel / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(foreground: string, background: string) {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

function mix(foreground: string, background: string, foregroundWeight: number) {
  const foregroundChannels = channels(foreground);
  const backgroundChannels = channels(background);
  return `#${foregroundChannels.map((channel, index) =>
    Math.round(channel * foregroundWeight + backgroundChannels[index] * (1 - foregroundWeight)).toString(16).padStart(2, "0"),
  ).join("")}`;
}

const light = variables(":root");
const dark = variables(":root.dark");

describe("theme contrast tokens", () => {
  it("keeps muted text at WCAG AA contrast on light and dark surfaces", () => {
    for (const surface of ["--background", "--card", "--muted"]) {
      expect(contrast(light["--muted-foreground"], light[surface])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark["--muted-foreground"], dark[surface])).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("uses readable popover text and focused menu items in both themes", () => {
    expect(css).toContain("--color-popover: var(--popover);");
    expect(css).toContain("--color-popover-foreground: var(--popover-foreground);");
    for (const theme of [light, dark]) {
      expect(contrast(theme["--popover-foreground"], theme["--popover"])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(theme["--accent-foreground"], theme["--accent"])).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps focus indicators distinguishable from page and sidebar surfaces", () => {
    expect(contrast(light["--focus-ring"], light["--background"])).toBeGreaterThanOrEqual(3);
    expect(contrast(light["--sidebar-primary"], light["--sidebar"])).toBeGreaterThanOrEqual(3);
    expect(contrast(dark["--focus-ring"], dark["--background"])).toBeGreaterThanOrEqual(3);
    expect(contrast(dark["--focus-ring"], light["--sidebar"])).toBeGreaterThanOrEqual(3);
  });

  it("keeps all status labels at WCAG AA contrast on their theme badge surfaces", () => {
    const statuses = ["--status-green", "--status-amber", "--status-red", "--status-gray"];
    for (const status of statuses) {
      const lightBackground = mix(light[status], "#ffffff", 0.12);
      const darkBackground = mix(dark[status], dark["--card"], 0.16);
      expect(contrast(light[status], lightBackground)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark[status], darkBackground)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("wires the checked focus and dark status tokens into the CSS rules", () => {
    expect(css).toContain("button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible, a:focus-visible { outline: 3px solid var(--focus-ring);");
    expect(css).toContain(".sidebar :focus-visible { outline-color: var(--sidebar-primary); }");
    expect(css).toContain(":root.dark .status-tag { background:color-mix(in srgb,var(--status-color) 16%,var(--card)); }");
  });
});
