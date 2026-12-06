import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';

interface Logged {
  day: number;
  kind: string;
  a: number;
  b: number;
}

/** Runs 90 days applying a scripted intervention at fixed days. */
function scriptedRun(log: Logged[], apply: boolean): World {
  const w = new World(defaultConfig({ seed: 5, pop: 800, grid: 6, verbose: false }));
  const script: Array<{ day: number; kind: string; a: number }> = [
    { day: 10, kind: 'closeStreet', a: 12 },
    { day: 25, kind: 'taxResLow', a: 90 },
    { day: 40, kind: 'openStreet', a: 12 },
  ];
  for (let d = 0; d < 90; d++) {
    // Interventions happen at the start of the day, before it runs.
    for (const s of script) {
      if (s.day !== d) continue;
      if (apply) {
        const ok = w.applyIntervention(s.kind, s.a);
        assert.ok(ok, `intervention ${s.kind} was rejected`);
        log.push({ day: w.day, kind: s.kind, a: s.a, b: 0 });
      }
    }
    w.stepDay();
  }
  return w;
}

test('a session is reproducible from its seed and intervention log', () => {
  const log: Logged[] = [];
  const original = scriptedRun(log, true);
  assert.equal(log.length, 3, 'the script did not run all interventions');
  const reference = original.stateHash();

  // Replay from scratch: same seed, same log, applied on the same days.
  const w = new World(defaultConfig({ seed: 5, pop: 800, grid: 6, verbose: false }));
  for (let d = 0; d < 90; d++) {
    for (const entry of log) {
      if (entry.day !== d) continue;
      assert.ok(w.applyIntervention(entry.kind, entry.a, entry.b), 'replay rejected an intervention');
    }
    w.stepDay();
  }
  assert.equal(w.stateHash(), reference, 'the replay diverged from the original session');
});

test('interventions actually change the outcome', () => {
  const log: Logged[] = [];
  const withInterventions = scriptedRun(log, true).stateHash();
  const without = scriptedRun([], false).stateHash();
  assert.notEqual(withInterventions, without, 'the interventions had no consequence');
});
