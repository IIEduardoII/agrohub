# Decisões arquiteturais

Atualizado em 15/11/2026. Decisões restritas à Beta local; documentos de migração cloud existentes permanecem como histórico e não autorizam ações externas nesta etapa.

## ADR-001 — Preservar a stack local existente

- **Status:** DEFINIDO
- **Contexto:** o checkout tem aplicação funcional em TypeScript/React 19/Vite, Express/tRPC, Drizzle com SQLite, IndexedDB, Leaflet e Docker Compose. Typecheck, 20 testes e build passaram nesta inspeção.
- **Decisão:** evoluir essa stack em fatias, sem recomeçar ou trocar persistência. SQLite persiste em volume Docker; IndexedDB mantém operações de campo offline.
- **Alternativas:** scaffold Next.js/Postgres/PostGIS; migração imediata para Supabase. Rejeitadas para a Beta local porque duplicariam a implementação e introduziriam migração/serviços fora do escopo.
- **Consequências:** adaptar o schema SQLite com migrations reversíveis e adicionar `workspace_id` antes de afirmar multi-tenancy. Contratos de persistência devem evitar dependência de SDK cloud.
- **Fontes/evidência:** arquivos locais `package.json`, `drizzle/schema.ts`, `client/src/lib/agrohub-data.ts`, `docker-compose.yml`; versões observadas no checkout, 10/11/2026. Não foi feita pesquisa externa nesta decisão.

## ADR-002 — Não usar integrações externas na Beta

- **Status:** DEFINIDO
- **Decisão:** manter IA e cloud desligadas para esta execução; não enviar dados ou fotos, não publicar, não alterar projetos remotos e não pressupor custo zero de provedores sem prova atual.
- **Consequências:** testar comportamento de indisponibilidade localmente; qualquer recurso essencial precisa funcionar sem IA, mapas externos ou serviço de e-mail remoto. Mailpit pode ser avaliado apenas como serviço local se necessário.

## ADR-003 — Escopo de autorização e workspace

- **Status:** IMPLEMENTADO PARCIALMENTE
- **Decisão:** workspace local explícito associado a usuários e fazendas; cada registro de domínio carrega `workspace_id` e conserva seu `farm_id`/`field_id`. Para dados preexistentes, cada fazenda passa a ser um workspace inicial e os vínculos são preenchidos por migração; novos writes antigos são completados por triggers compatíveis.
- **Autorização:** tRPC verifica que o workspace do usuário autenticado coincide com o workspace da fazenda antes de executar rotas protegidas. Rotas existentes continuam filtrando por fazenda e talhão. A API `workspace.current` lista as fazendas daquele workspace.
- **Fazendas no workspace:** proprietário/administrador podem criar e selecionar fazendas. A pessoa operacional só lista/seleciona fazendas em que tem talhões atribuídos. O cliente separa IndexedDB por usuário/fazenda e mantém o namespace legado da fazenda inicial.
- **Memberships:** migration 0006 adiciona papel e fazenda padrão por par usuário/workspace e fazenda ativa na sessão. Membership atual determina papel; troca de espaço atualiza a sessão. Rotas permitem criar workspace e associar conta existente.
- **Limite:** remoção de membership, convites e revisão completa das rotas pendem. Arquivamento de fazendas foi implementado na ADR-009; confirmação de e-mail local na ADR-008. Não declarar ciclo multi-fazenda completo.
- **Migração:** migrations `0005_great_bastion.sql` e `0006_next_ultimatum.sql`; downgrade 0006 preserva contas, workspaces, fazendas e registros. Backup verificado antes da aplicação.
- **Validação:** testes sintéticos executam upgrade/backfill/triggers/downgrade, papéis diferentes em workspaces e troca de sessão; contagens persistentes preservadas e health local OK.

## ADR-004 — Valores financeiros em centavos

- **Status:** DEFINIDO para a primeira fatia financeira
- **Decisão:** armazenar `amount_cents` como inteiro SQLite; agregar receitas, despesas, saldo e valores em aberto com aritmética inteira.
- **Isolamento:** tabela `agrohub_finance_entries` exige `farm_id`; `field_id` é opcional e validado contra a fazenda do usuário. Rotas exigem Proprietário/Administrador e são idempotentes por UUID; escrita e evento de auditoria compartilham transação.
- **Migração:** `drizzle/0001_regular_raza.sql`. Aplicação pelo migrador é aditiva. Rollback manual está em `drizzle/0001_regular_raza.down.sql`, remove os registros financeiros; antes, exporte/valide backup e interrompa a app. Não executar rollback sem autorização específica.
- **Limite atual:** workspace, vínculo financeiro à safra e edição/estorno dos lançamentos ainda não existem. A produtividade aparece somente quando há área efetivamente colhida medida.

## ADR-005 — Produtividade baseada em área medida

- **Status:** DEFINIDO para a primeira fatia de produção
- **Decisão:** registrar cada safra por talhão; cada colheita armazena quantidade em kg e opcionalmente a área efetivamente colhida em hectares. Calcular produtividade como kg totais / hectares medidos; se algum registro da soma não tiver área medida, apresentar `—` em vez de inferir que toda a área do talhão foi colhida.
- **Isolamento e integridade:** API valida o talhão e a safra dentro da fazenda, respeita atribuições de campo, rejeita data fora do período e grava auditoria na transação. UUID estável torna repetição idempotente e conteúdo divergente retorna conflito.
- **Migração:** `drizzle/0002_reflective_network.sql`; rollback manual destrutivo em `drizzle/0002_reflective_network.down.sql`. Fazer backup verificado antes de rollback.
- **Consequências:** não permite comparar culturas/unidades diferentes sem normalização futura; conversões para sacas, umidade e outras unidades ficam pendentes.

## ADR-006 — Tarefas atribuídas por talhão

- **Status:** DEFINIDO para a primeira fatia de tarefas
- **Decisão:** tarefa pertence à fazenda e talhão, possui criador, responsável opcional, prazo opcional e estado `open`, `in_progress` ou `completed`. Proprietário/administrador podem criar/atribuir e gerenciar estados; funcionário só lista e muda o estado de tarefas atribuídas em talhões liberados. Funcionário não reabre tarefas concluídas.
- **Segurança e repetição:** API valida fazenda, talhão, pessoa ativa, atribuição e papel; UUID da criação é idempotente; alteração de estado é idempotente e auditoria é transacional.
- **Migração:** `drizzle/0003_swift_tenebrous.sql`; rollback manual destrutivo em `drizzle/0003_swift_tenebrous.down.sql`. Backup verificado antes de aplicar/remover schema.
- **Limite:** edição de título/descrição, recorrência, anexos e lixeira ficam para fase posterior.

## ADR-007 — Capacidades editáveis para contas locais

- **Status:** IMPLEMENTADO PARCIALMENTE
- **Decisão:** autorização local combina papel, capacidade e atribuição de talhão. `owner` mantém acesso integral; `admin` e `user` partem de padrões compatíveis com os papéis atuais; substituições explícitas permitem conceder ou retirar capacidades e a negação explícita prevalece sobre o padrão. Alterações são transacionais e auditadas.
- **Limite de gestão:** somente `owner` e `admin` acessam APIs de equipe; administradores só alteram usuários operacionais. Uma concessão de `team.manage` não eleva papel nem concede administração.
- **Escopo de dados:** contas operacionais com capacidade financeira continuam restritas a registros ligados a talhões atribuídos; lançamentos sem talhão e registros de talhão não atribuído são negados.
- **Migração:** `drizzle/0004_ancient_apocalypse.sql` cria a tabela de substituições e índices; `drizzle/0004_ancient_apocalypse.down.sql` remove a tabela e todas as substituições. Backup verificado do banco e mídia foi criado antes da aplicação.
- **Validação:** suíte Docker descartável 45/45, TypeScript e build passaram; detalhes em `EVIDENCE.md`. Revisão foi autorrevisão.

## ADR-008 — Confirmação local de endereço de e-mail

- **Status:** IMPLEMENTADO PARCIALMENTE
- **Decisão:** no ambiente Compose, SMTP aponta para Mailpit local; não há envio para provedores externos. Cadastro de proprietário ou membro fica pendente até confirmação. O token aleatório é persistido somente como SHA-256, expira em 24 horas e é consumido uma única vez; o link carrega o token no fragmento da URL para não enviá-lo no request HTTP. Reenvio tem cooldown.
- **Compatibilidade:** usuários já ativos recebem `email_verified_at` preenchido pela migration 0007, sem trocar senha, sessão ou dados. Contas novas da equipe exigem confirmação antes do login/acesso.
- **Operação e rollback:** Mailpit expõe UI apenas em `127.0.0.1:8025`; SMTP interno na rede Compose. `drizzle/0007_broken_purifiers.down.sql` é manual e remove campos/índices de confirmação; criar e validar backup antes de qualquer downgrade. A migration foi aplicada após backup banco+mídia validado.
- **Validação:** build Docker, typecheck e Vitest 45/45; smoke HTTP com banco isolado recebeu a mensagem via Mailpit, confirmou bootstrap do proprietário e recusou replay. Migration aplicada ao volume principal preservando contagens e health. Email visual em browser não foi validado nesta fatia.

## ADR-009 — Arquivamento reversível de fazendas

- **Status:** IMPLEMENTADO
- **Decisão:** arquivar é soft-delete por `archived_at`; não remove fazenda, talhões, ocorrências, finanças ou auditoria. Fazendas arquivadas saem dos seletores e ficam visíveis para gestores com `farms.update`; podem ser restauradas.
- **Acesso:** não se arquiva a última fazenda ativa. Memberships com fazenda padrão arquivada e sessões ainda apontadas para ela mudam para uma fazenda ativa acessível. Para usuário operacional, o destino exige talhão atribuído. Se qualquer membro/session afetado não tiver destino válido, a transação é recusada sem alterações.
- **Autorização/auditoria:** owner/admin com `farms.update`; acesso a fazenda arquivada é negado no middleware. Arquivar/restaurar gera audit event. Migration `0008_chilly_the_captain.sql`, downgrade manual `0008_chilly_the_captain.down.sql` remove somente a coluna; backup verificado antes da aplicação.
- **Validação:** Vitest Docker 45/45, TypeScript/build OK; teste verifica recusa por falta de destino, movimentação de membership/sessão, histórico preservado, restore e bloqueio da última fazenda. Migration aplicada no volume ativo com integrity/FK e health OK.

## ADR-010 — Edição concorrente de safras e colheitas

- **Status:** IMPLEMENTADO PARCIALMENTE
- **Decisão:** safras podem ser editadas/encerradas e colheitas editadas. `updated_at` define versão monotônica; atualização exige versão-base e UUID de mutação. Repetição só é idempotente quando autor e payload coincidem com o evento de auditoria; reuso do UUID com conteúdo diferente retorna conflito mesmo se a versão-base enviada for atual ou antiga.
- **Offline:** alterações ficam no IndexedDB com operação/UUID estáveis e são enviadas ao reconectar. Em conflito, IndexedDB mantém a cópia local e busca a versão atual do servidor; pessoa escolhe usar servidor ou reaplicar local sobre a versão-base atual. Novas colheitas são bloqueadas em safras encerradas; o período da safra deve conter as colheitas já registradas.
- **Auditoria/migration:** antes/depois e mutation ID ficam no evento auditável. Migration `0009_high_silverclaw.sql` adiciona versão e faz backfill de `created_at`; downgrade manual remove apenas `updated_at`. Backup banco+mídia validado antes de aplicação.
- **Validação:** Docker typecheck + Vitest 45/45; testes cobrem edição, replay, conflito concorrente, data final incompatível, encerramento e negação de papel. Migration aplicada em SQLite persistente com integrity/FK OK. Fluxo offline visual não foi exercitado em browser nesta tranche.


## ADR-011 — Edição/estorno financeiro e vínculo a safra (11/11/2026)

- Edição usa `updated_at` como versão-base e mutation ID estável; alteração concorrente não sobrescreve silenciosamente, e cliente mantém as duas versões para decisão explícita.
- Estorno é lógico: `voided_at` e motivo ficam na linha, auditoria registra antes/depois, linha permanece consultável e totais excluem estornados. Registro estornado não pode ser editado nem estornado por uma nova mutação.
- `season_id` opcional deve apontar para safra da mesma fazenda e do mesmo talhão; ao vincular, o formulário ajusta o talhão. Filtros financeiros operam sobre dados carregados para tipo, datas, talhão e safra.
- Migration 0010 backfilla `updated_at` financeiro de `created_at`; backup validado antes de aplicar. Downgrade manual mantém lançamentos, mas remove metadados/vínculo novos.
- Limite: modo cloud não dá suporte ao financeiro; browser offline não foi exercitado visualmente. Evidências em `docs/EVIDENCE.md`.

## ADR-012 — Convites de membership e remoção por workspace (11/11/2026)

- **Status:** IMPLEMENTADO
- Convites usam token aleatório de uso único; somente SHA-256 fica persistido. Vencem em sete dias, reenvio rotaciona token com cooldown e revogação apaga o hash. O link leva token no fragmento para reduzir exposição em logs HTTP; a pessoa convidada define a própria senha.
- Aceite verifica convite/fazenda e inexistência de conta com mesmo e-mail dentro de transação, confirma o email por posse do convite, cria membership/sessão e audita. Convites são enviados exclusivamente pelo Mailpit no ambiente local.
- Remoção é por membership: nunca remove associação de proprietário nem a própria; revoga sessões, atribuições e permissões do workspace removido, mantém dados de negócio e demais memberships. Se não sobra workspace, desativa a conta e invalida todas as sessões.
- Migration 0011 adiciona a tabela/índices; rollback manual remove só objetos da migration. Backup banco+mídia validado antes de aplicar; 49/49 testes Docker, integrity/FK e health local passaram.
- Limite: mailer usa stub nos testes dessa tranche e a interface de convite não foi inspecionada visualmente. Transferência de titularidade foi adicionada na migration 0016; a inspeção visual autenticada do novo formulário ainda está pendente.

## ADR-013 — Edição e recorrência de tarefas (11/11/2026)

- **Status:** IMPLEMENTADO
- Gestores editam uma ocorrência por vez; mutation UUID e `updated_at` garantem replay idempotente e recusam gravação concorrente. Operadores só alteram o status das tarefas que lhes foram atribuídas em talhões acessíveis; não reabrem tarefa concluída.
- Recorrência é materializada em tarefas independentes com IDs estáveis, grupo/índice, regra e âncora inicial. Regras diárias, semanais, quinzenais e mensais aceitam 2–52 ocorrências em horizonte máximo de 365 dias; recorrência mensal preserva o dia-âncora em meses curtos.
- Migrations 0012–0013 adicionam metadados e unicidade parcial por grupo/índice. Downgrade testado em banco descartável preserva as tarefas e remove só os metadados. Backup banco+mídia verificado antes da aplicação; 54/54 testes Docker, health e integridade/FK passaram.
- Limite: fluxo visual/offline não foi exercitado no browser; revisão é autorrevisão. Próxima fatia: lixeira recuperável de 30 dias.

## ADR-014 — Lixeira de 30 dias (11/11/2026, em andamento)

- Registros de domínio recebem `deleted_at`; exclusão é lógica, auditada e preserva os vínculos durante o prazo. A lista e a restauração respeitam o workspace/fazenda e a capability de cada tipo. O servidor recusa restauração quando completa 30 dias.
- A consulta à lixeira executa purge expirado, primeiro em registros folha e arquivos; não remove talhões/safras enquanto dependências ainda existirem. Auditoria e entidades de identidade/acesso são preservadas fora da lixeira de negócio.
- Migration 0014 é aditiva e tem down migration manual; backup validado antes de aplicar. Ainda faltam ações de UI nos outros módulos, exclusões offline, testes completos de dependências/mídia e revisão visual. A decisão permanece parcial.

## ADR-015 — IA remota desativada até prova de custo zero (11/11/2026)

- A presença de `GROQ_API_KEY` não comprova plano sem cobrança nem overages desligados. A integração fica desativada no servidor e na UI por política compartilhada; texto e imagem não são enviados, mesmo que o `.env` local contenha uma chave.
- Reativação depende de verificar independentemente o tier, cobrança e comportamento após esgotar cota, mantendo custo total em R$ 0,00. Até lá, a interface informa indisponibilidade; dados locais continuam funcionando.
- Testes com chave sintética provam que chat e visão não chamam `fetch`; teste não usa nem lê credencial real.
- Estado: IMPLEMENTADO; revisão da elegibilidade gratuita/sem overage permanece NÃO VERIFICADA.

### Atualização 17/11/2026 — preparação sem ativação
- O gate agora exige `AGROHUB_REMOTE_AI_ENABLED=true` no servidor e `VITE_AGROHUB_REMOTE_AI_ENABLED=true` no build do cliente; presença da chave nunca habilita a IA implicitamente. Ambos permanecem `false` por padrão.
- Compose aceita a chave por arquivo-segredo fora do repositório. O servidor recusa arquivos não regulares, maiores que 4 KiB, com symlink ou permissões de grupo/outros; não registra caminho nem valor. A chave não foi lida nem enviada nesta tranche.
- O texto do usuário e o histórico anterior do assistente passam pelo mascaramento de e-mail, CPF/CNPJ, telefone, valores e coordenadas reconhecíveis. A recomposição da foto remove metadados do arquivo, mas não anonimiza texto/identificadores visíveis nos pixels; a interface informa isso antes da análise.
- **IA permanece desativada** até confirmar caminho correto do arquivo e tier sem cobrança. As páginas de modelo da Groq exibem preço por token no Developer tier; a elegibilidade/tier da conta desta chave não foi verificada. Não houve chamada externa.

## ADR-010 — Relatórios locais de produção e operações (11/11/2026)
- Produção é filtrada pela data registrada da colheita e agrupada por safra somente quando a safra pertence ao mesmo talhão; vínculo inválido cai para o nível do talhão e é contado. Produtividade usa a soma das áreas efetivamente colhidas e não é calculada quando qualquer registro do grupo não tem área medida. Área cadastral não substitui área colhida.
- Tarefas são filtradas pelo prazo e exibem o estado atual; não se infere quando foram concluídas porque o modelo não possui `completed_at`. Manejos planejados usam o prazo e os executados usam a data de execução. A interface/export explicita essas referências temporais.
- CSVs operacionais não incluem identificadores de usuários. Os relatórios consomem o estado local/provider já carregado; não acrescentam sincronização nem chamada externa.

## ADR-016 — Rateio opcional de despesas gerais no relatório (11/11/2026)
- O relatório financeiro mantém “Excluir do relatório” como padrão. A opção “Ratear proporcionalmente à área cadastrada” distribui somente despesas sem vínculo explícito (fieldId nulo) pelos talhões atuais; receitas sem talhão e vínculos antigos quebrados continuam excluídos do cálculo.
- A distribuição usa centavos inteiros e maiores restos com desempate pelo ID do talhão, preservando exatamente o valor total. Se uma área não for válida/positiva, nenhuma despesa geral do período é distribuída. Valores aparecem como rateio separado e total de despesas; o saldo continua receita menos despesa.
- É uma estimativa apenas de apresentação, local e reversível; não altera lançamento, armazenamento, API ou banco. Autorrevisão; 14 testes focados, suíte offline, browser demo e integridade SQLite passaram.

## ADR-017 — Notices de terceiros gerados por ambiente de build (11/11/2026)
- Gerar a lista após Vite a partir do grafo de produção realmente instalado no ambiente de build, copiando os textos de licença/notices encontrados nos pacotes e marcando ausências explicitamente. Isso evita incluir um fechamento de host residual diferente da imagem limpa.
- Os avisos ficam em dist/public/THIRD_PARTY_NOTICES.txt para Web e assets Capacitor. A saída não atesta cobertura exata do APK nem conformidade; os pacotes sem texto, licenças alternativas e titular da licença própria continuam pendentes.

## ADR-018 — Identidade imutável do proprietário da instalação (13/11/2026)

- Papéis `owner/admin/user` pertencem ao membership selecionado no workspace e não identificam a propriedade global da instalação. `workspace.select` pode alterar o papel de compatibilidade em `agrohub_users.role`.
- `agrohub_installation_owner` guarda uma única identidade global, definida no bootstrap inicial e independente de transferências de titularidade por workspace. Operações de backup/restauração e a autoria de backup automático usam esse registro.
- Migration 0019 faz backfill pelo criador do workspace mais antigo (`created_at`, depois `id`). Se não houver workspace, não concede privilégio implicitamente; backup global fica indisponível até correção administrativa.
- Validação: teste negativo de transferência de workspace, bootstrap e backfill/singleton em SQLite descartável; typecheck aprovado. A migration não foi aplicada ao volume principal. Risco legado: confirmar a correspondência do workspace mais antigo com o bootstrap original.

## ADR-019 — Cota local agregada de PDFs (15/11/2026)
- **Status:** IMPLEMENTADO
- **Contexto:** PDFs de vistorias já tinham limites por arquivo e por vistoria, mas não uma cota agregada para evitar crescimento sem limite no volume local.
- **Decisão:** limitar PDFs privados a 100 MiB por instalação, configurável por `AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES` (bytes). A cota considera o maior entre os bytes registrados no SQLite e os PDFs regulares encontrados no diretório privado, contabilizando arquivos órfãos sem removê-los. Uploads são serializados pelo processo único suportado pelo Compose; symlinks no diretório bloqueiam novos uploads.
- **Consequências:** reduzir uma cota abaixo do uso existente bloqueia novos PDFs, sem apagar anexos; aumentar a variável reabilita uploads. A cota não inclui fotos ou outros arquivos. Migration `0020_occurrence_documents` continua necessária para ativar anexos PDF e não foi aplicada ao volume atual. Instalações multi-processo não são suportadas.
- **Validação:** fixtures SQLite/FS temporárias cobrem cota cheia, retry idempotente, uploads concorrentes e PDF sem metadata; `server/tasks.test.ts` + `server/local-documents.test.ts` 51/51, typecheck e `docker compose config --quiet` passaram. R$ 0,00; sem migration/alteração de volume.
