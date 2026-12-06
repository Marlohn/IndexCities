import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';
import { foodPriceFor } from '../src/sim/economy.ts';

test('a small city feeds itself and keeps a sane food price for a year', () => {
  const w = new World(defaultConfig({ seed: 5, pop: 1_200, years: 1, grid: 8, verbose: false }));
  let minStock = Infinity;
  for (let d = 0; d < 365; d++) {
    w.stepDay();
    minStock = Math.min(minStock, w.foodStock);
  }
  assert.ok(minStock >= 0, 'the food stock went negative');
  assert.ok(w.foodStock > 0, 'the warehouse ended empty: the city starved');
  assert.ok(w.foodPrice >= 0.9 && w.foodPrice <= 2.0, `price out of range: ${w.foodPrice}`);
  // The supply chain is physical: shops must have been served by trucks.
  assert.ok(w.modeTrips[4] > 0, 'no delivery truck ever reached a shop');
});

test('scarcity raises the food price and abundance lowers it', () => {
  const cap = 10_000;
  const scarce = foodPriceFor(0, cap, 1);
  assert.ok(scarce > 1, `an empty warehouse did not raise the price: ${scarce}`);
  const abundant = foodPriceFor(cap, cap, scarce);
  assert.ok(abundant < scarce, 'a full warehouse did not lower the price');
  assert.ok(abundant >= 0.9);
  // The price is bounded even after many days of scarcity.
  let p = 1;
  for (let d = 0; d < 60; d++) p = foodPriceFor(0, cap, p);
  assert.ok(p <= 2.0 + 1e-9, `price escaped its bound: ${p}`);
});

test('without fuel no car trip happens: people take the bus', () => {
  const w = new World(defaultConfig({ seed: 7, pop: 1_000, grid: 8, verbose: false }));
  w.fuelStock = 0;
  w.stepDay();
  // During the day the tanks were empty, so every car trip fell back to bus.
  assert.equal(w.modeTrips[0], 0, 'a car drove without fuel');
  assert.ok(w.modeTrips[1] > 0, 'nobody took the bus as a fallback');
  // The shops imported more fuel, so the next day can drive again.
  assert.ok(w.fuelStock > 0, 'fuel was not replenished by imports');
});
