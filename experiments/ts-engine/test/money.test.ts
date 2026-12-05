import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';

/**
 * The economy is closed except for three documented external flows:
 * exports (money enters), imports (money leaves) and imported capital goods
 * (money leaves). Every other transfer between Sims, households, firms and the
 * treasury must conserve the total. This test would have caught the original
 * revenue bug, the Saturday shopping leak and the vanishing transit fares.
 */
test('money is conserved except for trade and imported capital', () => {
  const w = new World(
    defaultConfig({ pop: 800, years: 1, seed: 3, verbose: false, grid: 6 }),
  );
  const before = w.totalMoney();
  const exports0 = w.exportsTotal;
  const imports0 = w.importsTotal;
  const capital0 = w.capitalImportsTotal;
  const migration0 = w.migrationCapital;

  for (let day = 0; day < 120; day++) w.stepDay();

  const expected =
    before +
    (w.exportsTotal - exports0) -
    (w.importsTotal - imports0) -
    (w.capitalImportsTotal - capital0) +
    (w.migrationCapital - migration0);
  const actual = w.totalMoney();
  const drift = actual - expected;
  // Cash balances are Float32 (compact struct-of-arrays), so each transaction
  // rounds to ~1e-7 relative. The audit is exact at that precision.
  const tolerance = Math.max(1, Math.abs(actual) * 1e-5);
  assert.ok(
    Math.abs(drift) < tolerance,
    `money drift of ${drift.toFixed(4)} R$ over 120 days ` +
      `(actual ${actual.toFixed(2)}, expected ${expected.toFixed(2)})`,
  );
});

test('exports and imports stay within plausible bounds of GDP', () => {
  const w = new World(
    defaultConfig({ pop: 500, years: 1, seed: 5, verbose: false, grid: 5 }),
  );
  for (let day = 0; day < 90; day++) w.stepDay();
  assert.ok(w.exportsTotal >= 0, 'exports cannot be negative');
  assert.ok(w.importsTotal >= 0, 'imports cannot be negative');
  assert.ok(w.capitalImportsTotal >= 0, 'capital imports cannot be negative');
  // Trade must not dwarf the local economy: exports are demand for local
  // production, imports are a share of local consumption.
  assert.ok(
    w.importsTotal <= w.exportsTotal + w.gdpToday * 90 + 1,
    'imports cannot exceed total output plus exports over the period',
  );
});
