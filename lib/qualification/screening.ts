import { localizarTrechoLiteral } from '@/lib/ai/excerpt-provenance';
import { actionClause, rejectsAction, retractsAction } from '@/lib/qualification/commercial-signals';

// A triagem não conhece os lados da conversa. Um pedido possível merece
// conferência, mas não fornece resposta a C2 nem altera a qualificação.
const TOPIC = /\b(?:propostas?|contrapropostas?|ofertas?|orcamentos?|cotac(?:ao|oes)|cot(?:ar|a|e|em)|orc(?:ar|a|e|em)|escopo|precificacao|precos?|valor(?:es)?|custos?|consultorias|fornecedores|prestadores|quanto|total|estimativa|investimento|honorarios|mensalidade|tarifa|mil|reais|condicao|condicoes|contratacao|renovacao|aditivo|adicional|minuta|pagamento|pacote|alternativas|desconto|contrato|contratar|fechar)\b/;
const OTHER_MEANING = [
  /\b(?:titulo|assunto|mensagem|pergunta) (?:era|foi|dizia|e) [“"«]/,
  /\bpergunt(?:ou|aram|am|ava|avam) (?:ate |para )?quando\b[^,;:]{0,72}\b(?:proposta|cotacao|orcamento)\b/,
  /\bproposta (?:de alteracao (?:do|da) (?:regimento|estatuto)|de emenda|de votacao)\b/,
  /\b(?:atividades?|acoes|acao|ideias?|medidas?|solucoes|solucao|tarefas?|datas?|metas?|metodologias?) propostas?\b/,
  /\bproposta (?:de (?:valor|emprego|cargo|melhoria|lei|macroagenda|politica|conteudo|pauta)|salarial|pedagogica|curricular|por (?:voce|ele|ela|nos|mim|eles|elas))\b/,
  /\b(?:curriculo|vaga|emprego|recrutador|entrevista)\b.{0,38}\bproposta de trabalho\b/,
  /\b(?:salario|vaga de emprego|recrutamento|processo seletivo|pretensao salarial|contraproposta salarial)\b/,
  /\b(?:nosso orcamento|orcamento (?:interno|anual|da area|do setor|de viagem)|previst[oa] no orcamento)\b/,
  /\b(?:exercicio|simulacao|imagine|suponha|hipotese|se um dia|quem sabe|fictici[ao]|apostila|se alguem|o pessoal quer que|contrato (?:atual|vigente)|contrato (?:de|da|do) .{0,30} (?:atual|vigente)|ficou no nosso contrato|se voces quiserem|se voce quiser|quando eu disse|quando .{0,20} diz|me expressei mal|(?:escopo|proposta|cotacao) (?:que )?(?:foi |ja )?assinad[ao]|contrato (?:ja )?assinado|ja (?:contratamos|fechamos))\b/,
  /\b(?:eles?|elas?|o cliente|a cliente|o fornecedor) (?:me |nos |te )?(?:pedi\w*|solicit\w*|receb\w*|quer\w*|precis\w*|disse\w*)\b/,
  /\b(?:para|pra) (?:eles?|elas?|o cliente|a cliente|outro cliente|terceiros)\b/,
  /\b(?:ano passado|mes passado|na epoca|antigamente|tinha recebido|ja foi entregue|perdemos a concorrencia|naquele dia|naquela epoca|naquele ano|demorou|fui apresentar|fomos apresentar|me pediram para|gestao passada|tinha feito|gestor de contrato|procedimento sobre|como realizar|como (?:que )?e o processo para)\b/,
];

const REQUEST = [
  /\b(?:quero|queremos|queria|gostaria|gostariamos|preciso|precisamos|solicito|solicitamos|aguardo|aguardamos) (?:de |da |do )?(?:(?:receber|obter) )?(?:(?:uma?|o|a|sua|seu|nova|novo|outra|outro) ){0,3}(?:proposta|cotacao|orcamento)\b/,
  /\b(?:solicito|solicitamos|quero|preciso|podem?|poderiam?|conseguem?)\b.{0,25}\b(?:informar|enviar|passar|detalhar)\b.{0,18}\b(?:precos?|valor(?:es)?|custos?) (?:d[oa]|para)\b/,
  /\b(?:me|nos) (?:orca|orce|cota|cote|orcem|cotem)\b/,
  /^(?:entao,? |otimo,? |por favor,? )?(?:orca|orce|cota|cote) (?:para|pra) (?:mim|nos|a gente)\b/,
  /\b(?:mandem?|enviem?|passem?|detalhem?)\b.{0,75}\b(?:custo|investimento|preco) (?:mensal|total|estimado|por)\b/,
  /\b(?:qual|quanto) (?:e |fica |seria |sairia )?(?:a |os )?(?:mensalidade|honorarios|tarifa)\b.{0,65}\?/,
  /\bquanto (?:voces? )?cobra\w*\b.{0,80}\?/,
  /\b(?:(?:me|nos) (?:pass[ae]m?|mandam?|enviam?)|mandem|enviem|passem)\b.{0,25}\b(?:preco|valor|investimento|novo total|estimativa de custo|previsao de custo)\b/,
  /\bprecis(?:o|amos) de (?:uma )?estimativa (?:por escrito|de custo)\b/,
  /\b(?:conseguimos|conseguem?|podem?|poderiam?|favor)\b.{0,22}\b(?:incluir|colocar|adicionar|acrescentar)\b.{0,26}\bna (?:sua )?proposta\b/,
  /\b(?:mandem?|enviem?|encaminhem?|podem? (?:nos |me )?(?:encaminhar|enviar|mandar)) (?:o |um )?escopo\b/,
  /\b(?:precisamos|preciso) (?:desse|do|de um) escopo\b.{0,24}\b(?:decidir|contratar|aprovacao|compras)\b/,
  /\b(?:mandem?|enviem?|encaminhem?)\b.{0,110}\b(?:processo de contratacao|abrir a concorrencia)\b/,
  /\b(?:mandem?|enviem?|encaminhem?|preparem?|apresentem|enderecem?|elaborem?|facam chegar|(?:me|nos) (?:mandam?|enviam?|passam?|detalham?|encaminham?))\b.{0,75}\b(?:proposta|orcamento|cotacao|oferta)\b/,
  /^(?:(?:entao|por favor|agora|voce)[, ]+)?(?:faz|faca|manda|envia|encaminha|prepara) (?:pra (?:mim|nos) )?(?:uma?|a|o|essa|esse|sua|seu) (?:proposta|orcamento|cotacao)\b/,
  /\b(?:podem?|poderiam?|puder(?:em)?|conseguem?|conseguir|favor|possivel|espero|tem como|da pra|da para|precisamos que|quero que|gostaria que|preciso que)\b.{0,36}\b(?:mandar|enviar|compartilhar|encaminhar|passar|preparar|fazer|refazer|atualizar|devolver|rabiscar|montar|elaborar|apresentar)\b.{0,48}\b(?:proposta|cotacao|orcamento)\b/,
  /\b(?:podem?|poderiam?|puder(?:em)?|conseguem?|possivel|favor)\b.{0,24}\b(?:cotar|orcar)\b/,
  /\b(?:voces?|poderia|podem?)\b.{0,16}\b(?:rascunhar|rabiscar|esbocar)\b.{0,49}\bproposta\b/,
  /\b(?:orcamento|proposta|cotacao)\b.{0,26}\bvoces?\b.{0,24}\b(?:fazer|enviar|preparar|mandar)\b/,
  /\b(?:o que|quanto)\b.{0,26}\bvoces? (?:tem|teriam?) de proposta\b/,
  /\bpara voces? (?:tambem )?(?:trazer|mandar|enviar|preparar) (?:a |uma )?(?:sua )?(?:proposta|cotacao)\b/,
];
const NEGOTIATION = [
  /\b(?:quer(?:em)? que (?:eu|a gente)|posso) (?:te |lhe )?(?:envie|enviar|mande|mandar|prepare|preparar) (?:uma?|a|o) (?:proposta|cotacao|orcamento)\b/,
  /\b(?:gostaria|gostariamos|queremos|pedimos)\b.{0,50}\b(?:suas?|voces?)\b.{0,115}\b(?:ter|receber|obter) uma proposta\b/,
  /\b(?:apresento|apresentaremos|enviarei|defender|subir|reenviar|equalizando|renegociando|recalculando)\b.{0,20}\b(?:proposta|cotacao|oferta|preco)\b/,
  /\b(?:compras|comprador\w*|cliente|diretoria)\b.{0,28}\b(?:contraproposta|rever a oferta|aprovacao da proposta)\b/,
  /\b(?:em que pe|como (?:esta|ficou|anda)|algum retorno|alguma novidade)\b.{0,28}\b(?:cotacao|proposta|oferta)\b/,
  /\b(?:proposta|cotacao|oferta)\b.{0,48}\b(?:vence|expira|perde a validade) (?:hoje|amanha|esta semana|em)\b/,
  /\b(?:devolveu|devolveram|reabriu)\b.{0,22}\b(?:nossa|sua) (?:cotacao|proposta comercial)\b/,
  /\b(?:condicoes|valor|preco)\b.{0,36}\b(?:assinar|renovar|fechar o contrato)\b/,
  /\b(?:fech\w*|contrat\w*) se\b.{0,28}\b(?:valor|preco|parcel\w*|desconto)\b/,
  /\b(?:apresentacao|negociacao|revisao) (?:da|de) (?:nossa|sua) (?:oferta|proposta comercial)\b/,
  /\b(?:conversando|negociando|cotando|comparando|avaliando)\b.{0,48}\b(?:outras consultorias|fornecedores|outros prestadores)\b/,
  /\b(?:ajust\w*|revis\w*|renegoci\w*|reduzir|rever|negociar)\b.{0,55}\b(?:precos?|precificacao|valor da proposta|proposta comercial)\b/,
  /\b(?:proposta|cotacao)\b.{0,30}\b(?:em aberto|pendente|em analise|em negociacao|em avaliacao|para aprovacao|aguardando aprovacao)\b/,
  /\b(?:recebemos|recebi|avaliando|analisando)\b.{0,16}\b(?:sua proposta|proposta (?:comercial|tecnica|de voces))\b/,
  /\b(?:vou|vamos|posso|podemos|te|lhe|lhes)\b.{0,20}\b(?:enviar|mando|envio|mandar|encaminhar|preparar|elaborar|apresentar|mandei|enviei)\b.{0,34}\b(?:proposta|cotacao|orcamento)\b/,
  /\bvoces? (?:nos |me |para a gente )?(?:passou|enviou|mandou|enviaram|mandaram|apresentou)\b.{0,30}\b(?:proposta|orcamento|cotacao)\b/,
  /\b(?:incluir|colocar|acrescentar)\b.{0,26}\bna (?:sua )?proposta\b/,
  /\b(?:propostas? tecnicas?(?: e comerciais?)?|propostas? comerciais?)\b.{0,45}\b(?:mudancas?|ajustes?|conteudo|custos?|valor(?:es)?|precos?)\b/,
  /\b(?:apresentar(?:em)?|ter|receber)\b.{0,16}\bproposta\b.{0,26}\b(?:de diagnostico|comercial|tecnica|de consultoria|de treinamento|que voces (?:trouxeram|prepararam|enviaram))\b/,
  /\b(?:sua|uma|essa) proposta\b.{0,42}\b(?:metodologia|precificacao)\b/,
  /\b(?:aguardando|aguarda|esperando)\b.{0,22}\b(?:aprovacao|retorno|resposta)\b.{0,22}\b(?:proposta|cotacao|orcamento)\b/,
  /\b(?:interessante|interessou|interesse)\b.{0,22}\b(?:essa|sua|na|nesta) proposta\b/,
  /\bescopo\b.{0,35}\b(?:te|lhe|para voces?) (?:mando|envio|passo)\b/,
];

function fold(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ');
}

// "Qual é o valor?" sozinho costuma se referir à importância de uma
// prática. Para preço indireto, exigir também um objeto de contratação.
function priceRequest(text: string) {
  const question = /\b(?:quanto (?:fica\w*|sai\w*|custa\w*)|qual (?:e |seria )?o (?:preco|investimento|valor))\b.{0,90}\?/.test(text);
  const indirect = /\b(?:ve|confirma|calcula|diz) (?:para|pra) mim\b.{0,25}\bquanto (?:fica|sai|custa)\b/.test(text);
  return (question || indirect) &&
    /\b(?:turmas?|cursos?|licencas?|esse trabalho|este trabalho|assessoria|com voces?|formacao|pacote|diagnostico|mentoria|treinamento|laudo|auditoria|capacitacao|contratar|servico|consultoria|palestra|por pessoa|por participante|por hora|por dia|visita|programa|piloto|projeto)\b/.test(text);
}

// O indício citado deve estar na frase. As falas próximas podem demonstrar
// a relação entre as partes ou a decisão ainda pendente, nunca criar o objeto.
const SIMULATED = /\b(?:empresa ficticia|(?:n[oa]|nes(?:t|s)[ae]) (?:slide|exercicio|simulacao|dinamica)|hora do exercicio|testar o audio|gravar a resposta|encenar|faz de conta|finja que|aula de vendas|curso de vendas|(?:no|neste|nesse|durante o) treinamento de vendas|simulacao)\b/;
const EXECUTING = /\b(?:contrato vigente|contrato atual|contrato assinado|ja (?:foi |esta )?contratad[oa]|conferir a nota|nota fiscal emitida|anexar a medicao|ja esta incluso)\b/;
const EXPANSION = /\b(?:renovacao|renovar|expansao|ampliacao|aditivo|adicional|nova unidade|turma extra)\b/;
const DECISION = /\b(?:decid\w*|decisao|aprovacao|aprovar|avali\w*|compar\w*|negoci\w*|revisando|deliber\w*|votacao|bater o martelo|conselho|comite|suprimentos|compras|diretoria|fech\w*|assinar|assinatura|contratar|contratacao|rodada final|em pauta|na pauta|levar a oferta|alcada)\b/;
const RELATION = /\b(?:com voces?|de voces?|pra voces?|para voces?|cliente (?:recebeu|pediu)|voces? (?:atendem|fizeram|passaram|conseguem|ofereceram)|nossa (?:oferta|proposta|cotacao)|oferecemos|oferecer|nossa consultoria|nosso trabalho|voces fecharem)\b/;
const TERMS = /\b(?:proposta|cotacao|oferta|contraproposta|minuta|condic(?:ao|oes) de pagamento|aditivo|adicional|renovacao|desconto)\b/;
const PRICED = /\b(?:mil|reais|parcelas?|honorarios|precos?|valores|pagamento|custo mensal)\b/;

function contextualCue(text: string, context: string) {
  if (/\b(?:detalh\w*|desenh\w*|abr[ae]\w*|discrimin\w*)\b.{0,48}\b(?:escopo|pacote|entregas)\b/.test(text) &&
      /\b(?:compras|decidir|contratar|aprovacao)\b/.test(text)) return 'pedido';
  if (/\bde quanto (?:a gente (?:ta|esta)|estamos) falando\b/.test(text) &&
      RELATION.test(context) && /\b(?:servico|contratar|consultoria|projeto|piloto|treinamento|proposta)\b/.test(context)) return 'pedido';
  if (!DECISION.test(context) || !RELATION.test(context)) return null;
  // Uma apresentação genérica da própria consultoria não basta. Exigir
  // condições, encaminhamento ou análise da oferta naquele diálogo.
  const transaction = /\b(?:proposta|cotacao|oferta|condicoes|alternativas) de voces\b/.test(text) ||
    /\b(?:devolv\w*|revis\w*|ajust\w*)\b.{0,26}\bcontrato de voces\b/.test(text);
  const object = TERMS.test(text) && (PRICED.test(context) || DECISION.test(text) ||
    /\b(?:nossa (?:oferta|proposta|cotacao)|condic(?:ao|oes) de pagamento|reducao|desconto)\b/.test(text));
  const offer = /\b(?:oferecer|oferecemos|cobramos|assumir)\b/.test(text) && PRICED.test(text);
  return transaction || object || offer ? 'mencao' : null;
}

// O prazo deve ser de entrega da oferta pelo interlocutor. Perguntar pela
// validade da proposta ou pela data de execução não é pedir seu envio.
const DEADLINE = /^(?:(?:entao|e|por favor)[, ]+)?(?:(?:ate |para |pra )?quando|(?:ate |em )?que dia|(?:em |daqui a )?quanto tempo|qual (?:e |seria )?o prazo (?:para|pra)(?: que)?) /;
const DUE_DATE = /^ate (?:amanha|hoje|(?:o )?dia \d{1,2}|(?:segunda|terca|quarta|quinta|sexta)(?:-feira)?),? /;
const DELIVERY = /^(?:(?:envi|mand|encaminh|pass|prepar|elabor|apresent|entreg)(?:a|am|ar|arem|ariam?|assem?)|entreguem?|remeter(?:em)?) /;
const DESTINATION = /^(?:por e-?mail|por escrito|para mim|para nos|(?:para|pra) (?:a )?gente|(?:a|para a) diretoria|ao (?:nosso )?(?:juridico|comite)) /;
const DOCUMENT = /^(?:(?:a|o|uma?|essa|esse|sua|seu|nova|novo) ){0,3}(?:proposta|cotacao|orcamento)\b/;

// O documento precisa ser o objeto da entrega. Uma ata sobre uma proposta
// ou a aprovação de uma cotação não são solicitações de uma oferta.
function asksForDelivery(request: string, hasDeadline: boolean) {
  const imperative = request.match(/^(?:manda|envia|passa) (?:pra|para) (?:a )?gente /);
  if (imperative) return DOCUMENT.test(request.slice(imperative[0].length));
  const command = request.match(/^(?:gostariamos|gostaria|quero|queremos|preciso|precisamos) que voces? /)?.[0];
  if (!command && !request.endsWith('?')) return false;
  const prefix = command ?? request.match(/^(?:(?:seria possivel|e possivel|da para|da pra|tem como) )?(?:voces? )?(?:(?:conseguiriam?|conseguem?|poderiam?|podem?|vao|vai) )?/)?.[0];
  if (!prefix) return false;
  const action = request.slice(prefix.length);
  if (!command && !/\bvoces?\b/.test(prefix) && !/^(?:me|nos) /.test(action)) return false;
  const phrase = action.replace(/^(?:me|nos) /, '');
  const verb = phrase.match(DELIVERY)?.[0];
  if (!verb || !DOCUMENT.test(phrase.slice(verb.length).replace(DESTINATION, ''))) return false;
  // Uma pergunta sobre o que o fornecedor costuma fazer não basta.
  return Boolean(command) || hasDeadline || /ariam? $/.test(verb) ||
    /\b(?:possivel|da para|da pra|tem como|conseguiriam?|poderiam?)\b/.test(prefix);
}

// Uma pergunta sobre o procedimento precisa de apoio de outra frase.
// A resposta não vira parte da citação e não confirma a identidade do cliente.
function proposalInquiry(text: string, before: string, after: string) {
  if (!text.endsWith('?')) return false;
  const obtain = /\b(?:obter|receber|conseguir|solicitar|pedir) (?:uma? |a |o )?(?:proposta|cotacao|orcamento)\b/;
  const procedure = /\b(?:como|qual|quais|com quem|que dados|o que|formulario|primeiro passo|preciso agendar|cadastro|que documentos|que informacoes)\b/;
  const considering = /\b(?:contratacao|contratar|contratamos|escolhendo|cotando|selecionando|avaliando|buscando|comparando|procurando)\b/;
  const channel = /\bpedido de (?:orcamento|proposta|cotacao)\b/.test(text) &&
    /\b(?:canal|por onde|e feito|como faco)\b/.test(text);
  if ((channel || (obtain.test(text) && procedure.test(text))) && considering.test(before)) return true;

  if (!/^voces? (?:faz|fazem|elaboram?|preparam?|montam?|enviam?) (?:alguma? |uma? |a |o )?(?:proposta|cotacao|orcamento)\b/.test(text)) return false;
  const steps = /\bcomo (?:que )?(?:(?:eu|nos|a gente|voces?) )?(?:faz|fazemos|funciona|proced\w*)\b/;
  const answer = /\b(?:a gente|nos|eu) (?:mand\w*|envi\w*|prepar\w*|elabor\w*) (?:uma? |a |o )?(?:proposta|cotacao|orcamento)\b/;
  return (steps.test(before) || steps.test(after)) && (answer.test(after) || DECISION.test(before));
}

function screeningCue(text: string, context: string, before: string, after: string) {
  const external = /\b(?:terceir[oa]|outr[oa]|outras?) (?:empresa|fornecedor|consultoria)\b.{0,30}\b(?:vai fazer|vai executar|foi contratad[ao])\b/;
  if (external.test(context) || /\b(?:voces? so (?:liberam|apoiam)|proposta d[ao] (?:fornecedor|concorrente))\b/.test(context)) return null;
  if (SIMULATED.test(context) || (EXECUTING.test(context) && !EXPANSION.test(context))) return null;
  if (/\bme passa um valor\b/.test(text) && !TERMS.test(context) && !PRICED.test(context)) return null;
  if (/\btreinamento de vendas\b/.test(context) && !/\b(?:contratar|contratacao)\b/.test(before)) return null;
  if (/\bproposta de (?:tema|alteracao d[oa])\b/.test(text) && /\b(?:assembleia|votacao|votar)\b/.test(context)) return null;
  const question = text.replace(/^(?:cliente|comprador|contratante):\s*/, '');
  const request = question.replace(DEADLINE, '').replace(DUE_DATE, '');
  const hasDeadline = request !== question;
  if (hasDeadline && /^(?:eu|a gente|noss[ao]s?|os|as)\b/.test(request) && !/\bque voces?\b/.test(request)) return null;
  if (hasDeadline && /\b(?:aceite|validade|aprovacao|copia|execucao|pagamento) (?:da|do) (?:proposta|orcamento|cotacao)\b/.test(request)) return null;
  // Distinguir oferta do próprio fornecedor, avaliação e solicitação.
  const offering = /\b(?:quer(?:em)? que (?:eu|a gente)|posso|podemos|devo|vou|vamos) (?:lhes? |te |para voces? )?(?:envi\w*|mand\w*|prepar\w*|encaminh\w*|cot\w*|orc\w*)\b/;
  const ownOffer = /\b(?:eu|a gente|nos) (?:pode|podemos|poderia|consegue|conseguimos)\b.{0,24}\b(?:mandar|enviar|montar|preparar|cotar|orcar)\b/;
  const described = /\b(?:ele|ela|a gente|empresa|cliente|equipe|pessoal|fornecedor|quem|que) (?:te |nos |me )?(?:manda|envia|faz)\b/;
  const assessment = /\b(?:avaliar|avalie|analisar|analise|entender|estudar|conferir|discutir)\b.{0,26}\b(?:proposta|orcamento|cotacao)\b/;
  if (!offering.test(text) && !ownOffer.test(text) && !described.test(text) && !assessment.test(text) &&
      (priceRequest(text) || asksForDelivery(request, hasDeadline) || REQUEST.some(pattern => pattern.test(text)))) return 'pedido';
  return NEGOTIATION.some(pattern => pattern.test(text)) || proposalInquiry(question, before, after)
    ? 'mencao' : contextualCue(text, context);
}

// Em falas longas, só citar um intervalo contínuo e delimitado por pontuação.
// Vetos são aplicados à frase inteira antes de recortar qualquer oração.
function* excerpts(sentence: string) {
  if (sentence.length <= 600) {
    yield sentence;
    return;
  }
  let piece = '';
  for (const clause of sentence.split(/(?<=[,;:])\s+/)) {
    if (piece && piece.length + clause.length + 1 > 600) {
      yield piece;
      piece = '';
    }
    if (clause.length <= 600) piece = piece ? piece + ' ' + clause : clause;
  }
  if (piece) yield piece;
}

// Uma desistência posterior invalida os sinais anteriores. Cancelar a agenda
// ou mudar a data de uma reunião, sozinho, não cancela o pedido.
const WITHDRAWN = [
  /\bnao,? obrigad[oa],? (?:faremos|vamos fazer|resolveremos) (?:tudo |isso )?internamente[.!]*$/,
  /\bnao precisamos (?:mais )?(?:(?:de|da|do|dessa|desse) )?(?:uma? )?(?:proposta|cotacao|orcamento)[.!]*$/,
  /\b(?:desconsider\w*|retiro|retiramos|cancel\w*) (?:meu |nosso |o |a |esse |essa )?(?:pedido|cotacao|proposta|orcamento|consulta|compra)\b/,
  /\b(?:proposta|cotacao|compra|pedido|orcamento)(?: comercial| tecnica)? (?:foi |esta )?(?:cancelad[ao]|recusad[ao]|rejeitad[ao])\b/,
  /\bnao (?:quero|queremos|preciso|precisamos) (?:mais )?(?:de )?(?:receber|solicitar|pedir) (?:a |o |uma? )?(?:proposta|cotacao|orcamento)\b/,
  /\bnao (?:enviem?|mandem?|encaminhem?)(?: mais)? (?:a |o |essa |esse )?(?:proposta|cotacao|orcamento)\b/,
  /\bnao (?:temos|tenho|ha) (?:mais )?interesse(?: (?:na proposta|em prosseguir|em contratar voces|em receber (?:a |uma? |o )?(?:proposta|cotacao|orcamento)))?[.!]*$/,
  /\b(?:nao enviem? mais|desistimos da compra)\b/,
  /\b(?:encerr\w*|suspend\w*|abandon\w*) (?:a |essa |aquela |o |esse )?(?:cotacao|proposta|pedido|negociacao|compra)\b/,
  /\b(?:decidimos|decidiram|optamos|optaram) (?:por )?nao (?:contratar|prosseguir|comprar|seguir)\b/,
  /\b(?:cancela|desconsider\w*|esquece) (?:o que (?:eu )?pedi|isso|o que (?:eu )?falei)\b/,
  /^(?:entao,? )?(?:pode cancelar|mudamos de ideia|deixa (?:isso )?para la|vamos deixar (?:isso )?para depois)[.!]*$/,
];

export function screeningWithdrawn(text: string) {
  const normalized = fold(text);
  if (/\bnao (?:vamos |quero |queremos )?(?:cancel\w*|desist\w*|retir\w*|desconsider\w*)\b/.test(normalized)) return false;
  // Uma reunião interna, uma alternativa descartada ou outro curso já
  // contratado não resolvem a decisão sobre esta oferta.
  const decision = normalized.replace(/^(?:cliente|comprador|contratante): /, '')
    .replace(/^nao,? obrigad[oa][,;] /, '').replace(/^(?:entao,? |nos )?(?:ja )?/, '');
  const alternative = /^(?:(?:fechamos|assinamos|ficamos) com |contratamos )(?:outr[oa](?: (?:fornecedora?|empresa|consultoria|prestadora?))?|a concorrencia)[.!]*$/;
  const internal = /^(?:decidimos|vamos|optamos por|a gente vai) (?:manter|seguir|continuar|fazer|resolver) (?:o trabalho |o projeto |tudo |isso )?(?:com (?:a |nossa )?equipe interna|internamente|por conta propria)[.!]*$/;
  if (alternative.test(decision) || internal.test(decision)) return true;
  return retractsAction(text) || WITHDRAWN.some(pattern => pattern.test(normalized));
}

export function screenTurns(transcription: string, turns: { text: string }[]) {
  let mention: [number, number] | undefined;
  const checked = new Set<string>();
  const last = turns.findLastIndex(t => screeningWithdrawn(t.text));
  for (let i = last + 1; i < turns.length; i++) {
    const { text } = turns[i];
    const whole = fold(text);
    if (!TOPIC.test(whole) || rejectsAction(text)) continue;
    const action = actionClause(whole);
    if (OTHER_MEANING.some(pattern => pattern.test(action))) continue;
    const before = fold(turns.slice(Math.max(last + 1, i - 3), i).map(t => t.text.slice(-400)).join(' '));
    const after = fold(turns.slice(i + 1, i + 4).map(t => t.text.slice(0, 400)).join(' '));
    for (const excerpt of excerpts(text)) {
      const context = [before, fold(excerpt), after].join(' ');
      const cue = screeningCue(excerpt === text ? action : fold(excerpt), context, before, after);
      if (!cue || (cue === 'mencao' && mention)) continue;
      const key = excerpt.replace(/\s+/g, ' ');
      if (checked.has(key)) continue;
      checked.add(key);
      const literal = localizarTrechoLiteral(excerpt, transcription);
      if (!literal || literal.length > 600) continue;
      const start = transcription.indexOf(literal);
      const span: [number, number] = [start, start + literal.length];
      if (cue === 'pedido') return { cue, span };
      mention = span;
    }
  }
  return mention ? { cue: 'mencao' as const, span: mention } : undefined;
}
