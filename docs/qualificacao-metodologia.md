# Qualificação de oportunidades — metodologia

A FR-12 está em validação. O serviço fica desligado por padrão. A avaliação do piloto foi feita por agentes de IA.

## O que a qualificação procura medir

O prompt de mineração em lote usa a recorrência da dor como base para o
`score` de 0 a 100. Uma dor pode ser frequente em reuniões de consultoria
sem que o cliente esteja buscando contratar outro serviço. A FR-12 examina
se o cliente relatou o problema e manifestou intenção de agir sobre ele.
Mesmo com intenção, a solução pode ser interna.

No piloto, a nova regra reconheceu mais diálogos, mas deixou de classificar
como intenção um pedido de proposta. O cliente podia estar descrevendo uma
parte da hipótese registrada. Por isso, o sistema destaca o pedido e seu
trecho de origem separadamente da categoria. A avaliação não sustentou
substituir o critério atual. Nenhuma das duas leituras estima conversão.

## Decisões de desenho

**Categorias, não nota.** Rackham mediu tipo, não quantidade: nenhuma quantidade
de dor implícita vira dor explícita. E o JOLT Effect (Dixon & McKenna) mostra que
40-60% dos negócios perdidos terminam em "nenhuma decisão" — dor alta é
compatível com zero compra. Numa nota somada, esse caso vira "nota média",
indistinguível de um caso morno. É estado próprio, com tratamento próprio.

**Perguntas binárias sobre fatos verificáveis, composição em código.** É o padrão
que o produto já usa no filtro de recorrência (`opportunity-batch-analyzer.ts`,
regra das 2+ conversas): a IA propõe, o código decide. A política fica auditável.

**Toda resposta "sim" exige trecho literal citado.** Sem trecho, é "não".
Converte ambiguidade em falso negativo — conservador e conferível.

## As perguntas

Fonte entre parênteses. `true` sempre significa "o fato está presente".

### Bloco A — Dor

| # | Pergunta | Fonte |
|---|---|---|
| A1 | O cliente relatou problema atribuído à própria empresa? | SPIN — Implied Need |
| A2 | Nomeou consequência de negócio (multa, parada, retrabalho, perda)? | Sandler nível 2 |
| A3 | A consequência foi quantificada (valor, prazo, volume)? | MEDDIC — Metrics |
| A4 | Expressou impacto pessoal sobre si (responsabilidade, cobrança)? | Sandler nível 3 |
| A5 | A implicação foi verbalizada espontaneamente, sem ser extraída? | SPIN — Implication |

**A1 é condição necessária.** A3 aceita faixa e ordem de grandeza; adjetivos
("caro", "muito") não contam. A4 é sobre o que foi dito, nunca sobre tom
inferido.

### Bloco B — Gatilho

| # | Pergunta | Fonte |
|---|---|---|
| B1 | Foi citada data ou prazo específico? | MEDDPICC — deadline |
| B2 | A origem do prazo é externa e verificável? | qualificador de auditabilidade |
| B3 | Foi nomeada consequência do descumprimento? | MEDDPICC — consequence |

`gatilho = B1 ∧ B3` — a conjunção é obrigatória na definição de compelling
event. Perguntar a conjunção direto esconderia qual perna falhou.

**B2 não entra na conjunção.** A origem do prazo não faz parte da definição:
regulação é exemplo canônico, não requisito. "O CEO quer isso antes do ciclo de
metas, senão perdemos o orçamento" é gatilho completo.

⚠️ **B2 não pode entrar em ordenação como bônus.** Prazo regulatório é mais
checável, então treinamento de NR subiria sistematicamente sobre programa de
cultura — por propriedade do instrumento, não por mérito. Usar só como flag de
confiança.

Gatilhos não regulatórios reconhecidos: renovação contratual, fim de exercício
fiscal, iniciativa interna com prazo, acidente ocorrido, auditoria de cliente,
certificação voluntária, due diligence.

**Troca de liderança não é compelling event** — nenhuma fonte sustenta. É janela
de timing (campo separado), sem data-limite nem penalidade.

### Bloco C — Intenção

| # | Pergunta | Fonte |
|---|---|---|
| C1 | O cliente verbalizou desejo ou intenção de resolver? | SPIN — Explicit Need |
| C2 | Solicitou proposta, escopo ou orçamento? | SPIN — forma comportamental |
| C3 | Levantou preço por iniciativa própria? | conversation intelligence |
| C4 | O cliente assumiu um próximo passo com data e participante? | next-step commitment |
| C5 | Perguntou sobre processo de contratação (não sobre conteúdo)? | conversation intelligence |

**C1 é a pergunta mais importante do conjunto** — o único preditor validado em
venda grande. C3 e C5 têm peso menor: são padrão observado por fornecedores
(Gong, Chorus), não pesquisa revisável. C4 se sustenta por ser a operacionalização
comportamental do Explicit Need — duas tradições independentes no mesmo sinal.

### Blocos D, E e guardas

D1-D4 (poder): autoridade, stakeholders, champion, processo de decisão — MEDDIC.
Qualificam, não entram na nota de dor.

E1-E3 (risco): concorrente mencionado, objeção de preço, adiamento sem data.
E3 é marcador de indecisão (JOLT).

**G1 — modalidade:** a demanda é pontual de escopo fechado (curso, laudo, EPI)
ou programa continuado (cultura, governança, sistema)? Classifica a demanda, não
a empresa. Na dúvida, consultivo.

**G2 — validade do corpus:** é diálogo com participação substantiva de mais de
um lado, ou exposição unilateral (palestra, aula)? Na dúvida, exposição — o
custo do falso positivo já se materializou com 27 palestras mineradas.

## Composição

```
dor_propria  = A1                        // condição necessária
dor_profunda = A2 ∨ A3 ∨ A4              // Sandler nível 2 ou 3
gatilho      = B1 ∧ B3                   // deadline ∧ consequência

pedido_vinculado = C2 ∧ mesmo_id_de_fala_em_C2_vinculo
intencao = G2 ∧ A1 ∧ (C1 ∨ pedido_vinculado ∨ C4)
alerta_na_conversa = C2 ∨ N1
```

Categorias avaliadas em ordem; a primeira que casar vence. `¬G2` sai do pipeline;
`¬A1` é menção sem dor. O quadrante **dor forte + gatilho + sem intenção** é
categoria própria, não posição baixa numa escala — pede abordagem diferente.

## Estado da atribuição de falante

Determinado **em código**, testando a presença de `Speaker N:` ou `Locutor N:`. Nunca perguntando
ao modelo quanto ele confia em si.

| Estado | Condição | Efeito |
|---|---|---|
| `marcado` | Tem marcação e lado resolvido | Conjunto completo |
| `inferido` | Sem marcação, lado decidível por conteúdo | Desativa A5 e D1 |
| `ausente` | Sem base para decidir lado | A2-A3, B1-B3, E1-E3 e N1. C2 somente de cliente identificado no turno. **Não classifica dor ou intenção** |

⚠️ **Não misturar `marcado` e `inferido` na mesma fila ordenada.** As taxas de
falso negativo diferem por construção, e gravação antiga pareceria pior por
causa do instrumento.

A flag fica **ao lado** da categoria, não dentro: a categoria diz o que a
evidência mostra; a flag diz o quanto se confia na leitura.

## O que já está implementado

- `lib/plaud/client.ts` — preserva `Speaker N:` na ingestão
- `scripts/reprocess-speakers.mts` — 248 transcrições do acervo recuperadas
- `lib/ai/services/speaker-side.ts` — classifica lado por falante
- `scripts/verify/measure-speaker-sides.mts` — mede viabilidade

**Medição de 21/09:** 15% de fala indeterminada em 12 conversas (limite: 30%).
Em 10 das 12, abaixo de 8%. A medição de falantes por si só não valida o eixo de intenção.

## Implementação experimental

A API `/api/opportunities/[id]/qualification` usa a sessão do aplicativo. A consulta
mostra a fonte que será analisada e a última avaliação compatível. O botão
**Qualificar com IA** envia a revisão da prévia. A análise usa uma única
conversa elegível por vez, para evitar combinar a necessidade de um cliente
com o pedido de outro. A conversa direta tem preferência. Na falta dela, vale
a fonte vinculada mais recente com texto.

Os rótulos numéricos `Speaker` e `Locutor` mantêm o prefixo de origem.
Variações de caixa, espaçamento e zeros à esquerda não criam outra pessoa.
Prefixos distintos com o mesmo número não autorizam combinar identidades.
Não se deduz o lado pelo número nem se altera a transcrição original.

O serviço reaproveita os lados somente se a versão da régua e a revisão da
transcrição coincidirem. Havendo marcação sem classificação atual, ele tenta
resolver os papéis na fonte selecionada. A análise do negócio considera no
máximo 64 frases inteiras de até 600 caracteres. Um aviso indica o uso de
amostra. Se a citação da fonte selecionada aparece uma única vez no texto
atual, até 13 dessas frases priorizam o trecho e sua vizinhança.
O serviço preserva espaço para o restante da conversa, pedidos e termos da
hipótese. A citação orienta somente a seleção, inclusive em registros sem
marcação de fala. Ela não comprova o papel do falante, a dor ou a intenção.
Alterar a citação da fonte selecionada invalida a avaliação em cache.
O serviço confere cada evidência contra o texto e rejeita ambiguidades.
G2 exige duas falas distintas e substantivas, uma do cliente. Um interlocutor
sem lado definido pode participar da troca sem receber um papel presumido.
O julgamento de dor própria continua restrito a falas do cliente.
São examinados até três pares
próximos. A ausência de confirmação pode decorrer de contexto insuficiente.
As respostas negativas representam ausência de evidência aceita.

Após validar a atribuição, G2 e A1, a composição distingue intenção com ou
sem gatilho, dor profunda com ou sem gatilho e dor relatada. Sem A1, o resultado
é menção. Atribuição ausente impede classificar dor. O recorte **Diálogo
não confirmado** mantém as conversas disponíveis para conferência.
O filtro **Negociação a conferir** inclui também os casos fora do pipeline.
O servidor exige um pedido do cliente (C2) ou uma negociação
em andamento com a consultoria (N1). N1 inclui negociação de proposta, preço
ou fornecedor. A simples ocorrência de palavras só aparece como pista no
detalhe. N1 exige probabilidade e confiança da referência de pelo menos 0,70.
O sinal pode vir de qualquer lado e não promove a intenção.

C2 é um pedido vigente na conversa. Só contribui para a intenção quando a
escolha de vínculo também indica a mesma fala com confiança de pelo menos
0,70. Se pedido e objeto estiverem fragmentados, o trecho pode incluir até
duas frases anteriores ou a frase imediatamente seguinte a uma solicitação
incompleta do mesmo turno, num intervalo literal de até 600 caracteres.
Quando a citação precisa ser expandida, o vínculo de uma frase isolada
não basta para promover a intenção. O pedido fica para conferência.
Um cliente explicitamente identificado pode formular um pedido mesmo
quando há mais de 30% de fala sem atribuição. Nesse caso o pedido fica
visível para acompanhamento, com vínculo e intenção desligados. A condição
global de atribuição permanece obrigatória para qualificar o negócio. A mesma frase comercial não pode contornar esse teste aparecendo
como C1 ou C4. C4 exige fala do cliente. Prazo e consequência medem urgência,
inclusive em serviço pontual. Uma retratação reconhecida pode invalidar
ações anteriores. A detecção textual tem limites com ironia, múltiplos temas
e desistências de outro assunto na mesma reunião.

A indicação só aparece para negócios já avaliados e corresponde à fonte
exibida. A lista
geral é cronológica. Os filtros separam os estados de atribuição e as pendências.
Não há classificação relativa de mérito por categoria. Os temas usam recorrência
e a prioridade manual continua independente da avaliação.

O banco armazena a categoria, a atribuição e as posições dos trechos no texto
original. Mudanças de fonte, texto, tipo, papéis, título ou dor invalidam a
leitura anterior. Uma revisão desatualizada retorna HTTP 409. Alterações nas
regras exigem atualizar a revisão em `lib/qualification/query.ts`.
A revisão `fr12-8` invalida as qualificações anteriores, inclusive em fontes
com rótulos em inglês. Em um ambiente de teste com avaliações antigas,
recalcule-as antes de comparar filtros e contagens. Uma exposição antiga
pode reaparecer na lista como pendente até esse recálculo. A fila de
falantes mantém a restrição de tipo e revisita os registros elegíveis com
`Locutor` ainda sem a versão 2 do leitor, inclusive os ignorados pelo leitor
anterior. Essa etapa pode consumir chamadas de IA quando publicada.

### Triagem de conversas antes do cadastro

Com a FR-12 habilitada, abra **Novos Negócios** e selecione **Triagem de
conversas**. O painel consulta até 25 conversas processadas por vez. A contagem
inclui as que não geram indícios. É possível avançar mesmo após um lote vazio.
A busca e os filtros da lista de negócios não afetam a triagem.

- Por padrão aparecem conversas sem vínculo direto ou secundário. A opção
  **Incluir conversas com negócio vinculado** acrescenta as que sustentam
  pelo menos um negócio ativo. Vínculos apenas com negócios descartados
  ficam de fora nos dois modos.
- A fonte precisa ter transcrição não vazia e tipo elegível para mineração.
  Conversas sem classificação e treinamentos ficam fora da consulta.
- **Possível pedido** indica linguagem de solicitação de preço, escopo ou
  proposta. **Menção a conferir** inclui ofertas e condições em discussão.
  **Solicitação a conferir** preserva a pista quando há ressalvas sobre a
  transação ou sobre quem fez o pedido.
  O painel mostra uma frase ou trecho contínuo de até 600 caracteres por
  reunião. O link abre a conversa em nova aba.
- A triagem usa regras locais. Além da frase, considera até três frases de
  cada lado para reconhecer encenações, contratos em execução e decisões
  comerciais. Um pedido tem precedência sobre uma menção. Uma retirada
  reconhecida invalida sinais anteriores. A identificação de interlocutores,
  mudança de assunto e ironia ainda podem causar erros.
- Uma pergunta sobre quando o prestador pode entregar a proposta é pista
  de pedido. A data de execução do serviço e o prazo de aceite da proposta
  têm outro sentido. Perguntas sobre como obter uma oferta podem gerar
  uma menção quando há intenção de contratação nas falas próximas ou o
  prestador explica o envio. A citação preserva apenas a frase selecionada.
  Esta regra não identifica os falantes nem confirma que haverá compra.

A rota autenticada `GET /api/opportunities/screening` exige a mesma variável
de habilitação. Usa cursor por data e identificador, vinculado ao modo de
consulta. Cada página reflete os vínculos existentes naquele momento.
Reinicie a triagem após mudanças de classificação, data ou vínculo.

A triagem local dispensa chamadas de IA e não grava resultados. Não modifica
C2, N1, categorias, atribuição de falantes, cache ou fila de mineração.
Um alerta histórico pode já ter sido atendido. A ausência de alerta
também não permite descartar uma conversa. Na [avaliação cega](./revisao-humana.md),
meça separadamente a sustentação das frases encontradas, as perdas em
conversas sem alerta e a existência de desfechos posteriores comprovados.

### Quem fez o pedido

O painel mostra a autoria da frase em separado. A ordem dos participantes,
o número do locutor e o fato de alguém perguntar o preço são insuficientes
para identificar o comprador. A triagem mantém o alerta mesmo quando a
autoria é incerta. O papel de um participante também não prova que houve
negociação, contratação ou receita.

- A verificação local considera identificação explícita, registros da versão
  atual vinculados ao texto exato e indícios em outras falas do participante.
  Para inferir um lado pelas falas, exige duas linhas com conteúdo distinto e
  dois tipos de evidência. Na linha do alerta, só contam frases concluídas
  antes da solicitação. Uma repetição idêntica não acrescenta evidência.
  Mudanças de caixa
  e zeros à esquerda são normalizados dentro do mesmo prefixo. `Speaker 1`
  e `Locutor 1` permanecem separados.
- Registros com confiança inferior a 0,40, fora do intervalo de zero a um ou
  em conflito para o mesmo rótulo ficam indeterminados. Uma divergência entre
  os lados atribuídos ao autor impede a confirmação. O painel sinaliza
  possíveis citações, compras da consultoria, coleta de insumos, ofertas,
  execução de contrato e fechamento posterior.
- Com a análise opcional habilitada, **Conferir autoria com IA** envia
  `mode: "papeis"` na mesma rota de análise, somente para uma conversa com
  alerta local. A consulta custa até uma chamada adicional. Mantém a frase
  selecionada, sem enviar o diagnóstico comercial ou o título. O classificador
  recebe falas agrupadas por participante e pode ver a íntegra de falas curtas.
  A proteção de contatos tem os mesmos limites descritos a seguir.
- A consulta externa exige um autor numerado sem identificação conclusiva
  ou conflito, com fala suficiente, e de dois a seis participantes com pelo
  menos 120 caracteres úteis cada. Para cada um, usa até 1.800 caracteres
  de fala, do começo e do meio quando necessário. Uma fala reconhecida como
  relato de terceiros fica sem atribuição comercial e dispensa essa consulta.

O resultado da consulta especializada distingue três situações.

| Evidência | O que aparece no painel | Resposta da rota |
|---|---|---|
| Autor e outro participante em lados opostos, compatíveis com os registros | Fala atribuída ao cliente ou à consultoria | `role.author` definido e `role.basis = classificador` |
| Autor com papel sustentado e outro participante com papel incerto | Autoria parcial, com indicação do lado provável | `partialAuthor` definido, `missing = outro_lado` e `role.author = indeterminado` |
| Autor incerto, papéis em conflito ou evidência insuficiente | Autoria incerta e ressalvas disponíveis | `role.author = indeterminado`, sem `partialAuthor` |

O classificador usa a mesma confiança mínima de 0,40 para o autor.
Uma pontuação inválida, confiança ausente ou nula, contradição com o registro
de outro participante ou participantes todos do mesmo lado não sustentam uma
hipótese parcial. Uma evidência bilateral precisa de pelo menos uma contraparte
compatível. Um terceiro com classificação conflitante não serve de contraparte.
Compras e ofertas da consultoria podem indicar o papel dela. O painel mantém
a ressalva para que essas falas não sejam confundidas com pedidos do cliente.

A hipótese parcial fica restrita à apresentação da citação examinada.
Não alimenta a avaliação contextual, a classificação persistida, C2 ou N1.
Se o contexto apontar pedido na mesma frase e houver autoria parcial do
cliente, o painel mostra **Possível pedido do cliente · autoria parcial**.
Uma fala diferente mantém a avaliação independente com aviso sobre o trecho.
Uma nova revisão da conversa descarta o vínculo com a pista anterior.

Para reproduzir os testes locais, execute
`npm test -- lib/qualification/commercial-role.test.ts lib/qualification/contextual.test.ts app/api/opportunities/screening-context-postgres.test.ts`.
O teste de navegação em `scripts/qa/qualification-browser.mjs` usa respostas
simuladas. Para validar em diálogos reais, meça separadamente o acerto entre
os papéis atribuídos, a frequência de abstenção e a confirmação de ambos os
lados na frase sinalizada. Mantenha casos sem alerta na avaliação de detecção.

### Leitura contextual opcional

A triagem local funciona sem a segunda etapa. Para testar **Contexto com IA**
em ambiente isolado, o servidor precisa de `COMMERCIAL_QUALIFICATION_ENABLED=true`,
`COMMERCIAL_CONTEXT_ENABLED=true` e `TYPESAFE_API_KEY`. A segunda variável
fica desativada por padrão. A configuração da FR-12 também afeta a análise
em lote descrita adiante.

O seletor lista as conversas profissionais já percorridas, inclusive as sem
indício local. Reuniões internas e conversas informais ficam fora do envio.
A consulta da lista não envia texto ao provedor. O botão **Conferir contexto
com IA** aciona `POST /api/opportunities/screening` para uma conversa por vez.
O corpo contém a referência da reunião, a revisão e a opção de incluir
vínculos. O modo de autoria é opcional. O servidor revalida os dados
antes e depois da análise. Uma mudança
de fonte exige reiniciar a triagem.

Cada leitura de contexto envia ao TypeSafe até duas requisições pagas. O texto pode
incluir a conversa inteira se ela for curta. O serviço substitui padrões de
e-mail, URL, telefone e documentos brasileiros. Nomes, empresas e outros
dados identificáveis podem permanecer. Não há garantia de anonimização.

1. A seleção usa até 64 falas ou fragmentos com até 12 mil caracteres de
   texto no total. Em reuniões longas, reserva espaço para o começo, o fim,
   trechos distribuídos e o entorno de possíveis sinais comerciais. O leitor
   vê a posição original. Papéis previamente classificados só são usados com
   versão e revisão de transcrição válidas.
2. A primeira consulta faz três perguntas independentes. Mede a existência
   de negociação, escolhe uma fala sobre a oferta e procura uma solicitação
   direta do comprador. A pista de pedido da regra local também pode reservar
   espaço na amostra e acrescentar uma terceira candidata. Mesmo com nota
   geral baixa, cada candidata segue para conferência se for uma citação
   literal única, com até 600 caracteres e pelo menos duas palavras. Uma
   desistência reconhecida no texto integral veta as falas anteriores.
3. A segunda consulta recebe as referências distintas em ordem cronológica.
   As notas anteriores e a origem das escolhas ficam de fora. Para cada fala,
   o serviço avalia se a consultoria vende o serviço ao interlocutor, se a
   negociação é concreta e continua aberta, se o autor é o comprador e se a
   própria fala contém um pedido. Cada citação passa pelas verificações
   locais de autoria e relato, inclusive quando a IA escolhe outro trecho.
   Os critérios de falas diferentes nunca se somam para gerar um alerta.
4. Um pedido exige pelo menos 0,70 em direção da venda, vigência, autoria do
   comprador e solicitação na mesma fala. A primeira consulta de preço pode
   passar mesmo sem negociação formal. Uma oferta própria não vale como pedido.
   Um conflito entre a identificação da consultoria e uma compra atribuída
   a ela impede a confirmação. Havendo vários pedidos, prevalece o último
   confirmado. O painel continua exibindo uma única citação por reunião.
5. Sem pedido confirmado, uma negociação exige pelo menos 0,70 na nota geral
   e 0,30 na escolha da oferta, além de 0,70 em direção, evidência e vigência
   da mesma fala. Vigência incerta permite mostrar o trecho como inconclusivo.
   Quando a leitura é parcial, a falta de indício também fica inconclusiva.

O navegador mantém o resultado na memória da triagem por reunião e revisão.
Reiniciar, trocar o filtro de vínculos ou recarregar a página descarta as
leituras. Uma nova confirmação ou tentativa após erro pode gerar custo. O
servidor compartilha consultas simultâneas do mesmo modo e revisão dentro de uma
instância. Cancelar não desfaz chamadas já enviadas.

Esta etapa não cria negócios, não grava conclusões e não substitui sinais
locais, C2 ou N1. Vigência no diálogo é diferente da situação comercial de hoje.
Em validações com agentes, respostas booleanas simulam decisões do provedor.
Essa simulação não mede a calibração nem a precisão do TypeSafe. Use também
os testes de `lib/qualification/contextual.test.ts` e
`app/api/opportunities/screening-context-postgres.test.ts`.

O [controle de reuniões inéditas](./revisao-humana.md#reuniões-completas-e-inéditas)
verifica a entrada integral local. Registre separadamente se o provedor viu
uma amostra. A chegada de uma fala à segunda leitura mede cobertura da seleção.
Somente o veredito final conta como alerta.

### Validação e ativação

1. Em ambiente isolado, aplique `scripts/migrations/2026-12-15-qualification.sql`
   e habilite `COMMERCIAL_QUALIFICATION_ENABLED=true` no servidor. A IA usa
   `TYPESAFE_API_KEY`. A migração é aditiva e não reprocessa o acervo.
   A variável também ativa instruções adicionais para novas minerações em
   lote no Azure. Elas restringem a dor ao que as fontes têm em comum.
   O piloto avaliou a qualificação de hipóteses existentes pelo TypeSafe.
   O efeito das novas instruções de mineração ainda não foi medido em dados reais.
2. Execute `npm test`, `npm run typecheck`, `npm run lint` e `npm run build`.
   Com Playwright disponível como no [roteiro de acessibilidade](./acessibilidade.md),
   use `node scripts/qa/qualification-browser.mjs` sobre o build de teste.
3. Compare os resultados com a [revisão cega por tipo de avaliador](./revisao-humana.md).
   Separe a cobertura da identificação de falantes, a precisão dos sinais
   individuais e a parcela que passa pelas condições da categoria. Uma amostra
   usada para corrigir o motor serve para diagnóstico. A generalização precisa
   de avaliação independente em dados separados.
4. O Cloud Build habilita a FR-12 e a leitura contextual em produção. A
   triagem é local e os sinais exigem conferência. Os pilotos ainda não
   comprovaram a confiabilidade comercial. A classificação por IA depende
   de ação do operador e pode gerar custos. O deploy não reprocessa o acervo.
   Para suspender só as consultas de contexto e autoria, use
   `_COMMERCIAL_CONTEXT_ENABLED=false` no Cloud Build. Para restaurar a
   apresentação anterior, defina também `_COMMERCIAL_QUALIFICATION_ENABLED=false`.
   A reversão preserva os resultados armazenados. Fora do deploy, a ausência
   das variáveis no servidor mantém a funcionalidade desativada.

## Limites conhecidos

- Nenhuma adaptação formal de MEDDIC ou SPIN para SST/EHS foi publicada. O que
  existe é literatura comercial do setor, não metodologia validada.
- Sandler Pain Funnel é modelo de treinamento comercial consolidado, não escala
  psicométrica validada.
- C3 e C5 vêm de material de fornecedor. Peso menor por isso.
- A régua não mede probabilidade de fechamento. Mede presença de evidência.
