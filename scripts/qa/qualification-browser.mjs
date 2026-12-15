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
    await page.route('**/*', async route => {
      const request = route.request();
      const { origin, pathname } = new URL(request.url());
      if (origin !== 'http://localhost') return route.abort();
      if (pathname.startsWith('/_next/static/')) return route.fulfill({ path: '.next/' + pathname.slice(7) });
      if (pathname === '/novos-negocios') return route.fulfill({ path: '.next/server/app/novos-negocios.html', contentType: 'text/html' });
      const send = (json, status = 200) => route.fulfill({ status, json });
      if (pathname === '/api/opportunities' && new URL(request.url()).searchParams.get('attribution') === 'proposta') {
        followed = true;
        source.result = { category: 'mencao', attribution: 'marcado', request: true, proposalMention: true,
          answers: { C2: 'Podem encaminhar o escopo?' } };
      }
      if (pathname === '/api/opportunities') return send({
        qualificationEnabled: true, total: 1, counts: { nova: 1 },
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
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
    assert.equal(attempts, 2);
    console.log('PASS FR-12', width);
    await page.close();
  }
} finally { await browser.close(); }
