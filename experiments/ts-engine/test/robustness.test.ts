import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';
import { takeTrip, rebuildRoutes } from '../src/sim/traffic.ts';
import { SECTOR } from '../src/sim/constants.ts';

/** Closes every street and rebuilds the route cache, like a city under works. */
function closeAllStreets(w: World): void {
  w.edgeClosed.fill(1);
  rebuildRoutes(w);
}

function closeSector(w: World, sector: number): void {
  for (let f = 0; f < w.fHigh; f++) {
    if (w.fAlive[f] === 0 || w.fSector[f] !== sector) continue;
    while (w.fWorkerHead[f] >= 0) w.detachWorker(w.fWorkerHead[f]);
  }
  w.rebuildLists();
}

test('a closed street network blocks trips instead of teleporting Sims', () => {
  const w = new World(defaultConfig({ seed: 9, pop: 400, grid: 8, verbose: false }));
  closeAllStreets(w);
  const from = 0;
  const to = w.nodeCount - 1;
  assert.equal(w.travelMinutes(from, to, 8 * 60), -1, 'an unreachable pair reported a time');
  const before = w.tripsToday;
  assert.equal(takeTrip(w, from, to, 8 * 60), -1, 'a blocked trip returned a time');
  assert.equal(w.tripsToday, before, 'a blocked trip was counted');
  let load = 0;
  for (let s = 0; s < w.flow.length; s++) load += w.flow[s];
  assert.equal(load, 0, 'a blocked trip loaded the network');
});

test('no goods are delivered when the streets are blocked', () => {
  const w = new World(defaultConfig({ seed: 3, pop: 1_000, grid: 8, verbose: false }));
  closeAllStreets(w);
  const stockBefore = w.foodStock;
  for (let d = 0; d < 5; d++) w.stepDay();
  assert.equal(w.modeTrips[4], 0, 'a truck delivered goods without a route');
  // Shops may sell their existing inventory, but nothing new can arrive.
  assert.ok(w.foodStock <= stockBefore, 'shops were restocked without transport');
  // The farms still hold what they produced: goods wait at the origin.
  let farmFood = 0;
  for (let f = 0; f < w.fHigh; f++) {
    if (w.fAlive[f] === 1 && w.fSector[f] === SECTOR.INDUSTRY) farmFood += w.fFood[f];
  }
  assert.ok(farmFood > 0, 'nothing was produced, so the test proves nothing');
});

test('food cannot be sold without shops', () => {
  const w = new World(defaultConfig({ seed: 5, pop: 800, grid: 6, verbose: false }));
  closeSector(w, SECTOR.RETAIL);
  const stockBefore = w.foodStock;
  // A day with no open shop: the stock may only spoil (it is a physical
  // warehouse), never be sold.
  w.stepDay();
  assert.equal(w.retailOpen, 0, 'a closed shop still counted as open');
  assert.ok(w.foodStock <= stockBefore * 0.95 + 1, 'food was sold without a shop');
});

test('a farm without workers produces no food', () => {
  const w = new World(defaultConfig({ seed: 7, pop: 800, grid: 6, verbose: false }));
  closeSector(w, SECTOR.INDUSTRY);
  w.stepDay();
  assert.equal(w.foodProducedToday, 0, 'food appeared without farm workers');
});
