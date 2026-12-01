# ADR-001 — Preview acadêmico Vercel + Supabase com custo limitado a zero

- **Status:** Supabase Free Preview criado; migrations, RLS e bucket privado aplicados sem dados reais. Vercel e aplicação ainda não migrados.
- **Data:** 08/11/2026.
- **Decisores:** titular do projeto, que pediu análise/execução e confirmou uso exclusivamente acadêmico não comercial do Preview Hobby.

## Contexto

O app ativo é React/Vite/TypeScript + Express/tRPC + Drizzle/better-sqlite3, com SQLite em volume Docker, uploads no mesmo volume e IndexedDB no navegador. A solicitação deste turno propõe futuramente um Preview privado, Supabase como banco/Auth/Storage, Workers AI apenas para texto, ONNX local para fotos e FCM opt-in. Requisitos já vigentes: R$ 0,00, sem licença/compra/upgrade, preservar a instância local, não expor público nem remover a origem, e não enviar foto a provedor externo.

O checkout não tem commits e todos os arquivos estão não rastreados. Antes de qualquer ação externa, foi criado backup SQLite online mais cópia de mídia, com integridade, FK, hashes e restauração isolada aprovados. O projeto Supabase Free foi criado na organização aprovada pelo usuário após cotação em US$ 0/mês. Vercel não lista times/projetos acessíveis.

## Decisão

- Tratar Vercel/Supabase como Preview acadêmico em construção, mantendo a implantação local funcional e preservada durante a migração.
- Vercel Hobby só pode ser usado para demonstração acadêmica não comercial; qualquer operação de fazenda como serviço comercial exige outra decisão e custo zero comprovado, portanto não será feita nesse plano.
- Supabase Free foi cotado e criado com custo nominal zero. Cotas são limites de bloqueio; não configurar pagamento, excedente nem upgrade. Reconhecer pausa após uma semana sem atividade e cotas reduzidas.
- PostgreSQL foi criado por migrations. As 15 tabelas têm RLS, o bucket `agrohub-private` é privado e os advisors de segurança/saúde não apontam achados. O RLS de leitura foi verificado com fixtures sintéticas em transações revertidas; escritas, Auth e Storage ainda precisam de testes completos. Nenhum segredo privilegiado vai ao cliente.
- UI mantém IndexedDB e modo local; sync usa IDs estáveis/idempotentes, estado visível, fila offline e conflitos preservados. Uma sessão expirada impede envio remoto, sem eliminar a fila.
- API Express/tRPC pode ser mantida como Node Function após remover `listen`, SQLite e dependências de estado persistente; Vercel documenta suporte a Express. Vite continua publicando os arquivos estáticos.
- Fotos são migradas somente após auth/RLS/Storage testados e consentimento de cutover; suas chaves/hashes e relações são preservados. ONNX é local. Workers AI recebe apenas texto/contexto autorizado e interrompe quando cota free acaba. FCM fica opcional até a checagem de consentimento/credenciais.

## Alternativas

1. **Manter apenas Docker/SQLite local:** menor risco e já operacional, porém não atende ao novo pedido do prompt por Preview em nuvem; continua ativo como rollback e operação sem rede externa.
2. **Supabase Free + Vercel Hobby:** escolhido apenas para Preview acadêmico. Custo nominal zero dentro de cotas; limitações: Hobby não comercial, Supabase pode pausar após 1 semana inativo, storage/DB pequenos e proteção Preview via Vercel Authentication (password protection não disponível no Hobby).
3. **Supabase Pro/Vercel Pro/Cloudflare Paid:** recusado pelo limite estrito R$ 0,00.
4. **Auto-hospedar tudo:** gratuito em licença, mas exige operação local, manutenção e não produz preview serverless; não resolve o objetivo hospedado.

## Consequências e riscos

- Não prometer disponibilidade 24/7 para Supabase Free; ao pausar ou alcançar quota, a sincronização remota deve parar e a fila local permanecer intacta.
- Dados reais não serão colocados no Preview até ser privado, seguro, restaurável e aprovado. Seed sintético primeiro.
- Vercel Hobby é inelegível para uso comercial; a confirmação atual é que a finalidade é demonstração acadêmica não comercial.
- Existe 1 usuário local com hash bcrypt e UUID. A documentação Supabase informa suporte a bcrypt e UUID customizado em certas rotas de migração, mas o método exato precisa de prova antes de planejar retenção de senha.
- O modelo ONNX pesquisado não cobre doença de soja e usa licença CC BY-SA 4.0; não será apresentado como triagem de soja. Falta dataset licenciado e rotulado de campo para Paraná.
- Esquema atual não registra ciclos/safras nem análises/correções IA. Só migra o que existe; expansão exige migration separada e decisões de negócio.
- Rollback: deixar volumes e serviço locais intocados; banco remoto permanece preview até validação. Remover/cortar origem não faz parte deste ADR.

## Critérios para revisar

Rever este ADR se: cotação não for zero, quota/licença mudar, Vercel negar uso não comercial, segurança RLS não for comprovável, espaço de fotos exceder Free, ou o titular pedir uso operacional/comercial/público.
