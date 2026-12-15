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
- `confirmedPositives` conta todos os positivos confirmados por unanimidade. `positiveWithoutPrediction` lista os códigos dos positivos para os quais o sistema não emitiu previsão. `positiveDetectionRate` divide os verdadeiros positivos pelo total confirmado, incluindo os casos sem previsão no denominador. Se três intenções forem confirmadas e o sistema acertar uma, negar outra e se abster na terceira, essa taxa será 1/3. A matriz registra apenas uma negativa incorreta.
- `intentComparison.baseline` compara nota e recorrência com intenção indicada por unanimidade pelos revisores do lote. `matched` restringe os três métodos aos mesmos casos com nota, recorrência, categoria e intenção prevista. A AUC mede a fração de pares positivo/negativo ordenados corretamente, com meio ponto por empate. A qualificação usa sua decisão binária de intenção, sem inventar ordem entre categorias. `categories` traz a proporção observada de intenção unânime por categoria em todos os casos julgados com categoria disponível.
- Compare sempre as contagens e as abstenções. Sem previsões reais ou pares com ambas as classes, a comparação correspondente fica indisponível. Resultados de poucos casos, de um único revisor ou só de hipóteses positivas servem para investigação. Não use esses números isoladamente para promover uma régua.

Para executar as regressões sintéticas, use `npm test -- lib/human-review`.
