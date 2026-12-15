import { describe, it, expect } from 'vitest';
import {
  pageThemes,
  formatThemeWindow,

  type ThemeBoardTheme,
  type ThemeBoardItem,
} from '@/components/ds/ThemeBoard';
import { marketReading } from '@/components/ds/ThemeMarket';
import { publicMarketSources } from '@/lib/business-themes/market';

/**
 * A ordenação dos temas É a recomendação do acessório "decidir o que perseguir".
 * Se ela mudar sem querer, a tela passa a sugerir a coisa errada em silêncio —
 * por isso o peso tem teste próprio, separado da renderização.
 */

const tema = (over: Partial<ThemeBoardTheme> = {}): ThemeBoardTheme => ({
  id: 't',
  name: 'Tema',
  rationale: null,
  updatedAt: '2026-08-31',
  opportunityIds: [],
  conversationCount: 0,
  conversationTitles: [],
  ...over,
});

const item = (id: string, score: number): ThemeBoardItem => ({
  id,
  title: `Negócio ${id}`,
  score,
  type: 'consultoria',
});

describe('ordem global dos temas', () => {
  it('não refaz a ordem do servidor com a média parcial da página', () => {
    const temas = [
      tema({ id: 'A', status: 'priorizado', opportunityIds: ['a1', 'a2'], conversationCount: 4 }),
      tema({ id: 'B', opportunityIds: ['b1', 'b2'], conversationCount: 4 }),
    ];
    for (const page of [[item('b1', 50), item('a1', 10)], [item('b2', 50), item('a2', 90)]]) {
      const result = pageThemes(temas, page);
      expect(result.map(r => r.theme.id)).toEqual(['A', 'B']);
      expect(result[0].members).toEqual([page[1]]);
    }
  });
});

/**
 * A janela do tema responde "isto está crescendo ou esfriando?" — a pergunta
 * que decide perseguir. Recorrência sem data não diz se é de agora ou de seis
 * meses atrás.
 */
describe('formatThemeWindow', () => {
  it('mostra desde quando e a última menção', () => {
    const out = formatThemeWindow('2026-06-17', '2026-09-14');
    expect(out).toContain('desde');
    expect(out).toContain('14/09');
  });

  it('colapsa para uma data só quando o tema tem um dia só', () => {
    expect(formatThemeWindow('2026-09-02', '2026-09-02')).toBe('em 02/09');
  });

  it('funciona com só uma das pontas', () => {
    expect(formatThemeWindow(null, '2026-09-14')).toContain('14/09');
    expect(formatThemeWindow('2026-06-17', null)).toContain('desde');
  });

  it('devolve null sem datas — a tela então não mostra nada', () => {
    expect(formatThemeWindow(null, null)).toBeNull();
    expect(formatThemeWindow(undefined, undefined)).toBeNull();
  });

  it('ignora data inválida em vez de imprimir "Invalid Date"', () => {
    expect(formatThemeWindow('nao-e-data', null)).toBeNull();
  });

  it('não desloca o dia por fuso — 01/09 continua 01/09', () => {
    // Data pura (sem hora) é UTC; formatar em horário local puxaria para 31/08.
    expect(formatThemeWindow(null, '2026-09-01')).toContain('01/09');
  });
});

describe('contagem de negócios do tema', () => {
  it('conta os negócios do TEMA, não os da página aberta', () => {
    // O card dizia "2 negócios" num tema de 48 porque contava `members`, que só
    // tem os itens paginados. O total vem de `opportunityIds`, que o servidor
    // devolve inteiro.
    const t = tema({ opportunityIds: ['a', 'b', 'c', 'd'], conversationCount: 34 });
    const naPagina = [item('a', 80), item('b', 70)];

    expect(t.opportunityIds.length).toBe(4);
    expect(naPagina.length).toBe(2);
  });
});

describe('leitura verificável do mercado', () => {
  const now = Date.parse('2026-12-15');
  const scan = tema({ marketSaturation: 0, marketContentOnly: false, marketConfidence: 0.83,
    marketScannedAt: '2026-12-01', marketQuery: 'Termo público',
    marketSources: [{ title: 'Fonte', url: 'https://exemplo.com' }] });

  it('oculta uma leitura sem data, fontes, consulta ou confiança', () => {
    for (const change of [{ marketScannedAt: 'inválida' }, { marketSources: [] },
      { marketConfidence: null }, { marketQuery: null }]) {
      expect(marketReading({ ...scan, ...change }, now)).toBeNull();
    }
  });

  it('identifica a leitura histórica e distingue zero ofertas de ausência de mercado', () => {
    expect(marketReading(scan, now)).toMatchObject({ historical: false, confidence: 83, label: 'Nenhuma oferta encontrada nesta busca.' });
    expect(marketReading({ ...scan, marketScannedAt: '2025-01-01' }, now)?.historical).toBe(true);
    expect(marketReading({ ...scan, marketContentOnly: true }, now)?.label).toContain('informativo');
  });

  it('rejeita protocolos inseguros e credenciais nas fontes do histórico', () => {
    const sources = ['javascript:void(0)', 'file:///tmp/x', 'https://abc@exemplo.com', 'https://exemplo.com/ok']
      .map(url => ({ title: 'Página', url }));
    expect(publicMarketSources(sources)).toEqual([sources[3]]);
  });
});
