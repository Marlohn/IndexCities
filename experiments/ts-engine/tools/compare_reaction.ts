/**
 * Stimulus-response oracle: the same "city grows" stimulus applied to both
 * engines, measuring how the observable state REACTS (not just resting state).
 *
 *   node tools/compare_reaction.ts
 *   node tools/compare_reaction.ts --off-days=3 --off-growth=10 --ts-pop=200
 *   node tools/compare_reaction.ts --official-log-base=tmp/x.txt --official-log-grown=tmp/y.txt
 *
 * Official side: `census grid` with and without --growth (N houses per simulated
 * hour, the sim advancing one hour between batches, before warmup).
 * TS side: the same city with and without extra homes injected over the first
 * days (buildHome, the same call genesis and construction use; src/ untouched).
 *
 * The two growth mechanisms are different on purpose: the comparison reports
 * the direction and order of magnitude of each reaction, not absolute values.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { World, defaultConfig } from '../src/sim/world.ts';
import { buildHome } from '../src/sim/housing.ts';
import { HOME } from '../src/sim/constants.ts';
import { DASH, fmt, ratio, pct, table, parseOffCensus, type OffCensus } from './census_lib.ts';

const ROOT = resolve(import.meta.dirname, '..');
const CLONE = process.env.INDEXCITIES_CLONE ?? join(tmpdir(), 'indexcities-push');
const HEADLESS = join(CLONE, 'src', 'IndexCities.Headless');
const HEADLESS_DLL = join(HEADLESS, 'bin', 'Release', 'net8.0', 'IndexCities.Headless.dll');
const OFFICIAL_ORIGIN = 'git@github.com:Marlohn/IndexCities.git';

interface Opts {
  offDays: number;
  offGrowth: number;
  offRows: number;
  offLength: number;
  tsPop: number;
  tsDays: number;
  tsHomes: number;
  tsInjectDays: number;
  seed: number;
  officialLogBase: string;
  officialLogGrown: string;
}

function parseArgs(argv: string[]): Opts {
  const o: Opts = {
    offDays: 3,
    offGrowth: 10,
    offRows: 3,
    offLength: 400,
    tsPop: 200,
    tsDays: 30,
    tsHomes: 72,
    tsInjectDays: 7,
    seed: 42,
    officialLogBase: '',
    officialLogGrown: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const eq = argv[i].indexOf('=');
    const key = eq >= 0 ? argv[i].slice(0, eq) : argv[i];
    const inline = eq >= 0 ? argv[i].slice(eq + 1) : undefined;
    const value = (): string => inline ?? argv[++i] ?? '';
    if (key === '--off-days') o.offDays = Number(value());
    else if (key === '--off-growth') o.offGrowth = Number(value());
    else if (key === '--off-rows') o.offRows = Number(value());
    else if (key === '--off-length') o.offLength = Number(value());
    else if (key === '--ts-pop') o.tsPop = Number(value());
    else if (key === '--ts-days') o.tsDays = Number(value());
    else if (key === '--ts-homes') o.tsHomes = Number(value());
    else if (key === '--ts-inject-days') o.tsInjectDays = Number(value());
    else if (key === '--seed') o.seed = Number(value());
    else if (key === '--official-log-base') o.officialLogBase = value();
    else if (key === '--official-log-grown') o.officialLogGrown = value();
    else if (key === '--help' || key === '-h') {
      console.log(
        'uso: node tools/compare_reaction.ts [--off-days=3] [--off-growth=10]\n' +
          '     [--off-rows=3] [--off-length=400] [--ts-pop=200] [--ts-days=30]\n' +
          '     [--ts-homes=72] [--ts-inject-days=7] [--seed=42]\n' +
          '     [--official-log-base=arquivo --official-log-grown=arquivo]\n' +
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

function runCommand(cmd: string, args: string[], cwd: string): Run {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) return { ok: false, out: r.stdout ?? '', err: r.error.message };
  return { ok: r.status === 0, out: r.stdout ?? '', err: r.stderr ?? '' };
}

// ------------------------------------------------------------------- TS side

interface TsRun {
  pop0: number;
  pop: number;
  homes0: number;
  homes: number;
  hh0: number;
  hh: number;
  transit: number;
  walk: number;
  vehicle: number;
  msPerDay: number;
  money0: number;
  money1: number;
}

/**
 * Walks `days` days sampling the state every 10 minutes (same time weighting as
 * the official 2 s census) and, when asked, injects `injectHomes` homes over the
 * first `injectDays` days using the engine's own buildHome.
 */
function runTs(pop: number, seed: number, days: number, injectHomes: number, injectDays: number): TsRun {
  const w = new World(defaultConfig({ seed, pop, verbose: false }));
  const pop0 = w.population;
  const homes0 = w.aliveHomeCount;
  const hh0 = w.householdCount;
  const money0 = w.totalMoney();
  const perDay = injectHomes > 0 ? Math.ceil(injectHomes / Math.max(1, injectDays)) : 0;
  let injected = 0;
  let walk = 0;
  let vehicle = 0;
  let total = 0;
  const t0 = performance.now();
  for (let d = 0; d < days; d++) {
    if (injected < injectHomes && d < injectDays) {
      const n = Math.min(perDay, injectHomes - injected);
      for (let k = 0; k < n; k++) buildHome(w, HOME.HOUSE, (w.rng.float() * w.nodeCount) | 0);
      w.rebuildLists();
      injected += n;
    }
    w.stepDay();
    for (let minute = 0; minute < 1440; minute += 10) {
      for (let i = 0; i < w.simHigh; i++) {
        if (w.alive[i] !== 1) continue;
        total++;
        const p = w.positionAt(i, minute);
        if (p.status !== 'commuting') continue;
        if (w.sTripMode[i] === 3) walk++;
        else vehicle++;
      }
    }
  }
  const msPerDay = (performance.now() - t0) / days;
  return {
    pop0,
    pop: w.population,
    homes0,
    homes: w.aliveHomeCount,
    hh0,
    hh: w.householdCount,
    transit: (walk + vehicle) / total,
    walk: walk / total,
    vehicle: vehicle / total,
    msPerDay,
    money0,
    money1: w.totalMoney(),
  };
}

// ------------------------------------------------------------- official side

interface OffRun {
  census: OffCensus;
  avgAlive: number;
  msPerDay: number;
  /** resident moving share over citizen-steps: walking + in a vehicle. */
  moving: number;
  raw: string;
}

function summarizeOfficial(census: OffCensus): OffRun {
  const simDays = census.days.reduce((a, d) => a + (d.alive ?? 0), 0);
  const avgAlive = census.days.length > 0 ? simDays / census.days.length : NaN;
  return {
    census,
    avgAlive,
    msPerDay: census.perDay * 1000,
    moving: census.states ? census.states.walking + census.states.inVehicle : NaN,
    raw: '',
  };
}

function runOfficial(opts: Opts, growth: number, log: string): OffRun | null {
  if (log) {
    const census = parseOffCensus(readFileSync(log, 'utf8'));
    console.log(`Oficial : ${log} (saída salva, não executado)`);
    return summarizeOfficial(census);
  }
  if (!existsSync(HEADLESS)) {
    console.log(
      `Oficial : não executado. Clone oficial não encontrado em ${CLONE}.\n` +
        `          git clone --depth 1 ${OFFICIAL_ORIGIN} "${CLONE}"\n` +
        '          (ou defina INDEXCITIES_CLONE para outro caminho)',
    );
    return null;
  }
  const args = ['run', '-c', 'Release'];
  if (existsSync(HEADLESS_DLL)) args.push('--no-build');
  args.push(
    '--',
    'census',
    'grid',
    `--rows=${opts.offRows}`,
    `--length=${opts.offLength}`,
    `--days=${opts.offDays}`,
    `--seed=${opts.seed}`,
  );
  if (growth > 0) args.push(`--growth=${growth}`);
  const r = runCommand('dotnet', args, HEADLESS);
  if (!r.ok && /ENOENT|not recognized|não.*reconhecido/i.test(r.err)) {
    console.log(`Oficial : não executado. SDK .NET não encontrado (${r.err.trim()}).`);
    return null;
  }
  if (!r.ok) {
    console.log(`Oficial : o censo falhou:\n${(r.err || r.out).trim().split('\n').slice(-8).join('\n')}`);
    return null;
  }
  console.log(`Oficial : dotnet run -c Release -- census grid --rows=${opts.offRows} --length=${opts.offLength} --days=${opts.offDays} --seed=${opts.seed}${growth > 0 ? ` --growth=${growth}` : ''}`);
  mkdirSync(join(ROOT, 'tmp'), { recursive: true });
  writeFileSync(join(ROOT, 'tmp', growth > 0 ? 'official_reaction_grown.txt' : 'official_reaction_base.txt'), r.out);
  const out = summarizeOfficial(parseOffCensus(r.out));
  out.raw = r.out;
  return out;
}

// ---------------------------------------------------------------- comparison

type Reaction = 'concordam' | 'divergem' | 'sem reação' | 'informativo';

/**
 * Same direction and reaction sizes within one order of magnitude. `tol`
 * absorbs measurement noise: a change below it counts as no reaction.
 */
function reaction(a: number, b: number, tol: number): Reaction {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 'divergem';
  const quietA = Math.abs(a) <= tol;
  const quietB = Math.abs(b) <= tol;
  if (quietA && quietB) return 'sem reação';
  if (quietA || quietB) return 'divergem';
  if (Math.sign(a) !== Math.sign(b)) return 'divergem';
  const big = Math.max(Math.abs(a), Math.abs(b));
  const small = Math.min(Math.abs(a), Math.abs(b));
  return small / big >= 0.1 ? 'concordam' : 'divergem';
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2));
  console.log('=== Reação ao crescimento: censo TS × censo oficial (headless C#) ===');
  console.log('');

  // JIT warm-up so the first measured TS run is not the slow one.
  runTs(opts.tsPop, opts.seed, 3, 0, 0);

  const tsBase = runTs(opts.tsPop, opts.seed, opts.tsDays, 0, 0);
  const tsGrown = runTs(opts.tsPop, opts.seed, opts.tsDays, opts.tsHomes, opts.tsInjectDays);

  const offBase = runOfficial(opts, 0, opts.officialLogBase);
  const offGrown = runOfficial(opts, opts.offGrowth, opts.officialLogGrown);
  console.log('');

  console.log('== Estímulo ==');
  console.log(
    `TS      : +${opts.tsHomes} imóveis em ${opts.tsInjectDays} dias (buildHome, ~${Math.ceil(opts.tsHomes / opts.tsInjectDays)}/dia), mesma semente`,
  );
  console.log(
    `Oficial : --growth=${opts.offGrowth}` +
      (offGrown?.census.growth
        ? ` → ${offGrown.census.growth.housesPerHour} casas/h por ${offGrown.census.growth.hours} h simuladas (pop=${offGrown.census.growth.pop} ao fim);`
        : ';') +
      ` fixture grid rows=${opts.offRows} length=${opts.offLength}`,
  );
  if (offBase) {
    console.log(
      `Cenário : TS pop pedido ${fmt(opts.tsPop)} (${fmt(tsBase.pop0)} Sims) × oficial ${fmt(offBase.census.days.length)} dias ` +
        `(${fmt(offBase.avgAlive, 1)} Sims vivos)${offBase.census.fixture ? `, ${offBase.census.fixture.replace(/ .*/, '')}` : ''}`,
    );
  }
  console.log('');

  // TS table.
  console.log(`== TS: ${opts.tsDays} dias, base → estímulo ==`);
  table(
    ['métrica', 'base', 'estímulo', 'Δ'],
    [
      ['população viva', fmt(tsBase.pop), fmt(tsGrown.pop), signed(tsGrown.pop - tsBase.pop, 0)],
      ['domicílios', fmt(tsBase.hh), fmt(tsGrown.hh), signed(tsGrown.hh - tsBase.hh, 0)],
      ['imóveis', fmt(tsBase.homes), fmt(tsGrown.homes), signed(tsGrown.homes - tsBase.homes, 0)],
      ['em movimento (% tempo)', pct(tsBase.transit), pct(tsGrown.transit), signed(100 * (tsGrown.transit - tsBase.transit), 2, ' p.p.')],
      ['  em veículo', pct(tsBase.vehicle), pct(tsGrown.vehicle), signed(100 * (tsGrown.vehicle - tsBase.vehicle), 2, ' p.p.')],
      ['  andando', pct(tsBase.walk), pct(tsGrown.walk), signed(100 * (tsGrown.walk - tsBase.walk), 2, ' p.p.')],
      ['ms por dia', fmt(tsBase.msPerDay, 1), fmt(tsGrown.msPerDay, 1), ratio(tsGrown.msPerDay / tsBase.msPerDay)],
      ['dinheiro (deriva)', fmt(tsBase.money1 - tsBase.money0, 2), fmt(tsGrown.money1 - tsGrown.money0, 2), DASH],
    ],
    [26, 14, 14, 14],
  );
  console.log('');

  // Official table.
  if (!offBase || !offGrown) {
    console.log('== Oficial: n/d (sem clone/SDK nesta execução) ==');
  } else {
    console.log(`== Oficial: ${offBase.census.days.length} dias medidos, base → estímulo ==`);
    const b = offBase;
    const g = offGrown;
    const vBase = b.census.vehicleInTrip;
    const vGrown = g.census.vehicleInTrip;
    const heldBase = b.census.vehicleHeld;
    const heldGrown = g.census.vehicleHeld;
    table(
      ['métrica', 'base', 'estímulo', 'Δ'],
      [
        ['população viva (média)', fmt(b.avgAlive, 1), fmt(g.avgAlive, 1), signed(g.avgAlive - b.avgAlive, 1)],
        [
          'veículos (fim)',
          fmt(b.census.days[b.census.days.length - 1]?.vehicles ?? NaN),
          fmt(g.census.days[g.census.days.length - 1]?.vehicles ?? NaN),
          signed((g.census.days[g.census.days.length - 1]?.vehicles ?? NaN) - (b.census.days[b.census.days.length - 1]?.vehicles ?? NaN), 0),
        ],
        ['em movimento (% tempo)', pct(b.moving), pct(g.moving), signed(100 * (g.moving - b.moving), 2, ' p.p.')],
        ['  em veículo', pct(b.census.states?.inVehicle ?? NaN), pct(g.census.states?.inVehicle ?? NaN), signed(100 * ((g.census.states?.inVehicle ?? NaN) - (b.census.states?.inVehicle ?? NaN)), 2, ' p.p.')],
        ['  andando', pct(b.census.states?.walking ?? NaN), pct(g.census.states?.walking ?? NaN), signed(100 * ((g.census.states?.walking ?? NaN) - (b.census.states?.walking ?? NaN)), 2, ' p.p.')],
        ['veículos em viagem (% do tempo)', pct(vBase), pct(vGrown), signed(100 * (vGrown - vBase), 2, ' p.p.')],
        ['veículos retidos (% da viagem)', pct(heldBase), pct(heldGrown), signed(100 * (heldGrown - heldBase), 2, ' p.p.')],
        ['ms por dia', fmt(b.msPerDay, 0), fmt(g.msPerDay, 0), ratio(g.msPerDay / b.msPerDay)],
        ['invariantes', b.census.invariantsOk ? 'OK' : 'NÃO', g.census.invariantsOk ? 'OK' : 'NÃO', DASH],
      ],
      [26, 14, 14, 14],
    );
  }
  console.log('');

  // Cross-engine reading: direction and order of magnitude only.
  const hasOff = !!offBase && !!offGrown;
  const rows: string[][] = [];
  const judge = (
    label: string,
    tsA: number,
    tsB: number,
    offA: number,
    offB: number,
    unit: string,
    tol: number,
  ): void => {
    const dTs = tsB - tsA;
    const dOff = hasOff ? offB - offA : NaN;
    rows.push([
      label,
      `${fmt(tsA, 2)} → ${fmt(tsB, 2)} (${signed(dTs, 2)}${unit})`,
      hasOff ? `${fmt(offA, 2)} → ${fmt(offB, 2)} (${signed(dOff, 2)}${unit})` : DASH,
      hasOff ? reaction(dTs, dOff, tol) : DASH,
    ]);
  };
  judge(
    'em movimento (%)',
    100 * tsBase.transit,
    100 * tsGrown.transit,
    offBase ? 100 * offBase.moving : NaN,
    offGrown ? 100 * offGrown.moving : NaN,
    ' p.p.',
    1,
  );
  judge(
    'em veículo (%)',
    100 * tsBase.vehicle,
    100 * tsGrown.vehicle,
    offBase ? 100 * (offBase.census.states?.inVehicle ?? NaN) : NaN,
    offGrown ? 100 * (offGrown.census.states?.inVehicle ?? NaN) : NaN,
    ' p.p.',
    1,
  );
  judge(
    'população (% da inicial)',
    (100 * (tsBase.pop - tsBase.pop0)) / tsBase.pop0,
    (100 * (tsGrown.pop - tsGrown.pop0)) / tsGrown.pop0,
    0,
    0,
    '%',
    5,
  );
  rows.push([
    'custo (ms/dia)',
    `${fmt(tsBase.msPerDay, 1)} → ${fmt(tsGrown.msPerDay, 1)} (${ratio(tsGrown.msPerDay / tsBase.msPerDay)})`,
    hasOff ? `${fmt(offBase.msPerDay, 0)} → ${fmt(offGrown.msPerDay, 0)} (${ratio(offGrown.msPerDay / offBase.msPerDay)})` : DASH,
    'informativo',
  ]);

  console.log('== Leitura cruzada: direção e ordem de grandeza da reação ==');
  table(['métrica', 'TS (base → estímulo)', 'Oficial (base → estímulo)', 'reação'], rows, [20, 34, 34, 12]);
  console.log('');
  console.log(
    'critério: "concordam" = mesma direção e reações dentro de 10× uma da outra; ' +
      '"divergem" = direções opostas, uma reage e a outra não, ou mais de 10×; ' +
      '"sem reação" = ambas abaixo da tolerância; "informativo" = não julgado.',
  );
  console.log('');
  if (offBase && offGrown) {
    const tsMoney = Math.abs(tsGrown.money1 - tsGrown.money0);
    const tol = Math.max(1, Math.abs(tsGrown.money0) * 1e-5);
    console.log('== Invariantes ==');
    console.log(
      `TS      : deriva de dinheiro ${fmt(tsMoney, 2)} R$ no estímulo (tolerância ${fmt(tol, 2)}) → ${tsMoney < tol ? 'OK' : 'FALHA'}`,
    );
    console.log(`Oficial : INVARIANTS OK no estímulo? ${offGrown.census.invariantsOk ? 'sim' : 'não'}`);
    process.exitCode = tsMoney < tol && offGrown.census.invariantsOk ? 0 : 1;
  } else {
    process.exitCode = 0;
  }
}

function signed(n: number, d: number, suffix = ''): string {
  if (!Number.isFinite(n)) return DASH;
  return `${n >= 0 ? '+' : ''}${fmt(n, d)}${suffix}`;
}

main();
