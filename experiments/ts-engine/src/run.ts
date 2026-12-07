import { World, defaultConfig } from './sim/world.ts';
import { firstName, lastName } from './sim/names.ts';
import { EV, EV_NAMES } from './core/hist.ts';
import { MIN_PER_DAY, MIN_PER_YEAR } from './sim/constants.ts';
import { pickElder, formatBiography } from './sim/story.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import { saveHistory } from './core/histfile.ts';

/**
 * CLI entry point.
 *
 *   node src/run.ts run    --pop 10000 --years 80 --seed 1
 *   node src/run.ts bench  --pop 10000 --years 80 --seed 1
 */

interface Args {
  cmd: string;
  pop: number;
  years: number;
  seed: number;
  grid: number;
  quiet: boolean;
  json: boolean;
  id: number;
  fertility: number;
  physical: boolean;
  stress: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    cmd: argv[0] ?? 'run',
    pop: 10_000,
    years: 80,
    seed: 1,
    // 0 means "derive from population" (gridForPopulation). --grid overrides.
    grid: 0,
    quiet: false,
    json: false,
    id: -1,
    fertility: 0,
    physical: false,
    stress: false,
  };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const next = (): string => argv[++i];
    if (a === '--pop') args.pop = Number(next());
    else if (a === '--years') args.years = Number(next());
    else if (a === '--seed') args.seed = Number(next());
    else if (a === '--grid') args.grid = Number(next());
    else if (a === '--fertility') args.fertility = Number(next());
    else if (a === '--physical') args.physical = true;
    else if (a === '--stress') args.stress = true;
    else if (a === '--id') args.id = Number(next());
    else if (a === '--quiet') args.quiet = true;
    else if (a === '--json') args.json = true;
  }
  return args;
}

function fmt(n: number, d = 0): string {
  return n.toLocaleString('pt-BR', { maximumFractionDigits: d, minimumFractionDigits: d });
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));

  if (args.cmd === 'census') {
    // Mirror of the official headless census: the same categories so the two
    // engines can be compared side by side (see OFFICIAL_ENGINE_BASELINE.md).
    const w = new World(defaultConfig({ seed: args.seed, pop: args.pop, verbose: false }));
    const days = Math.min(args.years * 365, 30);
    const tC0 = performance.now();
    for (let d = 0; d < days; d++) {
      w.stepDay();
      // The day that just ran is w.day - 1 (stepDay advances the clock).
      const sample = (w.day - 1) * MIN_PER_DAY + 10 * 60;
      let home = 0;
      let atWork = 0;
      let walking = 0;
      let vehicle = 0;
      for (let i = 0; i < w.simHigh; i++) {
        if (w.alive[i] !== 1) continue;
        const p = w.positionAt(i, sample);
        if (p.status === 'commuting') {
          if (w.sTripMode[i] === 3) walking++;
          else vehicle++;
        } else if (p.status === 'work') atWork++;
        else home++;
      }
      const pop = home + atWork + walking + vehicle;
      console.log(
        `DAY ${d + 1} pop=${pop} home=${home} work=${atWork} walk=${walking} vehicle=${vehicle} ` +
          `meals=${w.mealsEatenToday} wages=${w.wagesPaidToday.toFixed(2)} history=${w.hist.n} ` +
          `health=${(w.sHealth.reduce((a, v, i) => a + (w.alive[i] === 1 ? v : 0), 0) / Math.max(1, pop)).toFixed(2)} ` +
          `satisfaction=${(w.sHappiness.reduce((a, v, i) => a + (w.alive[i] === 1 ? v : 0), 0) / Math.max(1, pop)).toFixed(2)}`,
      );
    }
    const ms = performance.now() - tC0;
    console.log(
      `SUMMARY days=${days} msPerDay=${(ms / days).toFixed(1)} sims=${w.population} ` +
        `msPerSimDay=${(ms / days / w.population).toFixed(4)} hash=${w.stateHash()}`,
    );
    return;
  }

  // Replay: rebuild a session from its seed and its intervention log. The
  // engine is deterministic, so this is an exact save/load of the session.
  if (args.cmd === 'replay') {    const file = process.argv[3];
    const session = JSON.parse(readFileSync(file, 'utf8')) as {
      seed: number;
      pop: number;
      grid: number;
      days: number;
      interventions: Array<{ day: number; kind: string; a: number; b: number }>;
    };
    const w = new World(
      defaultConfig({ seed: session.seed, pop: session.pop, grid: session.grid, verbose: false }),
    );
    let next = 0;
    const list = session.interventions;
    for (let d = 0; d < session.days; d++) {
      while (next < list.length && list[next].day === d) {
        w.applyIntervention(list[next].kind, list[next].a, list[next].b);
        next++;
      }
      w.stepDay();
    }
    console.log(
      `sessao retomada: dia ${w.day} | populacao ${w.population} | prefeitura ${fmt(w.treasury)} | ` +
        `hash de estado ${w.stateHash()}`,
    );
    return;
  }

  const cfg = defaultConfig({
    seed: args.seed,
    pop: args.pop,
    ...(args.grid > 0 ? { grid: args.grid } : {}),
    ...(args.fertility > 0 ? { fertilityScale: args.fertility } : {}),
    physicalTraffic: args.physical,
    stress: args.stress,
    verbose: !args.quiet,
  });
  // The road network may grow during the run and mutate cfg.grid: the session
  // descriptor must record where the city started, not where it ended.
  const initialGrid = cfg.grid;

  const t0 = performance.now();
  const w = new World(cfg);
  const tGen = performance.now();

  if (!args.quiet) {
    console.log(
      `Cidade gerada: ${fmt(w.population)} Sims, ${fmt(w.householdCount)} domicilios, ` +
        `${fmt(w.homeCount)} imoveis, ${fmt(w.firmCount)} empresas em ${fmt(tGen - t0, 0)} ms`,
    );
    console.log('');
    console.log(
      'ano | pop   | nasc | mort | casam | divór | desemp | felic | saúde | PIB mi | trâns | aluguel',
    );
    console.log(
      '----+-------+------+------+-------+-------+--------+-------+-------+--------+-------+--------',
    );
  }

  const yearTimings: number[] = [];
  let last = performance.now();
  w.runYears(args.years, (world) => {
    const now = performance.now();
    yearTimings.push(now - last);
    last = now;
    if (args.quiet) return;
    const y = world.yearly[world.yearly.length - 1];
    console.log(
      `${y.year} | ${fmt(y.population).padStart(5)} | ${fmt(y.births).padStart(4)} | ${fmt(y.deaths).padStart(4)} | ` +
        `${fmt(y.marriages).padStart(5)} | ${fmt(y.divorces).padStart(5)} | ${fmt(y.unemployment * 100, 1).padStart(6)}% | ` +
        `${fmt(y.avgHappiness, 1).padStart(5)} | ${fmt(y.avgHealth, 1).padStart(5)} | ${fmt(y.gdp / 1e6, 0).padStart(6)} | ` +
        `${fmt(y.congestion, 2).padStart(5)} | ${fmt(y.avgRent, 0).padStart(5)}`,
    );
  });
  const tEnd = performance.now();

  const totalMs = tEnd - t0;
  const simDays = w.yearly.reduce((acc, y) => acc + y.population * 365, 0);
  if (!args.quiet) {
    console.log('');
    console.log(
      `Tempo total: ${fmt(totalMs / 1000, 2)} s para ${args.years} anos ` +
        `(${fmt(totalMs / 1000 / Math.max(1, args.years), 2)} s/ano, ${fmt(totalMs / Math.max(1, args.years * 365), 2)} ms/dia)`,
    );
    const lastY = w.yearly[w.yearly.length - 1];
    console.log(
      `Populacao final: ${fmt(lastY.population)} | minima diaria: ${fmt(w.minPopulationSeen)} | ` +
        `maxima diaria: ${fmt(w.maxPopulationSeen)} | PIB anual: ${fmt(lastY.gdp)} | ` +
        `trabalhando: ${fmt(lastY.employed)} | desemprego: ${fmt(lastY.unemployment * 100, 1)}% | ` +
        `domicilios: ${fmt(lastY.households)} | empresas: ${fmt(lastY.firms)}`,
    );
    console.log(
      `Felicidade media: ${fmt(lastY.avgHappiness, 1)} | saude media: ${fmt(lastY.avgHealth, 1)} | ` +
        `deslocamento medio: ${fmt(lastY.avgCommute, 1)} min | congestionamento: ${fmt(lastY.congestion, 2)}x | ` +
        `sem-teto: ${fmt(lastY.homeless)} | aluguel medio: ${fmt(lastY.avgRent)} | ` +
        `comida: R$ ${fmt(w.foodPrice, 2)} (estoque ${fmt(w.foodStock)}) | ` +
        `viagens carro/onibus/bike/a pe/caminhao: ${w.modeTrips.join('/')} | ` +
        `prefeitura: ${fmt(lastY.treasury)} | eventos no historico: ${fmt(w.hist.n)}`,
    );
  }

  if (args.cmd === 'story' || args.id >= 0) {
    const slot = args.id >= 0 ? -1 : pickElder(w);
    const targetId = args.id >= 0 ? args.id : slot >= 0 ? w.sId[slot] : -1;
    if (targetId >= 0) {
      console.log('');
      console.log(formatBiography(w, targetId));
    }
  }

  // Session descriptor: the deterministic save. `replay` rebuilds it exactly.
  const logIdx = process.argv.indexOf('--log');
  if (logIdx >= 0 && process.argv[logIdx + 1]) {
    writeFileSync(
      process.argv[logIdx + 1],
      JSON.stringify(
        {
          seed: cfg.seed,
          pop: cfg.pop,
          grid: initialGrid,
          days: w.day,
          stateHash: w.stateHash(),
          interventions: w.interventions,
        },
        null,
        2,
      ),
    );
    console.log(`sessao salva em ${process.argv[logIdx + 1]} (hash ${w.stateHash()})`);
  }

  // Durable chronicle: the history is otherwise only in memory.
  const histIdx = process.argv.indexOf('--history');
  if (histIdx >= 0 && process.argv[histIdx + 1]) {
    const out = saveHistory(w.hist, process.argv[histIdx + 1]);
    console.log(`historico salvo em ${process.argv[histIdx + 1]} (${out.records} eventos, ${out.bytes} bytes)`);
  }

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          config: cfg,
          totalMs,
          msPerYear: totalMs / args.years,
          minPopulation: w.minPopulationSeen,
          maxPopulation: w.maxPopulationSeen,
          years: w.yearly,
        },
        null,
        0,
      ),
    );
  }
}

main();

