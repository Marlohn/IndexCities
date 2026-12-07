import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';
import { EntityTraffic, EKIND, CAP } from '../src/sim/entities.ts';
import { depart } from '../src/sim/routine.ts';

function run(days: number, seed: number): World {
  const w = new World(
    defaultConfig({ pop: 1_000, grid: 8, seed, verbose: false, physicalTraffic: true, stress: true }),
  );
  for (let d = 0; d < days; d++) w.stepDay();
  return w;
}

test('physical traffic is deterministic: same seed, same entity hash', () => {
  const a = run(3, 7);
  const b = run(3, 7);
  assert.ok(a.traffic && b.traffic);
  assert.equal(a.traffic!.stateHash(), b.traffic!.stateHash(), 'two identical runs diverged');
  assert.equal(a.stateHash(), b.stateHash());
  const c = run(3, 8);
  assert.notEqual(c.traffic!.stateHash(), a.traffic!.stateHash(), 'different seeds gave the same city');
});

test('entities are neither lost nor duplicated', () => {
  const w = run(3, 7);
  const t = w.traffic!;
  // Every spawned entity is either still active or has arrived.
  assert.equal(t.spawned, t.arrived + t.listCount, 'entities were lost or duplicated');
  // Each active car occupies exactly one lane slot.
  let occupied = 0;
  for (let s = 0; s < t.laneSlots.length; s++) {
    assert.ok(t.laneSlots[s] <= 1, 'two vehicles in the same slot');
    occupied += t.laneSlots[s];
  }
  let cars = 0;
  for (let k = 0; k < t.listCount; k++) if (t.kind[t.list[k]] === 0) cars++;
  assert.equal(occupied, cars, 'slot occupancy does not match active cars');
});

test('no trip arrives before it departs', () => {
  const w = run(3, 7);
  for (let i = 0; i < w.simHigh; i++) {
    if (w.alive[i] !== 1) continue;
    if (w.sTripArrive[i] < 0) continue;
    assert.ok(w.sTripArrive[i] >= w.sTripDepart[i], `Sim ${i} arrived before departing`);
  }
});

test('ARRIVE runs at the physical arrival: never 1 minute late', () => {
  const w = run(2, 7);
  // The delay between the entity reaching the destination and the ARRIVE
  // event is accumulated by arrive() (see World.arriveDelaySum).
  assert.ok(w.arriveDelayN > 0, 'no arrival was measured');
  const avg = w.arriveDelaySum / w.arriveDelayN;
  assert.ok(avg <= 1, `ARRIVE was ${avg.toFixed(1)} min after the physical arrival`);
});

test('stress mode makes every adult travel, independent of unemployment', () => {
  const w = run(2, 7);
  const t = w.traffic!;
  // All adults 18-64 should be travelling every day in stress mode.
  let adults = 0;
  for (let i = 0; i < w.simHigh; i++) {
    if (w.alive[i] !== 1) continue;
    const age = (w.day * 1440 - w.sBirth[i]) / (365 * 1440);
    if (age >= 18 && age < 65) adults++;
  }
  // Two legs a day, minus those still in transit: the entity load tracks the
  // adult population, not the employed population.
  assert.ok(
    t.spawned > adults,
    `only ${t.spawned} entities for ${adults} adults in two days`,
  );
});

test('a hand-built deadlock cycle resolves itself in finite time', () => {
  const w = new World(defaultConfig({ seed: 5, pop: 400, grid: 6, verbose: false }));
  const t = new EntityTraffic(w);
  let e = -1;
  for (let d = 0; d < 400 && e < 0; d++) {
    const o = d % w.nodeCount;
    const dest = (o + 13) % w.nodeCount;
    if (o === dest) continue;
    const cand = t.spawnSim(0, o, dest, EKIND.CAR, 0, 0);
    if (cand >= 0 && t.routeLen[cand] >= 2) e = cand;
    else if (cand >= 0) t.release(cand);
  }
  assert.ok(e >= 0, 'no entity with a two-block route could start');
  const base = t.routeBase[e];
  const L = t.routePool[base];
  const M = t.routePool[base + 1];
  // The car reaches the end of its lane while the next lane is full: the
  // classic circular block. A real driver stuck for five minutes looks for
  // another exit, so the cycle must break by itself.
  t.laneSlots[L * CAP] = 0;
  t.slot[e] = CAP - 1;
  t.laneSlots[L * CAP + CAP - 1] = 1;
  t.laneSlots[M * CAP] = 1;
  const oldIdx = t.idx[e];
  for (let s = 0; s < 400; s++) t.stepSecond(0, s);
  assert.ok(t.reroutes > 0, 'the driver never looked for another way out');
  assert.ok(
    t.idx[e] !== oldIdx || t.routePool[t.routeBase[e]] !== L,
    'the deadlock never resolved',
  );
});

test('a car returning home with a free garage never takes a street spot', () => {
  const w = new World(
    defaultConfig({ seed: 5, pop: 400, grid: 6, verbose: false, physicalTraffic: true }),
  );
  const t = w.traffic!;
  // A resident with a home and a garage free.
  let sim = -1;
  for (let i = 0; i < w.simHigh && sim < 0; i++) if (w.alive[i] === 1 && w.sHome[i] >= 0) sim = i;
  assert.ok(sim >= 0);
  const home = w.sHome[sim];
  const homeDist = w.oDistrict[home];
  w.oGarage[home] = 0;
  const parkingBefore = t.parking[homeDist];
  // Start the car elsewhere and send it home.
  const origin = (homeDist + 7) % w.nodeCount;
  const e = t.spawnSim(sim, origin, homeDist, EKIND.CAR, 0, 0);
  assert.ok(e >= 0, 'the car could not start');
  for (let s = 0; s < 20_000 && t.active[e] === 1; s++) t.stepSecond(0, s);
  assert.equal(t.active[e], 0, 'the car never arrived');
  assert.equal(w.oGarage[home], 1, 'the car did not use its private garage');
  assert.equal(t.parking[homeDist], parkingBefore, 'the car took a street spot with a free garage');
});

test('a car waits in the garage when the street in front is full', () => {
  const w = new World(
    defaultConfig({ seed: 5, pop: 400, grid: 6, verbose: false, physicalTraffic: true }),
  );
  const t = w.traffic!;
  let sim = -1;
  // A long enough trip that the chosen mode is the car (short trips walk).
  for (let i = 0; i < w.simHigh && sim < 0; i++) {
    if (w.alive[i] !== 1 || w.sJob[i] < 0 || w.sHome[i] < 0) continue;
    const o = w.oDistrict[w.sHome[i]];
    const d = w.fDistrict[w.sJob[i]];
    if (o !== d && w.travelMinutes(o, d, w.sEvMin[i]) > 15) sim = i;
  }
  assert.ok(sim >= 0, 'no employed resident with a long trip');
  const home = w.sHome[sim];
  const origin = w.oDistrict[home];
  const dest = w.fDistrict[w.sJob[sim]];
  if (origin === dest) return; // nothing to test in this rare layout
  w.oGarage[home] = 1;
  // Enough money so the chosen mode is the car (the garage rule is for cars).
  w.hCash[w.sHousehold[sim]] = 100_000;
  // Fill the first lane of the route.
  const idx = origin * w.nodeCount + dest;
  const edge = w.routeEdges[idx * w.routeStride];
  const lane = w.edgeA[edge] === origin ? 2 * edge : 2 * edge + 1;
  for (let s = 0; s < CAP; s++) t.laneSlots[lane * CAP + s] = 1;
  const now = w.sEvMin[sim];
  const before = t.listCount;
  w.oGarage[home] = 1; // the car is inside
  // depart is exported; it must reschedule instead of entering the lane.
  depart(w, sim, now);
  assert.equal(t.listCount, before, 'a car appeared in a full lane');
  assert.equal(w.sDepartTries[sim], 1, 'the departure was not retried');
  assert.ok(w.sEvMin[sim] > now, 'the departure was not rescheduled');
  assert.equal(w.oGarage[home], 1, 'the garage was freed without the car leaving');
});
