import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const home = readFileSync(new URL("../pages/Home.tsx", import.meta.url), "utf8");
const offlineMaps = readFileSync(new URL("../components/OfflineMapPackageManager.tsx", import.meta.url), "utf8");

describe("optional fields disclosure", () => {
  it("keeps profile selectors collapsed in both team forms", () => {
    const summary = "<summary>Opcionais · perfil</summary>";
    const positions = [...home.matchAll(new RegExp(summary, "g"))].map(match => match.index ?? -1);
    expect(positions).toHaveLength(2);

    const detailsBodies = positions.map(position => {
      const detailsStart = home.lastIndexOf("<details", position);
      const openingEnd = home.indexOf(">", detailsStart);
      const detailsEnd = home.indexOf("</details>", position);
      const opening = home.slice(detailsStart, openingEnd + 1);
      expect(opening).not.toMatch(/\sopen(?:\s|=|>)/);
      return home.slice(position, detailsEnd);
    });

    expect(detailsBodies.some(body => body.includes("Papel neste espaço"))).toBe(true);
    expect(detailsBodies.some(body => body.includes(">Perfil</span>"))).toBe(true);
  });

  it("keeps offline access validity inside a collapsed optional section", () => {
    const summary = "<summary>Opcionais · validade do acesso offline</summary>";
    const position = home.indexOf(summary);
    expect(position).toBeGreaterThanOrEqual(0);

    const detailsStart = home.lastIndexOf("<details", position);
    const openingEnd = home.indexOf(">", detailsStart);
    const detailsEnd = home.indexOf("</details>", position);
    expect(detailsStart).toBeGreaterThanOrEqual(0);
    expect(detailsEnd).toBeGreaterThan(position);
    expect(home.slice(detailsStart, openingEnd + 1)).not.toMatch(/\sopen(?:\s|=|>)/);
    expect(home.slice(position, detailsEnd)).toContain(
      "Validade do acesso offline após validação online",
    );
  });

  it("marks non-optional restore, finance type, and map package fields as required", () => {
    expect(home).toContain('required pattern="RESTAURAR"');
    expect(home).toMatch(/Tipo \*<\/span><select[^>]*required/);
    expect(offlineMaps).toMatch(/type="file" required/);
    expect(offlineMaps).toMatch(/type="checkbox" required/);
  });
});
