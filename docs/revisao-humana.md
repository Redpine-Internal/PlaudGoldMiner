# Revisão humana cega de conversas

O objetivo é medir se a classificação de falantes acerta o lado da conversa e se o trecho sustenta uma dor ou intenção atribuída ao cliente. A comparação comercial usa a [metodologia de qualificação](./qualificacao-metodologia.md). A avaliação mede o trecho disponível. Ela não demonstra conversão, fechamento ou ganho de receita.

## Preparar um lote privado

Use Node 22 e as dependências instaladas do projeto. Execute os comandos na raiz do aplicativo. Guarde arquivos, saídas e downloads em uma pasta privada, fora do Git e sem sincronização externa. Os comandos funcionam localmente, sem carregar o ambiente do aplicativo, consultar banco ou chamar fornecedores.

Exemplo sintético de entrada em `casos.json` com uma linha por hipótese e reunião.

```json
[
  {
    "id": "caso-a",
    "meetingId": "reuniao-a",
    "client": "conta-a",
    "date": "2026-11-06",
    "type": "diagnóstico",
    "durationSeconds": 2200,
    "hybrid": false,
    "context": "A: Quanto tempo vocês levam?\nB: Nossa equipe perde horas corrigindo planilhas. Queremos automatizar.",
    "speaker": "B",
    "pain": "Perda de tempo corrigindo planilhas",
    "intent": "Automatizar a correção de planilhas",
    "prediction": {
      "side": "cliente",
      "pain": true,
      "intent": null,
      "score": 63,
      "recurrence": 2,
      "category": null
    }
  }
]
```

- Use `id` único e `meetingId` estável para deduplicar reuniões. Mantenha os mesmos metadados para todas as hipóteses da reunião. Informe `client` como pseudônimo estável e `date` no formato AAAA-MM-DD. Data, cliente, duração, modalidade híbrida e falante aceitam `null` quando desconhecidos.
- Revise a privacidade **antes** de gerar o lote. O HTML exibe `context`, `speaker`, `pain` e `intent` literalmente. Remova nomes, dados identificáveis, nomes de empresas, avaliações automáticas e indicações explícitas do gabarito. Preserve a ordem dos turnos e identificadores neutros dos falantes. O script não anonimiza texto livre.
- Escreva hipóteses de modo uniforme, inclusive em exemplos negativos. Para comparar modelos, mantenha a mesma pergunta de intenção em todos os candidatos elegíveis, mesmo quando ainda não houver previsão da FR-12. Sem uma hipótese de intenção, omita `intent` e envie `prediction.intent` nulo.
- Em `prediction`, use `side` igual a `cliente`, `consultora` (também aceita `consultoria`), `indeterminado` ou `null`. Use booleanos em `pain` e `intent` ou `null` para uma previsão indisponível. Registre a dor afirmada pelo extrator como previsão positiva. Ausência de análise não representa previsão negativa.
- Os três campos adicionais de `prediction` são opcionais e aceitam `null`. Use a nota antiga em `score`, a contagem de reuniões distintas em `recurrence` e a categoria original da FR-12 em `category`. Se a FR-12 já estiver disponível, use o resultado da composição determinística para intenção, documentando em separado o recorte, a versão e as exclusões. Não deduza intenção a partir da nota.

```sh
umask 077
privado="$HOME/revisao-privada"
mkdir -p "$privado"
node --import tsx scripts/qa/human-review.mts prepare \
  "$privado/casos.json" "$privado/lote-01" 24 piloto-01 2026-10-01
```

O primeiro argumento também aceita `-` para ler JSON da entrada padrão. Use uma pasta de lote nova e absoluta. Os últimos três argumentos são opcionais, respectivamente tamanho máximo (24), semente (`auditoria-1`) e data de corte (sem corte por padrão).

## Separar avaliação e calibração

Defina o corte e a semente antes de examinar os resultados. Inclua todo o histórico relevante na entrada. Com corte, o programa exclui clientes desconhecidos e todo cliente que tenha qualquer registro anterior ao corte ou sem data. A data do corte já pertence à avaliação. Reserve esses clientes novos para avaliação e congele modelos, notas e recorrência sem usar informações futuras. O comando só detecta sobreposição no histórico recebido. Um recorte pré-filtrado pode ocultar clientes da calibração.

Sem corte, faça uma avaliação descritiva. Cada escolha favorece valores pouco representados nas cinco dimensões de tipo, duração (menos de 15, de 15 a menos de 60, 60 minutos ou mais), modalidade híbrida, cliente e mês. Desconhecidos formam grupos próprios. O algoritmo soma o inverso de um mais o número já selecionado em cada grupo e desempata pelo hash da semente e do identificador. Escolhe no máximo uma hipótese por reunião, sem usar previsões. Isso favorece diversidade, sem garantir cotas ou representatividade populacional.

## Coletar e analisar

1. Reserve `gabarito.json` para quem conduz a análise. Ele contém as previsões, os metadados e o mapeamento dos casos. Entregue apenas `revisao.html` aos revisores autorizados. Confira o conteúdo antes da entrega.
2. Peça a duas pessoas que abram o mesmo arquivo localmente e respondam separadamente com códigos distintos. O formulário pergunta o lado do falante alvo e se a conversa sustenta cada hipótese. Dúvida vira abstenção. Cada pessoa deve exportar o JSON antes de fechar a página.
3. Confira a origem dos arquivos por canal privado. A confirmação no formulário é autodeclaração. O programa verifica o lote, a estrutura, os códigos distintos e a completude, sem autenticar pessoas ou garantir independência.
4. Analise os arquivos originais. Uma única revisão produz um resultado preliminar. Para investigar divergências, use os códigos de caso do relatório e preserve os votos originais. Registre eventual arbitragem à parte.

```sh
node --import tsx scripts/qa/human-review.mts analyze \
  "$privado/lote-01/gabarito.json" "$privado/rotulos-r1.json" "$privado/rotulos-r2.json" \
  > "$privado/resultado.json"
```

## Leitura por agentes de IA

Quando a avaliação for feita por agentes, cada agente lê os casos sem receber o
gabarito. O envio usa `reviewKind: "ai"` e omite `humanReview`. Os campos
`version`, `batch`, `reviewer` e `labels` têm o mesmo formato da exportação do
formulário. Cada rótulo de IA inclui também `dialogue`, com valor booleano ou
nulo, que registra participação substantiva na conversa. Para medir G2,
preencha `prediction.dialogue` no gabarito. Execute o mesmo comando `analyze`
com as leituras de IA em um lote separado.

O programa rejeita a mistura de tipos de revisor e a dupla identificação.
O relatório de IA sempre contém `reviewKind: "ai"` e `preliminary: true`.
Consenso entre agentes indica concordância. Eles podem compartilhar vieses.
O resultado não equivale a uma referência humana ou a uma venda verificada.

## Interpretar o relatório

- `sampling` identifica o lote e as reuniões elegíveis. `overall` agrega resultados e `breakdown` separa cada dimensão, com cliente identificado apenas por código local ao relatório.
- `predictionCoverage` é a proporção dos casos aplicáveis com previsão definida. `abstentions` conta votos sem decisão. `disagreements` lista casos com votos válidos divergentes. `pairAgreement` mede concordância entre pares de revisores com respostas válidas.
- `evaluated` exige previsão definida e unanimidade de todos os revisores sem abstenções. Os positivos são cliente, dor confirmada ou intenção confirmada. `precision` é a fração dos positivos previstos que se confirma. `accuracy` conta todos os acertos entre os casos avaliados. Veja também a matriz `tp`, `tn`, `fp` e `fn`. Uma razão sem denominador aparece como `null`.
- `alerts` conta todas as previsões positivas, inclusive as que os revisores não conseguiram confirmar nem refutar por unanimidade. `unresolvedAlerts` identifica essas pendências por código. `confirmedAlertShare` divide os verdadeiros positivos pelo total de alertas. Se houver um alerta confirmado, um com abstenção e um com divergência, a precisão entre os avaliáveis será 100%, mas apenas um de três alertas terá confirmação. Sem alerta, a fração é nula. Os casos pendentes não entram como erros. O estado técnico continua usando os casos avaliáveis para precisão.
- `confirmedPositives` conta todos os positivos confirmados por unanimidade. `positiveWithoutPrediction` lista os códigos dos positivos para os quais o sistema não emitiu previsão. `positiveDetectionRate` divide os verdadeiros positivos pelo total confirmado, incluindo os casos sem previsão no denominador. Se três intenções forem confirmadas e o sistema acertar uma, negar outra e se abster na terceira, essa taxa será 1/3. A matriz registra apenas uma negativa incorreta.
- `intentComparison.baseline` compara nota e recorrência com intenção indicada por unanimidade pelos revisores do lote. `matched` restringe os três métodos aos mesmos casos com nota, recorrência, categoria e intenção prevista. A AUC mede a fração de pares positivo/negativo ordenados corretamente, com meio ponto por empate. A qualificação usa sua decisão binária de intenção, sem inventar ordem entre categorias. `categories` traz a proporção observada de intenção unânime por categoria em todos os casos julgados com categoria disponível.
- Compare sempre as contagens e as abstenções. Sem previsões reais ou pares com ambas as classes, a comparação correspondente fica indisponível. Resultados de poucos casos, de um único revisor ou só de hipóteses positivas servem para investigação. Não use esses números isoladamente para promover uma régua.

Para executar as regressões sintéticas, use `npm test -- lib/human-review`.

## Piloto de qualificação no aplicativo

Uma oportunidade pode ter várias gravações. Para testar o comportamento do
aplicativo, escolha a origem pelo mesmo SQL usado no serviço. Um trecho de
outra reunião só serve para diagnóstico. Não use a melhor evidência entre
todas as gravações como se fosse a fonte que o produto selecionaria.

1. Em sessão de leitura autorizada, execute `appSourcesSql()` de
   `lib/human-review/app-sample.ts`. Guarde em `sources` as linhas com
   `id` da oportunidade, `meetingId` e `sourceRevision`. A revisão é a do
   serviço, calculada a partir da fonte, hipótese, falantes e versão da regra.
2. Monte o manifesto com `sources`, `seenMeetings` e `seenOpportunities`.
   Os dois últimos são listas de identificadores já usados em diagnóstico,
   treinamento ou avaliação. Use pseudônimos estáveis e distintos para
   reunião e oportunidade. Uma chave conjunta não detecta reaproveitamento
   da oportunidade com outra reunião. Nunca envie o manifesto ao provedor.
3. Em cada candidato do formato acima, use os três campos da linha da
   fonte. Escolha apenas origens ainda não usadas. Congele os votos sem
   revelar previsões. Regenere o manifesto ao conferir as previsões,
   preservando o histórico anterior ao lote atual.

```sh
node --import tsx scripts/qa/human-review.mts prepare-app \
  "$privado/casos.json" "$privado/fontes.json" "$privado/lote-02" 24 piloto-02
node --import tsx scripts/qa/human-review.mts analyze-app \
  "$privado/lote-02/gabarito.json" "$privado/fontes-atualizadas.json" \
  "$privado/voto-1.json" "$privado/voto-2.json"
```

O comando local rejeita o lote se os identificadores ou a revisão divergirem
do manifesto, ou se houver reuso declarado. O resultado de `prepare-app` pode
ter menos reuniões que o tamanho solicitado. A coincidência dos identificadores
não prova que os dados foram extraídos corretamente. O comando não lê o banco,
não reconhece clientes repetidos sem identificador e não prova equivalência
entre a análise de um recorte e a análise da transcrição integral. A versão da
origem entra no identificador do lote e no gabarito, sem aparecer no formulário.

## Contraprova comercial por conversa

O protocolo opcional de IA inclui `request` e `lead` em todas as previsões e
todos os votos do lote. Ambos são booleanos ou nulos. `request` indica um
pedido vigente de proposta, escopo ou orçamento feito ao prestador. `lead`
abrange também uma negociação concreta em curso. A intenção de resolver uma
dor é outra dimensão e pode refletir ação interna.

Para testar a triagem antes da mineração de oportunidades, use uma janela por
reunião e exclua reuniões de ajuste. O comando abaixo roda localmente, sem
chamar o provedor e sem alterar o banco. Todos os arquivos de entrada devem
ficar em uma pasta privada fora do Git.

```sh
node --import tsx scripts/qa/human-review.mts triage \
  "$privado/recortes.json" "$privado/extracao.json" \
  "$privado/voto-1.json" "$privado/voto-2.json"
```

- O pacote contém `batch` e `cases` com `token` e `context`. Use códigos opacos
  e exclusivos. A seleção deve ser congelada antes de abrir os votos.
- A extração contextual independente contém o mesmo `batch` e `items` apenas
  para os positivos. Cada item tem `token`, `kind` (`pedido` ou `negociacao`),
  `quote` literal e opcionalmente `motivo`. Uma passagem ambígua, ausente,
  com menos de duas palavras ou acima de 600 caracteres é rejeitada e o caso
  permanece no denominador. O programa confere a literalidade da citação.
  A pertinência comercial é avaliada pelos votos independentes.
- Cada voto usa `batch`, `reviewer` e `labels` com `token`, `lead` e `request`
  para todos os casos. Os revisores recebem somente o pacote. Pedido positivo
  exige negociação positiva.
- `lexical` mede candidatos por expressão, sem atribuir papéis. `contextual`
  mede o extrator que produziu o arquivo. Essas medições não validam a cadeia
  completa do aplicativo nem a seleção de fontes.

### Reuniões completas e inéditas

Antes de abrir os votos ou chamar o provedor, confira o lote local contra um
inventário privado e independente da seleção. Use a transcrição integral
original tanto na conferência como na construção do inventário. Mantenha
os arquivos fora do repositório.

```sh
node --import tsx scripts/qa/human-review.mts check-holdout \
  "$privado/reunioes.json" "$privado/inventario.json"
```

- A entrada é uma lista de objetos com `meetingId` e `transcription`.
- O inventário contém duas listas. Em `previous`, registre as reuniões
  já examinadas, inclusive parcialmente, e preserve revisões anteriores.
  Cada registro tem `meetingId`, `recordingId` (origem Plaud ou `null`),
  `revision` e `normalized`. Em `current`, inclua também `type` e `status`
  da fonte. Liste todas as transcrições disponíveis, inclusive as de
  reuniões já vistas e as que ficaram fora do lote. Isso permite encontrar
  cópias de versões corrigidas. Use os mesmos códigos em todas as rodadas.
- Gere as duas assinaturas com `meetingFingerprint` de
  `lib/human-review/meeting-holdout.ts` a partir da fonte integral antes
  das máscaras. Uma assinatura preserva o texto exato. A outra remove
  rótulos numéricos de falantes, caixa, acentos, espaços e pontuação.

O comando inteiro falha se uma fonte estiver ausente, inelegível, alterada
ou repetida por uma dessas identidades. Em caso de sucesso, devolve a
contagem e a assinatura do lote ordenado, sem textos individuais. O teste
depende da integridade do histórico e não detecta todas as edições ou
gravações diferentes da mesma reunião. Confira essas situações na triagem.

Para a contraprova, dois agentes avaliam a conversa completa sem ver as
previsões. Separe a revisão da fala específica do julgamento da reunião.
Registre as abstenções e o indicador `sampled` da leitura contextual.
Relate ganhos e perdas sobre a regra local no mesmo conjunto. Mantenha a
regressão dos casos conhecidos em uma tabela separada.

### Conferência das falas sinalizadas no acervo

Para avaliar a etapa anterior ao cadastro, execute `screenConversation` uma
vez por transcrição elegível integral. Registre o retorno `cue` como `kind`
ou `null` quando não houver alerta. Use `span` para separar a citação exata
da fala anterior e da posterior. Retire identificadores pessoais antes de
distribuir trechos. Mantenha os casos sem alerta no inventário.

O inventário privado contém `batch` e `cases`. Cada caso inclui `token`
opaco, `meetingId` pseudonimizado, `revision` com o SHA-256 hexadecimal da
transcrição, `kind` (`pedido`, `mencao` ou `null`) e dois booleanos. `linked`
indica pelo menos um vínculo direto ou secundário com oportunidade não
descartada. `primary` indica que o serviço escolheria essa reunião como
fonte de pelo menos uma dessas oportunidades. Congele o lote antes de ler
os votos. O comando confere chaves e duplicatas. A extração e a comparação
da revisão com a origem são responsabilidade de quem prepara o inventário.

Forneça aos agentes apenas os códigos e as falas com contexto, sem indicação
do tipo do alerta, cadastro ou avaliação prévia. Use o formato de votos da
triagem, cobrindo cada alerta uma vez. O voto julga se a citação sustenta
o sinal da mesma demanda. Outra negociação na reunião não basta.

```sh
node --import tsx scripts/qa/human-review.mts audit-alerts \
  "$privado/inventario.json" "$privado/voto-1.json" "$privado/voto-2.json"
```

`confirmed` e `rejected` exigem unanimidade. `unresolved` conserva
divergências e abstenções. A fração confirmada inclui todos os alertas no
denominador. Cada reunião conta uma vez, mesmo com vários vínculos.
`unreviewed` conta as reuniões sem sinal. Sem verificar essas reuniões não
é possível estimar a recuperação nem aprovar a automação. Reuniões distintas
podem descrever um único processo de compra.

### Critérios técnicos propostos

`technicalStatus` aplica a mesma comparação a pedidos, negociações e intenção
quando disponíveis. `meets_thresholds` exige pelo menos dois revisores, 80%
de unanimidade, precisão de 90%, recuperação de 80% e limites inferiores de
Wilson a 95% de 75% e 65%, respectivamente.
Os limites superiores `precisionUpper95` e `positiveDetectionRateUpper95`
ajudam a distinguir falta de dados de uma falha já observável. Com dois
ou mais revisores, se o limite superior ficar abaixo do piso conservador
da respectiva dimensão, o estado é `below_threshold`, mesmo se não houve
alerta para calcular precisão. Se essa condição não ocorrer, menos de 12
previsões positivas avaliáveis ou 8 positivos consensuais tornam o resultado
`inconclusive`. Com suporte, taxas abaixo das metas também reprovam o teste. Os intervalos
não corrigem viés de seleção ou correlação entre agentes, clientes e reuniões.
Os critérios são de diagnóstico e não habilitam a FR-12.

Para verificar conversão, compare previsões congeladas com desfechos comerciais
posteriores vinculados à mesma oportunidade. Separe propostas enviadas,
contratos assinados, perdas e registros ainda abertos. Mantenha pendências
fora das perdas e publique sua cobertura. Uma aprovação relatada sem objeto
identificável ou o status inicial de uma oportunidade não comprovam venda.
