import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../index.css", import.meta.url), "utf8");
const page = `${html}\n${css}`;

describe("offline typography", () => {
  it("does not request font files from external providers", () => {
    expect(page).not.toMatch(/fonts\.(?:googleapis|gstatic)\.com/i);
  });

  it("uses operating-system font stacks", () => {
    expect(css).toContain("system-ui");
    expect(css).toContain("ui-monospace");
  });
});
