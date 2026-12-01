# Pendências ativas da Beta 0.1 local

A ordem e os critérios de saída estão no [plano de conclusão](PLANO_FASES.md). O [histórico de pendências](archive/PENDENCIAS-2026-11-18.md) guarda os registros anteriores para consulta; não é uma fila ativa.

## Próximos cenários executáveis

Esta lista não substitui a matriz: **os requisitos MUST ainda parciais continuam
no escopo da Beta**. Ela prioriza o cenário focal restante; depois deles, a próxima
fatia deve fechar uma lacuna específica das linhas MUST da matriz, sem repetir
evidência já aceita.

- [ ] **BETA-01 — RF-09/RF-12/RF-14, PWA instalada no Android.** Aparelho `[ID do aparelho omitido]` conectado, mas bloqueado (`showing=true`). Após desbloqueio físico: validar instalação, shell/talhões offline e sincronização única de vistoria/foto sintéticas após reabrir com PIN. Não abrir nem modificar registros reais; nunca pedir PIN no chat.

## Requisitos MUST ainda não encerrados

Não são tarefas de repetição: cada grupo aponta somente aos subcritérios ainda
sem evidência suficiente descritos na [matriz](MATRIZ_RASTREABILIDADE.md).

- [ ] **RF-01–02 — identidade e autorização:** completar QA integrado por perfis e a revisão residual de rotas, recuperação de workspace e combinações de estado/membership.
- [ ] **RF-03–07 e RF-16 — operação de campo:** fechar os critérios integrados pendentes de mapa/dados, produção, ocorrências/tarefas/manejos, fontes/unidades dos relatórios e formulários por perfil.
- [ ] **RF-08–12 — arquivos, fila e recuperação:** fechar Biblioteca/fallback offline, cobertura por perfil/estado, integração de backup/restauração e instalação nativa. O cenário de restauração individual da foto após reload passou; RF-10 continua parcial nos demais perfis/estados e na sincronização pós-restore. [Evidência](evidence/rf10-individual-photo-offline-restore-2026-11-19.md).
- [ ] **RF-14–15 — acessibilidade essencial e custo:** anúncio vocal do controle de foto passou via Orca; validar os fluxos essenciais restantes na matriz e manter custo adicional em R$ 0,00. Certificação formal WCAG integral não é gate da Beta, mas não elimina os critérios MUST de acessibilidade.

**Condicional, não bloqueia uso local:** RF-13 (SHOULD) teve respostas em
probes sintéticos; conta Free foi declarada pelo usuário, mas billing/cota não
foram inspecionados. Não fazer novas chamadas enquanto custo/cota forem
desconhecidos. Pacote de mapa real depende de região e licença compatível; a
fixture sintética não prova cobertura real.

Download de PDF offline, checkpoints sintéticos de restore e teclado/nome/foco
visual do input de foto foram concluídos e não devem ser repetidos. O [plano](PLANO_FASES.md)
é a fonte única da ordem; este arquivo detalha as dependências e os grupos de
requisitos ainda abertos.

## Resultados que já têm evidência

- **Tema do dispositivo.** Claro inicial, escolhas manuais legadas, atualização automática, persistência e teclado/contraste no menu verificados no Firefox. [Evidência](evidence/rf14-device-theme-2026-11-18.md).
- **Acessibilidade de formulários.** Orca e AT-SPI verificaram o erro de quantidade em Manejos, a validação nativa em Colheita e o foco no campo opcional de área. [Evidência](evidence/rf14-assistive-treatment-harvest-2026-11-18.md).
- **Manejos e tarefas por perfil.** Baixa e conclusão offline, PIN, CSV de operações e sincronização única confirmados. Administrador planeja, com baixa local anterior preservada fora do envio. [Evidência](evidence/rf05-worker-treatment-task-offline-2026-11-18.md).
- **Financeiro e Safras por perfil.** Administrador concedeu acesso financeiro e atribuiu talhão. CSV do funcionário manteve o recorte em cópia offline. Colheita offline com PIN, foco e teclado persistiu e sincronizou sem duplicação. [Evidência](evidence/rf04-rf07-worker-offline-2026-11-18.md).
- **Revogação de talhão.** Com dois rascunhos offline, só o talhão autorizado sincronizou. A exportação reaberta com PIN excluiu o revogado, e o rascunho preservado sincronizou uma vez após restabelecer o acesso. [Evidência RF-02/RF-09](evidence/rf02-worker-field-revocation-2026-11-18.md).
- **Compose e autenticação.** Cadastro de titular pela interface, confirmação no Mailpit, login, PIN e dashboard passaram no Compose oficial isolado em 18/11. A configuração padrão sem certificado, TLS opcional em loopback e persistência de mídia após parar e recriar containers também passaram; suíte 63/472, TypeScript e build Vite passaram. [Evidência](evidence/g10-compose-persistence-2026-11-18.md).
- **Mapa, campo e dados.** GeoJSON por teclado, antimeridiano, MBTiles sintético, operações offline representativas, upload de foto e reenvio idempotente foram exercitados. Download nativo de PDF pela Biblioteca passou com o servidor de QA parado, e o SHA-256 conferiu. [Log de execução](EXECUTION_LOG.md).
- **Relatórios e recuperação.** Os quatro CSVs autenticados, receita por hectare, importação de saldo negativo como número, backup e restore em fixture têm evidência prévia. [Evidências](EVIDENCE.md).
- **Distribuição local.** Build Docker sem cache passou com download de dependências públicas e o runtime passou isolado sem rede. Build do zero sem rede e sem dependências presentes fica fora da fila de aceite local.

## Itens condicionais e escopo posterior

- **IA remota e Antigravity (RF-13 SHOULD).** Em 19/11, texto e visão responderam a probes sintéticos usando a cota Free declarada pelo usuário; não houve PII nem conteúdo real. Billing não foi inspecionado. A integração da ponte continua pausada. Se o PWA ainda mostrar o shell antigo, reabrir/recarregar a aba e seguir o [handoff](handoffs/rf13-pwa-ai-status-refresh.md). Não adicionar método de pagamento, comprar créditos nem habilitar billing. [Evidência](evidence/rf13-local-ai-config-2026-11-19.md).
- **Pacote cartográfico real.** Depende da região e de fonte licenciada compatível com offline e custo zero. A Beta local conserva polígonos e suporta pacote offline. A fixture sintética comprova a integração, sem alegar cobertura real. [Pesquisa de mapas](MAPA_OFFLINE_RESEARCH.md).
- **Operação com dados existentes.** Qualquer atualização ou rollback que possa afetar o volume histórico depende de backup de banco e mídia verificado e decisão operacional. A homologação usa banco e arquivos sintéticos.
- **Entrega posterior.** APK assinado, publicação externa, migração/importação de dados reais, certificação formal WCAG integral, revisão jurídica para distribuição e novas metas numéricas de desempenho ficam fora da fila da Beta local. Os requisitos MUST de acessibilidade dos fluxos essenciais e os avisos de licença dos artefatos locais continuam aplicáveis.
