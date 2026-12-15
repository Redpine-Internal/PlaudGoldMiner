/**
 * O marcador legado indica uma citação candidata. Ele não identifica o
 * falante nem prova que o trecho sustenta uma interpretação comercial.
 */
const MARCA_FALA = '[fala] ';
const MARCAS_INICIAIS = /^(?:\s*\[fala\])+\s*/i;

/**
 * Exige um único intervalo contínuo. Só espaços, tabulações e quebras de
 * linha podem variar. Preserva caixa, acentos, pontuação e falas curtas.
 * Com dois intervalos possíveis não sabemos qual turno foi citado.
 */
export function localizarTrechoLiteral(
  excerpt: string | null,
  transcription: string | null
): string | null {
  if (!excerpt?.trim() || !transcription || MARCAS_INICIAIS.test(excerpt)) return null;
  const trecho = excerpt.trim().replace(/\s+/g, ' ');
  const texto = transcription.replace(/\s+/g, ' ');
  const inicio = texto.indexOf(trecho);
  if (inicio < 0 || texto.indexOf(trecho, inicio + 1) >= 0) return null;

  // Reconstrói os limites no original, inclusive quando há espaços repetidos
  // antes da citação. A tela recebe o texto que está na transcrição.
  const fim = inicio + trecho.length;
  let inicioOriginal = inicio;
  let removidos = 0;
  for (const separador of transcription.matchAll(/\s{2,}/g)) {
    const posicao = separador.index - removidos;
    if (posicao >= fim) break;
    const extras = separador[0].length - 1;
    if (posicao < inicio) inicioOriginal += extras;
    removidos += extras;
  }
  return transcription.slice(inicioOriginal, fim + removidos);
}

/** Codificação do formato legado. Nunca confie num prefixo enviado pelo modelo. */
export function marcarProcedencia(excerpt: string | null, daTranscricao: boolean): string | null {
  if (!excerpt) return excerpt;
  if (MARCAS_INICIAIS.test(excerpt)) return excerpt.replace(MARCAS_INICIAIS, '') || null;
  return daTranscricao ? `${MARCA_FALA}${excerpt}` : excerpt;
}

/** Ponto de escrita para a análise individual e a análise em lote. */
export function marcarTrechoVerificado(
  excerpt: string | null,
  transcription: string,
  candidato: boolean
): string | null {
  const original = candidato ? localizarTrechoLiteral(excerpt, transcription) : null;
  return marcarProcedencia(original ?? (excerpt?.trim() || null), original !== null);
}

export interface TrechoComProcedencia {
  texto: string | null;
  daTranscricao: boolean;
}

/** Decodifica o marcador legado. Para exibição, use lerTrechoVerificado. */
export function lerProcedencia(excerpt: string | null): TrechoComProcedencia {
  if (!excerpt?.startsWith(MARCA_FALA)) return { texto: excerpt, daTranscricao: false };
  const texto = excerpt.slice(MARCA_FALA.length);
  return { texto, daTranscricao: true };
}

/** Revalida inclusive registros antigos, sem promover trechos sem marca. */
export function lerTrechoVerificado(
  excerpt: string | null,
  transcription: string | null
): TrechoComProcedencia {
  const { texto, daTranscricao } = lerProcedencia(excerpt);
  if (!daTranscricao) return { texto, daTranscricao: false };
  const original = localizarTrechoLiteral(texto, transcription);
  return { texto: original ?? marcarProcedencia(texto, false), daTranscricao: original !== null };
}
