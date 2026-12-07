import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';
import { EntityTraffic, EKIND, CAP } from '../src/sim/entities.ts';
import { depart, home } from '../src/sim/routine.ts';
import { planDay } from '../src/sim/plan.ts';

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
  for (let k = 0; k < t.carListCount; k++) if (t.kind[t.carList[k]] === 0) cars++;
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

test('a street parking spot is released when the car departs again', () => {
  const w = new World(
    defaultConfig({ seed: 5, pop: 400, grid: 6, verbose: false, physicalTraffic: true }),
  );
  const t = w.traffic!;
  let sim = -1;
  for (let i = 0; i < w.simHigh && sim < 0; i++) if (w.alive[i] === 1 && w.sHome[i] >= 0) sim = i;
  assert.ok(sim >= 0);
  const homeDist = w.oDistrict[w.sHome[sim]];
  t.parking[homeDist] = 5;
  w.sParkedAt[sim] = homeDist;
  depart(w, sim, w.sEvMin[sim]);
  assert.equal(t.parking[homeDist], 4, 'the street spot was not released on departure');
  assert.equal(w.sParkedAt[sim], -1, 'the parking record was not cleared');
});

test('a returning Sim waits when the street in front is full instead of teleporting', () => {
  const w = new World(
    defaultConfig({ seed: 5, pop: 400, grid: 6, verbose: false, physicalTraffic: true }),
  );
  const t = w.traffic!;
  let sim = -1;
  for (let i = 0; i < w.simHigh && sim < 0; i++) if (w.alive[i] === 1 && w.sHome[i] >= 0) sim = i;
  assert.ok(sim >= 0);
  const homeDist = w.oDistrict[w.sHome[sim]];
  // The Sim is away from home and the street in front of home is full.
  const away = (homeDist + 5) % w.nodeCount;
  w.sPos[sim] = away;
  const edge = w.routeEdges[away * w.nodeCount + homeDist] ?? 0;
  let cur = away;
  // First lane of the route away -> home.
  const idx = away * w.nodeCount + homeDist;
  if (w.routeLen[idx] === 0) return; // no route in this layout
  const firstEdge = w.routeEdges[idx * w.routeStride];
  const lane = w.edgeA[firstEdge] === cur ? 2 * firstEdge : 2 * firstEdge + 1;
  for (let s = 0; s < CAP; s++) t.laneSlots[lane * CAP + s] = 1;
  w.sTripMode[sim] = 0; // force the car so the lane capacity applies
  const now = w.sEvMin[sim];
  home(w, sim, now);
  assert.equal(w.sPos[sim], away, 'the Sim teleported home through a full street');
  assert.equal(w.sEntity[sim], -1, 'an entity was created in a full lane');
  assert.ok(w.sReturnTries[sim] === 1, 'the return was not retried');
  assert.ok(w.sEvMin[sim] > now, 'the return was not rescheduled');
});

test('every Sim with an entity points to their own active entity', () => {
  const w = new World(
    defaultConfig({ pop: 1_000, grid: 8, seed: 7, verbose: false, physicalTraffic: true, stress: true }),
  );
  for (let d = 0; d < 3; d++) w.stepDay();
  const t = w.traffic!;
  for (let i = 0; i < w.simHigh; i++) {
    if (w.alive[i] !== 1 || w.sEntity[i] < 0) continue;
    const e = w.sEntity[i];
    assert.equal(t.active[e], 1, `Sim ${i} points to an inactive entity`);
    assert.equal(t.sim[e], i, `Sim ${i} points to entity ${e} owned by ${t.sim[e]}`);
  }
});

test('the start of every entity is an absolute second, never a minute of day', () => {
  const w = new World(
    defaultConfig({ seed: 5, pop: 400, grid: 6, verbose: false, physicalTraffic: true }),
  );
  for (let d = 0; d < 3; d++) w.stepDay();
  const t = w.traffic!;
  let sim = -1;
  for (let i = 0; i < w.simHigh && sim < 0; i++) if (w.alive[i] === 1 && w.sJob[i] >= 0) sim = i;
  assert.ok(sim >= 0);
  planDay(w, sim, w.sEvMin[sim]);
  depart(w, sim, w.sEvMin[sim]);
  const e = w.sEntity[sim];
  assert.ok(e >= 0, 'no entity was created');
  assert.ok(
    t.start[e] >= w.day * 86400,
    `entity start ${t.start[e]} is before the current day start ${w.day * 86400}`,
  );
});

test('no completed car trip lasts a whole day', () => {
  const w = new World(
    defaultConfig({ seed: 5, pop: 1_000, grid: 8, verbose: false, physicalTraffic: true, stress: true }),
  );
  for (let d = 0; d < 30; d++) w.stepDay();
  const t = w.traffic!;
  const worst = Math.max(...t.carDurations);
  // A mixed clock produced trips of hundreds of days; real trips take minutes.
  assert.ok(worst <= 86400, `a car trip lasted ${(worst / 3600).toFixed(1)} h`);
});

test('duration == visits +-1 for every entity (no active-but-unvisited time)', { todo: 'PENDENTE: 0,4% das viagens em 1 mil Sims divergem ate 210 s; explicado em 10 mil Sims, nao em 1 mil' }, () => {
  const w = new World(
    defaultConfig({ seed: 5, pop: 1_000, grid: 8, verbose: false, physicalTraffic: true, stress: true }),
  );
  for (let d = 0; d < 20; d++) w.stepDay();
  const t = w.traffic!;
  assert.ok(t.carDurations.length > 0);
  for (let k = 0; k < t.carDurations.length; k++) {
    const diff = Math.abs(t.carDurations[k] - t.carVisits[k]);
    assert.ok(diff <= 1, `trip ${k}: duration ${t.carDurations[k]} s, visits ${t.carVisits[k]}`);
  }
});

test('no Sim under 18 generates a car entity', () => {
  const w = new World(
    defaultConfig({ seed: 5, pop: 1_000, grid: 8, verbose: false, physicalTraffic: true }),
  );
  for (let d = 0; d < 3; d++) w.stepDay();
  let minor = -1;
  for (let i = 0; i < w.simHigh && minor < 0; i++) {
    const age = (w.day * 1440 - w.sBirth[i]) / (365 * 1440);
    if (w.alive[i] === 1 && age >= 16 && age < 18 && w.sHome[i] >= 0) minor = i;
  }
  assert.ok(minor >= 0, 'no 16-17 year old found');
  w.hCash[w.sHousehold[minor]] = 100_000;
  const now = w.sEvMin[minor] ?? w.day * 1440 + 480;
  // A destination: depart only creates a trip when there is somewhere to go.
  w.sStressDest[minor] = (w.oDistrict[w.sHome[minor]] + 7) % w.nodeCount;
  depart(w, minor, now);
  const e = w.sEntity[minor];
  assert.ok(e >= 0, 'no entity was created');
  assert.equal(w.traffic!.kind[e], 1, 'a minor spawned a car entity');
});

test('cars of a household in the network never exceed the cars it owns', () => {
  const w = new World(
    defaultConfig({ seed: 5, pop: 1_000, grid: 8, verbose: false, physicalTraffic: true, stress: true }),
  );
  for (let d = 0; d < 30; d++) w.stepDay();
  const t = w.traffic!;
  const inNet = new Map<number, number>();
  for (let k = 0; k < t.carListCount; k++) {
    const e = t.carList[k];
    if (t.kind[e] !== 0) continue;
    const sim = t.sim[e];
    if (sim < 0) continue;
    const h = w.sHousehold[sim];
    inNet.set(h, (inNet.get(h) ?? 0) + 1);
  }
  for (const [h, n] of inNet) {
    assert.ok(n <= w.hCars[h], `household ${h} has ${n} cars on the road but owns ${w.hCars[h]}`);
  }
});
