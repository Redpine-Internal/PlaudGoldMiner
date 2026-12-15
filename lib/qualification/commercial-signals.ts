// Triagem local por frase. A correspondência textual serve para localizar
// indícios, nunca para atribuir um falante ou concluir intenção de compra.
function fold(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

const OBJECT = /\b(?:propostas?|cotacao|orcamentos?|escopo)\b/;
const DIRECT = /\b(?:solicito|solicitamos|preciso|precisamos|gostaria|gostariamos|queremos|aguardo|aguardamos|mandem|mande|enviem|envie|encaminhe|encaminhem|preparem|elaborem|me manda|nos mand[ae]|me envi[ae]|nos envi[ae])\b/;
const DELIVERY = /\b(?:enviar|envia|mandar|manda|encaminhar|passar|preparar|elaborar|apresentar|fazer|rabiscar|montar|cotar|orcar|compartilhar)\b/;
const ASK = /\b(?:podem|poderia|poderiam|pode|consegue|conseguem|conseguir|possivel|favor|puder|puderem)\b/;
const COMPARISON = /\b(?:conversando|negociando|cotando|comparando|avaliando)\b.{0,60}\b(?:outras consultorias|fornecedores|outros prestadores)\b/;
const OFFER = /\b(?:envi\w*|mand\w*|receb\w*|prepar\w*|solicit\w*|aguard\w*|fech\w*|apresent\w*|elabor\w*|encaminh\w*)\b/;
const DENIAL = /\b(?:nao|nunca|jamais|nenhum|nenhuma|sem interesse)\b/;
const INACTIVE = /\b(?:recusad[ao]s?|cancelad[ao]s?|rejeitad[ao]s?|descartad[ao]s?|recusamos|cancelamos|rejeitamos|exemplo|hipotetic[ao]|ja resolvemos|desistimos|se (?:o |a )?(?:conselho|diretoria|cliente|orcamento)|caso (?:seja|aprovem))\b/;
const UNRELATED = /\b(?:outr[ao] (?:projeto|servico|assunto|contrato|necessidade|demanda|empresa)|para (?:o |a )?noss[oa] cliente|da concorrencia|sem escopo|escopo.{0,18}(?:indefinido|em aberto|a definir|incerto|pendente|nao definido))\b/;

// Uma limitação antes de "por isso" não nega o pedido que vem em seguida.
// A frase integral continua sendo a única evidência citável.
export function actionClause(value: string) {
  return fold(value)
    .replace(/^nao,\s+(?=vamos\b)/, '')
    .replace(/^nao queremos [^,]+, mas (?=(?:precisamos|queremos|vamos)\b)/, '')
    .replace(/,\s*(?:pois|porque) (?:ainda )?nao (?:definimos|temos|sabemos) (?:a data|o prazo|a quantidade)\b[^,]*$/, '')
    .replace(/^.*?\bnao temos (?:orcamento|equipe|capacidade|recursos)\b[^,]*,\s*(?:por isso|entao)\s+/, '');
}

export function rejectsAction(value: string) {
  const text = actionClause(value);
  return DENIAL.test(text) || INACTIVE.test(text) || UNRELATED.test(text);
}

export function retractsAction(value: string) {
  const text = fold(value);
  const stop = /\b(?:desistimos(?=[.!?]*$| da proposta| do pedido)|nao (?:vamos|queremos|iremos) (?:mais )?(?:seguir|prosseguir|avancar|contratar))\b/;
  const cancel = /\b(?:desconsider(?:em?|ar)|cancelamos|cancela|cancelem?|nao (?:quero|queremos|precisamos|preciso|precisa)(?: mais)?)\s+(?:(?:[da]?[oa]|de|uma?) )?(?:pedido|proposta|orcamento|cotacao)\b/;
  const delivery = /\bnao (?:(?:precisa|precisam|e preciso) (?:mais )?(?:enviar|mandar|preparar)|mandem|enviem)\b/;
  return stop.test(text) || cancel.test(text) || (/\bpode[m]? cancelar\b/.test(text) && OBJECT.test(text)) ||
    (delivery.test(text) && OBJECT.test(text)) ||
    /\bproposta (?:foi )?(?:cancelada|rejeitada|recusada)\b/.test(text);
}

export function commercialCue(value: string): 'pedido' | 'mencao' | null {
  if (value.length > 600) return null;
  const text = actionClause(value);
  if (DENIAL.test(text) || INACTIVE.test(text) || retractsAction(text)) return null;
  if (/\b(?:orcamento (?:interno|anual|da area|do setor)|proposta (?:de melhoria|pedagogica|de valor)|nosso orcamento)\b/.test(text)) return null;
  if (COMPARISON.test(text)) return 'mencao';
  if (/\b(?:ajust\w*|revis\w*|renegoci\w*)\b.{0,65}\b(?:precos?|precificacao|valor da proposta)\b/.test(text)) return 'mencao';
  if (/\b(?:orcamento|proposta|cotacao)\b.{0,35}\b(?:voce|voces)\b.{0,24}\b(?:fazer|enviar|preparar|mandar)\b/.test(text)) return 'pedido';
  if (/\b(?:proposta|cotacao)\b.{0,35}\b(?:em aberto|pendente|em analise|em negociacao|em avaliacao|para aprovacao)\b/.test(text)) return 'mencao';
  if (!OBJECT.test(text) && !/\b(?:cotar|orcar)\b/.test(text)) return null;
  if (/\b(?:revisar|entender|analisar|avaliar|conferir|discutir)\b.{0,30}\b(?:proposta|escopo|orcamento)\b/.test(text)) {
    return /\bproposta (?:recebida|enviada)\b/.test(text) ? 'mencao' : null;
  }
  if (UNRELATED.test(text)) return ASK.test(text) && DELIVERY.test(text) ? 'mencao' : null;
  if (DIRECT.test(text) || (ASK.test(text) && DELIVERY.test(text))) return 'pedido';
  return OFFER.test(text) || /\bproposta comercial\b/.test(text) ? 'mencao' : null;
}
