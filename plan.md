# Plano revisado — AgroHub autogerenciado

> Registro histórico. A fila vigente da Beta 0.1 local está no [plano de conclusão](docs/PLANO_FASES.md).

## Objetivo e escopo

Refatorar o projeto AgroHub existente para que a aplicação possa ser executada fora do backend MySQL gerenciado, mantendo os módulos já construídos e os critérios funcionais da ERS v2.1. A pilha de produto será TypeScript no backend/frontend, JavaScript de suporte do navegador, HTML5, CSS3 e Tailwind CSS; SQLite em arquivo será o banco principal, acessado por SQL tipado; Docker e Docker Compose executarão os serviços; Nginx fará proxy reverso e TLS; Tailscale oferecerá acesso privado; DuckDNS atualizará o DNS dinâmico; Let's Encrypt proverá certificados públicos quando houver conectividade de entrada; Groq API continuará no servidor para chat e visão. Scripts auxiliares usarão Bash e Python, com JSON, YAML e Markdown para intercâmbio, configuração e documentação.

O escopo preserva dashboard, mapas Leaflet, autenticação e perfis, formulários de campo, persistência IndexedDB offline, fila de sincronização, assistência técnica, PWA, documentação e estrutura Android já existentes. O trabalho será em cima do repositório atual: sem reinitializar o projeto WebDev, sem publicar para internet e sem ingressar a máquina de execução no Tailscale do usuário.

## Limites conhecidos do ambiente

O projeto atual tem TypeScript, Express/tRPC, React, Tailwind, Drizzle e uma capacidade MySQL do WebDev que foi habilitada na inicialização anterior. Essa capacidade gerenciada é irreversível dentro do mesmo projeto; após a refatoração ela ficará ociosa, e o código AgroHub não dependerá de `DATABASE_URL`. O serviço gerenciado não é removido nem convertido em SQLite. O primeiro acesso consultado anteriormente indicava que ainda não havia conta de proprietário; nenhuma conta/dado do AgroHub deve ser importado nem apagado durante a conversão.

O Preview do Manus servirá para desenvolver e revisar a interface e a integração com um arquivo SQLite de desenvolvimento no diretório local do projeto. Esse armazenamento de Preview não é uma garantia de persistência de produção. Para uso autogerenciado, Docker Compose montará um volume nomeado durável em `/app/data`, manterá um processo único da aplicação e habilitará `journal_mode=WAL`, `foreign_keys=ON` e timeout de lock. A persistência de fotos usará arquivos dentro do mesmo volume, indexados no SQLite por caminho relativo e hash, não uma sequência de base64 no banco. SQLite pressupõe uma instância escritora principal; a implantação não escalará o backend para vários containers concorrentes.

## Arquitetura proposta

- **Frontend:** conservar React/TypeScript, Tailwind e a aparência de caderno de campo técnico aprovada. `client/index.html` e `client/src/` compõem HTML5, componentes, estilos responsivos e scripts JavaScript/TypeScript do navegador. Service worker e PWA mantêm shell, dados e fila no dispositivo; chamadas autenticadas e dados privados da API não entram no cache HTTP público.
- **Backend e armazenamento:** conservar Express, tRPC e TypeScript. Migrar Drizzle do dialeto MySQL para SQLite com driver local (`better-sqlite3`), criar esquema e migrações SQL SQLite determinísticas, executar apenas migrações pendentes na inicialização e suportar transações. Arquivo padrão: `data/agrohub.sqlite`; diretório de uploads: `data/uploads/`. Não armazenar senha, token de API ou segredo em JSON enviado ao browser.
- **Dados de campo:** manter as entidades atuais de usuários, fazendas, talhões, atribuições, ocorrências, fotos, biblioteca, manejos, sessões e auditoria, portando-as para SQLite com chaves, índices, constraints e referências. Dados offline continuam primeiro no IndexedDB. Ao voltar a conexão, Push/Pull autenticado continuará usando UUIDs e será idempotente; conflitos conservam data/hora/GPS capturados e usam a regra de timestamp UTC do servidor aprovada na ERS.
- **Contêineres:** imagem de produção para a aplicação Node compilada; Nginx separado na frente; volume nomeado para SQLite/fotos; health check sem login; limite Nginx de request `5M`. `docker-compose.yml` é executável sem provedores externos. Segredos, portas, persistência e capacidades de rede ficam em `.env` local, ignorado pelo Git.
- **Rede privada e domínio público:** Tailscale será instalado/configurado no host Linux pelo operador; o script opcional `scripts/enable-tailscale-serve.sh` publica `127.0.0.1:8080` com HTTPS privado via Tailscale Serve, preservando autenticação/políticas da tailnet. O overlay `docker-compose.public.yml` inclui DuckDNS LinuxServer com atualização periódica via endpoint HTTPS usando token do `.env`, nunca do código. Certbot/Nginx em overlays provisionam Let's Encrypt via HTTP-01, com webroot compartilhado e rotinas Bash para emissão/renovação/reload. A modalidade pública requer DNS apontando ao IP público e encaminhamento de TCP 80/443; Tailscale Serve segue como acesso privado, não como contorno de HTTP-01. Nenhuma VPN será conectada e nenhum domínio/certificado será criado sem ação do operador.
- **IA:** continuar usando Groq somente no servidor e suportar as variáveis existentes para modelos de texto/visão e fallback HTTP 429. `GROQ_API_KEY` permanece fora do ZIP, é opcional para executar o restante e precisa ser configurada pelo operador para chamadas reais. Diagnósticos mantêm a etiqueta “Sugestão Técnica Consultiva”.
- **Automação e documentação:** Bash para backup/restauração SQLite e emissão/renovação de certificados; um contêiner DuckDNS separado mantém o DNS dinâmico; Python valida integridade dos backups usando biblioteca padrão; arquivos SQL versionados; Compose em YAML; manifestos PWA, configuração e exportação em JSON; instruções operacionais e de recuperação em Markdown. O ZIP excluirá `.env` real, tokens, certificados privados, keystores, `node_modules`, `.git` e artefatos de build.

## Arquivos e responsabilidades

- `client/src/`, `client/public/`: interface, mapa, PWA, HTML/CSS/JS/Tailwind e manifesto de rotas.
- `server/_core/`, `server/routers.ts`, `server/agrohub-auth.ts`, `server/agrohub-ai.ts`: runtime HTTP, autenticação/autorização, APIs de campo e Groq.
- `server/db.ts`, `drizzle/schema.ts`, `drizzle/` ou `database/migrations/`: driver, schema SQLite e migrações SQL compatíveis com SQLite.
- `data/`: armazenamento runtime ignorado pelo Git, com banco, WAL, fotos e backups locais; não é uma pasta de dados de produção do Preview.
- `deploy/nginx/`, `docker-compose.yml`, `Dockerfile`: proxy HTTP/HTTPS, limites de upload, serviços e volume persistente.
- `scripts/`: backup, verificação Python, DuckDNS e certificados/renovação.
- `.env.example`, `README.md`, `plan.md`, `TODO.md`: contrato de configuração, operação, decisão e critérios remanescentes. `.env.example` conterá valores vazios/exemplos seguros, nunca credenciais funcionais.
- `capacitor.config.ts`, `android/`: estrutura para empacotamento Android; não será criado APK assinado sem keystore e configuração do operador.

## Direção de design

Reutilizar a referência visual aprovada — caderno de campo técnico. As alternativas avaliadas foram **caderno de campo técnico** (0,07), **atlas botânico editorial** (0,04) e **instrumentação agrícola contemporânea** (0,08); a escolha é **caderno de campo técnico**.

- **Movimento:** instrumentos industriais de campo reinterpretados como software claro e confiável.
- **Princípios centrais:** leitura instantânea; contraste sob luz solar; estado operacional explícito; interação tátil e offline resiliente.
- **Filosofia de cor:** verde AgroHub identifica cultivo e ação segura; marfim remete a papel técnico e reduz ofuscamento; âmbar/vermelho aparecem somente como avisos, não como decoração.
- **Paradigma de layout:** trilho operacional com status de conectividade/sincronização e área assimétrica de mapa, alertas e ações; fluxo vertical compacto em celular.
- **Elementos-assinatura:** limites topográficos, semáforo com cor + rótulo, e estado de sincronização discreto e persistente.
- **Interação e animação:** salvar local antes de enviar; botões grandes; transições funcionais breves de 120–180 ms; feedback explícito entre local/pendente/sincronizado; respeitar `prefers-reduced-motion`.
- **Tipografia:** Manrope na interface e IBM Plex Mono em coordenadas, códigos e métricas.
- **Essência e personalidade:** “AgroHub transforma observação de campo em ação coordenada”; precisa, resiliente, próxima.
- **Voz:** headlines objetivas, verbos ativos e microcopy direta. Exemplos: “O campo está no mapa.” e “Registro salvo neste dispositivo; sincroniza quando houver sinal.”
- **Marca:** símbolo de limites convergentes de talhão formando um A/folha, com wordmark desenhado para o caderno técnico.
- **Cor proprietária:** verde AgroHub `#246B45`.

## Fluxo de construção

Após aprovação deste plano, atualizar primeiro `TODO.md`, mantendo explícitos todos os requisitos funcionais da ERS e acrescentando os novos critérios de SQLite/autogestão; inspecionar diagnósticos das linguagens; migrar o driver/esquema/queries para SQLite sem importar ou apagar dados gerenciados; incluir operações e scripts de infraestrutura; manter o Preview funcional apenas como ambiente de desenvolvimento; revisar os arquivos Docker/Compose, DuckDNS/Tailscale/Let's Encrypt e as limitações de acesso; validar migrações em base local descartável, TypeScript, testes, build, health/rotas/PWA e ZIP; salvar um checkpoint no projeto. A instalação de produção no servidor Linux, o login à tailnet, configuração de domínio, emissão real de certificados e chaves Groq ficam fora do Preview e dependem do operador. O site não será publicado publicamente nesta etapa.
