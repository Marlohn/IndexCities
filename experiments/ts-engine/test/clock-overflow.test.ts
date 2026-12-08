import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';
import { MIN_PER_DAY } from '../src/sim/constants.ts';

/**
 * Absolute seconds overflowed Int32 after ~68 years (2^31 s = day 24,855): the
 * tests start at day 24,860, already past the limit. They move the whole world
 * clock forward by shifting every absolute time it stores, so ages and
 * intervals stay the same and only the absolute seconds cross the limit.
 */
function skipDays(w: World, days: number): void {
  const dm = days * MIN_PER_DAY;
  for (let i = 0; i < w.simHigh; i++) {
    if (w.alive[i] !== 1) continue;
    // Birth can be negative (born before the simulation start): always shift.
    w.sBirth[i] += dm;
    for (const a of [
      w.sJobSince,
      w.sNeedUpd,
      w.sEvMin,
      w.sNextWake,
      w.sArriveMinute,
      w.sTripDepart,
      w.sTripArrive,
      w.sTripBack,
      w.sShiftStart,
      w.sShiftEnd,
    ]) {
      if (a[i] >= 0) a[i] += dm;
    }
  }
  for (let h = 0; h < w.hHigh; h++) {
    if (w.hAlive[h] !== 1) continue;
    w.hFounded[h] += dm;
    if (w.hEvMin[h] >= 0) w.hEvMin[h] += dm;
  }
  for (let f = 0; f < w.fHigh; f++) if (w.fAlive[f] === 1) w.fFounded[f] += dm;
  for (let o = 0; o < w.oHigh; o++) if (w.oAlive[o] === 1 && w.oBuilt[o] >= 0) w.oBuilt[o] += days;
  for (let s = 0; s < w.shipArrive.length; s++) if (w.shipArrive[s] > 0) w.shipArrive[s] += dm;
  const heap = w.heap;
  for (let k = 0; k < heap.size; k++) heap.t[k] += dm;
  w.day += days;
}

const START_DAY = 24_860;

function run(sleep: boolean) {
  const w = new World(
    defaultConfig({ seed: 7, pop: 800, grid: 8, verbose: false, physicalTraffic: true, stress: true }),
  );
  skipDays(w, START_DAY);
  const t = w.traffic!;
  t.sleepPeds = sleep;
  t.pedOracle = true;
  for (let d = 0; d < 3; d++) w.stepDay();
  return t;
}

test('3 days at day 24,860: normal trip durations, no Int32 second overflow', () => {
  const t = run(false);
  assert.ok(t.carDurations.length > 100, 'too few car trips');
  let maxDur = 0;
  for (const d of t.carDurations) if (d > maxDur) maxDur = d;
  assert.ok(maxDur < 86400, `longest car trip ${maxDur} s (overflowed seconds?)`);
  let maxStart = 0;
  for (const s of t.carStarts) if (s > maxStart) maxStart = s;
  assert.ok(maxStart > 2_140_000_000, `entity starts stayed below the Int32 limit (${maxStart})`);
  assert.ok(maxStart < 2_160_000_000, `entity start out of the expected range (${maxStart})`);
});

test('3 days at day 24,860: sleeping pedestrians give the same oracle set', () => {
  const base = new Set(run(false).oracleLines);
  const slept = new Set(run(true).oracleLines);
  const onlyBase = [...base].filter((l) => !slept.has(l));
  const onlySleep = [...slept].filter((l) => !base.has(l));
  assert.equal(
    onlyBase.length + onlySleep.length,
    0,
    `only base: ${onlyBase.slice(0, 3).join(' / ')} | only sleep: ${onlySleep.slice(0, 3).join(' / ')}`,
  );
});
