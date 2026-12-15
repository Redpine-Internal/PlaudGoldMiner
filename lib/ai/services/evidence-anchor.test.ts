import { describe, it, expect, vi, afterEach } from 'vitest';
import { anchorEvidence, rejudgeEvidence, buildCandidates, isTopicList, MAX_CANDIDATES, type AnchorDeps } from './evidence-anchor';
import * as selector from './evidence-selector';
import * as client from '../typesafe-client';

const TRANSCRICAO = [
  'Speaker 1: Bom dia. Queria entender como vocês controlam a documentação dos prestadores que entram na planta.',
  'Speaker 2: Então, a gente sofre com isso todo mês. O prestador chega na portaria e ninguém confere se o treinamento está válido.',
  'Speaker 2: Semana passada entrou um rapaz sem NR-35 e a gente só descobriu quando ele já estava no telhado.',
  'Speaker 1: Entendi. E existe algum sistema que registre isso hoje?',
  'Speaker 2: É planilha. Cada área tem a sua e ninguém cruza nada.',
].join('\n');

const DOR = 'Falta de controle sobre a validade dos treinamentos dos prestadores terceirizados.';
const PARAFRASE = 'Ausência de verificação documental de terceiros no acesso à planta.';

/** Conta palavras em comum — imita o ranqueamento léxico real, sem depender dele. */
const rank: AnchorDeps['rank'] = (_t, phrase, window) => {
  const palavras = new Set(phrase.toLowerCase().split(/[^a-zá-ú0-9]+/).filter((w) => w.length > 3));
  const hay = window.toLowerCase();
  return [...palavras].filter((p) => hay.includes(p)).length;
};

const deps = { rank };

const comChave = () => vi.spyOn(client, 'isTypeSafeConfigured').mockReturnValue(true);
const semChave = () => vi.spyOn(client, 'isTypeSafeConfigured').mockReturnValue(false);

afterEach(() => vi.restoreAllMocks());

describe('buildCandidates', () => {
  it('produz janelas ranqueadas e identificadas', () => {
    const c = buildCandidates(TRANSCRICAO, (w) => rank('', DOR, w));
    expect(c.length).toBeGreaterThan(0);
    expect(c[0].id).toBe('L001');
    expect(c.every((x) => x.text.length > 0)).toBe(true);
  });

  it('preserva a negação, os espaços e as quebras de linha entre falas', () => {
    const t = 'Os fornecedores têm atrasado as entregas?\r\nNão.  Entregam sempre no prazo acertado.';
    const c = buildCandidates(t, () => 1);
    expect(c[0].text).toBe(t);
    expect(c.every(({ text }) => t.includes(text))).toBe(true);
  });

  it('ranqueia apenas o texto que será apresentado ao seletor', () => {
    const t = 'a'.repeat(650) + ' fora do intervalo';
    expect(buildCandidates(t, (w) => Number(w.includes('fora')))).toEqual([]);
  });

  it('respeita o teto de candidatos', () => {
    const longa = Array.from({ length: 200 }, (_, i) => `Frase número ${i} sobre treinamento de prestadores na planta.`).join(' ');
    const c = buildCandidates(longa, () => 5);
    expect(c.length).toBeLessThanOrEqual(MAX_CANDIDATES);
  });

  it('descarta janelas sem nenhuma afinidade', () => {
    expect(buildCandidates(TRANSCRICAO, () => 0)).toEqual([]);
  });

  it('transcrição vazia não produz candidatos', () => {
    expect(buildCandidates('', () => 1)).toEqual([]);
    expect(buildCandidates('curto', () => 1)).toEqual([]);
  });
});

describe('isTopicList', () => {
  // Casos colhidos da análise real de 21/09 em produção.
  it('reconhece o índice de assuntos que a IA devolve no modo resumo', () => {
    expect(
      isTopicList(
        'Controles diretos vs treinamentos; [...] Controles críticos na rodovia; Treinamento de sinalização prática; Planejamento de obras e segurança'
      )
    ).toBe(true);
  });

  it('reconhece a lista mesmo sem a marca de corte', () => {
    expect(isTopicList('Gestão de terceiros; Cultura de segurança; Reporte de desvios')).toBe(true);
  });

  it('não confunde frase composta com lista', () => {
    expect(
      isTopicList('A operação sofre com isso todo mês; ninguém confere a documentação.')
    ).toBe(false);
  });

  it('frase comum não é lista', () => {
    expect(isTopicList('O prestador entrou sem NR-35 e só descobrimos depois.')).toBe(false);
    expect(isTopicList('')).toBe(false);
  });
});

describe('anchorEvidence', () => {
  it('não gasta julgamento com índice de assuntos', async () => {
    comChave();
    const spy = vi.spyOn(selector, 'selectEvidence');
    const lista = 'Controles diretos; Barreiras rígidas; Treinamento prático; Obras';

    const r = await anchorEvidence(DOR, lista, TRANSCRICAO, deps);

    expect(spy).not.toHaveBeenCalled();
    expect(r.fromTranscription).toBe(false);
    expect(r.excerpt).toBe(lista);
    expect(r.reason).toBe('nao-e-afirmacao');
  });

  it('confirma a passagem que o julgamento escolheu', async () => {
    comChave();
    vi.spyOn(selector, 'selectEvidence').mockImplementation(async (_, candidates) => ({
      kind: 'found',
      candidateId: candidates[0].id,
      text: candidates[0].text,
      confidence: 0.8,
    }));

    const r = await anchorEvidence(DOR, PARAFRASE, TRANSCRICAO, deps);

    expect(r.fromTranscription).toBe(true);
    expect(TRANSCRICAO).toContain(r.excerpt);
    expect(r.reason).toBeUndefined();
  });

  it('recusa a pergunta do consultor mesmo quando a heurística a aceitaria', async () => {
    comChave();
    // Este é o erro que motivou o serviço: a heurística devolve a pergunta,
    // porque ela contém as mesmas palavras-chave da dor.
    vi.spyOn(selector, 'selectEvidence').mockResolvedValue({ kind: 'none', reason: 'e-pergunta' });

    const r = await anchorEvidence(DOR, PARAFRASE, TRANSCRICAO, deps);

    expect(r.fromTranscription).toBe(false);
    expect(r.excerpt).toBe(PARAFRASE);
    expect(r.reason).toBe('e-pergunta');
  });

  it('não confirma quando nenhuma passagem relata a dor', async () => {
    comChave();
    vi.spyOn(selector, 'selectEvidence').mockResolvedValue({ kind: 'none', reason: 'nao-existe' });

    const r = await anchorEvidence(DOR, PARAFRASE, TRANSCRICAO, deps);

    expect(r.fromTranscription).toBe(false);
    expect(r.excerpt).toBe(PARAFRASE);
  });

  it('não confirma quando nenhuma passagem se destaca', async () => {
    comChave();
    vi.spyOn(selector, 'selectEvidence').mockResolvedValue({ kind: 'none', reason: 'baixa-confianca' });

    const r = await anchorEvidence(DOR, PARAFRASE, TRANSCRICAO, deps);

    expect(r.fromTranscription).toBe(false);
    expect(r.reason).toBe('baixa-confianca');
  });

  it('sem TypeSafe configurado, mantém a síntese sem aspas', async () => {
    semChave();
    const spy = vi.spyOn(selector, 'selectEvidence');

    const r = await anchorEvidence(DOR, PARAFRASE, TRANSCRICAO, deps);

    expect(spy).not.toHaveBeenCalled();
    expect(r.fromTranscription).toBe(false);
    expect(r.excerpt).toBe(PARAFRASE);
  });

  it('julgamento indisponível nunca autoriza a heurística a confirmar uma síntese', async () => {
    comChave();
    vi.spyOn(selector, 'selectEvidence').mockResolvedValue({
      kind: 'unavailable',
      reason: 'timeout',
    });

    const r = await anchorEvidence(DOR, PARAFRASE, TRANSCRICAO, deps);

    expect(r.fromTranscription).toBe(false);
    expect(r.excerpt).toBe(PARAFRASE);
    expect(r.reason).toBe('indisponivel');
  });

  it('exceção no julgamento não derruba a ancoragem', async () => {
    comChave();
    vi.spyOn(selector, 'selectEvidence').mockRejectedValue(new Error('rede caiu'));

    const r = await anchorEvidence(DOR, PARAFRASE, TRANSCRICAO, deps);

    expect(r.fromTranscription).toBe(false);
    expect(r.excerpt).toBe(PARAFRASE);
    expect(r.reason).toBe('indisponivel');
  });

  it('transcrição sem candidatos não vai ao julgamento', async () => {
    comChave();
    const spy = vi.spyOn(selector, 'selectEvidence');

    const r = await anchorEvidence(DOR, PARAFRASE, '', deps);

    expect(spy).not.toHaveBeenCalled();
    expect(r.fromTranscription).toBe(false);
    expect(r.reason).toBe('sem-candidatos');
  });
});

describe('rejudgeEvidence', () => {
  it('oferece só a citação salva e rejeita outra passagem mesmo quando ela consta na conversa', async () => {
    const original = 'E existe algum sistema que registre isso hoje?';
    const spy = vi.spyOn(selector, 'selectEvidence').mockResolvedValue({
      kind: 'found', candidateId: 'L001', text: 'Cada área tem a sua e ninguém cruza nada.', confidence: 1,
    });
    const result = await rejudgeEvidence(DOR, original, TRANSCRICAO);
    expect(spy.mock.calls[0][1]).toEqual([{ id: 'L001', text: original }]);
    expect(result).toEqual({ excerpt: original, fromTranscription: false, reason: 'nao-existe' });
  });

  it('descarta trecho inexistente sem chamar o seletor', async () => {
    const spy = vi.spyOn(selector, 'selectEvidence');
    const result = await rejudgeEvidence(DOR, PARAFRASE, TRANSCRICAO);
    expect(result.reason).toBe('nao-existe');
    expect(spy).not.toHaveBeenCalled();
  });

  it('distingue indisponibilidade de rejeição para não regravar dados sem veredito', async () => {
    vi.spyOn(selector, 'selectEvidence').mockRejectedValue(new Error('rede'));
    const result = await rejudgeEvidence(DOR, 'a gente sofre com isso todo mês', TRANSCRICAO);
    expect(result.reason).toBe('indisponivel');
  });
});
