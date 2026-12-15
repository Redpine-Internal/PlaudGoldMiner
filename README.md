# EHS Insights

Transforma conversas de trabalho gravadas na EHS Brasil em inteligência de negócio.

A Andresa grava reuniões, treinamentos e conversas de corredor num [Plaud](https://plaud.ai).
São centenas de horas por ano em que clientes dizem, sem perceber, o que precisam comprar.
Ninguém tem tempo de reouvir aquilo — então o conhecimento morre no gravador.

Este sistema ingere todas as gravações, entende o que foi dito e responde três perguntas
que ninguém conseguiria responder à mão:

1. **O que se repete?** Um tema mencionado em 8 de 50 conversas não é acaso — é demanda.
2. **O que disso vira receita?** Nem todo padrão é oportunidade. O sistema qualifica.
3. **O que eu publico sobre isso?** Cada oportunidade vira pauta de conteúdo com evidência.

Confira as fontes antes de usar um resultado comercial. A localização de uma fala na
transcrição confirma o texto. A atribuição do falante e a interpretação exigem revisão.
Pautas legadas podem aparecer sem trecho de origem.

---

## O produto

### Da gravação ao insight

```
Plaud (gravações)
   ↓  ingestão diária + botão de sync manual
Conversa  — transcrição, resumo, participantes, data
   ↓  análise em lote sobre as N conversas mais recentes
Insight cruzado  — tema convergente + recorrência ("8 de 50 = 16%") + evidências
   ↓  qualificação por IA
   ├─→ Oportunidade real  — tem dor, evidência, aderência ao negócio e ação recomendada
   └─→ Padrão observado   — recorrente, mas ainda não acionável; segue monitorado
   ↓
Tema de negócio  — agrupa ofertas iguais escritas com títulos diferentes
   ↓
Pauta de conteúdo → rascunho → publicação
```

### Conceitos do domínio

| Conceito | O que é |
|---|---|
| **Conversa** | Uma gravação do Plaud já ingerida: data, transcrição, resumo. Unidade de evidência de todo o resto |
| **Insight cruzado** | Convergência detectada entre várias conversas. Sempre carrega recorrência e evidências |
| **Recorrência** | A medida "X de Y conversas (Z%)". Nunca contagem absoluta sem denominador |
| **Oportunidade real** | Insight que passou na qualificação: dor identificada, evidência rastreável, aderência ao negócio, recomendação acionável |
| **Padrão observado** | Tema recorrente que **não** se qualificou. Vale acompanhar, não pede ação |
| **Evidência** | Trecho-fonte de uma conversa específica, sempre com link para a origem |
| **Hipótese de metodologia** | Abordagem proposta pela IA. Marcada como hipótese; exige aprovação humana |

Oportunidades têm taxonomia fechada — **treinamento**, **consultoria** ou **sistema** — com
subtipo livre sugerido pela IA (ex.: "Treinamento NR-35").

O glossário completo, com os termos a evitar, está em [`CONTEXT.md`](./CONTEXT.md).

### O que o usuário faz no sistema

| Área | Para quê |
|---|---|
| **Conversas** | Navegar as gravações ingeridas, ler transcrição e resumo, ver as oportunidades que cada uma gerou |
| **Novos Negócios** | Oportunidades qualificadas, agrupadas por tema recorrente, com recorrência e evidências. Priorização manual |
| **Conteúdos** | Pautas sugeridas a partir das oportunidades; geração de rascunho integral (artigo, post, carrossel, roteiro) |
| **Projetos** | Quadro de tarefas por oportunidade, com geração de ações por IA |
| **Assuntos de Interesse** | Enriquecimento de ideias com material de referência |
| **Clone** | Chat sobre a base — pergunta em linguagem natural, resposta com as conversas como contexto |
| **Perfil / Configurações** | Dados do usuário e operação da ingestão |

---

## Tecnologias

| Camada | Escolha | Por quê |
|---|---|---|
| Framework | Next.js 16 (App Router, Turbopack) | UI e API no mesmo projeto; build standalone para container |
| UI | React 19, Tailwind v4, shadcn/ui | — |
| Estado | Zustand, SWR | Estado local simples; cache de dados no cliente |
| Banco | Supabase Postgres + Drizzle ORM | Compartilhado com os agentes n8n; migrou de SQLite/libSQL |
| Autenticação | Supabase Auth (email/senha) | Sessão validada no middleware, a cada request |
| IA | Azure OpenAI para análise e Clone via AI SDK | `generateObject` com schema Zod garante saída estruturada |
| Ingestão | API do Plaud | Varredura completa e idempotente, com reconciliação diária |
| Automação | n8n (webhooks) | Pipeline de embeddings e agentes, fora deste app |
| Deploy | Docker → Google Cloud Run | Escala a zero; secrets no Secret Manager |

### Decisões que não são óbvias

**`conversations` é uma view, não uma tabela.** Ela projeta `meetings` + `summaries` com
triggers `INSTEAD OF`. Consequência prática: **não use `.returning()`** — o Postgres não
suporta em views com `INSTEAD OF`. Faça fetch-after-write.

**O token do Plaud vive no banco, não em env var.** O Plaud rotaciona o refresh token a cada
uso (validade 24h), então qualquer cópia estática — env, arquivo, Secret Manager — quebra no
primeiro refresh feito por outra instância. O refresh roda sob `SELECT ... FOR UPDATE` para
que instâncias concorrentes não invalidem o token uma da outra. Ver
[ADR-0001](./docs/adr/0001-tokens-plaud-persistidos-no-banco.md).

**Agrupamento de temas é cacheado.** Sem cache, abrir "Novos Negócios" gastaria cota da Azure
a cada visita.

**A ingestão avança em etapas.** O histórico registra o progresso. Uma transcrição
pode estar disponível enquanto o resumo ainda aguarda recuperação.

---

## Rodando local

O ambiente local roda **em container**, para espelhar o runtime do Cloud Run (build
standalone). `next dev` não reproduz o comportamento de produção — foi assim que um bug de
autenticação passou despercebido até chegar ao ar.

```bash
# crie o .env com as variáveis da seção abaixo
docker compose up -d --build
```

Disponível em **http://localhost:8090** (a 8080 costuma estar ocupada).

```bash
docker compose logs -f   # acompanhar
docker compose down      # derrubar
```

Para iterar em UI, `npm run dev` (porta 3000) é mais rápido — mas valide no container antes
de considerar pronto.

### Comandos

| Comando | O que faz |
|---|---|
| `npm run dev` | Servidor de desenvolvimento (porta 3000) |
| `npm run build` | Build de produção (gera `.next/standalone`) |
| `npm test` | Vitest com PostgreSQL efêmero quando `initdb` e `pg_ctl` estão disponíveis a um usuário comum |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript |
| `node --import tsx scripts/qa/sql-contracts.mts` | Contratos dos handlers com PostgreSQL obrigatório, provedor simulado e banco descartável |

---

## Variáveis de ambiente

O build incorpora as duas variáveis públicas do Supabase. O Cloud Run recebe os
segredos de execução pelo Secret Manager. Os arquivos `.env*` ficam fora do pacote.

**Obrigatórias**

| Variável | Para quê |
|---|---|
| `MEETINGS_DATABASE_URL` | Postgres do Supabase. Use o **pooler** em modo session (porta 5432): `postgresql://postgres.<ref>:<senha>@aws-0-<região>.pooler.supabase.com:5432/postgres`. O host `db.<ref>.supabase.co` é legado e não resolve mais |
| `NEXT_PUBLIC_SUPABASE_URL` | Cliente Supabase (embutida no bundle no build) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Idem — pública por design |
| `SUPABASE_URL_SISTEMA` · `SUPABASE_SERVICE_ROLE_KEY_SISTEMA` | Operações server-side |
| `AUTH_SECRET` | Assinatura de sessão |
| `AZURE_OPENAI_API_KEY` · `AZURE_OPENAI_RESOURCE_NAME` ou `AZURE_OPENAI_BASE_URL` · `AZURE_OPENAI_DEPLOYMENT` | Análise, redação e Clone |

**Opcionais**

| Variável | Efeito se ausente |
|---|---|
| `TYPESAFE_API_KEY` | Julgamento tipado, classificação de falantes e leitura de mercado indisponíveis |
| `EXA_API_KEY` | Pesquisa de mercado indisponível |
| `N8N_BASE_URL` ou `N8N_WEBHOOK_URL` · `N8N_WEBHOOK_SECRET` | Integração n8n inativa. Informe apenas a origem HTTPS, sem caminho. Se usar ambos, precisam coincidir |
| `INGEST_CRON_SECRET` | Segredo obrigatório da reconciliação agendada do Plaud |
| `PLAUD_INGEST_MIN_INTERVAL_MS` | Intervalo mínimo entre detalhes do Plaud; padrão `1200` ms para respeitar 60 requisições/minuto |
| `GOOGLE_CLIENT_ID` · `GOOGLE_CLIENT_SECRET` | Importação do Google Drive indisponível. **Não afeta o login** nem a ingestão do Plaud |
| `AZURE_OPENAI_TPM` | Assume 10.000 tokens/minuto |

Drive requer também `AUTH_SECRET` e callback OAuth `/api/auth/callback/google`.
O Cloud Build atual não injeta as duas variáveis Google. O login principal usa Supabase.
O ping do n8n verifica apenas a comunicação com o destino configurado. O Plaud usa o
token rotativo no banco. O arquivo do MCP é exclusivo do desenvolvimento local.

### Dados e fornecedores

O perfil editorial e o acervo são compartilhados pelos operadores autorizados.
Azure pode receber textos, títulos, fontes e o contexto selecionado no Clone.
TypeSafe recebe os trechos necessários ao julgamento e os resultados públicos para
avaliação de mercado. A pesquisa no Exa usa o termo de catálogo confirmado na tela.
O Plaud recebe pedidos de inventário e detalhe. O Drive lista arquivos e fornece
o documento escolhido após autorização. As rotas de anexos exigem sessão e usam
links assinados por 60 segundos. Mantenha o bucket `idea-enrichment` privado.

Os recortes de negócios têm continuidade por data e ID. A recorrência vale dentro de
cada recorte. Para exportar, `dateBasis=conversation` considera a data da fonte e
`dateBasis=artifact` usa a criação do artefato em UTC. A opção padrão `legacy`
mantém o comportamento anterior, com datas aplicadas apenas às conversas.

## Deploy

Na `main`, o GitHub Actions exige Node 22, PostgreSQL local, `npm ci`, lint,
tipagem, testes, build e inicialização standalone. O job de publicação confere o
commit atual. Ele isola o pacote antes da autenticação WIF e o envia ao Cloud Build.
O Cloud Build gera a imagem e publica no Cloud Run.

Antes de publicar alterações de esquema, aplique as migrações aditivas pendentes de
`scripts/migrations` em ordem no banco de destino e confira o resultado. A entrega
automática não executa SQL de produção. A base em `scripts/qa/fixtures/base.sql`
serve exclusivamente para ensaios locais de instalação e atualização. O pooler
usa TLS com verificação de nome e a [CA do Supabase](https://supabase.com/docs/guides/platform/ssl-enforcement).
Em uma reversão, redirecione o tráfego para a revisão saudável e preserve as
colunas, o histórico e as restrições de leitura dos anexos.

Após o primeiro deploy que inclui `INGEST_CRON_SECRET`, configure ou atualize a
reconciliação diária do Plaud com:

```bash
./scripts/configure-plaud-scheduler.sh
```

O job roda às 20:00 no fuso `America/Sao_Paulo`. Para outro horário, defina
`PLAUD_SCHEDULER_CRON` (formato cron) antes de rodar o script:

```bash
PLAUD_SCHEDULER_CRON="0 7 * * *" ./scripts/configure-plaud-scheduler.sh
```

O botão **Sincronizar com Plaud** continua disponível para uma atualização
imediata.

---

## Testes

Vitest cobre a lógica de negócio: análise em lote de oportunidades, reancoragem de trechos na
transcrição, agrupamento por tema e processamento de transcrição.

```bash
npm test
```

---

## Estrutura

```
app/            rotas (páginas + API)
components/     UI, por domínio
lib/
  ai/           cliente e serviços de IA
  db/           Drizzle: schema e conexão
  plaud/        ingestão: cliente, tokens, pipeline
  drive/        importação do Google Drive
  n8n/          cliente dos webhooks
  auth/         configuração do Auth.js
docs/           PRD, ADRs, especificações
```
