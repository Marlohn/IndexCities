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

test('the treasury is never left negative at the end of a day', () => {  const w = new World(defaultConfig({ seed: 5, pop: 800, grid: 8, verbose: false }));
  for (let d = 0; d < 120; d++) {
    w.stepDay();
    assert.ok(w.treasury >= 0, `negative treasury on day ${d}: ${w.treasury}`);
    if (w.municipalDebt > 0) {
      // Any debt must correspond to money that really exists somewhere.
      assert.ok(w.globalReserve >= 0, 'the reserve is negative');
    }
  }
});

test('external demand is limited by the Reserve: it never goes negative', () => {
  const w = new World(defaultConfig({ seed: 7, pop: 800, grid: 8, verbose: false }));
  w.globalReserve = 0;
  const exports0 = w.exportsTotal;
  const imports0 = w.importsTotal;
  const capital0 = w.capitalImportsTotal;
  const migration0 = w.migrationCapital;
  for (let d = 0; d < 5; d++) w.stepDay();
  assert.ok(w.globalReserve >= 0, 'the Reserve went negative');
  // Starting from an empty Reserve, the city cannot receive more than it paid:
  // external demand is not infinite (SPEC economia.md:306).
  const received = w.exportsTotal - exports0;
  const paidOut = w.importsTotal - imports0 + (w.capitalImportsTotal - capital0) + (w.migrationCapital - migration0);
  assert.ok(received <= paidOut + 1, `received ${received} from outside after paying only ${paidOut}`);
});

test('a small Reserve caps exports instead of going negative', () => {
  const w = new World(defaultConfig({ seed: 7, pop: 800, grid: 8, verbose: false }));
  w.globalReserve = 1_000;
  for (let d = 0; d < 30; d++) w.stepDay();
  assert.ok(w.globalReserve >= 0, `the Reserve went negative: ${w.globalReserve}`);
});
