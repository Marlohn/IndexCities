import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig, gridForPopulation } from '../src/sim/world.ts';
import { takeTrip, settleTraffic } from '../src/sim/traffic.ts';

test('the road grid grows with the population but keeps the 10k benchmark fixed', () => {
  // 10k must stay on the original 10x10 lattice: every published benchmark
  // was measured there.
  assert.equal(gridForPopulation(10_000), 10);
  assert.equal(gridForPopulation(5_000), 8, 'small cities are clamped to the minimum');
  assert.ok(gridForPopulation(20_000) > 10, '20k needs a larger network');
  assert.ok(gridForPopulation(50_000) > gridForPopulation(20_000));
  assert.equal(gridForPopulation(1_000_000), 20, 'the route cache is capped');
});

test('every cached route actually connects its origin to its destination', () => {
  const w = new World(defaultConfig({ seed: 9, pop: 400, years: 1, grid: 8, verbose: false }));
  const n = w.nodeCount;
  for (let o = 0; o < n; o++) {
    for (let d = 0; d < n; d += 7) {
      if (o === d) continue;
      const idx = o * n + d;
      const len = w.routeLen[idx];
      assert.ok(len > 0, `no route from ${o} to ${d}`);
      assert.ok(len <= w.routeStride, 'route overflows the stride');
      const base = idx * w.routeStride;
      let cur = o;
      for (let k = 0; k < len; k++) {
        const e = w.routeEdges[base + k];
        if (w.edgeA[e] === cur) cur = w.edgeB[e];
        else if (w.edgeB[e] === cur) cur = w.edgeA[e];
        else assert.fail(`route ${o}->${d} breaks at edge ${e}`);
      }
      assert.equal(cur, d, `route ${o}->${d} ends at ${cur}`);
    }
  }
});

test('taking a trip loads the network and returns a positive travel time', () => {
  const w = new World(defaultConfig({ seed: 9, pop: 400, years: 1, grid: 8, verbose: false }));
  const before = w.tripsToday;
  const t = takeTrip(w, 0, w.nodeCount - 1, 8 * 60);
  assert.ok(t > 0);
  assert.equal(w.tripsToday, before + 1);
  let loaded = 0;
  for (let s = 0; s < w.flow.length; s++) loaded += w.flow[s];
  assert.ok(loaded > 0, 'the trip did not add any load to the network');
});

test('congestion feedback slows an edge down and clears the daily flow', () => {
  const w = new World(defaultConfig({ seed: 9, pop: 400, years: 1, grid: 8, verbose: false }));
  const e = 0;
  const free = w.edgeFree[e];
  const cap = w.edgeCap[e];
  for (let k = 0; k < Math.round(cap * 2); k++) w.flow[e * 2] += 1;
  settleTraffic(w);
  assert.ok(w.edgeTime[e * 2] > free, 'a heavily loaded edge did not become slower');
  assert.equal(w.flow[e * 2], 0, 'flow was not cleared after settling');
  assert.ok(Number.isFinite(w.congestionIndex) && w.congestionIndex >= 1);
});
