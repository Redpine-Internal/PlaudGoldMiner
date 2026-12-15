import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
try {
  for (const width of [1366, 375]) {
    const page = await browser.newPage({ viewport: { width, height: 768 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const source = { meetingId: 'demo', revision: 'r1', sourceTitle: 'Origem sintética', result: null };
    let attempts = 0;
    let followed = false;
    let qualificationEnabled = true;
    const scans = [];
    const cue = { meetingId: 'inicial', title: 'Conversa inicial', date: '2026-05-01', cue: 'pedido',
      excerpt: 'Podem enviar o orçamento?', linked: false };
    const cursor = 'lote+/=?';
    await page.route('**/*', async route => {
      const request = route.request();
      const { origin, pathname, searchParams } = new URL(request.url());
      if (origin !== 'http://localhost') return route.abort();
      if (pathname.startsWith('/_next/static/')) return route.fulfill({ path: '.next/' + pathname.slice(7) });
      if (pathname === '/novos-negocios') return route.fulfill({ path: '.next/server/app/novos-negocios.html', contentType: 'text/html' });
      const send = (json, status = 200) => route.fulfill({ status, json });
      if (pathname === '/api/opportunities/screening') {
        assert.equal(request.method(), 'GET');
        scans.push(Object.fromEntries(searchParams));
        if (searchParams.has('includeLinked')) {
          if (!searchParams.has('cursor')) return send({ data: [], scanned: 25, nextCursor: cursor });
          return send({ data: [{ ...cue, meetingId: 'vinculada', title: 'Conversa vinculada', linked: true }],
            scanned: 1, nextCursor: null });
        }
        if (!searchParams.has('cursor')) return send({ data: [], scanned: 25, nextCursor: cursor });
        if (scans.length === 2) return send({ error: 'Erro de leitura' }, 503);
        if (searchParams.get('cursor') === cursor) return send({ data: [cue], scanned: 25, nextCursor: 'fim' });
        return send({ data: [{ meetingId: 'outra', title: null, date: null, cue: 'mencao', linked: false,
          excerpt: 'Recebemos a proposta comercial. ' + 'x'.repeat(120) }], scanned: 2, nextCursor: null });
      }
      if (pathname === '/api/opportunities' && searchParams.get('attribution') === 'proposta') {
        followed = true;
        source.result = { category: 'mencao', attribution: 'marcado', request: true, proposalMention: true,
          answers: { C2: 'Podem encaminhar o escopo?' } };
      }
      if (pathname === '/api/opportunities') return send({
        qualificationEnabled, total: 1, counts: { nova: 1 },
        data: [{ id: 'teste', title: 'Entrega', pain: 'Atraso', type: 'produto', status: 'nova', score: 95,
          createdAt: '2026-05-01', generatedIdea: 'Proposta', qualification: source.result }],
      });
      if (pathname === '/api/enrichment') return send({ data: null });
      if (pathname.endsWith('/qualification')) {
        if (request.method() === 'POST') {
          assert.deepEqual(request.postDataJSON(), { revision: 'r1' });
          if (++attempts === 1) return send({ error: 'IA indisponível. Tente novamente.' }, 502);
          source.result = { category: 'dor_profunda_com_gatilho', attribution: 'marcado', sampled: true,
            answers: { A1: 'Temos atrasos na entrega.' } };
        }
        return send({ enabled: true, data: source });
      }
      if (pathname.startsWith('/api/')) return send({ data: [], total: 0 });
      return route.abort();
    });
    await page.goto('http://localhost/novos-negocios');
    const card = page.getByRole('button', { name: 'Abrir negócio: Entrega' });
    await card.focus();
    await page.keyboard.press('Enter');
    const run = page.getByRole('button', { name: 'Qualificar com IA' });
    await run.waitFor();
    assert.equal(attempts, 0);
    await run.click();
    await page.getByText('IA indisponível. Tente novamente.').waitFor();
    await run.click();
    await page.getByText('Conferir evidências da IA').click();
    await page.getByText('“Temos atrasos na entrega.”').waitFor();
    await page.keyboard.press('Escape');
    await page.getByText('Dor profunda com gatilho, sem intenção observada · falante marcado', { exact: false }).first().waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.getByText(/95%/).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByText('Negociação a conferir', { exact: true }).first().click();
    await page.getByText(/Pedido na conversa, vínculo a confirmar · Menção sem dor/).first().waitFor();
    assert.equal(followed, true);
    const panel = page.getByRole('region', { name: 'Triagem de conversas' });
    const toggle = panel.getByRole('button', { name: 'Triagem de conversas' });
    const advance = panel.getByRole('button', { name: 'Verificar mais conversas' });
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(scans, []);
    await toggle.press('Enter');
    await panel.getByText('25 conversas verificadas · 0 indícios').waitFor();
    assert.deepEqual(scans, [{}]);
    await advance.click();
    await panel.getByRole('alert').waitFor();
    await panel.getByRole('button', { name: 'Tentar novamente' }).click();
    await panel.getByText('50 conversas verificadas · 1 indício').waitFor();
    await panel.getByText('Possível pedido').waitFor();
    await panel.getByText(/Sem negócio vinculado/).waitFor();
    await panel.getByText(/01\/05\/2026/).waitFor();
    await advance.click();
    await panel.getByText('52 conversas verificadas · 2 indícios · Triagem concluída').waitFor();
    await panel.getByText('Menção a conferir').waitFor();
    await panel.getByText(/Data não informada/).waitFor();
    await panel.getByText(cue.excerpt, { exact: true }).waitFor();
    assert.equal(await panel.getByRole('link', { name: cue.title }).getAttribute('href'), '/conversas/inicial');
    assert.equal(await panel.getByRole('link', { name: 'Abrir conversa' }).getAttribute('href'), '/conversas/outra');
    assert.equal(await advance.count(), 0);
    assert.equal(await panel.getByRole('link', { name: cue.title }).getAttribute('target'), '_blank');
    const nextList = page.waitForResponse(r => new URL(r.url()).searchParams.get('search') === 'prazo');
    await page.getByPlaceholder('Buscar negócios').fill('prazo');
    await nextList;
    await panel.getByText('52 conversas verificadas · 2 indícios · Triagem concluída').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await toggle.click();
    await toggle.click();
    assert.deepEqual(scans, [{}, { cursor }, { cursor }, { cursor: 'fim' }]);
    await panel.getByRole('checkbox', { name: 'Incluir conversas com negócio vinculado' }).check();
    await panel.getByText('25 conversas verificadas · 0 indícios').waitFor();
    assert.equal(await panel.getByRole('link').count(), 0);
    await advance.click();
    await panel.getByText(/Com negócio vinculado/).waitFor();
    await panel.getByRole('button', { name: 'Reiniciar triagem' }).click();
    await panel.getByText('25 conversas verificadas · 0 indícios').waitFor();
    assert.deepEqual(scans.slice(4), [{ includeLinked: 'true' }, { includeLinked: 'true', cursor }, { includeLinked: 'true' }]);
    qualificationEnabled = false;
    await page.reload();
    await card.waitFor();
    assert.equal(await panel.count(), 0);
    assert.equal(scans.length, 7);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
    assert.equal(attempts, 2);
    console.log('PASS FR-12', width);
    await page.close();
  }
} finally { await browser.close(); }
