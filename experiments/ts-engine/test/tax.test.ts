import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';

test('property tax is charged to the owner at the configured rate', () => {
  const w = new World(
    defaultConfig({
      seed: 3,
      pop: 600,
      grid: 6,
      verbose: false,
      taxResLow: 0.12,
      taxResHigh: 0.12,
      taxComLow: 0,
      taxComHigh: 0,
      taxIndLow: 0,
      taxIndHigh: 0,
    }),
  );
  // Give one household a home it owns, then let a month pass.
  let owner = -1;
  for (let h = 0; h < w.hHigh && owner < 0; h++) {
    if (w.hAlive[h] === 1 && w.hHome[h] >= 0) owner = h;
  }
  assert.ok(owner >= 0, 'no housed household');
  const home = w.hHome[owner];
  w.oOwner[home] = owner;
  w.hCash[owner] = 1_000_000;
  const expected = (w.oPrice[home] * 0.12) / 12;
  for (let d = 0; d < 30; d++) w.stepDay();
  // Only this owner is taxable and only residential rates are non-zero, so the
  // month's counter is exactly the bill (within Float32 rounding).
  assert.ok(
    Math.abs(w.propertyTaxMonth - expected) < expected * 1e-3,
    `property tax ${w.propertyTaxMonth} != expected ${expected}`,
  );
});

test('a zero property-tax rate charges nothing', () => {
  const w = new World(
    defaultConfig({
      seed: 3,
      pop: 600,
      grid: 6,
      verbose: false,
      taxResLow: 0,
      taxResHigh: 0,
      taxComLow: 0,
      taxComHigh: 0,
      taxIndLow: 0,
      taxIndHigh: 0,
    }),
  );
  for (let d = 0; d < 30; d++) w.stepDay();
  assert.equal(w.propertyTaxMonth, 0, 'property tax was charged at a zero rate');
});
