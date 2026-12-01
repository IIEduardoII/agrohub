# Inventário inicial de licenças de dependências

Atualizado em 11/11/2026. Revisão local de metadados instalados; não é parecer jurídico nem certificado de conformidade para distribuição.

## Notices gerados no build — 11/11/2026

- O build escreve dist/public/THIRD_PARTY_NOTICES.txt após o Vite; o build de desenvolvimento gera o mesmo inventário em client/public. A origem é pnpm list --prod --depth Infinity --json, percorrida por nome/versão/caminho, com metadados de package.json e arquivos LICENSE/COPYING/NOTICE/COPYRIGHT localizados na raiz de cada pacote.
- A imagem Docker limpa contém 414 pacotes de runtime; após varredura recursiva de textos dentro dos pacotes, o inventário Web tem 561.388 bytes e 21 pacotes sem texto de licença/notices seguem explicitamente pendentes. A instalação residual do host retornou 426; por isso, o build produtivo gera o arquivo a partir da instalação limpa no próprio ambiente de build.
- Link “Licenças de software de terceiros” está na autenticação e no rodapé da aplicação. HTTP 200 e conteúdo conferidos em /THIRD_PARTY_NOTICES.txt; suíte offline 23 arquivos/106 testes, typecheck, build estático, Docker build e health passaram. Bundle JS 780,67 kB (aviso Vite >500 kB).
- capacitor.config.ts usa dist/public como webDir, então o arquivo entra nos assets preparados para sincronização Android. APK não foi sincronizado/reconstruído nem inspecionado; fechamento exato dos módulos embutidos e requerimentos de cada artefato seguem sem validação.
- Não foi criado arquivo LICENSE próprio: o campo raiz MIT não identifica titular/copyright. As 21 entradas sem texto, expressões alternativas/múltiplas e a revisão jurídica permanecem pendentes; este inventário é parcial.

## Varredura recursiva de textos — 11/11/2026

- `scripts/generate-third-party-notices.mjs` agora percorre subdiretórios de cada pacote de produção em busca de LICENSE/LICENCE/COPYING/NOTICE/COPYRIGHT/UNLICENSE, sem seguir symlinks nem entrar em `.git` ou `node_modules` aninhado. O caminho relativo de cada texto é identificado no inventário.
- Docker build congelado passou e produziu 414 pacotes/561.388 bytes. A contagem de pacotes sem texto caiu de 22 para 21 porque foram incluídos 13 arquivos vendorizados em `victory-vendor@36.9.2` (declara `MIT AND ISC`). Isso não resolve a análise das expressões de licença nem identifica, por si só, qual código de cada licença está incorporado ao bundle.
- A tentativa de `pnpm build:static` no host foi bloqueada antes do Vite pelo gate `minimumReleaseAge` para `caniuse-lite@1.0.30001826` e `electron-to-chromium@1.5.481`; nenhuma política foi relaxada. O build Docker completou a geração a partir da instalação limpa.
- A imagem local foi ativada recriando somente `app`; HTTP interno e `/THIRD_PARTY_NOTICES.txt` retornaram 200, a aplicação ficou healthy, SQLite `integrity_check=ok` e `foreign_key_check` vazio. Volume nomeado mantido, sem migration/DML, custo adicional R$ 0,00. O APK, titular da licença própria e 21 textos permanecem pendentes; autorrevisão.

## Estado da imagem local após remoção dos wrappers React — 11/11/2026

- O fechamento instalado na imagem ativa foi percorrido a partir de `dependencies` e `optionalDependencies` do `package.json`; resultado: 428 pares únicos nome/versão. Isso mede o grafo de runtime efetivamente instalado, deduplicando contextos de peer. O número anterior de 537 veio da resolução do lockfile, e a varredura de 855 incluía o store de desenvolvimento/build.
- `react-leaflet` e `@react-leaflet/core` foram removidos do manifesto/lockfile e das telas. `FarmMap` e `FieldBoundaryEditor` agora usam `leaflet@1.9.4` diretamente (BSD-2-Clause). A árvore de produção atual não contém os wrappers sob Hippocratic-2.1.
- Contagem de declarações de licença no container: MIT 357, ISC 44, BSD-3-Clause 10, Apache-2.0 5, BSD-2-Clause 3, Unlicense 2, e 7 declarações em outras expressões/categorias. `khroma@2.1.0` é o único pacote sem campo `license`; o arquivo local declara MIT.
- Permanecem licenças alternativas/múltiplas (`(MIT OR WTFPL)`, `(BSD-2-Clause OR MIT OR Apache-2.0)`, `(MPL-2.0 OR Apache-2.0)`, `MIT AND ISC`) e Unlicense; textos/notices ainda precisam ser reunidos para cada artefato distribuído. O campo `license: MIT` do projeto também segue sem arquivo raiz e sem titular de copyright identificado neste checkout.
- Typecheck e Vite passaram; Docker executou `pnpm install --frozen-lockfile` e build. A suíte isolada, sem rede ou volume, passou 21 arquivos/92 testes. Browser local demonstrou ambos os mapas; o editor recebeu três vértices e foi cancelado sem salvar. Imagem ativa `sha256:4c865441…`; rollback `agrohub-app:pre-leaflet-license-removal` = `sha256:c0948dab…`. Health/SQLite e integridade OK, FKs vazias; volume preservado, sem migration/DML. Autorrevisão.
- A troca reduz o risco específico de Hippocratic, mas não fecha licenças/notices nem valida o artefato Android/APK. Não é decisão jurídica de distribuição.

## Método e cobertura

- Leitura offline de `node_modules/.pnpm/**/node_modules/*/package.json` e arquivos de licença locais. O inventário identificou 855 pares únicos pacote/versão instalados, incluindo dependências de desenvolvimento e possíveis cópias repetidas de versões no store.
- O grafo do fechamento de produção foi resolvido localmente a partir dos 68 dependentes diretos e das referências de `pnpm-lock.yaml`: 537 pacote/versão, sem nós não resolvidos. Nesse fechamento, um único manifesto não declara `license` (`khroma@2.1.0`); o arquivo de licença incluído contém MIT. O escopo não inclui pacotes apenas de desenvolvimento/build.
- Não houve consulta ao registry, serviço de auditoria remoto ou instalação/alteração de dependências.
- Este levantamento não calcula o fechamento exato de produção, não verifica todos os conteúdos efetivamente incorporados ao bundle/APK e não valida obrigações jurídicas. Não declarar a auditoria completa.

## Achados

- `react-leaflet@5.0.0` é dependência direta usada por `client/src/components/FarmMap.tsx` e `FieldBoundaryEditor.tsx`; `@react-leaflet/core@3.0.0` também declara `Hippocratic-2.1`. O texto local concede uso sujeito a princípios/leis de direitos humanos e exige fornecer licença e aviso de copyright a quem receber cópia. É uma licença condicionada, diferente das licenças permissivas usuais; o inventário não conclui incompatibilidade com o AgroHub, mas recomenda revisão antes de distribuir a aplicação.
- `khroma@2.1.0` e `seq-queue@0.0.5` não informam o campo `license` no `package.json`; os arquivos locais `license`/`LICENSE` contêm o texto MIT. O relatório deve usar esses textos e atribuições, sem inferir que os metadados estejam corrigidos.
- No fechamento de produção também aparecem Unlicense (`wouter`, `robust-predicates`) e a expressão alternativa `(MIT OR WTFPL)` (`expand-template`); `CC-BY-4.0` em `caniuse-lite` está no store de build e não entrou no fechamento de produção resolvido. Licenças/permissões de redistribuição e avisos ainda precisam ser empacotados com os artefatos finais.
- O manifesto raiz declara o campo `license` como MIT, mas não foi encontrado arquivo `LICENSE`/`NOTICE`/`THIRD_PARTY` na raiz do checkout. Isso não substitui a licença do AgroHub nem avisos de terceiros.

## Próximas ações

1. Gerar e revisar notices com textos e copyrights dos pacotes efetivamente incluídos no Web e no APK, respeitando expressões de licença alternativa/múltipla.
2. Identificar o titular e revisar a licença própria MIT do AgroHub antes de criar arquivo raiz `LICENSE`.
3. Repetir o inventário sobre o artefato Android final quando o APK for reconstruído; esta fatia verificou apenas a imagem/container local.

Esta retomada removeu os dois wrappers React; Leaflet e serviço de tiles permanecem. Nenhum arquivo de dados ou migration foi alterado. Custo adicional de serviços/API: R$ 0,00 / US$ 0,00.

## Pacotes sem texto de licença no inventário ativo — 12/11/2026

O inventário `dist/public/THIRD_PARTY_NOTICES.txt` da imagem `agrohub-app:latest` (`sha256:d9125ecb…`) contém 414 pacotes e marca estes 21 sem texto de licença/notices incluído no próprio pacote. As expressões abaixo foram lidas do `package.json` incluído no inventário; não substituem os avisos/copyrights que faltam.

| Pacote | Expressão declarada | Dependência do AgroHub |
|---|---|---|
| `@radix-ui/number@1.1.1` | MIT | transitiva |
| `@radix-ui/react-compose-refs@1.1.2` | MIT | transitiva |
| `@radix-ui/react-context@1.1.2` | MIT | transitiva |
| `@radix-ui/react-direction@1.1.1` | MIT | transitiva |
| `@radix-ui/react-id@1.1.1` | MIT | transitiva |
| `@radix-ui/react-use-callback-ref@1.1.1` | MIT | transitiva |
| `@radix-ui/react-use-layout-effect@1.1.1` | MIT | transitiva |
| `@radix-ui/react-use-previous@1.1.1` | MIT | transitiva |
| `@radix-ui/react-use-size@1.1.1` | MIT | transitiva |
| `agent-base@6.0.2` | MIT | transitiva |
| `cookie-signature@1.0.6` | MIT | transitiva |
| `drizzle-orm@0.45.4` | Apache-2.0 | direta de runtime |
| `embla-carousel@8.6.0` | MIT | transitiva |
| `embla-carousel-react@8.6.0` | MIT | direta de runtime |
| `embla-carousel-reactive-utils@8.6.0` | MIT | transitiva |
| `https-proxy-agent@5.0.1` | MIT | transitiva |
| `input-otp@1.4.2` | MIT | direta de runtime |
| `react-resizable-panels@3.0.6` | MIT | direta de runtime |
| `rehype-katex@7.0.1` | MIT | transitiva |
| `remark-math@6.0.0` | MIT | transitiva |
| `wouter@3.7.1` | Unlicense | direta de runtime |

O inventário público da imagem marca os 21 pacotes como sem texto incluído; o gerador faz busca recursiva sobre a raiz resolvida de cada pacote. Não inventei copyright nem copiei um texto genérico SPDX sem prova da atribuição. A tentativa de listar novamente a árvore via pnpm dentro do runtime parou na confirmação interativa do Corepack para baixar pnpm; nenhum processo ficou ativo, nenhuma dependência foi instalada e não houve alteração de rede/política/lockfile. Próxima etapa local é recuperar os avisos/copyrights de origem verificável ou identificar, com evidência do grafo do bundle, quais pacotes não são distribuídos em cada artefato; pendência continua aberta.

## Reconciliação de fontes oficiais — 12/11/2026

- `drizzle-orm@0.45.4`: o package.json da imagem declara `Apache-2.0`, e o [LICENSE oficial no tag 0.45.4](https://github.com/drizzle-team/drizzle-orm/blob/0.45.4/LICENSE) está disponível. Isso confirma o texto da licença para o tag; ainda não confirmei os avisos de copyright que o pacote publicado omite, portanto o gerador segue marcando o texto ausente.
- Radix: os nove pacotes listados declaram MIT e apontam para `radix-ui/primitives`. O [LICENSE atual do repositório](https://github.com/radix-ui/primitives/blob/main/LICENSE) identifica WorkOS (2022–presente), mas a página consultada é `main`, não um tag provado para as versões 1.1.1/1.1.2. Não usei esse arquivo como substituto versionado.
- `cookie-signature@1.0.6`: o package.json local aponta para `visionmedia/node-cookie-signature`; o caminho do tag `1.0.6` consultado retornou 404. O [LICENSE no branch atual](https://github.com/tj/node-cookie-signature/blob/master/LICENSE) redireciona para o repositório `tj` e declara MIT com copyright 2012–2024, mas não prova o texto/copyright do artefato 1.0.6.
- `agent-base@6.0.2` e os demais pacotes ainda não têm uma fonte oficial vinculada ao release e à atribuição do pacote concluída nesta etapa. Fontes de `main` ou de inventários de terceiros não foram usadas para substituir os arquivos ausentes.

Resultado: reconciliação parcial de metadados, sem alteração do inventário gerado; continuam 21 entradas sem texto e a cobertura exata Web/APK não foi estabelecida. Fontes e versões distintas estão separadas; nenhum parecer jurídico foi produzido.

## Reconciliação do Embla Carousel 8.6.0 — 12/11/2026

- Observado localmente no store pnpm: `embla-carousel`, `embla-carousel-react` e `embla-carousel-reactive-utils`, todos `8.6.0`, declaram MIT e apontam para o repositório `davidjerleke/embla-carousel`.
- A fonte primária do release [LICENSE no tag v8.6.0](https://raw.githubusercontent.com/davidjerleke/embla-carousel/v8.6.0/LICENSE) confirma MIT e copyright de David Jerleke. A evidência é específica à versão instalada; não transfere licença de `main`.
- Os pacotes publicados continuam sem arquivo de licença detectável pelo gerador. Não copiei um texto genérico nem alterei o inventário Web: estes três itens continuam entre os 21 pendentes até a inclusão documentada dos notices no build.

## Reconciliação do Wouter 3.7.1 — 12/11/2026

- Observado localmente: `wouter@3.7.1` declara `Unlicense` e aponta para `molefrog/wouter`.
- A fonte primária [LICENSE no tag v3.7.1](https://raw.githubusercontent.com/molefrog/wouter/v3.7.1/LICENSE) corresponde à dedicação de domínio público/Unlicense dessa versão; não usei a licença de `main` para inferir o conteúdo do release.
- O pacote instalado continua sem arquivo de licença detectado pelo build. Nenhuma exceção foi adicionada ao gerador: Wouter permanece entre os 21 itens marcados sem texto nos notices até a origem e forma de publicação serem fechadas.

## Notices versionados incorporados ao candidato local — 13/11/2026

- O gerador agora inclui exceções estritas por nome e versão: `drizzle-orm@0.45.4`, os três pacotes Embla `8.6.0` e `wouter@3.7.1`. As exceções só são usadas se o próprio pacote não trouxer texto de licença; cada seção publicada indica a URL oficial versionada.
- Embla foi obtido do tag `v8.6.0` ([LICENSE](https://raw.githubusercontent.com/davidjerleke/embla-carousel/v8.6.0/LICENSE)), MIT com aviso `Copyright (c) David Jerleke.`. SHA-256: `992490064b90ec94c302fe5f29dcc14cb44145857064e46f9ffe6c8f511c1093`.
- Wouter foi obtido do tag `v3.7.1` ([LICENSE](https://raw.githubusercontent.com/molefrog/wouter/v3.7.1/LICENSE)), Unlicense. SHA-256: `6b0382b16279f26ff69014300541967a356a666eb0b91b422f6862f6b7dad17e`.
- Drizzle `0.45.4` continua com o texto Apache 2.0 exato do tag. A licença oficial não identifica titular específico; autor no `package.json` não foi tratado como prova de titularidade.
- Build congelado: `docker build -t agrohub-app:license-notices-candidate .` concluiu; imagem `sha256:68ba3f5318b57d6e8e772b745b7e0e3a6e1ad468d80e3eb383cb5ff709b9932e`. O notice do candidato tem 414 pacotes, 577.774 bytes e 16 sem texto, contra 20 na imagem candidata anterior. Os nove pacotes Radix e sete outros continuam pendentes.
- Este é um candidato local de QA, não promovido. A instância principal continua com `/THIRD_PARTY_NOTICES.txt` da imagem anterior (561.388 bytes; 21 pendências) e `/api/health`=`ok/sqlite`; volume e dados não foram tocados. O candidato não prova cobertura exata de artefatos Web/APK, licença própria ou conformidade jurídica.

### Radix primitives vinculado ao commit de publicação — 13/11/2026

- Consultei os metadados oficiais do registro npm para cada versão exata dos nove pacotes Radix. Todos apontam para `radix-ui/primitives` e `gitHead=fcef0668a5c827e5a4baac405474d75680f9a4eb`; os manifests locais também declaram MIT. O [LICENSE imutável nesse commit](https://github.com/radix-ui/primitives/blob/fcef0668a5c827e5a4baac405474d75680f9a4eb/LICENSE) declara MIT e `Copyright (c) 2022 WorkOS`.
- O texto foi guardado em `scripts/verified-license-overrides/radix-primitives-fcef0668a5c827e5a4baac405474d75680f9a4eb-LICENSE.txt`, SHA-256 `0e80a2d229d2fd4fc7e8636142ec5d0ff0bc031f14c15b682e2ac01dfd5b5138`. README local registra versões, relação de proveniência e método. Overrides restringem cada package/version e linkam ao commit; não inferi associação a partir de `main` nem de tag parecido.
- Novo build `docker build -t agrohub-app:radix-notices-candidate .` concluído, imagem `sha256:25627c061221f6ab03b6ff3977d45208a8486ec6d4067d59b4d22262661f8f78`. Dentro do candidato, `THIRD_PARTY_NOTICES.txt`: 414 pacotes, 589.339 bytes, as nove entradas Radix incluem fonte e texto WorkOS, e restam sete sem texto (`agent-base@6.0.2`, `cookie-signature@1.0.6`, `https-proxy-agent@5.0.1`, `input-otp@1.4.2`, `react-resizable-panels@3.0.6`, `rehype-katex@7.0.1`, `remark-math@6.0.0`).
- Candidato continua não promovido. A instância principal permanece `ok/sqlite` com o inventário antigo; volume e registros reais não foram alterados. Ainda não há reconciliação exata da composição Web/APK, licença própria/titular ou revisão jurídica.


## README MIT incluídos no pacote publicado — retomada 13/11/2026

- `agent-base@6.0.2`, `cookie-signature@1.0.6` e `https-proxy-agent@5.0.1` não continham arquivo LICENSE separado, mas os README dentro dos respectivos pacotes publicados trazem a seção MIT completa, incluindo copyright e cláusulas de permissão/garantia. Textos, tarball npm exato, integridade do lockfile e SHA-256 estão documentados em `scripts/verified-license-overrides/README.md`.
- O gerador aplica somente esses pares exatos nome/versão, como já faz com as demais fontes, quando não há texto de licença local. Build candidato `agrohub-app:license-notices-complete-candidate`, SHA `23b25cdf155621013e75ec36518e1c0d8d1bf3918922b22ee9b7ebb6c1e45fa0`: 414 pacotes, notices de 598.317 bytes, zero itens sem texto. Verificação executada no container com `--network none` confirmou 414, 0 pendências, três URLs de origem e as atribuições transcritas.
- Esse zero se refere ao inventário de runtime completo gerado nesta imagem candidata. O fechamento exato incorporado por Web/APK, licença/titular próprio, análise de expressões alternativas/múltiplas e revisão jurídica permanecem pendentes. Imagem não promovida; custo adicional R$ 0,00; autorrevisão.


## Fechamento do bundle Web e sincronização da fonte APK — 13/11/2026

- A instrumentação Vite/Rollup identificou 40 pares pacote/versão em módulos dos chunks cliente. Sete pares não eram trazidos pelo grafo `pnpm list --prod`; o gerador agora os inclui por identidade exata e falha quando um pacote efetivamente emitido no bundle não possui seção nos notices. O inventário combina o fechamento de runtime com esses 40 pares Web.
- O pacote `@radix-ui/react-use-escape-keydown@1.1.1`, sem LICENSE no tarball, tem npm metadata exata ligada ao commit `fcef0668a5c827e5a4baac405474d75680f9a4eb`; o LICENSE WorkOS já verificado nesse commit foi aplicado apenas a esta versão. Integridade do tarball e fonte estão no README de provenance.
- Candidato `agrohub-app:license-notices-web-closure-final-candidate`, SHA `8630224675375a63adfcd3c0edc4f67cc5e198f7f70632044b165dd0cce02c19`: 421 pacotes, 606.841 bytes, 40 pacotes Web, nenhum texto ausente. O `THIRD_PARTY_NOTICES.txt` foi copiado para os assets Android via Capacitor; SHA nos dois diretórios `e57fedbf08732af656d77f15d880a40d8bbce9af511429bb6e39cd562aa0d174`.
- Isso fecha a cobertura dos módulos no bundle Web deste build e a sincronização da fonte usada pelo Capacitor, não certifica APK existente/final, escopo do runtime do servidor, direitos autorais do AgroHub ou análise jurídica. SDK Android/Redmi não disponíveis; candidato não promovido; custo R$ 0,00; autorrevisão.
