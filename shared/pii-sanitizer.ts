/**
 * Sanitizador de PII (Informações de Identificação Pessoal) e dados sensíveis
 * para chamadas de IA consultiva de agronomia.
 *
 * Remove/mascara formatos reconhecíveis de:
 * - E-mails
 * - CPFs e CNPJs
 * - Telefones / Celulares brasileiros
 * - Coordenadas de GPS / Latitude e Longitude exatas
 * - Menções de moeda/valores financeiros explícitos (R$ ou BRL)
 */

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const CPF_CNPJ_REGEX = /\b(?:\d{3}\.?\d{3}\.?\d{3}-?\d{2}|\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})\b/g;
const PHONE_REGEX = /(?:\+?55\s?)?(?:\(?\d{2}\)?\s?)?(?:9?\d{4}[-\s]?\d{4})\b/g;
const MONEY_REGEX = /(?:R\$\s?|BRL\s?)\d+(?:[.,]\d{2})?/gi;
const GPS_COORD_REGEX = /[-+]?(?:[1-8]?\d(?:\.\d+)?|90(?:\.0+)?),\s*[-+]?(?:180(?:\.0+)?|(?:1[0-7]\d|\d{1,2})(?:\.\d+)?)/g;

export function sanitizeAgroPromptText(input: string): string {
  if (!input || typeof input !== "string") return "";

  return input
    .replace(EMAIL_REGEX, "[EMAIL_REMOVIDO]")
    .replace(CPF_CNPJ_REGEX, "[DOCUMENTO_REMOVIDO]")
    .replace(PHONE_REGEX, "[TELEFONE_REMOVIDO]")
    .replace(MONEY_REGEX, "[VALOR_REMOVIDO]")
    .replace(GPS_COORD_REGEX, "[COORDENADA_REMOVIDA]");
}

export function sanitizeAgroMessages(
  messages: { role: "user" | "assistant"; content: string }[]
): { role: "user" | "assistant"; content: string }[] {
  return messages.map(msg => ({
    role: msg.role,
    content: sanitizeAgroPromptText(msg.content),
  }));
}
