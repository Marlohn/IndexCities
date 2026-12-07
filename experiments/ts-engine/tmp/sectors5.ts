import { World, defaultConfig } from '../src/sim/world.ts';

const w = new World(defaultConfig({ pop: 10000, years: 5, seed: 7, verbose: false }));
w.runYears(5);
for (const s of [0, 1, 2, 3]) {
  let n = 0;
  let workers = 0;
  let cash = 0;
  let positions = 0;
  for (let f = 0; f < w.fHigh; f++) {
    if (w.fAlive[f] !== 1 || w.fSector[f] !== s) continue;
    n++;
    workers += w.fWorkers[f];
    positions += w.fPositions[f];
    cash += w.fCash[f];
  }
  console.log(`setor ${s}: empresas ${n} trabalhadores ${workers} vagas ${positions} caixa ${cash.toFixed(0)}`);
}
console.log(`empregados ${w.employed} desempregados ${w.unemployedAdults}`);
