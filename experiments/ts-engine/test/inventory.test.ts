import test from 'node:test';
import assert from 'node:assert/strict';
import { weightedUnitCost } from '../src/sim/economy.ts';

test('buying at the current average cost does not change the unit cost', () => {
  const value = 300;
  const qty = 100; // average 3
  const after = weightedUnitCost(value, qty, 50, 3);
  assert.equal(after, 3);
});

test('the unit cost does not depend on when the shop buys', () => {
  // Two purchases in either order must give the same weighted average.
  const a1 = weightedUnitCost(weightedUnitCost(0, 0, 100, 3) * 100, 100, 100, 5);
  const first = weightedUnitCost(0, 0, 100, 5) * 100;
  const a2 = weightedUnitCost(weightedUnitCost(first, 100, 100, 3) * 200, 200, 0, 0);
  assert.ok(Math.abs(a1 - a2) < 1e-9, `order changed the cost: ${a1} vs ${a2}`);
  assert.equal(a1, 4); // (100*3 + 100*5) / 200
});

test('an empty shelf with no purchase has zero cost', () => {
  assert.equal(weightedUnitCost(0, 0, 0, 0), 0);
});
