import { World, defaultConfig } from '../src/sim/world.ts';

// Equivalence fingerprint: state hash, pedestrian completions and their
// arrival-time sum, car completions. Run on the old and new code and compare.
const w = new World(
  defaultConfig({ pop: 10000, grid: 18, seed: 7, verbose: false, physicalTraffic: true, stress: true }),
);
for (let d = 0; d < 30; d++) w.stepDay();
const t = w.traffic!;
console.log(`hash ${w.stateHash()} | peds ${t.completedFoot} | soma tempos ped ${t.timeWalk} | carros ${t.arrivedCars}`);
