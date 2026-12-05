import type { World } from './world.ts';
import { EV } from '../core/hist.ts';
import { fullName } from './names.ts';
import { MIN_PER_YEAR } from './constants.ts';

export interface BioLine {
  minute: number;
  year: number;
  age: number;
  code: number;
  text: string;
}

/**
 * Reconstructs one Sim's biography from the chronicle.
 *
 * Identity is stable across the whole run: names are derived from the Sim's
 * permanent id, so a person who died in 2080 can still be named when their
 * great-grandchild's birth record mentions them. Every line below is a real
 * record written at the exact minute the event happened - nothing is invented
 * for the report.
 */
export function biography(w: World, id: number): BioLine[] {
  let birthMinute = 0;
  let foundBirth = false;
  for (let k = 0; k < w.hist.n; k++) {
    if (w.hist.code[k] === EV.BIRTH && w.hist.a[k] === id) {
      birthMinute = w.hist.minute[k];
      foundBirth = true;
      break;
    }
  }
  if (!foundBirth) {
    for (let i = 0; i < w.simHigh; i++) {
      if (w.sId[i] === id && (w.alive[i] === 1 || w.sBirth[i] < w.now())) {
        birthMinute = w.sBirth[i];
        foundBirth = true;
        break;
      }
    }
  }
  if (!foundBirth) birthMinute = 0;

  const me = fullName(id, w.sexOfId(id));
  const lines: BioLine[] = [];

  const nameOf = (other: number): string => fullName(other, w.sexOfId(other));
  const ageAt = (minute: number): number => (minute - birthMinute) / MIN_PER_YEAR;
  const money = (v: number): string => `R$ ${Math.round(v).toLocaleString('pt-BR')}`;

  for (let k = 0; k < w.hist.n; k++) {
    const code = w.hist.code[k];
    const a = w.hist.a[k];
    const b = w.hist.b[k];
    const c = w.hist.c[k];
    const minute = w.hist.minute[k];
    const isA = a === id;
    const isB = b === id;
    if (!isA && !isB) continue;

    let text = '';
    switch (code) {
      case EV.BIRTH:
        if (isA) text = `nasceu em ${me.split(' ')[0]}, filho(a) de ${nameOf(b)}`;
        else if (isB) text = `nasceu seu filho(a) ${nameOf(a)}`;
        break;
      case EV.DEATH:
        if (isA) text = `morreu aos ${ageAt(minute).toFixed(0)} anos`;
        break;
      case EV.MARRIAGE:
        text = `casou-se com ${nameOf(isA ? b : a)}`;
        break;
      case EV.DIVORCE:
        text = `divorciou-se de ${nameOf(isA ? b : a)}`;
        break;
      case EV.WIDOWED:
        text = `enviuvou de ${nameOf(isA ? b : a)}`;
        break;
      case EV.MOVE_IN:
        // History layout for MOVE_IN: a = household head, b = household,
        // c = home. Printing b produced repeated, meaningless "property 613".
        if (isA) text = `mudou-se para o imovel ${c}`;
        break;
      case EV.HIRED:
        if (isA) text = `foi contratado(a) pela empresa ${b} por ${money(c)}/ano`;
        break;
      case EV.FIRED:
        if (isA) text = `foi demitido(a) da empresa ${b}`;
        break;
      case EV.GRADUATE:
        if (isA) text = `formou-se (educacao ${c.toFixed(0)} anos)`;
        break;
      case EV.RETIRE:
        if (isA) text = `aposentou-se com pensao de ${money(c)}/ano`;
        break;
      case EV.FIRM_FOUNDED:
        if (isA) text = `fundou uma empresa do setor ${b} com ${money(c)}`;
        break;
      case EV.FIRM_BANKRUPT:
        if (isA) text = `sua empresa faliu`;
        break;
      case EV.LEFT_HOME:
        if (isA) text = `saiu da casa dos pais`;
        break;
      case EV.ORPHANED:
        if (isA) text = `ficou orfao(a)`;
        break;
      case EV.MIGRATE_IN:
        if (isA) text = `chegou a cidade aos ${ageAt(minute).toFixed(0)} anos`;
        break;
      case EV.MIGRATE_OUT:
        if (isA) text = `deixou a cidade`;
        break;
      case EV.EVICTED:
        if (isA) text = `foi despejado(a) (aluguel ${money(c)})`;
        break;
      default:
        break;
    }
    if (text) {
      lines.push({
        minute,
        year: w.cfg.startYear + minute / MIN_PER_YEAR,
        age: ageAt(minute),
        code,
        text,
      });
    }
  }
  return lines;
}

/** Chooses a narratively interesting living elder (oldest by default). */
export function pickElder(w: World): number {
  let best = -1;
  let bestAge = -1;
  for (let i = 0; i < w.simHigh; i++) {
    if (w.alive[i] === 0) continue;
    const age = (w.now() - w.sBirth[i]) / MIN_PER_YEAR;
    if (age > bestAge) {
      bestAge = age;
      best = i;
    }
  }
  return best;
}

export function formatBiography(w: World, id: number): string {
  const lines = biography(w, id);
  const name = fullName(id, w.sexOfId(id));
  const out: string[] = [`Historia de ${name} (id ${id})`];
  for (const line of lines) {
    out.push(`  ${Math.floor(line.year)}  ${line.age.toFixed(0).padStart(3)} anos  ${line.text}`);
  }
  return out.join('\n');
}
