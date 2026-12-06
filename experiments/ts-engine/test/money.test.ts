import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';

/**
 * The SPEC fixes the money supply: money is never created or destroyed by
 * normal flows, only changes hands, and external flows move it between the
 * city and the Global Reserve. totalMoney() includes the reserve, so it must
 * stay constant. This test would have caught the original revenue bug, the
 * Saturday shopping leak, the vanishing fares and the arrears write-off that
 * subtracted from the treasury.
 */
function assertConserved(w: World, days: number, label: string): void {
  const before = w.totalMoney();
  for (let day = 0; day < days; day++) w.stepDay();
  const after = w.totalMoney();
  const drift = after - before;
  // Cash balances are Float32 (compact struct-of-arrays), so every transaction
  // rounds to ~1e-7 relative. The audit is exact at that precision.
  const tolerance = Math.max(1, Math.abs(before) * 1e-5);
  assert.ok(
    Math.abs(drift) < tolerance,
    `${label}: money drift of ${drift.toFixed(4)} R$ over ${days} days ` +
      `(before ${before.toFixed(2)}, after ${after.toFixed(2)})`,
  );
}

test('money is conserved over 120 days in a small city', () => {
  const w = new World(defaultConfig({ pop: 800, years: 1, seed: 3, verbose: false, grid: 6 }));
  assertConserved(w, 120, 'small city');
});

test('money is conserved over two years in a 2k city (long-run counter-proof)', () => {
  const w = new World(defaultConfig({ pop: 2_000, years: 2, seed: 3, verbose: false, grid: 8 }));
  assertConserved(w, 730, '2k city, 2 years');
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
