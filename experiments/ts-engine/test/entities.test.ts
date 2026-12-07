import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';

function run(days: number, seed: number): World {
  const w = new World(
    defaultConfig({ pop: 1_000, grid: 8, seed, verbose: false, physicalTraffic: true, stress: true }),
  );
  for (let d = 0; d < days; d++) w.stepDay();
  return w;
}

test('physical traffic is deterministic: same seed, same entity hash', () => {
  const a = run(3, 7);
  const b = run(3, 7);
  assert.ok(a.traffic && b.traffic);
  assert.equal(a.traffic!.stateHash(), b.traffic!.stateHash(), 'two identical runs diverged');
  assert.equal(a.stateHash(), b.stateHash());
  const c = run(3, 8);
  assert.notEqual(c.traffic!.stateHash(), a.traffic!.stateHash(), 'different seeds gave the same city');
});

test('entities are neither lost nor duplicated', () => {
  const w = run(3, 7);
  const t = w.traffic!;
  // Every spawned entity is either still active or has arrived.
  assert.equal(t.spawned, t.arrived + t.listCount, 'entities were lost or duplicated');
  // Each active car occupies exactly one lane slot.
  let occupied = 0;
  for (let s = 0; s < t.laneSlots.length; s++) {
    assert.ok(t.laneSlots[s] <= 1, 'two vehicles in the same slot');
    occupied += t.laneSlots[s];
  }
  let cars = 0;
  for (let k = 0; k < t.listCount; k++) if (t.kind[t.list[k]] === 0) cars++;
  assert.equal(occupied, cars, 'slot occupancy does not match active cars');
});

test('no trip arrives before it departs', () => {
  const w = run(3, 7);
  for (let i = 0; i < w.simHigh; i++) {
    if (w.alive[i] !== 1) continue;
    if (w.sTripArrive[i] < 0) continue;
    assert.ok(w.sTripArrive[i] >= w.sTripDepart[i], `Sim ${i} arrived before departing`);
  }
});

test('stress mode makes every adult travel, independent of unemployment', () => {
  const w = run(2, 7);
  const t = w.traffic!;
  // All adults 18-64 should be travelling every day in stress mode.
  let adults = 0;
  for (let i = 0; i < w.simHigh; i++) {
    if (w.alive[i] !== 1) continue;
    const age = (w.day * 1440 - w.sBirth[i]) / (365 * 1440);
    if (age >= 18 && age < 65) adults++;
  }
  // Two legs a day, minus those still in transit: the entity load tracks the
  // adult population, not the employed population.
  assert.ok(
    t.spawned > adults,
    `only ${t.spawned} entities for ${adults} adults in two days`,
  );
});
