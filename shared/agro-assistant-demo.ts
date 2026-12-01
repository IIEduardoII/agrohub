/** Deterministic, local-only response used by the explicitly labeled demo mode. */
export function getDemoAgroAssistantResponse(): string {
  return [
    "Sugestão Técnica Consultiva — DEMONSTRAÇÃO LOCAL.",
    "Esta resposta é sintética, igual em cada demonstração e não avalia uma lavoura real.",
    "Para explorar o fluxo, registre cultura, estádio, sintomas observados e sua distribuição no talhão. Confirme qualquer decisão de manejo com o profissional responsável.",
    "Nenhuma mensagem foi enviada pela internet.",
  ].join(" ");
}
