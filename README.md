# AgroHub — Beta 0.1 local

Aplicação web em português brasileiro para gestão de campo. A Beta usa React/Vite, Express/tRPC, SQLite/Drizzle, IndexedDB, Leaflet, Docker Compose e Nginx. Ela abre em `http://127.0.0.1:8010` e não precisa de DNS, TLS público, Supabase, Vercel, Cloudflare ou chave de IA.

## Executar com Docker

Requisitos: Docker Engine e plugin Docker Compose. No diretório do projeto:

```bash
docker compose up --build -d
docker compose ps
curl -fsS http://127.0.0.1:8010/api/health
```

O health deve responder `{"status":"ok","database":"sqlite"}`. Se a porta 8010 estiver ocupada, defina `LOCAL_HTTP_PORT` no `.env`. Para começar pelo exemplo, copie `.env.example` para `.env`; ele não contém credenciais. A porta HTTP é vinculada somente a loopback. Nginx e app usam uma rede Compose dedicada; se a faixa `172.30.240.0/24` conflitar no host, ajuste `AGROHUB_PROXY_SUBNET`, `AGROHUB_TRUSTED_PROXY_IP` e `AGROHUB_APP_PROXY_IP` em conjunto.

Para acompanhar logs e preservar os dados ao parar:

```bash
docker compose logs -f app nginx
docker compose stop
docker compose start
```

O banco SQLite e as fotos vivem no volume nomeado `agrohub_data`; `stop` mantém esse volume. Não use `docker compose down -v` como procedimento normal. A aplicação SQLite usa um único processo escritor; não escale o serviço `app` para múltiplas réplicas.

## Primeiro acesso e demonstração

No primeiro acesso, cadastre o proprietário e o nome da fazenda. O cadastro só cria a conta e a sessão depois da confirmação do endereço: abra o Mailpit local em `http://127.0.0.1:8025` e use o link recebido. O Mailpit intercepta as mensagens; não as envia pela internet. O link expira em 24 horas e só pode ser usado uma vez. Contas ativas anteriores à migration de confirmação foram marcadas como verificadas para preservar o acesso. “Explorar demonstração local” abre dados sintéticos isolados no navegador, sem sessão autenticada e sem sincronização.

Para apresentar a interface sem iniciar Docker, banco ou serviços externos, use o servidor de demonstração abaixo. Ele fica acessível somente neste computador. Abra o endereço, selecione “Explorar demonstração local” e encerre com `Ctrl+C` ao terminar:

```bash
./scripts/demo-local.sh
```

Abra `http://127.0.0.1:4173`. O modo de demonstração usa dados sintéticos no navegador; não autentica, não sincroniza com a fazenda e não chama provedores de IA. Alterações feitas durante a apresentação ficam no escopo local de demonstração deste navegador; “Apagar os dados locais deste dispositivo” restaura a base sintética inicial para a próxima apresentação. Para cadastro, e-mail local, banco, equipe e sincronização com o servidor, use o Compose descrito acima em vez deste modo.

Anexos PDF de vistorias aceitam até dois arquivos de 1 MiB cada e compartilham um limite padrão de 100 MiB por instalação. Ajuste `AGROHUB_OCCURRENCE_DOCUMENT_STORAGE_LIMIT_BYTES` no `.env` se necessário; o valor é expresso em bytes. Reduzir a cota não remove arquivos existentes: novos anexos são recusados até o uso voltar abaixo do limite ou a cota ser aumentada. A medição considera o maior entre os bytes registrados no SQLite e os PDFs presentes no diretório privado, incluindo arquivos deixados por uma interrupção. Symlinks nesse diretório bloqueiam novos uploads. A migration `0020_occurrence_documents` precisa estar aplicada antes de usar anexos PDF; confira o backup antes de atualizar o volume.

## O que está disponível

- Dashboard com mapa da propriedade, ocorrências e manejos. Um pacote MBTiles local tem prioridade; se o catálogo confirmar que não há pacote, o mapa usa tiles online do OpenStreetMap com atribuição visível. Essa consulta revela ao serviço a área de mapa exibida e não funciona offline. Os perímetros continuam no AgroHub; nenhum tile é pré-carregado.
- Fazendas, talhões, vistorias/ocorrências, tratamentos planejados/executados, biblioteca visual, relatórios de campo e workspaces com isolamento por associação.
- Equipe com convite/verificação por Mailpit, permissões por módulo/ação e atribuição por talhão. Somente o titular primário pode remover outros proprietários; a titularidade pode ser transferida com confirmação.
- Tarefas de campo vinculadas a talhão: proprietários/administradores podem criar, atribuir e editar; recorrência é limitada e as instâncias têm IDs estáveis. Funcionários veem somente tarefas atribuídas nos talhões autorizados e registram andamento/conclusão. Mudanças locais são enfileiradas até reconectar ao SQLite; atualizações concorrentes produzem conflito explícito.
- Financeiro com receitas, despesas, valores em aberto, lançamentos por fazenda/talhão/safra e totalização em centavos. Proprietário/administrador podem criar, editar e estornar; empregados não têm acesso por padrão. Alterações são gravadas primeiro no IndexedDB e enviadas ao SQLite ao reconectar, com conflito de versão explícito. Relatórios locais incluem período, produção, operação e saldos/custos por área vinculada; despesas indiretas sem fazenda/talhão não são distribuídas. O modo cloud existente não dá suporte a este módulo.
- Safras por talhão e colheitas em kg, com área efetivamente colhida opcional. A produtividade é exibida em kg/ha somente quando a área foi medida; registros sem área não geram produtividade inferida. É possível editar e encerrar safras e editar colheitas; mudanças offline ficam na fila e usam versão-base para detectar conflito na sincronização. A integração cloud não oferece este módulo.
- Service worker, manifesto PWA e armazenamento IndexedDB. A disponibilidade offline depende dos assets já carregados; o cache de mapas externos não é garantido.
- Lixeira recuperável por 30 dias para nove tipos de registro, incluindo fotos individuais e remoção em cascata; a cobertura UX por papel, conflitos e tecnologia assistiva ainda é parcial.

**Limites da Beta.** A homologação cobre o Compose e a PWA locais. O shell offline tem cenários representativos validados. A instalação em navegador Android e os fluxos restantes de autorização e acessibilidade estão no [plano de conclusão](docs/PLANO_FASES.md). O teste da PWA exige um aparelho desbloqueado e um navegador compatível. Build, assinatura e distribuição de APK ficam para uma entrega posterior. Cloud e importação de dados reais estão fora do escopo local. Consulte [pendências](docs/PENDENCIAS.md) e [rastreabilidade](docs/MATRIZ_RASTREABILIDADE.md) para saber o que depende de novas evidências.

## Backup e restauração

O backup local copia o SQLite e as fotos; snapshots ficam no volume Docker. A tela Administração permite ao proprietário da instalação listar, criar e baixar cópias, com backup automático diário e retenção de sete automáticos. A restauração integral ou seletiva pela interface exige digitar `RESTAURAR`, cria um pré-backup, valida os artefatos e reinicia o serviço. Os fluxos foram testados em QA Compose isolado com dados sintéticos; isso não substitui a conferência do backup escolhido antes de uma restauração real. As migrations pendentes são aplicadas quando o servidor abre o banco: antes de atualizar uma imagem com nova migration, crie e confira um backup. A rotina de backup manual por script continua disponível:

```bash
./scripts/backup-sqlite.sh
ls -lh backups/
```

Restauração manual pelo script também substitui o estado atual depois de validações e confirmação digitada; o script guarda cópias pré-restauração dentro do volume. Use somente um par de backup que você identificou e validou:

```bash
./scripts/restore-backup.sh backups/agrohub-<data>.sqlite backups/agrohub-<data>-media.tar.gz
```

Faça outra cópia do volume/backup antes de operações de restauração. Não remova volumes para “corrigir” erros. As migrations financeira, de produção e tarefas adicionam tabelas; o backup pré-migration foi validado. Downgrades de schema requerem backup antes de remover tabelas e são documentados em [ADR](docs/ADR.md). Em particular, os downgrades 0020–0022 são destrutivos: 0020 remove metadados de documentos (os arquivos podem ficar órfãos), 0021 remove a marcação da lixeira e 0022 remove os valores de setor. Eles só foram exercitados em SQLite descartável; não os execute em dados reais sem backup banco+mídia verificado e autorização operacional.

## Desenvolvimento e validação

Requisitos de desenvolvimento observados nesta estação: Node.js 24 e pnpm 11 no host. O Dockerfile usa Node.js 22 e pnpm 10.34.9. No host, o pacote nativo `better-sqlite3` pode não estar compilado; nesse caso rode os testes de integração pelo container.

```bash
pnpm check
pnpm test
pnpm build
```

Testes de integração SQLite com addon nativo compilado:

```bash
docker compose run --rm --no-deps --user 0:0 --entrypoint pnpm app exec vitest run server/finance.test.ts server/production.test.ts shared/finance.test.ts shared/harvest.test.ts
```

O container de teste usa banco temporário; os dados da fazenda não são usados pelos testes. `pnpm db:generate` cria migration; `pnpm db:migrate` aplica migrations ao arquivo indicado por `AGROHUB_DB_PATH`.

## IA e serviços externos

IA e provedores cloud estão desativados no Compose desta Beta porque preço, cota e disponibilidade não foram revalidados nesta execução. O sistema local funciona sem eles. Não configure billing ou envie fotos/dados a terceiros. As instruções antigas de migração e operação cloud não fazem parte deste fluxo local.

## Documentação de entrega

- [Estado atual](docs/STATUS.md)
- [Requisitos](docs/REQUISITOS.md)
- [Decisões arquiteturais](docs/ADR.md)
- [Matriz de rastreabilidade](docs/MATRIZ_RASTREABILIDADE.md)
- [Plano de fases](docs/PLANO_FASES.md)
- [Pendências](docs/PENDENCIAS.md)

A distribuição pública reúne o código e a documentação de uso. Artefatos de teste, registros de operação e arquivos de configuração com valores locais ficam fora desta distribuição. O arquivo `.env.example` oferece um modelo para a configuração local.
