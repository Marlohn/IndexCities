import { World, defaultConfig } from '../src/sim/world.ts';

// Bisection measurement: 30 days, seed 7, entities stuck at 03:00 and day-30 ms.
const w = new World(
  defaultConfig({ pop: 10000, seed: 7, verbose: false, physicalTraffic: true, stress: true }),
);
const t = w.traffic!;
let lastMs = 0;
for (let d = 0; d < 30; d++) {
  const t0 = performance.now();
  w.stepDay();
  lastMs = performance.now() - t0;
}
// State at 03:00 of the next day: nothing departs at night, so stepping three
// hours shows whether the remaining entities can still move.
const before = t.listCount;
for (let s = 0; s < 3 * 3600; s++) t.stepSecond(w.day * 1440, s);
console.log(
  `ativo no fim do dia 30: ${before} | apos 03:00: ${t.listCount} | ms do dia 30: ${lastMs.toFixed(0)} | pico ${t.peakActive}`,
);
