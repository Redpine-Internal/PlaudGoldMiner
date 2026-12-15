import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { analyze, prepare } from '@/lib/human-review';
import { checkAppSources, prepareAppSample } from '@/lib/human-review/app-sample';
import { auditScreenedAlerts, compareTriage } from '@/lib/human-review/triage';
import { checkMeetingHoldout } from '@/lib/human-review/meeting-holdout';
import { renderReview } from '@/lib/human-review/form';

function read(path: string) {
  const contents = readFileSync(path === '-' ? 0 : path, 'utf8');
  try { return JSON.parse(contents); }
  catch { throw new Error('JSON inválido. Confira a entrada.'); }
}

function main([command, input, ...args]: string[]) {
  const app = command === 'prepare-app';
  const manifest = app && args.length ? read(args.shift()!) : null;
  if ((command === 'prepare' || app) && input && args.length >= 1 && args.length <= 4) {
    const [output, size = '24', seed, cutoff] = args;
    const repo = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
    const parent = realpathSync(dirname(resolve(output)));
    if (!isAbsolute(output) || parent === repo || parent.startsWith(repo + sep))
      throw new Error('Use um caminho absoluto fora do repositório para a saída.');
    const cases = read(input);
    if (!app && Array.isArray(cases) && cases.some(c => c?.sourceRevision !== undefined))
      throw new Error('Use prepare-app com o manifesto para uma entrada com revisão de fonte.');
    const { blind, key } = app
      ? prepareAppSample(cases, manifest, Number(size), seed, cutoff)
      : prepare(cases, Number(size), seed, cutoff);
    mkdirSync(output, { mode: 0o700 });
    const options = { mode: 0o600, flag: 'wx' };
    writeFileSync(join(output, 'gabarito.json'), JSON.stringify(key, null, 2), options);
    writeFileSync(join(output, 'revisao.html'), renderReview(blind), options);
    console.log(JSON.stringify({ batch: key.batch, selected: key.cases.length, eligibleMeetings: key.eligibleMeetings }));
    return;
  }
  if (command === 'check-holdout' && input && args.length === 1) {
    console.log(JSON.stringify(checkMeetingHoldout(read(input), read(args[0]))));
    return;
  }
  if (command === 'audit-alerts' && input && args.length >= 2) {
    console.log(JSON.stringify(auditScreenedAlerts(read(input), args.map(read)), null, 2));
    return;
  }
  if (command === 'triage' && input && args.length >= 2) {
    const [extraction, ...reviews] = args;
    console.log(JSON.stringify(compareTriage(read(input), read(extraction), reviews.map(read)), null, 2));
    return;
  }
  if (command === 'analyze-app' && input && args.length >= 2) {
    const [current, ...reviews] = args;
    const key = read(input);
    checkAppSources(key?.cases, read(current));
    console.log(JSON.stringify(analyze(key, reviews.map(read)), null, 2));
    return;
  }
  if (command === 'analyze' && input && args.length) {
    const key = read(input);
    if (Array.isArray(key?.cases) && key.cases.some((c: { sourceRevision?: string }) => c?.sourceRevision))
      throw new Error('Use analyze-app com o manifesto atualizado para este lote.');
    console.log(JSON.stringify(analyze(key, args.map(read)), null, 2));
    return;
  }
  throw new Error('Uso: check-holdout reunioes.json inventario.json | prepare-app entrada.json manifesto.json pasta [tamanho] [seed] [corte] | analyze-app gabarito.json manifesto.json votos.json [...] | prepare entrada.json pasta [tamanho] [seed] [corte] | audit-alerts inventario.json voto1.json voto2.json [...] | triage recortes.json extracao.json votos.json [...] | analyze gabarito.json revisor.json [...]');
}

try { main(process.argv.slice(2)); }
catch (error) {
  if (error instanceof ZodError) {
    console.error('Formato inválido em', error.issues.slice(0, 5).map(issue => issue.path.join('.')));
  } else {
    console.error(error instanceof Error ? error.message : 'Falha na revisão.');
  }
  process.exitCode = 1;
}
