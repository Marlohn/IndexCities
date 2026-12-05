import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';

function run(seed: number) {
  const w = new World(defaultConfig({ seed, pop: 700, years: 3, grid: 8, verbose: false }));
  w.runYears(3);
  return w;
}

test('the same seed produces the same city and the same chronicle', () => {
  const a = run(42);
  const b = run(42);

  assert.equal(a.population, b.population);
  assert.equal(a.hist.n, b.hist.n);
  assert.equal(a.treasury, b.treasury);
  assert.deepEqual(
    a.yearly.map((y) => ({ ...y })),
    b.yearly.map((y) => ({ ...y })),
  );

  for (let i = 0; i < a.hist.n; i += 97) {
    assert.equal(a.hist.minute[i], b.hist.minute[i]);
    assert.equal(a.hist.code[i], b.hist.code[i]);
    assert.equal(a.hist.a[i], b.hist.a[i]);
    assert.equal(a.hist.b[i], b.hist.b[i]);
  }
});

test('different seeds produce different histories', () => {
  const a = run(1);
  const b = run(2);
  assert.notDeepEqual(
    a.yearly.map((y) => [y.population, y.births, y.deaths, y.marriages]),
    b.yearly.map((y) => [y.population, y.births, y.deaths, y.marriages]),
  );
});
