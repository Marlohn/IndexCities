import { ProtoTraffic, DEFAULTS } from './sim.ts';

/**
 * Measures the prototype: 3 seeds x (1 day, 7 days), with the mandatory
 * numbers and the 80-year projection. Run: node proto-traffic/run.ts
 */

function measure(seed: number, days: number): Record<string, number> {
  const sim = new ProtoTraffic({ ...DEFAULTS, seed });
  const t0 = performance.now();
  let stats = sim.runDay();
  for (let d = 1; d < days; d++) stats = sim.runDay();
  const ms = performance.now() - t0;
  return {
    seed,
    days,
    msPerDay: ms / days,
    msPerBusyStep: (ms * 1000) / Math.max(1, stats.steps * days),
    peakCars: stats.peakCars,
    peakWalkers: stats.peakWalkers,
    longestQueue: stats.longestQueue,
    avgCarMin: stats.avgCarMinutes,
    avgWalkMin: stats.avgWalkMinutes,
    unfinished: stats.carTripsUnfinished + stats.walkTripsUnfinished,
    tripsDone: stats.carTripsDone + stats.walkTripsDone,
    rssMB: process.memoryUsage().rss / 1024 / 1024,
    hash: stats.hash,
  };
}

const rows: Array<Record<string, number>> = [];
for (const seed of [1, 7, 42]) {
  rows.push(measure(seed, 1));
  rows.push(measure(seed, 7));
}

console.log('semente | dias | ms/dia  | ms/passo ativo | pico carros | maior fila | viagem carro | viagem a pe | nao concluidas | concluidas | RSS MB | hash');
for (const r of rows) {
  console.log(
    `${String(r.seed).padStart(7)} | ${String(r.days).padStart(4)} | ${r.msPerDay.toFixed(1).padStart(7)} | ` +
      `${r.msPerBusyStep.toFixed(4).padStart(14)} | ${String(r.peakCars).padStart(11)} | ${String(r.longestQueue).padStart(10)} | ` +
      `${r.avgCarMin.toFixed(1).padStart(12)} | ${r.avgWalkMin.toFixed(1).padStart(11)} | ${String(r.unfinished).padStart(14)} | ` +
      `${String(r.tripsDone).padStart(10)} | ${r.rssMB.toFixed(0).padStart(6)} | ${r.hash}`,
  );
}

const avgMsPerDay = rows.reduce((a, r) => a + r.msPerDay, 0) / rows.length;
console.log('');
console.log(
  `projecao: ${avgMsPerDay.toFixed(1)} ms/dia x 29.200 dias = ${((avgMsPerDay * 29200) / 1000 / 3600).toFixed(2)} h para 80 anos`,
);
