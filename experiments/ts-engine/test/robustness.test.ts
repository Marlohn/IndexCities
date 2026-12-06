import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';
import { takeTrip, rebuildRoutes } from '../src/sim/traffic.ts';
import { SECTOR, HOME } from '../src/sim/constants.ts';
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
  w.stepDay();
  assert.equal(w.retailOpen, 0, 'a closed shop still counted as open');
  // Food is non-perishable: without a shop the stock can only stay or grow
  // (deliveries), never be sold or vanish.
  assert.ok(w.foodStock >= stockBefore - 1, 'food disappeared without a shop');
  assert.equal(w.mealsBoughtToday, 0, 'meals were bought without a shop');
});

test('a student who cannot reach school does not progress', () => {
  const cfg = { seed: 11, pop: 1_000, grid: 8, verbose: false };
  const open = new World(defaultConfig(cfg));
  const closed = new World(defaultConfig(cfg));
  // Same seed, same people: only the streets differ.
  const students: number[] = [];
  for (let i = 0; i < open.simHigh; i++) {
    if (open.alive[i] !== 1) continue;
    const age = -open.sBirth[i] / (365 * 1440);
    if (age >= 6 && age < 18) students.push(i);
  }
  assert.ok(students.length > 20, 'no students to compare');
  closed.edgeClosed.fill(1);
  rebuildRoutes(closed);
  for (let d = 0; d < 60; d++) {
    open.stepDay();
    closed.stepDay();
  }
  let eduOpen = 0;
  let eduClosed = 0;
  for (const i of students) {
    if (open.alive[i] !== 1 || closed.alive[i] !== 1) continue;
    eduOpen += open.sEducation[i];
    eduClosed += closed.sEducation[i];
  }
  assert.ok(eduClosed < eduOpen, `education progressed without reaching school: ${eduClosed} vs ${eduOpen}`);
});

test('the road network can grow during a run and stays connected', () => {
  const w = new World(defaultConfig({ seed: 9, pop: 400, grid: 8, verbose: false }));
  // Pretend the city grew: the counter is what the sizing law reads.
  w.population = 30_000;
  const before = w.nodeCount;
  const grew = w.growRoads();
  assert.equal(grew, true, 'the network did not grow for a much larger city');
  assert.ok(w.nodeCount > before, 'the node count did not increase');
  assert.equal(w.roadsGrown, 1);
  // Old districts remain valid nodes and the new cache is fully connected.
  const n = w.nodeCount;
  for (let o = 0; o < Math.min(before, n); o += 3) {
    for (let d = 0; d < n; d += 11) {
      if (o === d) continue;
      assert.ok(w.routeLen[o * n + d] > 0, `no route ${o}->${d} after growth`);
    }
  }
  // No growth is possible when the city already fits.
  assert.equal(w.growRoads(), false);
});

test('a home appears only when its construction work completes', () => {
  const w = new World(defaultConfig({ seed: 3, pop: 1_000, grid: 8, verbose: false }));
  const before = w.homeCount;
  // Order one work exactly as the housing market does when demand exists.
  w.siteKind[0] = HOME.HOUSE;
  w.siteDistrict[0] = 0;
  w.siteDaysLeft[0] = 3;
  w.siteCount = 1;
  w.stepDay();
  w.stepDay();
  assert.equal(w.homeCount, before, 'a home appeared before its work completed');
  assert.equal(w.siteCount, 1);
  w.stepDay();
  assert.equal(w.homeCount, before + 1, 'the completed work did not become a home');
  assert.equal(w.siteCount, 0, 'the finished site was not removed');
});

test('a farm without workers produces no food', () => {
  const w = new World(defaultConfig({ seed: 7, pop: 800, grid: 6, verbose: false }));
  closeSector(w, SECTOR.INDUSTRY);
  w.stepDay();
  assert.equal(w.foodProducedToday, 0, 'food appeared without farm workers');
});
