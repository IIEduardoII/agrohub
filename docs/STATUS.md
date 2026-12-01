# AgroHub Beta 0.1 — checkpoint

Atualizado em 19/11/2026. A revisão candidata corrigiu a inicialização local
sem certificados e passou os testes de persistência no Compose isolado.
Custo adicional R$ 0,00. Estado do Git e arquivos locais em
[EXECUTION_LOG.md](EXECUTION_LOG.md).

## Etapa atual

O cenário RF-10 de restauração individual de foto offline após recarga passou
em perfil efêmero; evidência e limites em
[evidence/rf10-individual-photo-offline-restore-2026-11-19.md](evidence/rf10-individual-photo-offline-restore-2026-11-19.md).
Orca 50.3 anunciou o controle após foco via AT-SPI; nenhum arquivo foi
escolhido e a vistoria não foi submetida. Próximo: **BETA-01**, validar PWA instalada no Android
(RF-09/12/14), dependente de desbloqueio físico. Estes não são toda a fila: RF-01–12 e RF-14–16 ainda têm
subcritérios MUST parciais na matriz.
Na sessão gráfica, AT-SPI encontrou o botão com nome “Adicionar fotos à
vistoria” e o foco programático chegou a ele, mas o trace do Orca só registrou
“ChatGPT” antes do fluxo de teste. O ensaio posterior abriu Opcionais, focou o
controle via AT-SPI e confirmou o anúncio “Adicionar fotos … vistoria”, button.

## IA local

Flags do servidor e do bundle estão ativas; o segredo configurado está montado
e o status local confirma texto/visão disponíveis. Chamadas sintéticas às
funções de texto e visão responderam; nenhuma pergunta real, foto do usuário
ou PII foi enviada. O bundle atual não mostra a pausa da captura anterior,
compatível com shell antigo na aba/PWA. O billing não foi inspecionado; a conta
Free e sem pagamento foi confirmada pelo usuário. Ver [evidência RF-13](evidence/rf13-local-ai-config-2026-11-19.md).

## Último ponto concluído

Compose padrão sem certificado passou em HTTP. TLS opcional passou em loopback.
Conta e JPEG/PDF sintéticos sobreviveram a parar/iniciar e recriar containers
com o mesmo volume. Vitest 63/472, TypeScript e build Vite passaram. SQLite
íntegro e FK0. Em 19/11, recuperação de restore passou nos três checkpoints
sintéticos. Teclado, nome acessível e foco visível do input de foto da ocorrência
passaram em DEMO, sem enviar arquivo ou salvar registro.
Evidências: `evidence/g10-compose-persistence-2026-11-18.md`,
`evidence/rf14-occurrence-photo-keyboard-2026-11-19.md`,
`evidence/rf11-interrupted-restore-checkpoints-2026-11-19.md` e
`evidence/rf08-library-offline-download-2026-11-19.md`.

## Regras e dependências

Reexecutar somente verificações afetadas por uma alteração. Usar fixtures
sintéticas. Não tocar no volume principal, não aplicar migrations históricas
sem backup verificado/decisão operacional, e não fazer chamadas de IA quando
custo/cota forem desconhecidos; nenhuma chamada paga é permitida.
Android conectado `[ID do aparelho omitido]` mas com Keyguard ativo (`showing=true`); aguarda
desbloqueio físico e não foi manipulado. Não repetir restauração individual da
foto após reload, download offline, checkpoints sintéticos de restore ou
teclado/nome/foco da foto.
