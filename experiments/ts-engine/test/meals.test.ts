import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';
import { planDay } from '../src/sim/plan.ts';
import { home } from '../src/sim/routine.ts';

function childWorld(): { w: World; child: number } {
  const w = new World(defaultConfig({ seed: 5, pop: 800, grid: 8, verbose: false }));
  for (let d = 0; d < 3; d++) w.stepDay();
  for (let i = 0; i < w.simHigh; i++) {
    if (w.alive[i] !== 1) continue;
    const age = (w.day * 1440 - w.sBirth[i]) / (365 * 1440);
    if (age >= 6 && age < 12) return { w, child: i };
  }
  throw new Error('no school-age child in the city');
}

test('a child in a household with food in the pantry does not go hungry', () => {
  const { w, child } = childWorld();
  const h = w.sHousehold[child];
  w.hPantry[h] = 30;
  w.sFood[child] = 10;
  planDay(w, child, w.sEvMin[child]);
  // Dinner happens on the evening event, like any other Sim.
  home(w, child, w.sEvMin[child] + 12 * 60);
  assert.ok(w.sFood[child] >= 30, `child still hungry with a stocked pantry: ${w.sFood[child]}`);
});

test('control: a child with an empty pantry is not fed by magic', () => {
  const { w, child } = childWorld();
  const h = w.sHousehold[child];
  w.hPantry[h] = 0;
  w.sFood[child] = 10;
  planDay(w, child, w.sEvMin[child]);
  assert.ok(w.sFood[child] < 30, `child recovered without any food: ${w.sFood[child]}`);
});
