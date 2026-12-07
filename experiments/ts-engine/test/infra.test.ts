import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';
import { dailyInfrastructure, demandOf, windFactorFor } from '../src/sim/infra.ts';

test('wind supply varies smoothly and stays within physical bounds', () => {
  let prev = windFactorFor(0);
  for (let d = 1; d < 400; d++) {
    const v = windFactorFor(d);
    assert.ok(v >= 0.08 && v <= 1, `wind factor out of range on day ${d}: ${v}`);
    // A daily aggregate may swing ~10% on the shortest wind wave, but never
    // discontinuously (the worst observed jump is 0.11).
    assert.ok(Math.abs(v - prev) < 0.15, 'wind jumped abruptly between days');
    prev = v;
  }
  // It really varies: a year is not a constant.
  let min = 1;
  let max = 0;
  for (let d = 0; d < 365; d++) {
    const v = windFactorFor(d);
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  assert.ok(max - min > 0.2, `wind barely varied: ${min}..${max}`);
});

test('a deficit is real: zero capacity serves nobody', () => {
  const w = new World(defaultConfig({ seed: 7, pop: 800, grid: 6, verbose: false }));
  w.waterCapacity = 0;
  w.energyCapacity = 0;
  w.sewageCapacity = 0;
  dailyInfrastructure(w, 1440);
  assert.equal(w.waterServed, 0, 'water was served with no capacity');
  assert.equal(w.serviceFactor, 0);
  assert.ok(w.waterDemand > 0, 'nobody demands water, so the test proves nothing');
});

test('capacity growth raises service, and demand comes from people and firms', () => {
  const w = new World(defaultConfig({ seed: 7, pop: 800, grid: 6, verbose: false }));
  const d = demandOf(w);
  assert.ok(d.water > 0 && d.energy > 0 && d.sewage > 0);
  w.waterCapacity = d.water * 2;
  w.energyCapacity = d.energy * 2;
  w.sewageCapacity = d.sewage * 2;
  dailyInfrastructure(w, 1440);
  assert.equal(w.waterServed, 1);
  assert.equal(w.energyServed, 1);
  assert.equal(w.serviceFactor, 1);
});

test('untreated sewage pollutes the source and reduces potable water', () => {
  const w = new World(defaultConfig({ seed: 7, pop: 800, grid: 6, verbose: false }));
  w.sewageCapacity = 0;
  for (let d = 0; d < 60; d++) dailyInfrastructure(w, (d + 1) * 1440);
  assert.ok(w.pollution > 0.5, `no pollution accumulated: ${w.pollution}`);
  assert.ok(w.waterTreatmentCost > 1.1, 'pollution did not raise treatment cost');
  // The consequence is real, not a cosmetic number: with exactly enough
  // nominal capacity, the polluted source serves less than the demand.
  w.waterCapacity = w.waterDemand * 1.05;
  dailyInfrastructure(w, 61 * 1440);
  assert.ok(w.waterServed < 1, `pollution did not reduce potable water: ${w.waterServed}`);
});

test('a blackout hurts firms and households instead of being cosmetic', () => {
  const normal = new World(defaultConfig({ seed: 7, pop: 800, grid: 6, verbose: false }));
  const blackout = new World(defaultConfig({ seed: 7, pop: 800, grid: 6, verbose: false }));
  blackout.energyCapacity = 0;
  blackout.waterCapacity = 100_000;
  let producedN = 0;
  let producedB = 0;
  for (let d = 0; d < 30; d++) {
    normal.stepDay();
    blackout.stepDay();
    producedN += normal.foodProducedToday;
    producedB += blackout.foodProducedToday;
  }
  assert.ok(producedN > 0, 'nothing was produced in the normal city, so the test proves nothing');
  assert.equal(blackout.serviceFactor, 0, 'the blackout was not total');
  assert.ok(
    producedB < producedN * 0.6,
    `production did not fall substantially in a blackout: ${producedB} vs ${producedN}`,
  );
  let happyN = 0;
  let happyB = 0;
  for (let i = 0; i < normal.simHigh; i++) {
    if (normal.alive[i] !== 1) continue;
    happyN += normal.sHappiness[i];
    happyB += blackout.sHappiness[i];
  }
  assert.ok(happyB < happyN, 'people were as happy in a blackout');
});
