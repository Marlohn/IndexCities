import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig, gridForPopulation } from '../src/sim/world.ts';
import { takeTrip, settleTraffic, rebuildRoutes } from '../src/sim/traffic.ts';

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
  // Slot layout: edge*4 + peak*2 + direction.
  for (let k = 0; k < Math.round(cap * 2); k++) w.flow[e * 4] += 1;
  settleTraffic(w);
  assert.ok(w.edgeTime[e * 4] > free, 'a heavily loaded edge did not become slower');
  assert.equal(w.flow[e * 4], 0, 'flow was not cleared after settling');
  assert.ok(Number.isFinite(w.congestionIndex) && w.congestionIndex >= 1);
});

test('a 1+1 street queues per direction: a jammed way does not slow the opposite one', () => {
  const w = new World(defaultConfig({ seed: 9, pop: 400, years: 1, grid: 8, verbose: false }));
  const e = 3;
  const free = w.edgeFree[e];
  const cap = w.edgeCap[e];
  // Saturate only A->B in the morning peak; B->A stays empty.
  for (let k = 0; k < Math.round(cap * 2); k++) w.flow[e * 4] += 1;
  settleTraffic(w);
  assert.ok(w.edgeTime[e * 4] > free * 1.5, 'the loaded direction did not queue');
  assert.equal(w.edgeTime[e * 4 + 1], free, 'the empty direction inherited the other queue');
});

test('a closed street carries no load in either direction', () => {
  const w = new World(defaultConfig({ seed: 9, pop: 400, years: 1, grid: 8, verbose: false }));
  const e = 0;
  const a = w.edgeA[e];
  const b = w.edgeB[e];
  // Isolate the street: every other edge closed, so the only path is this one.
  w.edgeClosed.fill(1);
  w.edgeClosed[e] = 0;
  rebuildRoutes(w);
  const t = takeTrip(w, a, b, 8 * 60, 0);
  assert.ok(t > 0, 'the only open street should carry the trip');
  const loaded = w.flow[e * 4] + w.flow[e * 4 + 1] + w.flow[e * 4 + 2] + w.flow[e * 4 + 3];
  assert.ok(loaded > 0, 'the open street received no load');
  // Close it: the trip must fail instead of using the street.
  w.edgeClosed[e] = 1;
  rebuildRoutes(w);
  assert.equal(takeTrip(w, a, b, 8 * 60, 0), -1, 'a closed street must not carry a trip');
  assert.equal(w.flow[e * 4] + w.flow[e * 4 + 1] + w.flow[e * 4 + 2] + w.flow[e * 4 + 3], loaded);
});
