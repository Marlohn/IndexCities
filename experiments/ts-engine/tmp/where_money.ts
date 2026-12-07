import { World, defaultConfig } from '../src/sim/world.ts';

const w = new World(defaultConfig({ pop: 10000, years: 5, seed: 7, verbose: false }));
w.runYears(5);

const names = ['comercio', 'servicos', 'industria', 'publico'];
for (const s of [0, 1, 2, 3]) {
  let firms = 0;
  let filled = 0;
  let positions = 0;
  let cash = 0;
  for (let f = 0; f < w.fHigh; f++) {
    if (w.fAlive[f] !== 1 || w.fSector[f] !== s) continue;
    firms++;
    filled += w.fWorkers[f];
    positions += w.fPositions[f];
    cash += w.fCash[f];
  }
  console.log(
    `setor ${names[s]}: empresas ${firms} | postos ${positions} (ocupados ${filled}, abertos ${positions - filled}) | caixa ${cash.toFixed(0)}`,
  );
}
console.log(`adultos aptos: empregados ${w.employed} + desempregados ${w.unemployedAdults} = ${w.employed + w.unemployedAdults}`);

let hCash = 0;
for (let h = 0; h < w.hHigh; h++) if (w.hAlive[h] === 1) hCash += w.hCash[h];
let sCash = 0;
for (let i = 0; i < w.simHigh; i++) if (w.alive[i] === 1) sCash += w.sCash[i];
console.log(`dinheiro: domicilios ${hCash.toFixed(0)} | Sims ${sCash.toFixed(0)} | prefeitura ${w.treasury.toFixed(0)} | reserva global ${w.globalReserve.toFixed(0)}`);
