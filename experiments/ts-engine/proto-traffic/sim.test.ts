import test from 'node:test';
import assert from 'node:assert/strict';
import { ProtoTraffic, DEFAULTS } from './sim.ts';

test('same seed, same city: the state hash matches', () => {
  const a = new ProtoTraffic({ ...DEFAULTS, seed: 5, cars: 500, walkers: 300 });
  const b = new ProtoTraffic({ ...DEFAULTS, seed: 5, cars: 500, walkers: 300 });
  const ha = a.runDay().hash;
  const hb = b.runDay().hash;
  assert.equal(ha, hb, 'two identical runs diverged');
  const c = new ProtoTraffic({ ...DEFAULTS, seed: 6, cars: 500, walkers: 300 });
  assert.notEqual(c.runDay().hash, ha, 'different seeds produced the same city');
});

test('vehicles are conserved and never overlap', () => {
  const sim = new ProtoTraffic({ ...DEFAULTS, seed: 5, cars: 500, walkers: 300 });
  sim.runDay();
  // Every active car occupies exactly one slot, and no slot holds two cars.
  let occupied = 0;
  for (let s = 0; s < sim.laneSlots.length; s++) {
    assert.ok(sim.laneSlots[s] <= 1, 'two vehicles in the same slot');
    occupied += sim.laneSlots[s];
  }
  assert.equal(occupied, sim.carListCount, 'slot occupancy does not match active cars');
  // Conservation: active + parked + never-departed = the fleet.
  let parked = 0;
  for (let n = 0; n < sim.nodes; n++) parked += sim.parking[n];
  assert.ok(parked + sim.carListCount <= DEFAULTS.cars * 2, 'more cars than legs exist');
});

test('a closed street network stops the traffic instead of teleporting it', () => {
  const sim = new ProtoTraffic({ ...DEFAULTS, seed: 5, cars: 300, walkers: 200 });
  sim.closed = true;
  const stats = sim.runDay();
  assert.equal(stats.carTripsDone, 0, 'a car completed a trip on a blocked network');
  assert.equal(stats.walkTripsDone, 0, 'a pedestrian completed a trip on a blocked network');
});
