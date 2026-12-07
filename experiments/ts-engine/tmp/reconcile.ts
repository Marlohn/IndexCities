import { World, defaultConfig } from '../src/sim/world.ts';

const w = new World(defaultConfig({ pop: 10000, years: 5, seed: 7, verbose: false }));
function retailCash(): number {
  let c = 0;
  for (let f = 0; f < w.fHigh; f++) if (w.fAlive[f] === 1 && w.fSector[f] === 0) c += w.fCash[f];
  return c;
}
function retailCount(): number {
  let n = 0;
  for (let f = 0; f < w.fHigh; f++) if (w.fAlive[f] === 1 && w.fSector[f] === 0) n++;
  return n;
}
const initial = retailCash();
const initialN = retailCount();
w.runYears(5);
const final = retailCash();
console.log(
  `varejo: dia 0 caixa ${initial.toFixed(0)} (${initialN} lojas) -> ano 5 ${final.toFixed(0)} (${retailCount()} lojas) | variacao acumulada ${(final - initial).toFixed(0)}`,
);
