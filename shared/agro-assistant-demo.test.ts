import { describe, expect, it } from "vitest";
import { getDemoAgroAssistantResponse } from "./agro-assistant-demo";

describe("local AgroHub assistant demo", () => {
  it("returns a stable synthetic consultative response without reflecting user content", () => {
    const first = getDemoAgroAssistantResponse();
    const second = getDemoAgroAssistantResponse();

    expect(first).toBe(second);
    expect(first).toContain("Sugestão Técnica Consultiva");
    expect(first).toContain("DEMONSTRAÇÃO LOCAL");
    expect(first).toContain("não avalia uma lavoura real");
    expect(first).toContain("Nenhuma mensagem foi enviada pela internet");
  });
});
