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
    const consultations = [];
    const roleChecks = [];
    const withoutCue = Array.from({ length: 25 }, (_, index) => ({
      meetingId: 'sem-' + index, revision: 'v' + index, title: 'Reunião ' + index, date: null, linked: false,
    }));
    const linkedSource = { meetingId: 'vinculada', title: 'Conversa vinculada', date: '2026-05-01', linked: true, revision: 'v25' };
    const quote = 'Preciso saber o valor antes da reunião de sexta.';
    let contextEnabled = false;
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    let releaseLate;
    const late = new Promise(resolve => { releaseLate = resolve; });
    const cue = { meetingId: 'inicial', title: 'Conversa inicial', date: '2026-05-01', cue: 'pedido',
      excerpt: 'Podem enviar o orçamento?', linked: false };
    let partialCases = false;
    const samples = ['cliente', 'consultoria', 'outro-trecho', 'bilateral', 'invalida', 'mencao'].map(id => ({
      ...cue, meetingId: id, revision: 'r-' + id, title: 'Reunião ' + id,
      ...(id === 'mencao' ? { cue: 'mencao', excerpt: 'Recebemos a proposta comercial.' } : {}),
    }));
    const cursor = 'lote+/=?';
    await page.route('**/*', async route => {
      const request = route.request();
      const { origin, pathname, searchParams } = new URL(request.url());
      if (origin !== 'http://localhost') return route.abort();
      if (pathname.startsWith('/_next/static/')) return route.fulfill({ path: '.next/' + pathname.slice(7) });
      if (pathname === '/novos-negocios') return route.fulfill({ path: '.next/server/app/novos-negocios.html', contentType: 'text/html' });
      const send = (json, status = 200) => route.fulfill({ status, json });
      if (pathname === '/api/opportunities/screening') {
        if (request.method() === 'POST') {
          assert.equal(request.headers()['content-type'], 'application/json');
          const body = request.postDataJSON();
          if (partialCases) {
            const id = body.meetingId;
            assert.equal(body.revision, 'r-' + id);
            if (body.mode === 'papeis') {
              roleChecks.push(body);
              if (id === 'bilateral') return send({ data: {
                consulted: true, role: { author: 'cliente', basis: 'classificador' },
              } });
              return send({ data: {
                consulted: true, missing: 'outro_lado', partialAuthor: id === 'consultoria' ? 'consultoria' : 'cliente',
                role: { author: id === 'invalida' ? 'cliente' : 'indeterminado', basis: 'ausente',
                  ...(id === 'consultoria' ? { warning: 'compra' } : {}) },
              } });
            }
            consultations.push(body);
            return send({ data: { verdict: 'pedido', excerpt: id === 'outro-trecho' ? quote : cue.excerpt, sampled: false } });
          }
          if (body.mode === 'papeis') {
            roleChecks.push(body);
            if (roleChecks.length === 2) return send({ data: { consulted: true, missing: 'outro_lado',
              role: { author: 'indeterminado', basis: 'ausente' } } });
            return send({ data: { consulted: true, role: { author: 'consultoria', basis: 'classificador', warning: 'compra' } } });
          }
          consultations.push(body);
          if (body.meetingId === 'vinculada') {
            if (consultations.length === 2) return send({ error: 'Indisponível.' }, 502);
            if (consultations.length === 3) return send({ error: 'A conversa mudou.' }, 409);
            return send({ data: { verdict: 'pedido', excerpt: cue.excerpt, sampled: false } });
          }
          if (body.meetingId === 'sem-0' || body.meetingId === 'sem-4') {
            await (body.meetingId === 'sem-0' ? pending : late);
            return send({ data: { verdict: 'pedido', excerpt: quote, sampled: true } });
          }
          if (body.meetingId === 'sem-1') return send({ data: { verdict: 'negociacao', excerpt: 'Vamos discutir o preço.', sampled: false } });
          if (body.revision === 'v2-alterada') return send({ data: { verdict: 'inconclusivo', reason: 'vigencia',
            excerpt: 'Recebemos a oferta na reunião.', sampled: false } });
          if (body.meetingId === 'sem-2') return send({ data: { verdict: 'inconclusivo', sampled: false } });
          return send({ data: { verdict: 'sem_sinal', sampled: true } });
        }
        assert.equal(request.method(), 'GET');
        scans.push(Object.fromEntries(searchParams));
        if (partialCases) {
          if (searchParams.has('cursor')) return send({
            data: [], scanned: 1, nextCursor: null, contextSources: [{ ...samples[0], revision: 'nova' }],
          });
          return send({ data: samples, contextSources: samples, scanned: samples.length, nextCursor: cursor });
        }
        if (!searchParams.has('cursor')) return send({
          data: [], scanned: 25, nextCursor: cursor, contextSources: contextEnabled ? withoutCue : undefined,
        });
        if (searchParams.has('includeLinked')) {
          return send({ data: [{ ...cue, meetingId: 'vinculada', title: 'Conversa vinculada', linked: true }],
            scanned: 1, nextCursor: null, contextSources: [linkedSource] });
        }
        if (contextEnabled) return send({
          data: [], scanned: 1, nextCursor: null,
          contextSources: [{ ...withoutCue[2], revision: 'v2-alterada' }],
        });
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
    const context = panel.getByRole('region', { name: 'Contexto com IA' });
    const select = context.getByRole('combobox', { name: 'Contexto com IA (opcional)' });
    const check = context.getByRole('button', { name: 'Conferir contexto com IA' });
    const linked = panel.getByRole('checkbox', { name: 'Incluir conversas com negócio vinculado' });
    const restart = panel.getByRole('button', { name: 'Reiniciar triagem' });
    const toggle = panel.getByRole('button', { name: 'Triagem de conversas' });
    const advance = panel.getByRole('button', { name: 'Verificar mais conversas' });
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(scans, []);
    await toggle.press('Enter');
    await panel.getByText('25 conversas verificadas · 0 indícios').waitFor();
    assert.equal(await context.count(), 0);
    assert.deepEqual(scans, [{}]);
    await advance.click();
    await panel.getByRole('alert').waitFor();
    await panel.getByRole('button', { name: 'Tentar novamente' }).click();
    await panel.getByText('50 conversas verificadas · 1 indício').waitFor();
    await panel.getByText('Possível pedido').waitFor();
    await panel.getByText('Autoria incerta').waitFor();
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
    contextEnabled = true;
    await linked.check();
    await panel.getByText('25 conversas verificadas · 0 indícios').waitFor();
    assert.equal(await panel.getByRole('link').count(), 0);
    await select.waitFor();
    assert.equal(await check.count(), 0);
    assert.equal(await select.getByRole('option').count(), 26);
    await advance.click();
    await panel.getByText(/Com negócio vinculado/).waitFor();
    assert.equal(await select.getByRole('option').count(), 27);
    assert.equal(await select.getByRole('option', { name: /Conversa vinculada.*Com indício local/ }).count(), 1);
    assert.equal(await select.getByRole('option', { name: /Reunião 0.*Sem indício local/ }).count(), 1);
    const roleCheck = context.getByRole('button', { name: 'Conferir autoria com IA' });
    await select.selectOption('sem-0');
    assert.equal(await roleCheck.count(), 0);
    await context.getByText(/trechos à TypeSafe.*toda a transcrição.*Não há garantia de anonimização.*até duas chamadas pagas/).waitFor();
    assert.equal(await context.getByRole('link').getAttribute('href'), '/conversas/sem-0');
    assert.deepEqual(consultations, []);
    const first = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/screening'));
    await check.press('Enter');
    await first;
    assert.equal(await context.getByRole('button', { name: 'Consultando…' }).isDisabled(), true);
    for (const control of [select, linked, restart]) assert.equal(await control.isDisabled(), true);
    release();
    await context.getByText(/Pedido do comprador identificado/).waitFor();
    await context.getByText('“' + quote + '”').waitFor();
    await context.getByText(/apenas uma amostra/).waitFor();
    assert.deepEqual(consultations, [{ meetingId: 'sem-0', revision: 'v0', includeLinked: true }]);
    await panel.getByText('26 conversas verificadas · 1 indício · Triagem concluída').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    await select.selectOption('vinculada');
    assert.equal(await context.getByText(/Leitura da IA/).count(), 0);
    await roleCheck.click();
    await context.getByText(/Fala atribuída à consultoria/).waitFor();
    await context.getByText(/A consultoria pode estar comprando/).waitFor();
    assert.equal(await roleCheck.count(), 0);
    assert.deepEqual(roleChecks, [{ meetingId: 'vinculada', revision: 'v25', includeLinked: true, mode: 'papeis' }]);
    assert.equal(consultations.length, 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await check.click();
    await context.getByRole('alert').filter({ hasText: /Não foi possível conferir/ }).waitFor();
    await check.click();
    await context.getByRole('alert').filter({ hasText: /Reinicie a triagem/ }).waitFor();
    assert.equal(await check.count(), 0);
    await select.selectOption('sem-0');
    await context.getByText('“' + quote + '”').waitFor();
    assert.equal(await check.count(), 0);
    assert.equal(await context.getByRole('alert').count(), 0);
    await select.selectOption('vinculada');
    await context.getByRole('alert').filter({ hasText: /Reinicie a triagem/ }).waitFor();
    assert.equal(await context.locator('blockquote').count(), 0);
    assert.equal(await check.count(), 0);
    assert.deepEqual(consultations.slice(1), Array(2).fill({ meetingId: 'vinculada', revision: 'v25', includeLinked: true }));
    await panel.getByText(cue.excerpt, { exact: true }).waitFor();
    await restart.click();
    await panel.getByText('25 conversas verificadas · 0 indícios').waitFor();
    assert.deepEqual(scans.slice(4), [{ includeLinked: 'true' }, { includeLinked: 'true', cursor }, { includeLinked: 'true' }]);
    assert.equal(await select.inputValue(), '');
    assert.equal(await select.getByRole('option').count(), 26);
    assert.equal(await context.getByRole('alert').count(), 0);
    await select.selectOption('sem-0');
    await check.waitFor();
    assert.equal(await context.locator('blockquote').count(), 0);
    for (const [id, verdict] of [
      ['sem-1', /Negociação sem pedido confirmado/],
      ['sem-2', /Evidência insuficiente para concluir/],
      ['sem-3', /Nenhum sinal comercial no recorte analisado/],
    ]) {
      await select.selectOption(id);
      await check.click();
      await context.getByText(verdict).waitFor();
    }
    assert.equal(await context.locator('blockquote').count(), 0);
    await linked.uncheck();
    await panel.getByText('25 conversas verificadas · 0 indícios').waitFor();
    assert.equal(await select.inputValue(), '');
    assert.equal(await context.getByText(/Leitura da IA/).count(), 0);
    await select.selectOption('sem-4');
    const slow = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/screening'));
    await check.click();
    await slow;
    for (const control of [select, linked, restart, advance]) assert.equal(await control.isDisabled(), true);
    releaseLate();
    await context.getByText('“' + quote + '”').waitFor();
    await select.selectOption('sem-2');
    assert.equal(await context.getByText(/Leitura da IA/).count(), 0);
    await check.click();
    await context.getByText(/Evidência insuficiente/).waitFor();
    assert.equal(await context.locator('blockquote').count(), 0);
    assert.deepEqual(consultations.at(-1), { meetingId: 'sem-2', revision: 'v2', includeLinked: false });
    await select.selectOption('sem-4');
    await context.getByText('“' + quote + '”').waitFor();
    await advance.click();
    await panel.getByText('26 conversas verificadas · 0 indícios · Triagem concluída').waitFor();
    await context.getByText('“' + quote + '”').waitFor();
    assert.equal(await select.getByRole('option').count(), 26);
    await select.selectOption('sem-2');
    assert.equal(await context.getByText(/Leitura da IA/).count(), 0);
    assert.equal(consultations.length, 8);
    await check.click();
    await context.getByText(/Evidência insuficiente/).waitFor();
    assert.deepEqual(consultations.at(-1), { meetingId: 'sem-2', revision: 'v2-alterada', includeLinked: false });
    await context.getByText(/se ela continuava aberta/).waitFor();
    await context.getByText('“Recebemos a oferta na reunião.”').waitFor();
    assert.equal(consultations.length, 9);
    await linked.check();
    await panel.getByText('25 conversas verificadas · 0 indícios').waitFor();
    await advance.click();
    await panel.getByText(/Com negócio vinculado/).waitFor();
    await select.selectOption('vinculada');
    await check.click();
    await context.getByText(/Pedido do comprador identificado/).waitFor();
    await roleCheck.click();
    await context.getByText(/Faltou confirmar quem representa o outro lado/).waitFor();
    await context.getByText(/Pedido possível com autoria em dúvida/).waitFor();
    assert.equal(await context.getByText(/Pedido do comprador identificado/).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    partialCases = true;
    await restart.click();
    await panel.getByText('6 conversas verificadas · 6 indícios').waitFor();
    await select.selectOption('cliente');
    await check.click();
    await context.getByText(/Pedido do comprador identificado/).waitFor();
    await roleCheck.click();
    await context.getByText('Autoria parcial · provável cliente').waitFor();
    await context.getByText(/Possível pedido do cliente · autoria parcial/).waitFor();
    assert.equal(await context.getByText(/Pedido do comprador identificado|Fala atribuída ao cliente/).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await select.selectOption('consultoria');
    await roleCheck.click();
    await context.getByText('Autoria parcial · provável consultoria').waitFor();
    await context.getByText(/A consultoria pode estar comprando/).waitFor();
    await check.click();
    await context.getByText(/Pedido possível com autoria em dúvida/).waitFor();
    assert.equal(await context.getByText(/Pedido do comprador identificado|provável cliente/).count(), 0);
    await select.selectOption('outro-trecho');
    await roleCheck.click();
    await context.getByText('Autoria parcial · provável cliente').waitFor();
    await check.click();
    await context.getByText(/O contexto cita outra fala/).waitFor();
    await context.getByText(/Pedido do comprador identificado/).waitFor();
    await select.selectOption('bilateral');
    await roleCheck.click();
    await context.getByText(/A IA identificou os dois lados/).waitFor();
    await check.click();
    await context.getByText(/Pedido do comprador identificado/).waitFor();
    await select.selectOption('invalida');
    await roleCheck.click();
    await context.getByRole('alert').filter({ hasText: /Não foi possível conferir a autoria/ }).waitFor();
    assert.equal(await context.getByText(/provável cliente/).count(), 0);
    await select.selectOption('mencao');
    await roleCheck.click();
    await context.getByText('Autoria parcial · provável cliente').waitFor();
    assert.equal(await context.getByText(/Pedido do comprador identificado|Possível pedido do cliente/).count(), 0);
    await select.selectOption('cliente');
    await context.getByText(/Possível pedido do cliente · autoria parcial/).waitFor();
    await advance.click();
    await panel.getByText('7 conversas verificadas · 5 indícios · Triagem concluída').waitFor();
    assert.equal(await roleCheck.count(), 0);
    assert.equal(await context.getByText(/Autoria parcial|Leitura da IA/).count(), 0);
    assert.equal(roleChecks.length, 8);
    assert.equal(consultations.length, 14);
    qualificationEnabled = false;
    await page.reload();
    await card.waitFor();
    assert.equal(await panel.count(), 0);
    assert.equal(scans.length, 13);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
    assert.equal(attempts, 2);
    console.log('PASS FR-12', width);
    await page.close();
  }
} finally { await browser.close(); }
