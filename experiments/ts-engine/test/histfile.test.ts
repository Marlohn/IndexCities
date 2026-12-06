import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { World, defaultConfig } from '../src/sim/world.ts';
import { saveHistory, loadHistory } from '../src/core/histfile.ts';

function smallCity(): World {
  const w = new World(defaultConfig({ seed: 3, pop: 500, grid: 6, verbose: false }));
  for (let d = 0; d < 40; d++) w.stepDay();
  return w;
}

test('the chronicle round-trips to disk losslessly and in order', () => {
  const w = smallCity();
  const dir = mkdtempSync(join(tmpdir(), 'indexcities-'));
  const path = join(dir, 'history.bin');
  const saved = saveHistory(w.hist, path);
  assert.equal(saved.records, w.hist.n);
  const loaded = loadHistory(path);
  assert.equal(loaded.count, w.hist.n);
  for (let k = 0; k < loaded.count; k++) {
    assert.equal(loaded.minute[k], w.hist.minute[k], `minute differs at ${k}`);
    assert.equal(loaded.code[k], w.hist.code[k], `code differs at ${k}`);
    assert.equal(loaded.a[k], w.hist.a[k], `a differs at ${k}`);
    assert.equal(loaded.b[k], w.hist.b[k], `b differs at ${k}`);
    assert.equal(loaded.c[k], w.hist.c[k], `c differs at ${k}`);
  }
});

test('a truncated or corrupted history file is rejected', () => {
  const w = smallCity();
  const dir = mkdtempSync(join(tmpdir(), 'indexcities-'));
  const path = join(dir, 'history.bin');
  saveHistory(w.hist, path);
  const full = readFileSync(path);
  // Truncated by one record.
  writeFileSync(path, full.subarray(0, full.length - 5));
  assert.throws(() => loadHistory(path), /truncated|padded/);
  // Wrong magic.
  const bad = Buffer.from(full);
  bad.writeUInt32LE(0, 0);
  writeFileSync(path, bad);
  assert.throws(() => loadHistory(path), /not an IndexCities history/);
});
