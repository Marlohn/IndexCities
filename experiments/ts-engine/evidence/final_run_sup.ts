import { World, defaultConfig } from '../src/sim/world.ts';

// One measured run: SEED, YEARS and GRID from the environment. Per year:
// ms/day, max RSS, min daily population, cars completed/day, median and p90
// car trip, entities active at 03:00 (sampled in the engine's own loop).
const seed = Number(process.env.SEED ?? 7);
const years = Number(process.env.YEARS ?? 5);
const grid = Number(process.env.GRID ?? 18);
const w = new World(
  defaultConfig({ pop: 10000, seed, grid, verbose: false, physicalTraffic: true, stress: true }),
);
const t = w.traffic!;
console.log(
  `semente ${seed}, ${years} anos, grade ${grid} | ano | ms/dia | RSS max MB | pop min | carros/dia | mediana min | p90 min | ativas 03:00`,
);
const tAll = performance.now();
let maxRss = 0;
for (let y = 1; y <= years; y++) {
  const cars0 = t.arrivedCars;
  let at3 = -1;
  let hookSeconds = 0;
  let lastDay = false;
  const t0 = performance.now();
  for (let d = 0; d < 365; d++) {
    lastDay = d === 364;
    if (lastDay) {
      const day0 = w.day * 1440 * 60;
      w.hourHook = (): void => {
        // Sleeping pedestrians skip seconds: use the loop clock, not a count of hook calls.
        if (at3 < 0 && w.loopSecAbs - day0 >= 3 * 3600) at3 = t.listCount;
      };
    }
    w.stepDay();
    w.hourHook = null;
  }
  const ms = performance.now() - t0;
  const rss = process.memoryUsage().rss / 1024 / 1024;
  if (rss > maxRss) maxRss = rss;
  const dur = [...t.carDurations].sort((a, b) => a - b);
  const q = (f: number): number => (dur[Math.floor(f * (dur.length - 1))] ?? 0) / 60;
  console.log(
    `${y} | ${(ms / 365).toFixed(0)} | ${rss.toFixed(0)} | ${w.minPopulationSeen} | ${((t.arrivedCars - cars0) / 365).toFixed(0)} | ${q(0.5).toFixed(1)} | ${q(0.9).toFixed(1)} | ${at3}`,
  );
  void lastDay;
  // Supervisor: drop per-trip diagnostic arrays each year (they grow without bound).
  for (const a of [t.carDurations, t.carRecQueue, t.carRecLight, t.carRecNoPark, t.carRecMove, t.carStarts, t.carEnds, t.carVisits, t.carFirstVisit, t.carMaxGap, t.carMaxGapStart, t.carCodes]) a.length = 0;
}
console.log(
  `TOTAL ${((performance.now() - tAll) / 1000).toFixed(0)} s | RSS max ${maxRss.toFixed(0)} MB | pop min ${w.minPopulationSeen}`,
);
