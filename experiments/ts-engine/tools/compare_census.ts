/**
 * Behavioral equivalence oracle: the experiment's TS census next to the official
 * C# headless census. See ORACLE_PROTOCOL.md for what is comparable and why.
 *
 *   node tools/compare_census.ts
 *   node tools/compare_census.ts --days=7 --seed=42 --pop=10000
 *   node tools/compare_census.ts --official-log=tmp/official_census_last.txt
 *
 * The official engine lives in a shallow clone (INDEXCITIES_CLONE, default
 * %TEMP%/indexcities-push) and needs the .NET SDK. When either is missing the
 * script still prints the TS side and says exactly what is missing.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { World, defaultConfig } from '../src/sim/world.ts';

const ROOT = resolve(import.meta.dirname, '..');
const CLONE = process.env.INDEXCITIES_CLONE ?? join(tmpdir(), 'indexcities-push');
const HEADLESS = join(CLONE, 'src', 'IndexCities.Headless');
const HEADLESS_DLL = join(HEADLESS, 'bin', 'Release', 'net8.0', 'IndexCities.Headless.dll');
const OFFICIAL_ORIGIN = 'git@github.com:Marlohn/IndexCities.git';

interface Opts {
  days: number;
  seed: number;
  pop: number;
  officialLog: string;
  tsLog: string;
}

function parseArgs(argv: string[]): Opts {
  const o: Opts = { days: 7, seed: 42, pop: 10_000, officialLog: '', tsLog: '' };
  for (let i = 0; i < argv.length; i++) {
    const eq = argv[i].indexOf('=');
    const key = eq >= 0 ? argv[i].slice(0, eq) : argv[i];
    const inline = eq >= 0 ? argv[i].slice(eq + 1) : undefined;
    const value = (): string => inline ?? argv[++i] ?? '';
    if (key === '--days') o.days = Number(value());
    else if (key === '--seed') o.seed = Number(value());
    else if (key === '--pop') o.pop = Number(value());
    else if (key === '--official-log') o.officialLog = value();
    else if (key === '--ts-log') o.tsLog = value();
    else if (key === '--help' || key === '-h') {
      console.log(
        'uso: node tools/compare_census.ts [--days=7] [--seed=42] [--pop=10000]\n' +
          '     [--official-log=arquivo] [--ts-log=arquivo]\n' +
          'INDEXCITIES_CLONE aponta para o clone do repositório oficial.',
      );
      process.exit(0);
    } else {
      console.error(`opção desconhecida: ${argv[i]}`);
      process.exit(2);
    }
  }
  return o;
}

interface Run {
  ok: boolean;
  out: string;
  err: string;
}

function run(cmd: string, args: string[], cwd: string): Run {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) return { ok: false, out: r.stdout ?? '', err: r.error.message };
  return { ok: r.status === 0, out: r.stdout ?? '', err: r.stderr ?? '' };
}

// ------------------------------------------------------------------ formatting

const DASH = '–';

function fmt(n: number, d = 0): string {
  if (!Number.isFinite(n)) return DASH;
  return n.toLocaleString('pt-BR', { maximumFractionDigits: d, minimumFractionDigits: d });
}

/** Compact ratio: plain up to 3 digits, scientific beyond (difference is the point). */
function ratio(r: number): string {
  if (!Number.isFinite(r) || r <= 0) return DASH;
  if (r >= 1000 || r < 0.01) return r.toExponential(1).replace('.', ',').replace('e+', 'e');
  return fmt(r, 2);
}

function pct(x: number): string {
  return Number.isFinite(x) ? `${fmt(100 * x, 1)}%` : DASH;
}

function table(header: string[], rows: string[][], widths: number[]): void {
  const line = (cells: string[]): string =>
    cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ');
  console.log(line(header));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const r of rows) console.log(line(r));
}

// ------------------------------------------------------------------ TS census

interface TsDay {
  pop: number;
  home: number;
  work: number;
  walk: number;
  vehicle: number;
  meals: number;
  wages: number;
  health: number;
  satisfaction: number;
}

interface TsCensus {
  days: TsDay[];
  msPerDay: number;
  msPerSimDay: number;
  sims: number;
  hash: string;
}

function parseTsCensus(text: string): TsCensus {
  const days: TsDay[] = [];
  let msPerDay = NaN;
  let msPerSimDay = NaN;
  let sims = NaN;
  let hash = '';
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(
      /^DAY (\d+) pop=(\d+) home=(\d+) work=(\d+) walk=(\d+) vehicle=(\d+) meals=([\d.]+) wages=([\d.]+) history=\d+ health=([\d.]+) satisfaction=([\d.]+)$/,
    );
    if (m) {
      days.push({
        pop: Number(m[2]),
        home: Number(m[3]),
        work: Number(m[4]),
        walk: Number(m[5]),
        vehicle: Number(m[6]),
        meals: Number(m[7]),
        wages: Number(m[8]),
        health: Number(m[9]),
        satisfaction: Number(m[10]),
      });
      continue;
    }
    const s = line.match(/^SUMMARY days=\d+ msPerDay=([\d.]+) sims=(\d+) msPerSimDay=([\d.]+) hash=(\d+)/);
    if (s) {
      msPerDay = Number(s[1]);
      sims = Number(s[2]);
      msPerSimDay = Number(s[3]);
      hash = s[4];
    }
  }
  return { days, msPerDay, msPerSimDay, sims, hash };
}

// --------------------------------------------------------------- official census

/** One `Stats(...)` line of the official headless: pop=47 alive=47 ... satisfaction=71,094768 */
type Stats = Record<string, number>;

interface OffCensus {
  fixture: string;
  warmup: Stats | null;
  days: Stats[];
  perDay: number;
  /** parados/andando/em veículo, as fractions of citizen-steps. */
  states: { stopped: number; walking: number; inVehicle: number } | null;
  invariantsOk: boolean;
  saveSha: string;
}

/** pt-BR decimals use comma; every parsed value is normalized here. */
function num(raw: string | undefined): number {
  if (raw === undefined) return NaN;
  return Number(raw.replace(',', '.'));
}

function parseStats(line: string): Stats {
  const stats: Stats = {};
  const from = line.indexOf('pop=');
  if (from < 0) return stats;
  for (const m of line.slice(from).matchAll(/([A-Za-z]+)=([^\s]+)/g)) {
    stats[m[1]] = num(m[2]);
  }
  return stats;
}

function parseOffCensus(text: string): OffCensus {
  const out: OffCensus = {
    fixture: '',
    warmup: null,
    days: [],
    perDay: NaN,
    states: null,
    invariantsOk: false,
    saveSha: '',
  };
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('FIXTURE ')) out.fixture = line.slice('FIXTURE '.length);
    else if (line.startsWith('WARMUP ')) out.warmup = parseStats(line);
    else if (line.startsWith('DAY ')) out.days.push(parseStats(line));
    else if (line.includes('SIMs parados')) {
      const m = line.match(
        /parados[^:]*:\s*([\d.,]+)%\s+andando:\s*([\d.,]+)%\s+em veículo:\s*([\d.,]+)%/,
      );
      if (m) {
        out.states = {
          stopped: num(m[1]) / 100,
          walking: num(m[2]) / 100,
          inVehicle: num(m[3]) / 100,
        };
      }
    } else if (line.startsWith('SUMMARY ')) {
      const m = line.match(/perDay=([\d.,]+)s/);
      if (m) out.perDay = num(m[1]);
    } else if (line.trim() === 'INVARIANTS OK') out.invariantsOk = true;
    else if (line.startsWith('SAVE ')) {
      const m = line.match(/sha256=([0-9A-F]+)/);
      if (m) out.saveSha = m[1];
    }
  }
  return out;
}

// --------------------------------------------------------- dense TS state sample

interface Dense {
  home: number;
  work: number;
  walk: number;
  vehicle: number;
  total: number;
  moneyBefore: number;
  moneyAfter: number;
  ms: number;
}

/**
 * The census samples the state at 10:00 only, while the official census samples
 * every 2 s of the whole day. To compare like with like, walk the same days and
 * sample every 10 minutes through `positionAt` (no change to src/).
 */
function denseSample(pop: number, seed: number, days: number): Dense {
  const t0 = performance.now();
  const w = new World(defaultConfig({ seed, pop, verbose: false }));
  const moneyBefore = w.totalMoney();
  let home = 0;
  let work = 0;
  let walk = 0;
  let vehicle = 0;
  let total = 0;
  for (let d = 0; d < days; d++) {
    w.stepDay();
    for (let minute = 0; minute < 1440; minute += 10) {
      for (let i = 0; i < w.simHigh; i++) {
        if (w.alive[i] !== 1) continue;
        const p = w.positionAt(i, minute);
        total++;
        if (p.status === 'commuting') {
          if (w.sTripMode[i] === 3) walk++;
          else vehicle++;
        } else if (p.status === 'work') work++;
        else home++;
      }
    }
  }
  const moneyAfter = w.totalMoney();
  return { home, work, walk, vehicle, total, moneyBefore, moneyAfter, ms: performance.now() - t0 };
}

// ------------------------------------------------------------------------ checks

type Status = 'OK' | 'FALHA' | 'INCONCLUSIVO';
interface Check {
  name: string;
  status: Status;
  detail: string;
}

function check(name: string, status: Status, detail: string): Check {
  return { name, status, detail };
}

function checksFor(ts: TsCensus | null, off: OffCensus | null, dense: Dense | null): Check[] {
  const out: Check[] = [];
  if (ts && dense) {
    const drift = dense.moneyAfter - dense.moneyBefore;
    const tol = Math.max(1, Math.abs(dense.moneyBefore) * 1e-5);
    out.push(
      check(
        'conservação de dinheiro (TS)',
        Math.abs(drift) < tol ? 'OK' : 'FALHA',
        `deriva R$ ${fmt(drift, 2)} em ${ts.days.length} dias (tolerância R$ ${fmt(tol, 2)} de ${fmt(dense.moneyBefore, 0)})`,
      ),
    );
  }
  if (!off) {
    out.push(check('invariantes oficiais', 'INCONCLUSIVO', 'censo oficial não executado'));
    return out;
  }
  out.push(
    check(
      'invariantes oficiais',
      off.invariantsOk ? 'OK' : 'FALHA',
      off.invariantsOk
        ? 'INVARIANTS OK (inclui oferta monetária e saldos, CitySimulation.CheckInvariants)'
        : 'o censo oficial não terminou com INVARIANTS OK',
    ),
  );
  if (!ts || !dense) return out;

  const tsShares = {
    stopped: (dense.home + dense.work) / dense.total,
    walking: dense.walk / dense.total,
    inVehicle: dense.vehicle / dense.total,
  };
  if (off.states) {
    const names: Array<[keyof typeof tsShares, string]> = [
      ['stopped', 'parados'],
      ['walking', 'andando'],
      ['inVehicle', 'em veículo'],
    ];
    for (const [key, label] of names) {
      const diff = Math.abs(tsShares[key] - off.states[key]);
      out.push(
        check(
          `estado ${label}`,
          !Number.isFinite(diff) ? 'INCONCLUSIVO' : diff <= 0.05 ? 'OK' : 'FALHA',
          `TS ${pct(tsShares[key])} × oficial ${pct(off.states[key])} → ${fmt(100 * diff, 1)} p.p. (limite 5 p.p.)`,
        ),
      );
    }
  } else {
    out.push(check('estado (distribuição)', 'INCONCLUSIVO', 'censo oficial sem linha CENSUS'));
  }

  const tsSimDays = ts.days.reduce((a, d) => a + d.pop, 0);
  const tsMeals = ts.days.reduce((a, d) => a + d.meals, 0);
  const tsWages = ts.days.reduce((a, d) => a + d.wages, 0);
  const offSimDays = off.days.reduce((a, d) => a + (d.alive ?? 0), 0);
  if (off.warmup && off.days.length > 0 && offSimDays > 0 && tsSimDays > 0) {
    const last = off.days[off.days.length - 1];
    const offMeals = last.meals - off.warmup.meals;
    const offWages = last.wages - off.warmup.wages;
    const flows: Array<[string, number, number, number, number]> = [
      ['refeições por Sim-dia', tsMeals / tsSimDays, offMeals / offSimDays, 0.5, 2],
      ['salários por Sim-dia', tsWages / tsSimDays, offWages / offSimDays, 0.1, 10],
      ['salário por refeição', tsWages / tsMeals, offWages / offMeals, 0.1, 10],
    ];
    for (const [label, a, b, lo, hi] of flows) {
      const r = a / b;
      out.push(
        check(
          label,
          !Number.isFinite(r) ? 'INCONCLUSIVO' : r >= lo && r <= hi ? 'OK' : 'FALHA',
          `TS ${fmt(a, 2)} × oficial ${fmt(b, 2)} → razão ${ratio(r)} (aceitável ${fmt(lo, 1)}–${fmt(hi, 0)})`,
        ),
      );
    }
  } else {
    out.push(check('fluxos por Sim-dia', 'INCONCLUSIVO', 'saída oficial sem WARMUP/DAY'));
  }

  const tsHealth = ts.days.reduce((a, d) => a + d.health * d.pop, 0) / tsSimDays;
  const tsSat = ts.days.reduce((a, d) => a + d.satisfaction * d.pop, 0) / tsSimDays;
  const offHealth = off.days.reduce((a, d) => a + (d.health ?? 0) * (d.alive ?? 0), 0) / offSimDays;
  const offSat = off.days.reduce((a, d) => a + (d.satisfaction ?? 0) * (d.alive ?? 0), 0) / offSimDays;
  for (const [label, a, b] of [
    ['saúde média (0–100)', tsHealth, offHealth],
    ['satisfação média (0–100)', tsSat, offSat],
  ] as Array<[string, number, number]>) {
    const diff = a - b;
    const finite = Number.isFinite(a) && Number.isFinite(b);
    out.push(
      check(
        label,
        !finite ? 'INCONCLUSIVO' : Math.abs(diff) <= 25 ? 'OK' : 'FALHA',
        `TS ${fmt(a, 1)} × oficial ${fmt(b, 1)} → diferença ${diff >= 0 ? '+' : ''}${fmt(diff, 1)} (limite ±25)`,
      ),
    );
  }

  const costRatio = ((off.perDay * 1000) / (offSimDays / Math.max(1, off.days.length))) / ts.msPerSimDay;
  out.push(
    check(
      'custo por Sim-dia',
      !Number.isFinite(costRatio) ? 'INCONCLUSIVO' : costRatio >= 100 ? 'OK' : 'FALHA',
      `oficial/TS = ${ratio(costRatio)} (esperado ≥ 100: o oficial simula veículos, filas e semáforos)`,
    ),
  );
  return out;
}

// -------------------------------------------------------------------------- main

function main(): void {
  const opts = parseArgs(process.argv.slice(2));

  console.log('=== Oráculo de equivalência: censo TS × censo oficial (headless C#) ===');
  console.log('');

  // TS census: the documented command, capped at 30 days by src/run.ts.
  const tsCmd = ['census', '--pop', String(opts.pop), '--years', '1', '--seed', String(opts.seed)];
  let tsText = '';
  if (opts.tsLog) {
    tsText = readFileSync(opts.tsLog, 'utf8');
    console.log(`TS      : ${opts.tsLog} (saída salva, não executado)`);
  } else {
    const r = run(process.execPath, [join(ROOT, 'src', 'run.ts'), ...tsCmd], ROOT);
    if (!r.ok) {
      console.error(`falha ao rodar o censo TS: ${r.err || r.out}`);
      process.exit(2);
    }
    tsText = r.out;
    console.log(`TS      : node src/run.ts ${tsCmd.join(' ')}`);
  }
  const ts = tsText.includes('SUMMARY') ? parseTsCensus(tsText) : null;
  if (!ts || ts.days.length === 0) {
    console.error('não consegui interpretar a saída do censo TS');
    process.exit(2);
  }

  // Official census: shallow clone + .NET SDK, both detected, never guessed.
  let offText = '';
  let offNote = '';
  if (opts.officialLog) {
    offText = readFileSync(opts.officialLog, 'utf8');
    offNote = `${opts.officialLog} (saída salva, não executado)`;
  } else if (!existsSync(HEADLESS)) {
    offNote =
      `clone oficial não encontrado em ${CLONE}. Clone com:\n` +
      `          git clone --depth 1 ${OFFICIAL_ORIGIN} "${CLONE}"\n` +
      `          (ou defina INDEXCITIES_CLONE para outro caminho)`;
  } else {
    const args = ['run', '-c', 'Release'];
    if (existsSync(HEADLESS_DLL)) args.push('--no-build');
    args.push('--', 'census', 'cycle', `--days=${opts.days}`, `--seed=${opts.seed}`);
    const r = run('dotnet', args, HEADLESS);
    if (!r.ok && /ENOENT|not recognized|não.*reconhecido/i.test(r.err)) {
      offNote = `SDK .NET não encontrado (dotnet não executou: ${r.err.trim()}). Instale o SDK .NET 8+ e tente de novo.`;
    } else if (!r.ok) {
      offNote = `o censo oficial falhou (código ${r.err ? 'de execução' : 'desconhecido'}):\n${(r.err || r.out).trim().split('\n').slice(-8).join('\n')}`;
    } else {
      offText = r.out;
      offNote = `dotnet run -c Release ${existsSync(HEADLESS_DLL) ? '--no-build ' : ''}-- census cycle --days=${opts.days} --seed=${opts.seed}`;
    }
  }
  const off = offText.trim() ? parseOffCensus(offText) : null;
  if (off) console.log(`Oficial : ${offNote}`);
  else console.log(`Oficial : não executado.\n          ${offNote}`);

  // Keep the raw evidence for the protocol and for re-runs with --*-log.
  mkdirSync(join(ROOT, 'tmp'), { recursive: true });
  if (!opts.tsLog) writeFileSync(join(ROOT, 'tmp', 'ts_census_last.txt'), tsText);
  if (offText && !opts.officialLog) writeFileSync(join(ROOT, 'tmp', 'official_census_last.txt'), offText);

  console.log('');

  // Scenario scale: context only, absolute numbers are not comparable.
  const tsSimDays = ts.days.reduce((a, d) => a + d.pop, 0);
  const tsAvgPop = tsSimDays / ts.days.length;
  const offSimDays = off ? off.days.reduce((a, d) => a + (d.alive ?? 0), 0) : NaN;
  const offAvgAlive = off && off.days.length > 0 ? offSimDays / off.days.length : NaN;
  console.log('== Cenário (contexto, números absolutos não comparáveis) ==');
  console.log(
    `TS      : cidade gerada, ${fmt(opts.pop)} Sims pedidos, ${ts.days.length} dias, ` +
      `${fmt(tsAvgPop)} Sims vivos em média`,
  );
  const dayWord = off && off.days.length === 1 ? 'dia medido' : 'dias medidos';
  console.log(
    off
      ? `Oficial : fixture ${off.fixture.replace(/ .*/, '')}, ${off.days.length} ${dayWord} (+2 de aquecimento), ` +
          `${fmt(offAvgAlive, 1)} Sims vivos em média`
      : 'Oficial : n/d',
  );
  console.log('');

  // Cost.
  console.log('== Custo ==');
  const offMsPerDay = off ? off.perDay * 1000 : NaN;
  const offMsPerSimDay = off ? offMsPerDay / offAvgAlive : NaN;
  table(
    ['métrica', 'TS', 'Oficial', 'razão oficial/TS'],
    [
      ['ms por dia simulado', fmt(ts.msPerDay, 1), fmt(offMsPerDay, 0), ratio(offMsPerDay / ts.msPerDay)],
      ['ms por Sim-dia', fmt(ts.msPerSimDay, 4), fmt(offMsPerSimDay, 1), ratio(offMsPerSimDay / ts.msPerSimDay)],
    ],
    [24, 14, 14, 16],
  );
  console.log('');

  // State distribution: TS census is a 10:00 snapshot; TS dense is time-weighted
  // like the official 2 s sampling.
  const dense = denseSample(opts.pop, opts.seed, ts.days.length);
  const at10 = ts.days.reduce(
    (a, d) => ({ home: a.home + d.home, work: a.work + d.work, walk: a.walk + d.walk, vehicle: a.vehicle + d.vehicle, pop: a.pop + d.pop }),
    { home: 0, work: 0, walk: 0, vehicle: 0, pop: 0 },
  );
  const shares = (home: number, work: number, walk: number, vehicle: number, total: number) => ({
    stopped: (home + work) / total,
    walking: walk / total,
    inVehicle: vehicle / total,
  });
  const denseShares = shares(dense.home, dense.work, dense.walk, dense.vehicle, dense.total);
  const at10Shares = shares(at10.home, at10.work, at10.walk, at10.vehicle, at10.pop);
  const offStates = off?.states ?? null;
  console.log('== Distribuição de estados (% do tempo dos Sims) ==');
  table(
    ['categoria', 'TS censo (10:00)', 'TS amostrado (10 min)', 'Oficial (2 s)', 'razão TS/oficial'],
    [
      ['parado (casa+trabalho)', pct(at10Shares.stopped), pct(denseShares.stopped), offStates ? pct(offStates.stopped) : DASH, offStates ? ratio(denseShares.stopped / offStates.stopped) : DASH],
      ['  casa', pct(at10.home / at10.pop), pct(dense.home / dense.total), DASH, DASH],
      ['  trabalho', pct(at10.work / at10.pop), pct(dense.work / dense.total), DASH, DASH],
      ['andando', pct(at10Shares.walking), pct(denseShares.walking), offStates ? pct(offStates.walking) : DASH, offStates ? ratio(denseShares.walking / offStates.walking) : DASH],
      ['em veículo', pct(at10Shares.inVehicle), pct(denseShares.inVehicle), offStates ? pct(offStates.inVehicle) : DASH, offStates ? ratio(denseShares.inVehicle / offStates.inVehicle) : DASH],
    ],
    [24, 16, 20, 12, 18],
  );
  console.log(
    `TS amostrado: ${fmt(dense.ms / 1000, 1)} s para ${fmt(dense.total)} amostras Sim-minuto (sem mudar src/); ` +
      'o censo do TS só tira uma foto por dia, às 10:00.',
  );
  console.log('');

  // Flows per Sim-day.
  const tsMeals = ts.days.reduce((a, d) => a + d.meals, 0);
  const tsWages = ts.days.reduce((a, d) => a + d.wages, 0);
  let offRows: Array<[string, number, number]> = [];
  if (off && off.warmup && off.days.length > 0) {
    const last = off.days[off.days.length - 1];
    const offMeals = last.meals - off.warmup.meals;
    const offWages = last.wages - off.warmup.wages;
    offRows = [
      ['refeições por Sim-dia', tsMeals / tsSimDays, offMeals / offSimDays],
      ['salários por Sim-dia', tsWages / tsSimDays, offWages / offSimDays],
      ['salário por refeição', tsWages / tsMeals, offWages / offMeals],
    ];
  }
  console.log('== Fluxos por Sim-dia ==');
  table(
    ['métrica', 'TS', 'Oficial', 'razão TS/oficial'],
    [
      ...offRows.map(([label, a, b]) => [label, fmt(a, 2), fmt(b, 2), ratio(a / b)]),
      ...(offRows.length === 0
        ? [
            ['refeições por Sim-dia', fmt(tsMeals / tsSimDays, 2), DASH, DASH],
            ['salários por Sim-dia', fmt(tsWages / tsSimDays, 2), DASH, DASH],
            ['salário por refeição', fmt(tsWages / tsMeals, 2), DASH, DASH],
          ]
        : []),
    ],
    [24, 14, 14, 16],
  );
  console.log('');

  // Wellbeing indices (0-100 in both engines, different formulas).
  const tsHealth = ts.days.reduce((a, d) => a + d.health * d.pop, 0) / tsSimDays;
  const tsSat = ts.days.reduce((a, d) => a + d.satisfaction * d.pop, 0) / tsSimDays;
  const offHealth = off && off.days.length ? off.days.reduce((a, d) => a + (d.health ?? 0) * (d.alive ?? 0), 0) / offSimDays : NaN;
  const offSat = off && off.days.length ? off.days.reduce((a, d) => a + (d.satisfaction ?? 0) * (d.alive ?? 0), 0) / offSimDays : NaN;
  console.log('== Índices de bem-estar (0–100) ==');
  table(
    ['métrica', 'TS', 'Oficial', 'diferença TS−oficial'],
    [
      ['saúde média', fmt(tsHealth, 1), fmt(offHealth, 1), Number.isFinite(offHealth) ? `${tsHealth - offHealth >= 0 ? '+' : ''}${fmt(tsHealth - offHealth, 1)}` : DASH],
      ['satisfação média', fmt(tsSat, 1), fmt(offSat, 1), Number.isFinite(offSat) ? `${tsSat - offSat >= 0 ? '+' : ''}${fmt(tsSat - offSat, 1)}` : DASH],
    ],
    [24, 14, 14, 18],
  );
  console.log('');

  // Invariants and fingerprints.
  const drift = dense.moneyAfter - dense.moneyBefore;
  console.log('== Invariantes e impressões digitais ==');
  console.log(
    `dinheiro (TS, ${ts.days.length} d)  : ${fmt(dense.moneyBefore, 2)} → ${fmt(dense.moneyAfter, 2)} (deriva ${fmt(drift, 2)} R$)`,
  );
  console.log(`invariantes oficial : ${off ? (off.invariantsOk ? 'INVARIANTS OK' : 'NÃO impressos/OK') : DASH}`);
  console.log(`hash de estado TS  : ${ts.hash}`);
  console.log(`save oficial sha256 : ${off?.saveSha || DASH}`);
  console.log('');

  // Verdict.
  const checks = checksFor(ts, off, dense);
  console.log('== Veredito ==');
  for (const c of checks) {
    const tag = c.status === 'OK' ? '[OK]   ' : c.status === 'FALHA' ? '[FALHA]' : '[?]    ';
    console.log(`${tag} ${c.name}: ${c.detail}`);
  }
  const failed = checks.filter((c) => c.status === 'FALHA').length;
  const inconclusive = checks.filter((c) => c.status === 'INCONCLUSIVO').length;
  console.log('');
  console.log(
    failed > 0
      ? `${failed} ${failed === 1 ? 'checagem falhou' : 'checagens falharam'}.`
      : inconclusive > 0
        ? `Nenhuma falha; ${inconclusive} ${inconclusive === 1 ? 'checagem inconclusiva' : 'checagens inconclusivas'} (veja acima).`
        : 'Todas as checagens comparáveis passaram.',
  );
  process.exitCode = failed > 0 ? 1 : 0;
}

main();
