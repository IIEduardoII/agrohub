const isRemoteAiActive = () => typeof window !== "undefined"
  ? import.meta.env.VITE_AGROHUB_REMOTE_AI_ENABLED === "true"
  : typeof process !== "undefined" && process.env?.AGROHUB_REMOTE_AI_ENABLED === "true";

export const REMOTE_AI_ENABLED = isRemoteAiActive();
export const REMOTE_AI_DISABLED_MESSAGE = "Assistente de IA pausado para manter o custo do projeto em R$ 0,00.";
export const REMOTE_VISION_DISABLED_MESSAGE = "Análise por foto indisponível: IA remota pausada para manter o custo do projeto em R$ 0,00.";
