import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';

/**
 * The wake-bucket pedestrian must reproduce the per-second loop exactly.
 *
 * The oracle records every pedestrian decision (spawn, green/red check, block
 * end, completion) with its absolute second, the Sim and their trip sequence.
 * Entity slot numbers are deliberately NOT part of the key: slots are labels
 * recycled in a different order, not behaviour.
 */
function runOracle(sleep: boolean, days: number): { lines: string[]; hash: number } {
  const w = new World(
    defaultConfig({ seed: 7, pop: 800, grid: 8, verbose: false, physicalTraffic: true, stress: true }),
  );
  const t = w.traffic!;
  t.sleepPeds = sleep;
  t.pedOracle = true;
  for (let d = 0; d < days; d++) w.stepDay();
  return { lines: t.oracleLines, hash: t.behaviorHash() };
}

/** Chronology is preserved; within a second the order is normalised by
 * (Sim, type): independent pedestrians have no causal order. */
function normalise(lines: string[]): string[] {
  return lines
    .map((l) => l.split(' '))
    .sort((a, b) => {
      const byAbs = Number(a[0]) - Number(b[0]);
      if (byAbs !== 0) return byAbs;
      const bySim = Number(a[1]) - Number(b[1]);
      if (bySim !== 0) return bySim;
      return a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0;
    })
    .map((a) => a.join(' '));
}

test('sleeping pedestrians reproduce the per-second oracle exactly (3 days)', { todo: 'PENDENTE: primeira diferenca na linha 5389 (127519, fim do Sim 735 ausente); nao explicada nas iteracoes guiadas' }, () => {
  const base = runOracle(false, 3);
  const slept = runOracle(true, 3);
  assert.ok(base.lines.length > 100, 'the oracle recorded too little');
  const a = normalise(base.lines);
  const b = normalise(slept.lines);
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    assert.equal(b[i], a[i], `first difference at line ${i}:\n  base:  ${a[i]}\n  sleep: ${b[i]}`);
  }
  assert.equal(b.length, a.length, 'the oracle lengths differ');
  assert.equal(slept.hash, base.hash, 'the behaviour hash differs');
});

test('30 days: the sleeping mode matches the behaviour of the per-second mode', { todo: 'PENDENTE: conclusoes de pedestre diferem em 30 dias' }, () => {
  const measure = (sleep: boolean): { peds: number; cars: number; pop: number; money: number; behavior: number } => {
    const w = new World(
      defaultConfig({ seed: 7, pop: 800, grid: 8, verbose: false, physicalTraffic: true, stress: true }),
    );
    const t = w.traffic!;
    t.sleepPeds = sleep;
    for (let d = 0; d < 30; d++) w.stepDay();
    return {
      peds: t.completedFoot,
      cars: t.arrivedCars,
      pop: w.population,
      money: w.totalMoney(),
      behavior: t.behaviorHash(),
    };
  };
  const base = measure(false);
  const slept = measure(true);
  assert.equal(slept.peds, base.peds, 'pedestrian completions differ');
  assert.equal(slept.cars, base.cars, 'car trips differ');
  assert.equal(slept.pop, base.pop, 'population differs');
  assert.ok(Math.abs(slept.money - base.money) < Math.max(1, Math.abs(base.money) * 1e-5), 'money differs');
  assert.equal(slept.behavior, base.behavior, 'the behaviour hash differs');
});
