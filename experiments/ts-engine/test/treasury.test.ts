import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';

test('a treasury shortfall becomes a registered loan from the Global Reserve', () => {
  const w = new World(defaultConfig({ seed: 3, pop: 400, grid: 6, verbose: false }));
  w.treasury = -1_000;
  const reserve = w.globalReserve;
  const total = w.totalMoney();
  w.settleTreasury();
  assert.ok(w.treasury >= 0, 'the treasury stayed negative');
  assert.ok(w.municipalDebt >= 1_000, 'no debt was registered');
  assert.equal(w.globalReserve, reserve - 1_000, 'the reserve did not lend');
  assert.equal(w.totalMoney(), total, 'the loan created or destroyed money');
});

test('the debt is repaid from a treasury surplus', () => {
  const w = new World(defaultConfig({ seed: 3, pop: 400, grid: 6, verbose: false }));
  w.treasury = -1_000;
  w.settleTreasury();
  const debt = w.municipalDebt;
  w.treasury = 20_000_000;
  const reserve = w.globalReserve;
  w.settleTreasury();
  assert.ok(w.municipalDebt < debt, 'the debt was not amortised');
  assert.ok(w.globalReserve > reserve, 'the reserve did not receive the repayment');
});

test('the treasury is never left negative at the end of a day', () => {
  const w = new World(defaultConfig({ seed: 5, pop: 800, grid: 8, verbose: false }));
  for (let d = 0; d < 120; d++) {
    w.stepDay();
    assert.ok(w.treasury >= 0, `negative treasury on day ${d}: ${w.treasury}`);
    if (w.municipalDebt > 0) {
      // Any debt must correspond to money that really exists somewhere.
      assert.ok(w.globalReserve >= 0, 'the reserve is negative');
    }
  }
});
