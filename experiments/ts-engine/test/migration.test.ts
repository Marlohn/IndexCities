import test from 'node:test';
import assert from 'node:assert/strict';
import { migrationInflow } from '../src/sim/demography.ts';
import { World, defaultConfig } from '../src/sim/world.ts';
import { buildHome } from '../src/sim/housing.ts';
import { HOME } from '../src/sim/constants.ts';

/**
 * The migration valve: inflow is limited by the smaller of (empty homes, open
 * jobs), saturates against the population and never exceeds what exists. The
 * discarded design fed raw open positions into the flow and the city
 * compounded to 18k by year 18; these tests pin the shape that replaced it.
 */

test('extra vacant homes increase the inflow while homes are the scarce side', () => {
  const base = { jobsFree: 1000, population: 10_000, unemployment: 0.02 };
  const few = migrationInflow({ ...base, unitsFree: 10 });
  const many = migrationInflow({ ...base, unitsFree: 50 });
  assert.ok(many > few, `more vacant homes must admit more people (${few} then ${many})`);
});

test('extra open jobs increase the inflow while jobs are the scarce side', () => {
  const base = { unitsFree: 1000, population: 10_000, unemployment: 0.02 };
  const few = migrationInflow({ ...base, jobsFree: 10 });
  const many = migrationInflow({ ...base, jobsFree: 50 });
  assert.ok(many > few, `more open jobs must admit more people (${few} then ${many})`);
});

test('no vacant unit or no open job means no entry', () => {
  const base = { population: 10_000, unemployment: 0 };
  assert.equal(migrationInflow({ ...base, unitsFree: 0, jobsFree: 500 }), 0);
  assert.equal(migrationInflow({ ...base, unitsFree: 500, jobsFree: 0 }), 0);
  assert.equal(migrationInflow({ ...base, unitsFree: 0, jobsFree: 0 }), 0);
});

test('high unemployment closes the valve even with homes and jobs', () => {
  assert.equal(migrationInflow({ unitsFree: 500, jobsFree: 500, population: 10_000, unemployment: 0.2 }), 0);
});

test('the inflow never exceeds the homes and jobs that exist, nor a small share of the population', () => {
  for (const units of [1, 3, 17, 400, 90_000]) {
    for (const jobs of [1, 2, 9, 300, 90_000]) {
      for (const pop of [50, 800, 10_000, 120_000]) {
        const n = migrationInflow({ unitsFree: units, jobsFree: jobs, population: pop, unemployment: 0.01 });
        assert.ok(n <= Math.min(units, jobs), `inflow ${n} exceeded min(${units}, ${jobs})`);
        assert.ok(n <= Math.max(1, Math.floor(pop * 0.002)), `inflow ${n} is not a small share of ${pop}`);
      }
    }
  }
});

test('a city flooded with vacant homes does not explode', () => {
  const w = new World(defaultConfig({ seed: 3, pop: 800, years: 1, grid: 6, verbose: false }));
  for (let k = 0; k < 400; k++) buildHome(w, HOME.HOUSE, (w.rng.float() * w.nodeCount) | 0);
  w.rebuildLists();
  const before = w.population;
  for (let d = 0; d < 120; d++) w.stepDay();
  // Migration is at most 0,2%/month; even with 400 extra empty homes the city
  // must stay near its size instead of compounding (the old failure mode).
  assert.ok(
    w.population < before * 1.25,
    `population grew from ${before} to ${w.population} in 120 days with 400 empty homes`,
  );
});
