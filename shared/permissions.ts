export const AGRO_CAPABILITIES = [
  "farms.read", "farms.create", "farms.update",
  "fields.read", "fields.create", "fields.update",
  "occurrences.read", "occurrences.create", "occurrences.resolve",
  "treatments.read", "treatments.plan", "treatments.execute",
  "seasons.read", "seasons.create", "seasons.update", "harvests.read", "harvests.create", "harvests.update",
  "tasks.read", "tasks.create", "tasks.update",
  "finance.read", "finance.create", "finance.update",
  "team.manage", "library.read", "library.create", "reports.read", "assistant.use",
] as const;

export type AgroCapability = typeof AGRO_CAPABILITIES[number];

export const DEFAULT_USER_CAPABILITIES: readonly AgroCapability[] = [
  "farms.read",
  "fields.read", "occurrences.read", "occurrences.create", "treatments.read", "treatments.execute",
  "seasons.read", "harvests.read", "harvests.create", "tasks.read", "tasks.update", "library.read", "library.create", "reports.read", "assistant.use",
];

export const AGRO_CAPABILITY_LABELS: Record<AgroCapability, string> = {
  "farms.read": "Consultar fazendas autorizadas",
  "farms.create": "Cadastrar fazendas",
  "farms.update": "Editar fazendas",
  "fields.read": "Consultar talhões atribuídos",
  "fields.create": "Criar talhões",
  "fields.update": "Editar perímetros de talhões atribuídos",
  "occurrences.read": "Consultar ocorrências atribuídas",
  "occurrences.create": "Registrar ocorrências",
  "occurrences.resolve": "Encerrar ocorrências",
  "treatments.read": "Consultar manejos atribuídos",
  "treatments.plan": "Planejar manejos",
  "treatments.execute": "Registrar execução de manejo",
  "seasons.read": "Consultar safras atribuídas",
  "seasons.create": "Criar safras",
  "seasons.update": "Editar e encerrar safras",
  "harvests.read": "Consultar colheitas atribuídas",
  "harvests.create": "Registrar colheitas",
  "harvests.update": "Editar registros de colheita",
  "tasks.read": "Consultar tarefas atribuídas",
  "tasks.create": "Criar e atribuir tarefas",
  "tasks.update": "Atualizar status de tarefas",
  "finance.read": "Consultar financeiro",
  "finance.create": "Criar lançamentos financeiros",
  "finance.update": "Editar e estornar lançamentos financeiros",
  "team.manage": "Administrar equipe e permissões",
  "library.read": "Consultar biblioteca visual",
  "library.create": "Adicionar referências",
  "reports.read": "Consultar relatórios",
  "assistant.use": "Usar assistente técnico",
};
