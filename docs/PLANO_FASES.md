# Plano de conclusão da Beta 0.1 local

A Beta é executada por Docker Compose e PWA, com operação local/offline e custo
adicional de **R$ 0,00**. Os critérios obrigatórios estão em [Requisitos](REQUISITOS.md);
o progresso por requisito está na [matriz](MATRIZ_RASTREABILIDADE.md). As fases
G0–G10 são histórico e não tarefas ativas ([arquivo](archive/PLANO_FASES-2026-11-18.md)).

## Verificações já concluídas na revisão candidata

- Fluxos de titular e funcionário, operações offline representativas, CSV,
  sincronização, permissões, formulários e tema do dispositivo têm evidências
  na matriz e em `docs/evidence/`.
- O Compose padrão inicia sem certificados TLS locais. O perfil LAN/TLS segue
  opcional. Conta e anexos sintéticos sobreviveram a parar/iniciar serviços e
  recriar containers com o mesmo volume nomeado.
- Vitest 63/472, TypeScript e build Vite passaram nessa revisão. Isso valida a
  candidata nesses comandos, mas não encerra os requisitos ainda marcados como
  parciais na matriz. Detalhes em [evidência do Compose](evidence/g10-compose-persistence-2026-11-18.md).

## Trabalho restante

| ID | Tarefa | Critério de saída | Dependência |
|---|---|---|---|
| BETA-01 | Homologar a PWA instalada no Android (RF-09, RF-12, RF-14). | App abre como instalado; shell e talhões ficam disponíveis offline; vistoria e foto sintéticas persistem após reabrir com PIN e sincronizam uma única vez após reconexão. Registrar resultado. | Aparelho desbloqueado e navegador compatível. Usar fixture; não abrir nem alterar registros reais. |

### Critérios obrigatórios ainda abertos

Os itens acima são os próximos cenários executáveis; **não representam toda a
fila de conclusão**. A matriz ainda classifica requisitos MUST como parciais.
Cada subcritério aberto abaixo precisa ser fechado com evidência existente ou
nova, sem repetir os casos já aceitos:

- **RF-01–02:** QA ponta a ponta adicional e revisão residual de autenticação,
  recuperação de workspace e autorização entre rotas/estados.
- **RF-03–07 e RF-16:** aceite integrado por perfis para mapa, dados de campo,
  relatórios/fontes/unidades e formulários; consultar os limites específicos
  descritos em cada linha da [matriz](MATRIZ_RASTREABILIDADE.md).
- **RF-08–12:** pendências de Biblioteca e fallback offline, cobertura da fila
  por perfis, integração de backup/restauração e instalação nativa. O cenário
  individual RF-10 após reload passou, mas o requisito segue parcial nos demais
  perfis, estados e sincronização pós-restauração.
- **RF-14–15:** o controle de foto agora tem evidência vocal via Orca; fechar os
  demais requisitos de acessibilidade dos fluxos essenciais e confirmar que o
  funcionamento permanece em custo adicional zero. Certificação
  formal WCAG não é exigida, mas o requisito MUST de acessibilidade não é
  dispensado.
- **RF-13 (SHOULD):** integração Free é condicional e já respondeu a probes
  sintéticos; billing e limites não foram inspecionados. Não fazer novas
  chamadas dependentes enquanto o custo não estiver comprovadamente em R$ 0,00.

Após BETA-01, selecionar o primeiro subcritério
MUST ainda sem evidência suficiente na matriz e transformá-lo em uma fatia
pequena. Os requisitos não são removidos da fila por já haver código ou testes
unitários. Não há etapa separada para repetir suíte, TypeScript, build ou Compose:
essas verificações passaram na candidata e só devem ser repetidas se uma mudança
as afetar. Download de PDF offline, checkpoints sintéticos de restore e
teclado/nome/foco visual da foto foram concluídos e não devem ser repetidos.

## Fora da fila da Beta local

- Certificação formal WCAG integral, publicação externa, APK de loja e migração
  de dados reais.
- Provedores ou chamadas pagos. A IA Free continua opcional, sem chamadas novas
  quando o custo ou a cota forem desconhecidos.
- Obter/redistribuir pacote cartográfico real sem região e fonte licenciada
  confirmadas; a fixture sintética comprova a integração, não a cobertura.
- Testes combinatórios exaustivos de todos os perfis; os cenários MUST
  representativos ainda abertos na matriz continuam dentro do aceite.

A fila detalhada e dependências estão em [Pendências](PENDENCIAS.md). Não há
estimativa em horas: BETA-01 depende da disponibilidade e desbloqueio físico do aparelho; os critérios MUST residuais da matriz também precisam ser fatiados e validados.
