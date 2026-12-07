import { World, defaultConfig } from '../src/sim/world.ts';

const w = new World(defaultConfig({ pop: 10000, years: 5, seed: 7, verbose: false }));
w.runYears(5);
let revenue = 0;
let cost = 0;
let purchases = 0;
let cash = 0;
let workers = 0;
for (let f = 0; f < w.fHigh; f++) {
  if (w.fAlive[f] !== 1 || w.fSector[f] !== 0) continue;
  revenue += w.fRevenue[f];
  cost += w.fCost[f];
  purchases += (w as unknown as { fPurchases?: Float32Array }).fPurchases?.[f] ?? 0;
  cash += w.fCash[f];
  workers += w.fWorkers[f];
}
console.log(
  `varejo ultimo mes: receita ${revenue.toFixed(0)} salarios ${cost.toFixed(0)} compras ${purchases.toFixed(0)} caixa ${cash.toFixed(0)} trabalhadores ${workers}`,
);
