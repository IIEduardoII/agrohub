import { lstatSync, readFileSync } from "node:fs";
import { REMOTE_AI_DISABLED_MESSAGE } from "../shared/ai-policy";
import {
  sanitizeAgroMessages,
  sanitizeAgroPromptText,
} from "../shared/pii-sanitizer";

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const TEXT_MODEL = process.env.GROQ_TEXT_MODEL || "openai/gpt-oss-20b";
const VISION_MODEL = process.env.GROQ_VISION_MODEL || "qwen/qwen3.8-27b";
const CAPACITY_RETRIES = 2;
const MAX_RETRY_DELAY_MS = 10_000;
const quotaPausedFeatures = new Set<"text" | "vision">();

export class AiUnavailableError extends Error {}

function remoteAiEnabled() {
  return process.env.AGROHUB_REMOTE_AI_ENABLED === "true";
}

function configuredGroqApiKey() {
  const secretPath = process.env.GROQ_API_KEY_FILE;
  if (secretPath) {
    try {
      const metadata = lstatSync(secretPath);
      if (
        !metadata.isFile() ||
        metadata.size > 4096 ||
        (metadata.mode & 0o777) !== 0o600
      ) {
        throw new AiUnavailableError(
          "O arquivo da chave Groq precisa ser regular, menor que 4 KiB e estar no modo 0600."
        );
      }
      const secret = readFileSync(secretPath, "utf8").trim();
      if (/^gsk_[A-Za-z0-9_-]+$/.test(secret)) return secret;
      const labeledSecret = secret.match(
        /^([A-Za-z][A-Za-z0-9 _.:-]{0,39})\s*[:=]\s*(gsk_[A-Za-z0-9_-]+)$/
      );
      const labelWords =
        labeledSecret?.[1].toLowerCase().split(/[^a-z0-9]+/) ?? [];
      return labelWords.some(
        word => word === "groq" || word === "api" || word === "key"
      )
        ? (labeledSecret?.[2] ?? "")
        : "";
    } catch (error) {
      if (error instanceof AiUnavailableError) throw error;
      return "";
    }
  }
  const environmentKey = process.env.GROQ_API_KEY?.trim();
  if (!environmentKey) return "";
  return environmentKey;
}

export function getAgroAiStatus() {
  const enabled = remoteAiEnabled();
  let secretConfigured = false;
  try {
    secretConfigured = Boolean(configuredGroqApiKey());
  } catch {
    secretConfigured = false;
  }
  const textUnavailableReason = !enabled
    ? REMOTE_AI_DISABLED_MESSAGE
    : !secretConfigured
      ? "Assistente de texto indisponível: credencial Groq não configurada."
      : quotaPausedFeatures.has("text")
        ? "Assistente de texto indisponível após HTTP 429; novas chamadas foram pausadas."
        : null;
  const visionUnavailableReason = !enabled
    ? "Análise por foto indisponível: IA remota desativada."
    : !secretConfigured
      ? "Análise por foto indisponível: credencial Groq não configurada."
      : quotaPausedFeatures.has("vision")
        ? "Análise por foto indisponível após HTTP 429; novas imagens foram pausadas."
        : null;

  return {
    enabled,
    secretConfigured,
    textAvailable: textUnavailableReason === null,
    visionAvailable: visionUnavailableReason === null,
    textUnavailableReason,
    visionUnavailableReason,
    provider: "Groq" as const,
    textModel: TEXT_MODEL,
    visionModel: VISION_MODEL,
    providerReachability: "not-checked" as const,
  };
}

function retryAfterMs(value: string | null) {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const dateMs = Date.parse(value);
  return Number.isNaN(dateMs) ? 0 : Math.max(0, dateMs - Date.now());
}

function wait(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function groqCompletion(
  body: Record<string, unknown>,
  model: string,
  feature: "text" | "vision"
) {
  if (!remoteAiEnabled())
    throw new AiUnavailableError(REMOTE_AI_DISABLED_MESSAGE);
  if (quotaPausedFeatures.has(feature)) {
    throw new AiUnavailableError(
      feature === "vision"
        ? "Análise por foto indisponível após HTTP 429; novas imagens foram pausadas."
        : "Assistente de texto indisponível após HTTP 429; novas chamadas foram pausadas."
    );
  }
  const key = configuredGroqApiKey();
  if (!key)
    throw new AiUnavailableError(
      "Assistente ainda não configurado: forneça um arquivo-segredo Groq protegido ao servidor."
    );
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ...body, model }),
      signal: AbortSignal.timeout(55_000),
    });
    if (response.status === 503) {
      await response.text().catch(() => "");
      if (attempt < CAPACITY_RETRIES) {
        const exponentialDelay = 1000 * 2 ** attempt;
        const requestedDelay = retryAfterMs(
          response.headers.get("retry-after")
        );
        const delay = Math.min(
          MAX_RETRY_DELAY_MS,
          Math.max(exponentialDelay, requestedDelay)
        );
        await wait(
          Math.min(
            MAX_RETRY_DELAY_MS,
            Math.round(delay * (0.8 + Math.random() * 0.4))
          )
        );
        continue;
      }
      throw new AiUnavailableError(
        "A Groq está temporariamente sobrecarregada. Tente analisar novamente em alguns instantes."
      );
    }
    if (response.status === 429) {
      quotaPausedFeatures.add(feature);
      await response.text().catch(() => "");
      throw new AiUnavailableError(
        feature === "vision"
          ? "Análise por foto indisponível após HTTP 429; novas imagens foram pausadas."
          : "Assistente de texto indisponível após HTTP 429; novas chamadas foram pausadas."
      );
    }
    if (!response.ok) {
      const message = await response.text().catch(() => "");
      const error = new Error(
        `Groq HTTP ${response.status}: ${message.slice(0, 300)}`
      ) as Error & { status: number };
      error.status = response.status;
      throw error;
    }
    const data = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new Error("A IA não retornou conteúdo utilizável.");
    return content;
  }
}

export async function askAgroAssistant(
  messages: { role: "user" | "assistant"; content: string }[]
) {
  const sanitizedMessages = sanitizeAgroMessages(messages);
  return groqCompletion(
    {
      temperature: 0.25,
      max_tokens: 900,
      messages: [
        {
          role: "system",
          content:
            "Você é um assistente técnico de agronomia especializado em Manejo Integrado de Doenças e Pragas no Brasil. Dê recomendações iniciais prudentes, explicite incertezas e priorize manejo integrado. Toda resposta deve iniciar com a etiqueta 'Sugestão Técnica Consultiva'. Não prescreva aplicação química de alto risco sem validação de profissional agrônomo responsável. Não invente rótulos, doses ou registro de produtos.",
        },
        ...sanitizedMessages.slice(-12),
      ],
    },
    TEXT_MODEL,
    "text"
  );
}

export async function diagnoseAgroImage(imageDataUrl: string, context: string) {
  const sanitizedContext = sanitizeAgroPromptText(context || "");
  return groqCompletion(
    {
      temperature: 0.2,
      max_tokens: 900,
      messages: [
        {
          role: "system",
          content:
            "Você é um assistente de fitopatologia para triagem por imagem. Liste hipóteses prováveis com nível de incerteza e observações visuais, sugira verificações e medidas de manejo integrado. Toda resposta deve iniciar com 'Sugestão Técnica Consultiva'. Não substitua diagnóstico presencial nem prescreva aplicação química de alto risco sem validação de agrônomo responsável.",
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `Analise esta foto de ocorrência fitossanitária. Contexto informado: ${sanitizedContext || "não informado"}. Descreva os sinais observáveis e forneça hipóteses, não um diagnóstico definitivo.`,
            },
            {
              type: "image_url",
              image_url: { url: imageDataUrl, detail: "auto" },
            },
          ],
        },
      ],
    },
    VISION_MODEL,
    "vision"
  );
}
