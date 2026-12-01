# Pesquisa de fonte para mapa offline

**Data da consulta:** 15/11/2026. **Estado:** pesquisa documental; nenhuma fonte selecionada, arquivo baixado ou pacote importado. **Custo:** R$ 0,00.

## O que o AgroHub suporta hoje

O importador do AgroHub aceita somente MBTiles raster (PNG, JPEG ou WebP), com limite de arquivo de 512 MiB. O servidor lê o armazenamento local e não usa provedor cartográfico externo como fallback. PBF vetorial não é aceito; para uma extração OSM PBF seria necessário um fluxo de processamento/renderização que ainda não foi instalado nem validado.

## Fontes consultadas

| Fonte | Evidência pública atual | Compatibilidade e limite | Situação |
|---|---|---|---|
| OSM via tiles padrão OSMF | A política pública proíbe pré-carregamento/download em massa e uso offline de `tile.openstreetmap.org`; exige atribuição visível para uso interativo permitido. | Não atende ao mapa offline do AgroHub. Não conectar o app a esse endpoint nem adicionar download de tiles. | Descartado para offline. |
| Extratos Geofabrik/OSM | Extratos públicos são oferecidos para download sem cobrança pela página da Geofabrik. Os dados derivados são ODbL 1.0, requerem crédito a OSM, e bancos derivados devem manter a licença. O PBF do Brasil está publicado em aproximadamente 2,0 GB; extratos regionais listados: Centro-Oeste 198 MB, Nordeste 424 MB, Norte 154 MB, Sudeste 823 MB, Sul 410 MB. | Esses tamanhos são do arquivo PBF, não de um MBTiles raster. O formato PBF não passa pelo importador atual; seria preciso escolher a região e validar conversão, tamanho final, atribuição e obrigações da ODbL para o produto resultante. | Candidato de dados, sem autorização de distribuição decidida; não importar. |
| IBGE BC250, versão 2025 | O IBGE publica a base de escala 1:250.000 e documentação técnica de 2025. A documentação descreve dados vetoriais de referência e avisa para usar a base em sua escala ou menor. No diretório público de informações técnicas encontrado nesta consulta consta documentação técnica, não um termo de redistribuição. | Não é um pacote MBTiles raster pronto. A escala 1:250.000 é voltada a referência/planejamento territorial e não prova cobertura/detalhe suficiente para o mapa de talhões. | Direitos de uso/redistribuição da versão 2025 não confirmados; não importar. O termo localizado para 2019 não é aplicado por inferência à versão 2025. |

## Decisão de engenharia

Manter o mapa funcional com limites, geometria e controles sem fundo cartográfico quando não houver pacote local. Não fazer chamadas a tiles, não pré-carregar tiles e não baixar dados automaticamente. Nenhuma fonte regional pode ser escolhida ainda: o repositório não especifica onde ficam os talhões-alvo nem o cenário de redistribuição/uso pretendido. Esta é uma dependência de produto para selecionar cobertura; enquanto isso, desenvolvimento e QA da geometria/editor continuam independentes.

Não é parecer jurídico. Antes de distribuir qualquer pacote derivado, deve-se verificar a licença e as obrigações concretas do artefato gerado; “download sem cobrança” não significa ausência de custo operacional ou permissão irrestrita para qualquer forma de redistribuição.

## Fontes primárias

- [OSMF — Tile Usage Policy](https://operations.osmfoundation.org/policies/tiles/): política para o serviço de tiles padrão, inclusive proibição de bulk download/offline.
- [Geofabrik — Downloads](https://www.geofabrik.de/data/download.html): disponibilidade dos extratos, formatos, necessidade de software de processamento e licença ODbL.
- [Geofabrik — OSM para o Brasil](https://download.geofabrik.de/south-america/brazil.html): PBF nacional, formatos e tamanhos dos extratos regionais consultados.
- [OSM — Copyright and License](https://www.openstreetmap.org/copyright): atribuição e resumo da ODbL.
- [IBGE — BC250 Brasil](https://www.ibge.gov.br/geociencias/todos-os-produtos-geociencias/15759-brasil.html): existência da versão 2025 e escala 1:250.000.
- [IBGE — diretório técnico BC250 2025](https://geoftp.ibge.gov.br/cartas_e_mapas/bases_cartograficas_continuas/bc250/versao2025/informacoes_tecnicas/): arquivos encontrados no diretório desta consulta.
- [IBGE — documentação técnica BC250 2025 (PDF)](https://geoftp.ibge.gov.br/cartas_e_mapas/bases_cartograficas_continuas/bc250/versao2025/informacoes_tecnicas/documentacao_tecnica__bc250_2025_12_04.pdf): escala, conteúdo temático e uso recomendado.
- [IBGE — termo de uso BC250 2019 (PDF)](https://geoftp.ibge.gov.br/cartas_e_mapas/bases_cartograficas_continuas/bc250/versao2019/informacoes_tecnicas/BC250_termo_uso_2019.pdf): referência histórica de outra versão; não prova as condições de 2025.

## Verificações e pendências

- Pesquisa somente de páginas/documentos primários; nenhum download de conjunto cartográfico, chamada a API de tiles, instalação ou conversão executada.
- O conteúdo, tamanho e leitura visual do MBTiles gerado a partir de PBF permanecem não testados.
- A evidência de helper/antimeridiano está em `docs/PENDENCIAS.md`; Firefox confirmou teclado/nome GeoJSON e Leaflet renderizou o polígono ±180° sobre MBTiles PNG sintético importado pela rota/backend real (SQLite temporário; detalhes e screenshot em `docs/EXECUTION_LOG.md`). O teste não valida fonte/licença cartográfica; viewport de 390 CSS px continua pendente.
