import { describe, expect, it } from "vitest";
import { sanitizeAgroMessages, sanitizeAgroPromptText } from "./pii-sanitizer";

describe("pii-sanitizer", () => {
  it("sanitizes email addresses", () => {
    const text = "Contate o agrônomo joao.silva@fazenda.com.br ou suporte@agro.org para verificar a praga.";
    expect(sanitizeAgroPromptText(text)).toBe(
      "Contate o agrônomo [EMAIL_REMOVIDO] ou [EMAIL_REMOVIDO] para verificar a praga."
    );
  });

  it("sanitizes CPF and CNPJ", () => {
    const text = "Produtor CPF 123.456.789-00 e cooperativa 12.345.678/0001-99";
    expect(sanitizeAgroPromptText(text)).toBe(
      "Produtor CPF [DOCUMENTO_REMOVIDO] e cooperativa [DOCUMENTO_REMOVIDO]"
    );
  });

  it("sanitizes phone numbers", () => {
    const text = "Ligar para (19) 99876-5432 ou 11 98888-1234 sobre a ferrugem";
    expect(sanitizeAgroPromptText(text)).toBe(
      "Ligar para [TELEFONE_REMOVIDO] ou [TELEFONE_REMOVIDO] sobre a ferrugem"
    );
  });

  it("sanitizes GPS coordinates", () => {
    const text = "Talhão localizado em -22.12345, -47.65432 apresentando manchas";
    expect(sanitizeAgroPromptText(text)).toBe(
      "Talhão localizado em [COORDENADA_REMOVIDA] apresentando manchas"
    );
  });

  it("sanitizes money values", () => {
    const text = "Custo do fungicida foi R$ 1500,00 ou BRL 200";
    expect(sanitizeAgroPromptText(text)).toBe(
      "Custo do fungicida foi [VALOR_REMOVIDO] ou [VALOR_REMOVIDO]"
    );
  });

  it("sanitizes PII in user messages and prior assistant replies before re-sending history", () => {
    const messages = [
      { role: "user" as const, content: "Meu e-mail é produtor@terra.com e achei lagartas no milho." },
      { role: "assistant" as const, content: "Sugestão Técnica Consultiva: contate produtor@terra.com e verifique o nível de dano." },
    ];
    const sanitized = sanitizeAgroMessages(messages);
    expect(sanitized[0].content).toBe("Meu e-mail é [EMAIL_REMOVIDO] e achei lagartas no milho.");
    expect(sanitized[1].content).toBe("Sugestão Técnica Consultiva: contate [EMAIL_REMOVIDO] e verifique o nível de dano.");
  });
});
