import { createHash } from 'node:crypto';
import type { BlindPacket } from '@/lib/human-review';

const script = `
const form = document.querySelector('form');
const fields = [...form.querySelectorAll('fieldset')];
const progress = document.getElementById('progress');
function refresh() {
  const count = fields.filter(f => [...f.querySelectorAll('select')].every(s => s.value)).length;
  progress.textContent = count + ' de ' + fields.length + ' casos preenchidos.';
}
form.addEventListener('change', refresh);
refresh();
form.addEventListener('submit', event => {
  event.preventDefault();
  const reviewer = form.elements.reviewer.value;
  const labels = fields.map(field => {
    function read(task) {
      const value = field.querySelector('.' + task)?.value;
      if (!value || value === 'skip') return null;
      return task === 'side' ? value : value === 'yes';
    }
    return {token: field.id, side: read('side'), pain: read('pain'), intent: read('intent')};
  });
  const packet = {version: 1, batch: form.dataset.batch, reviewer, humanReview: true, labels};
  const url = URL.createObjectURL(new Blob([JSON.stringify(packet)], {type:'application/json'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'rotulos-' + reviewer + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});
`;

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

function question(task: 'side' | 'pain' | 'intent', title: string) {
  return `<label>${escape(title)}
    <select required class="${task}">
      <option value="">Escolha uma resposta</option>
      ${task === 'side'
        ? '<option value="cliente">Cliente</option><option value="consultora">Consultoria</option>'
        : '<option value="yes">Sim</option><option value="no">Não</option>'}
      <option value="skip">Sem evidência para decidir</option>
    </select>
  </label>`;
}

export function renderReview(packet: BlindPacket) {
  const hash = createHash('sha256').update(script).digest('base64');
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Revisão independente de conversas</title>
<style>
body{font:1.1rem/1.55 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#192b36;background:#f3f6f8}
fieldset{margin:2rem 0;min-width:0;background:white;padding:1rem;border:1px solid #597781}
legend{font-weight:bold;background:#114a4b;color:white;padding:.25rem 1rem}
article{white-space:pre-wrap;overflow-wrap:anywhere;border-left:.25rem solid #28746f;padding-left:1rem}
label{display:block;margin:1rem 0;overflow-wrap:anywhere}
input,select,button{font:inherit;padding:.5rem;box-sizing:border-box;max-width:100%}
select,input[type=text]{display:block;margin-top:.4rem}
button{background:#114a4b;color:white;border:0;padding:.7rem 1rem;cursor:pointer}
:focus-visible{outline:3px solid #bd4700;outline-offset:3px}
</style></head>
<body><main><h1>Revisão independente</h1>
<p>Leia os turnos sem consultar outras avaliações. Use apenas o que aparece no trecho.
Responda “Sim” se houver fala do cliente que comprove a hipótese e “Não” se o contexto permitir descartá-la.
Se faltar contexto ou houver dúvida sobre a autoria, escolha “Sem evidência para decidir”.</p>
<p>Uma sugestão da consultoria, sozinha, não comprova dor própria do cliente nem intenção de agir.
O falante indicado é alvo apenas da pergunta de autoria. Avalie as outras hipóteses pelo trecho inteiro.</p>
<p>Arquivo confidencial. As respostas ficam nesta página até a exportação. Fechar ou recarregar pode apagá-las.</p>
<noscript>Ative o JavaScript local para exportar.</noscript>
<form autocomplete="off" data-batch="${escape(packet.batch)}">
<label>Código do revisor (2 a 32 letras sem acento, números, hífen ou sublinhado)
<input required type="text" name="reviewer" pattern="[A-Za-z0-9_\\-]{2,32}" maxlength="32"></label>
${packet.cases.map(c => `<fieldset id="${escape(c.token)}">
<legend>Caso ${escape(c.token)}</legend>
<article>${escape(c.context)}</article>
${c.speaker ? question('side', 'Qual lado o falante “' + c.speaker + '” representa?') : ''}
${question('pain', 'O cliente relata este problema na própria empresa? “' + c.pain + '”')}
${c.intent ? question('intent', 'O cliente manifesta esta intenção de agir? “' + c.intent + '”') : ''}
</fieldset>`).join('')}
<p role="status" id="progress"></p>
<label><input type="checkbox" required> Confirmo que fiz pessoalmente esta revisão de modo independente.</label>
<button type="submit">Exportar respostas em JSON</button>
</form></main><script>${script}</script></body></html>`;
}
