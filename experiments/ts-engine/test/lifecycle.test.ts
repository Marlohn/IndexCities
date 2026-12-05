import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';
import { EV } from '../src/core/hist.ts';
import { fullName } from '../src/sim/names.ts';

test('a small city lives: births, deaths, jobs, growth and a chronicle', () => {
  const w = new World(defaultConfig({ seed: 5, pop: 1_200, years: 8, grid: 8, verbose: false }));
  w.runYears(8);

  const y = w.yearly;
  const births = y.reduce((a, r) => a + r.births, 0);
  const deaths = y.reduce((a, r) => a + r.deaths, 0);
  const hires = y.reduce((a, r) => a + r.hires, 0);
  const marriages = y.reduce((a, r) => a + r.marriages, 0);

  assert.ok(births > 0, 'no births in eight years');
  assert.ok(deaths > 0, 'no deaths in eight years');
  assert.ok(hires > 0, 'no hires in eight years');
  assert.ok(marriages > 0, 'no marriages in eight years');
  assert.ok(w.population > 1_000, `population shrank too much: ${w.population}`);
  assert.ok(w.employed > 0, 'nobody is employed');
  assert.ok(w.yearly.every((r) => r.gdp > 0), 'the economy produced no output');
  assert.ok(w.yearly.every((r) => r.avgHappiness >= 0 && r.avgHappiness <= 100));
  assert.ok(w.hist.count(EV.BIRTH) > 0);
  assert.ok(w.hist.count(EV.DEATH) > 0);
  assert.ok(w.hist.count(EV.HIRED) > 0);

  // Individual identity: every name is derivable from the stable id alone.
  const firstAlive = w.aliveSims[0];
  assert.ok(firstAlive >= 0);
  const name = fullName(w.sId[firstAlive], w.sSex[firstAlive]);
  assert.match(name, /^\S+ \S+$/);
  assert.equal(name, fullName(w.sId[firstAlive], w.sSex[firstAlive]));

  // Every resident past retirement age receives a pension. Before this rule,
  // only Sims who retired *from a job* had one: 96% of the 65+ population had
  // zero income and cycled through debt and eviction.
  const now = w.day * 1440;
  for (let i = 0; i < w.simHigh; i++) {
    if (w.alive[i] !== 1) continue;
    const age = (now - w.sBirth[i]) / (365 * 1440);
    if (age >= 66 && w.sPension[i] <= 0) {
      assert.fail(`Sim ${w.sId[i]} is ${age.toFixed(1)} years old with no pension`);
    }
  }
});
