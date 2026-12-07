import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';
import { householdLiquidity, payHousehold } from '../src/sim/economy.ts';

test('a household pays from its cash and then from its members wallets', () => {
  const w = new World(defaultConfig({ seed: 3, pop: 400, grid: 6, verbose: false }));
  let h = -1;
  for (let k = 0; k < w.hHigh && h < 0; k++) if (w.hAlive[k] === 1 && w.hMembers[k] > 0) h = k;
  assert.ok(h >= 0);
  w.hCash[h] = 100;
  for (let m = w.hHead[h]; m >= 0; m = w.sMemNext[m]) w.sCash[m] = 0;
  const adult = w.hHead[h];
  w.sCash[adult] = 500;
  assert.equal(householdLiquidity(w, h), 600);
  const paid = payHousehold(w, h, 400);
  assert.equal(paid, 400, 'the household did not raise the full amount');
  assert.equal(w.hCash[h], 0, 'household cash was not spent first');
  assert.equal(w.sCash[adult], 200, 'the wallet was not used for the rest');
});

test('the family pool includes the members wallets, not only household cash', () => {
  const w = new World(defaultConfig({ seed: 3, pop: 800, grid: 6, verbose: false }));
  for (let d = 0; d < 3; d++) w.stepDay();
  let h = -1;
  for (let k = 0; k < w.hHigh && h < 0; k++) if (w.hAlive[k] === 1 && w.hMembers[k] > 0) h = k;
  assert.ok(h >= 0);
  w.hCash[h] = 0;
  for (let m = w.hHead[h]; m >= 0; m = w.sMemNext[m]) w.sCash[m] = 0;
  const shopper = w.hHead[h];
  w.sCash[shopper] = 5_000;
  assert.ok(householdLiquidity(w, h) >= 5_000, 'the wallet is not part of the family pool');
});
