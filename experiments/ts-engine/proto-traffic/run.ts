import { ProtoTraffic, DEFAULTS } from './sim.ts';

/**
 * Measures the prototype: the smallest network that serves the load
 * adequately (>=95% of car trips completed and average car trip < 45 min),
 * plus the original 10x10 network as a stress case. 3 seeds x 7 days each.
 *
 * Run: node proto-traffic/run.ts
 */

const SEEDS = [1, 7, 42];
const DAYS = 7;

interface Row {
  grid: number;
  seed: number;
  msPerDay: number;
  peakCars: number;
  longestQueue: number;
  avgCarMin: number;
  avgWalkMin: number;
  doneRatio: number;
  unfinished: number;
  rssMB: number;
  hash: number;
}

function measure(seed: number, grid: number, days: number): Row {
  const sim = new ProtoTraffic({ ...DEFAULTS, seed, grid, parkSpots: 96 });
  const t0 = performance.now();
  let stats = sim.runDay();
  let done = stats.carTripsDone;
  let unfinished = stats.carTripsUnfinished;
  for (let d = 1; d < days; d++) {
    stats = sim.runDay();
    done += stats.carTripsDone;
    unfinished += stats.carTripsUnfinished;
  }
  const ms = performance.now() - t0;
  return {
    grid,
    seed,
    msPerDay: ms / days,
    peakCars: stats.peakCars,
    longestQueue: stats.longestQueue,
    avgCarMin: stats.avgCarMinutes,
    avgWalkMin: stats.avgWalkMinutes,
    doneRatio: done / Math.max(1, done + unfinished),
    unfinished: stats.carTripsUnfinished,
    rssMB: process.memoryUsage().rss / 1024 / 1024,
    hash: stats.hash,
  };
}

// Smallest adequate network: both criteria must hold on a full day.
let adequate = -1;
console.log('busca da rede adequada (1 dia, semente 7):');
for (const grid of [12, 14, 16, 18, 20]) {
  const r = measure(7, grid, 1);
  const ok = r.doneRatio >= 0.95 && r.avgCarMin < 45;
  console.log(
    `  grid ${grid}: concluidas ${(r.doneRatio * 100).toFixed(1)}% | viagem carro ${r.avgCarMin.toFixed(1)} min | ${r.msPerDay.toFixed(0)} ms/dia ${ok ? '<- adequada' : ''}`,
  );
  if (ok) {
    adequate = grid;
    break;
  }
}

const rows: Row[] = [];
for (const grid of [adequate, 10]) {
  if (grid < 0) continue;
  for (const seed of SEEDS) rows.push(measure(seed, grid, DAYS));
}

console.log('');
console.log(
  'rede | semente | ms/dia | pico carros | maior fila | viagem carro | viagem a pe | concluidas | nao concluidas | RSS MB | hash',
);
for (const r of rows) {
  console.log(
    `${r.grid === 10 ? 'b 10x10' : `a ${r.grid}x${r.grid}`} | ${String(r.seed).padStart(7)} | ${r.msPerDay.toFixed(0).padStart(6)} | ` +
      `${String(r.peakCars).padStart(11)} | ${String(r.longestQueue).padStart(10)} | ${r.avgCarMin.toFixed(1).padStart(12)} | ` +
      `${r.avgWalkMin.toFixed(1).padStart(11)} | ${(r.doneRatio * 100).toFixed(1).padStart(9)}% | ${String(r.unfinished).padStart(14)} | ` +
      `${r.rssMB.toFixed(0).padStart(6)} | ${r.hash}`,
  );
}

const worst = rows.reduce((a, r) => Math.max(a, r.msPerDay), 0);
console.log('');
console.log(`projecao (pior caso): ${worst.toFixed(0)} ms/dia x 29.200 dias = ${((worst * 29200) / 1000 / 3600).toFixed(2)} h para 80 anos`);
