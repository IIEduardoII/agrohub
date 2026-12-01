# Pesquisa de IA AgroHub

Atualizado em 08/11/2026. Pesquisa documental apenas; nenhuma inferência, download de modelo, treino, chamada remota ou envio de foto foi feito nesta etapa.

## IA visual: candidato ONNX

Fonte primária: [model card `rodynaemad/plant-disease-dinov2-small`](https://huggingface.co/rodynaemad/plant-disease-dinov2-small).

| Item | Informação publicada no card |
|---|---|
| Tarefa | Classificação de folha individual, conjunto fechado de 38 classes de cultura/condição em 14 culturas |
| Cobertura | PlantVillage; doenças e classes saudáveis. Soja aparece somente saudável, sem classe de doença de soja |
| Dados | 54.305 imagens PlantVillage; 10.862 no teste; imagens de laboratório de folhas destacadas em fundo simples |
| Split/métrica | O card reporta split agrupado por folha quando os IDs existem: 98,9% accuracy e 98,5% macro-F1 no modelo base; int8: 98,7% accuracy e 98,1% macro-F1. As métricas são do dataset de laboratório, não da fazenda |
| ONNX | Quantizado int8 anunciado em 24 MB; entrada `pixel_values` 1×3×224×224 com normalização ImageNet; saída inclui logits e features |
| Licenças declaradas | Classificador: CC BY-SA 4.0; backbone DINOv2: Apache 2.0; dataset PlantVillage descrito pelo card como CC BY-SA. Confirmar atribuição/compartilhamento antes de redistribuir artefatos |
| Limites | Desempenho em imagens de campo pode cair; classificador fechado sempre escolhe uma classe; OOD e soja precisam de validação independente |

**Decisão:** não baixar nem integrar este candidato para diagnóstico de soja. Não exibir suas classes como suporte a doenças de soja. Não executar treinamento sem dados de campo licenciados, rótulos revisados por especialista e protocolo independente contra vazamento de fazenda/sessão/planta.

## Treinamento

- Hardware consultado: Intel i7-4770HQ, 8 CPUs, 15 GiB RAM, sem GPU NVIDIA detectada; aproximadamente 295 GB livres na estação na inspeção inicial.
- Nenhum dataset de campo licenciado e rotulado do Paraná foi encontrado no checkout. Nenhum dado de usuário pode ser reaproveitado como rótulo.
- Não foi obtido nem iniciado compute externo. Nenhum treino foi executado; não há métricas de treinamento AgroHub.
- Resultado de aceite nesta etapa: bloqueio honesto do treino, sem alegação de modelo regional. Um futuro pipeline precisa registrar versão/hash, licenças separadas, split agrupado por fazenda/sessão, macro-F1 por classe, calibração/abstenção e paridade fonte↔ONNX.

## IA textual: Workers AI

- Conta Cloudflare acessível ao conector; o endpoint de subscriptions retornou zero assinaturas ativas. O catálogo atual lista modelos de geração textual, incluindo `@cf/openai/gpt-oss-120b` e vários modelos Meta/Z.ai. Nenhuma inferência foi feita.
- A documentação oficial informa cota gratuita de **10.000 Neurons por dia**; acima disso exige Workers Paid e pode cobrar. Modelos de grande porte específicos podem exigir plano pago mesmo quando outros modelos estão disponíveis no catálogo. Referências: [preços Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) e [mudanças de elegibilidade dos modelos](https://developers.cloudflare.com/changelog/post/2026-07-28-models-require-workers-paid/).
- **Decisão:** não escolher modelo só porque aparece no catálogo. A implementação Vercel permanece desligada até haver um secret de servidor (nunca no browser), modelo confirmado como Free, monitoramento de cota e circuit breaker testados. Sem inferência de fotos; se a cota acabar, manter pergunta local e interromper o envio.

## Push

Firebase Cloud Messaging permanece opcional e desativado: sem projeto/credencial conectado ou dispositivo de teste nesta sessão. Não foram solicitadas permissões nem enviadas notificações.
