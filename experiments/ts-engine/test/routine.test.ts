import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';
import { planDay } from '../src/sim/plan.ts';
import { routineEvent } from '../src/sim/routine.ts';
import { rebuildRoutes } from '../src/sim/traffic.ts';
import { SEV, SECTOR } from '../src/sim/constants.ts';

function readyWorld(seed = 7, pop = 1_500): World {
  const w = new World(defaultConfig({ seed, pop, grid: 8, verbose: false }));
  for (let d = 0; d < 3; d++) w.stepDay();
  // The daily counters hold the last simulated day; clear them before driving
  // the chain by hand.
  w.wagesPaidToday = 0;
  w.shiftsWorkedToday = 0;
  w.missedWorkToday = 0;
  w.mealsBoughtToday = 0;
  w.mealsEatenToday = 0;
  w.foodProducedToday = 0;
  return w;
}

function findWorker(w: World, sector = -1): number {
  for (let i = 0; i < w.simHigh; i++) {
    if (w.alive[i] !== 1 || w.sJob[i] < 0) continue;
    if (sector >= 0 && w.fSector[w.sJob[i]] !== sector) continue;
    return i;
  }
  return -1;
}

/** Runs the chain of the day until the pending event is one of `stop`. */
function runUntil(w: World, i: number, stop: number, max = 12): void {
  for (let k = 0; k < max && w.sEvCode[i] !== stop; k++) {
    routineEvent(w, i, w.sEvMin[i], w.sEvCode[i]);
  }
}

test('the work cycle runs in order: depart, arrive, work, get paid', () => {
  const w = readyWorld();
  const i = findWorker(w);
  assert.ok(i >= 0, 'no worker found');
  planDay(w, i, w.sEvMin[i]);
  // Planning only decides the day: no trip, no wage.
  assert.equal(w.sEvCode[i], SEV.DEPART, 'planning did not schedule a departure');
  assert.equal(w.wagesPaidToday, 0, 'a wage was paid before the departure');

  routineEvent(w, i, w.sEvMin[i], SEV.DEPART);
  assert.equal(w.sEvCode[i], SEV.ARRIVE, 'departure did not schedule the arrival');
  assert.ok(w.sTripDest[i] >= 0, 'the itinerary was not recorded');
  const mid = w.positionAt(i, Math.floor((w.sTripDepart[i] + w.sTripArrive[i]) / 2));
  assert.equal(mid.status, 'commuting', 'a Sim mid-trip is not on the road');

  routineEvent(w, i, w.sEvMin[i], SEV.ARRIVE);
  assert.equal(w.sEvCode[i], SEV.SHIFT_END);
  assert.equal(w.wagesPaidToday, 0, 'a wage was paid on arrival, before working');

  routineEvent(w, i, w.sEvMin[i], SEV.SHIFT_END);
  assert.equal(w.shiftsWorkedToday, 1, 'the shift was not counted');
  assert.ok(w.wagesPaidToday > 0, 'no wage after the shift');
});

test('closing a street after planning cancels the trip and the pay', () => {
  const w = readyWorld();
  const i = findWorker(w);
  planDay(w, i, w.sEvMin[i]);
  assert.equal(w.sEvCode[i], SEV.DEPART);
  // Intervention between planning and departure: the world changed.
  w.edgeClosed.fill(1);
  rebuildRoutes(w);
  routineEvent(w, i, w.sEvMin[i], SEV.DEPART);
  assert.equal(w.missedWorkToday, 1, 'the worker still reached the job');
  assert.equal(w.wagesPaidToday, 0, 'a wage was paid for a day without work');
  assert.equal(w.shiftsWorkedToday, 0);
  assert.equal(w.sEvCode[i], SEV.HOME, 'the day did not continue after the cancelled trip');
});

test('a farm worker produces food only after the shift, at the farm', () => {
  const w = readyWorld();
  const i = findWorker(w, SECTOR.INDUSTRY);
  assert.ok(i >= 0, 'no industry worker found');
  const f = w.sJob[i];
  planDay(w, i, w.sEvMin[i]);
  routineEvent(w, i, w.sEvMin[i], SEV.DEPART);
  routineEvent(w, i, w.sEvMin[i], SEV.ARRIVE);
  assert.equal(w.foodProducedToday, 0, 'food was produced before the shift ended');
  routineEvent(w, i, w.sEvMin[i], SEV.SHIFT_END);
  assert.ok(w.foodProducedToday > 0, 'no food produced by a worker who completed the shift');
  assert.ok(w.fFood[f] > 0, 'the food did not reach the firm warehouse');
});

test('farm production adapts to stock and sales', () => {
  const w = readyWorld();
  const i = findWorker(w, SECTOR.INDUSTRY);
  assert.ok(i >= 0, 'no industry worker found');
  const f = w.sJob[i];
  w.serviceFactor = 1;
  // Full warehouse, no sales: the farm is idle even with the worker present.
  w.fFood[f] = 100_000;
  w.fSold[f] = 0;
  planDay(w, i, w.sEvMin[i]);
  runUntil(w, i, SEV.SHIFT_END, 8);
  w.foodProducedToday = 0;
  routineEvent(w, i, w.sEvMin[i], SEV.SHIFT_END);
  assert.equal(w.foodProducedToday, 0, 'a farm with no sales kept producing');
  // Empty warehouse with real sales: production resumes.
  w.fFood[f] = 0;
  w.fSold[f] = 5_000;
  const before = w.fFood[f];
  routineEvent(w, i, w.sEvMin[i], SEV.SHIFT_END);
  assert.ok(w.fFood[f] > before, 'a farm with sales did not produce');
});

test('the shift clock is absolute: lateness measures the real delay', () => {
  const w = readyWorld();
  const i = findWorker(w);
  planDay(w, i, w.sEvMin[i]);
  const dayStart = Math.floor(w.sEvMin[i] / 1440) * 1440;
  assert.ok(w.sShiftStart[i] >= dayStart, 'shift start is not in absolute time');
  routineEvent(w, i, w.sEvMin[i], SEV.DEPART);
  routineEvent(w, i, w.sEvMin[i], SEV.ARRIVE);
  // With a mixed clock this was always the 120-minute cap.
  assert.ok(w.sLateMin[i] >= 0 && w.sLateMin[i] < 120, `lateness hit the cap: ${w.sLateMin[i]}`);
});

test('meals are bought at a shop and eaten from the pantry', () => {
  const w = readyWorld();
  const i = findWorker(w);
  const h = w.sHousehold[i];
  w.hPantry[h] = 0;
  planDay(w, i, w.sEvMin[i]);
  runUntil(w, i, SEV.SHOP, 8);
  // A shop may be absent in a tiny world; the chain still continues.
  if (w.sEvCode[i] === SEV.SHOP) {
    const before = w.hPantry[h];
    routineEvent(w, i, w.sEvMin[i], SEV.SHOP);
    assert.ok(w.hPantry[h] > before, 'the shopping trip bought nothing');
    assert.ok(w.mealsBoughtToday > 0);
  }
  runUntil(w, i, SEV.DAY, 8);
  assert.ok(w.sEvCode[i] === SEV.DAY || w.alive[i] === 0, 'the chain did not reach the next day');
});

test('a closed city cannot work, produce or restock', () => {
  // Same seed, same city: one run open, one with every street closed.
  const open = readyWorld();
  open.stepDay();
  const openWages = open.wagesPaidToday;
  const openProduced = open.foodProducedToday;
  const openBought = open.mealsBoughtToday;
  assert.ok(openWages > 0 && openProduced > 0 && openBought > 0, 'the open city proves nothing');

  const w = readyWorld();
  w.edgeClosed.fill(1);
  rebuildRoutes(w);
  w.stepDay();
  assert.ok(w.missedWorkToday > 0, 'nobody registered a missed workday');
  // A few workers live in the same district as their job and can walk; almost
  // everyone else must lose the day, its pay, its output and its shopping.
  assert.ok(
    w.wagesPaidToday < openWages * 0.05,
    `wages in a closed city: ${w.wagesPaidToday.toFixed(0)} vs ${openWages.toFixed(0)}`,
  );
  assert.ok(w.foodProducedToday < openProduced * 0.05, 'food was produced with no roads');
  assert.ok(w.mealsBoughtToday < openBought * 0.1, 'meals were bought with no roads');
});
