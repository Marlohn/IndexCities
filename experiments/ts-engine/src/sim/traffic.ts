import type { World } from './world.ts';
import { hash32 } from '../core/rng.ts';

/**
 * Congestion-aware road network.
 *
 * The city is a `grid x grid` lattice of intersections. Every commute, school
 * run, shopping trip or social visit is an individual trip that is routed over
 * the network and adds one vehicle to each edge of its route. Edge travel time
 * then follows a BPR (Bureau of Public Roads) volume-delay curve, so congestion
 * is an emergent property of thousands of independent decisions rather than a
 * scripted number.
 *
 * Trips are bucketed into an AM and a PM peak so that the network has a rush
 * hour instead of a flat daily average.
 *
 * Congestion feedback is causal but lagged by one day: Sims plan today with the
 * travel times they learned yesterday, and today's traffic updates tomorrow's
 * times. This mirrors how people actually experience a city and stabilises the
 * day-to-day dynamics (no instantaneous equilibrium feedback loop).
 */

const BPR_A = 0.9;
const BPR_B = 4;
const SMOOTH = 0.2;
const BPR_MAX = 6;
const CONG_SMOOTH = 0.01;

/**
 * Travel modes. Every trip is still routed over the same street network, but
 * the mode changes how much road capacity it consumes and how congestion
 * affects it:
 *
 *  - car: one vehicle per traveller, fully exposed to traffic;
 *  - bus: about a fifth of a vehicle per rider, plus a waiting penalty;
 *  - bike: no vehicle, slightly faster than walking, immune to car queues;
 *  - walk: no vehicle, slowest.
 *
 * Walking and cycling are what make a dense city livable: without them, every
 * resident is a car and the road network saturates as the population grows.
 */
export const MODE = { CAR: 0, BUS: 1, BIKE: 2, WALK: 3, TRUCK: 4 } as const;

/** Vehicles added to an edge per traveller. */
const MODE_LOAD = [1, 0.22, 0, 0, 2.5];
/** Time multiplier over free-flow speed for non-motorised modes. */
const MODE_FACTOR = [1, 1, 1.3, 2.8, 1];
/** Fixed waiting time, in minutes. */
const MODE_WAIT = [0, 4, 0, 0, 0];

/**
 * Modal choice for one trip: short trips are walked, children walk, the
 * elderly take the bus, households without money take the bus, everyone else
 * drives or cycles. Walking and transit do not consume road capacity like a
 * car, which keeps a growing city from turning into a single queue.
 */
export function pickMode(w: World, i: number, hh: number, age: number, est: number): number {
  if (age < 16) return MODE.WALK;
  if (est >= 0 && est <= 8) return MODE.WALK;
  if (age >= 70) return MODE.BUS;
  const cash = hh >= 0 ? w.hCash[hh] : w.sCash[i];
  if (cash < 1_500) return MODE.BUS;
  if (est >= 0 && est <= 15) return MODE.BIKE;
  return MODE.CAR;
}

export function initRoads(w: World): void {
  const G = w.cfg.grid;
  const nodes = G * G;
  w.nodeCount = nodes;

  const ea: number[] = [];
  const eb: number[] = [];
  for (let y = 0; y < G; y++) {
    for (let x = 0; x < G; x++) {
      const id = y * G + x;
      if (x + 1 < G) {
        ea.push(id);
        eb.push(id + 1);
      }
      if (y + 1 < G) {
        ea.push(id);
        eb.push(id + G);
      }
    }
  }
  const E = ea.length;
  w.edgeCount = E;
  w.edgeA = Int32Array.from(ea);
  w.edgeB = Int32Array.from(eb);
  w.edgeClosed = new Uint8Array(E);
  w.edgeCap = new Float32Array(E);
  w.edgeFree = new Float32Array(E);
  w.edgeTime = new Float32Array(E * 4);
  w.edgeCong = new Float32Array(E);
  w.flow = new Float32Array(E * 4);
  w.flowPrev = new Float32Array(E * 4);

  for (let e = 0; e < E; e++) {
    const r = hash32(e * 2654435761 + 7) / 4294967296;
    const r2 = hash32(e * 40503 + 991) / 4294967296;
    // Free-flow time: 3.2..5.2 minutes per block.
    const free = 3.2 + r * 2.0;
    // Capacity per direction per 3-hour peak: 700..1,200 vehicles. The V1
    // street profile is 1+1 (one lane each way), so each direction has this
    // capacity to itself - a jam toward work does not slow the way home.
    w.edgeFree[e] = free;
    w.edgeCap[e] = 700 + r2 * 500;
    w.edgeTime[e * 4] = free;
    w.edgeTime[e * 4 + 1] = free;
    w.edgeTime[e * 4 + 2] = free;
    w.edgeTime[e * 4 + 3] = free;
    w.edgeCong[e] = 0;
  }

  // Compressed adjacency.
  const deg = new Int32Array(nodes);
  for (let e = 0; e < E; e++) {
    deg[w.edgeA[e]]++;
    deg[w.edgeB[e]]++;
  }
  const start = new Int32Array(nodes + 1);
  for (let n = 0; n < nodes; n++) start[n + 1] = start[n] + deg[n];
  const total = start[nodes];
  w.adjStart = start;
  w.adjEdge = new Int32Array(total);
  w.adjTo = new Int32Array(total);
  const cursor = start.slice(0, nodes);
  for (let e = 0; e < E; e++) {
    const a = w.edgeA[e];
    const b = w.edgeB[e];
    w.adjEdge[cursor[a]] = e;
    w.adjTo[cursor[a]] = b;
    cursor[a]++;
    w.adjEdge[cursor[b]] = e;
    w.adjTo[cursor[b]] = a;
    cursor[b]++;
  }

  rebuildRoutes(w);
  w.odEpoch = 1;
  w.flow.fill(0);
}

export function rebuildRoutes(w: World): void {
  const n = w.nodeCount;
  const dist = new Float64Array(n);
  const prevEdge = new Int32Array(n);
  const done = new Uint8Array(n);
  // The lazy Dijkstra can push a node once per incoming edge, so the heap
  // needs more than 4 entries per node on a dense lattice: with 4n it silently
  // overflowed (typed-array writes past the end are dropped) and some nodes
  // stayed unreachable on larger grids.
  const heapCap = 4 * (n + w.edgeCount);
  const heapNode = new Int32Array(heapCap);
  const heapKey = new Float64Array(heapCap);
  const epoch = (w.routeEpoch = (w.routeEpoch + 1) | 0);
  const free = w.edgeFree;
  const cong = w.edgeCong;

  for (let o = 0; o < n; o++) {
    dist.fill(Infinity);
    prevEdge.fill(-1);
    done.fill(0);
    let hs = 0;
    dist[o] = 0;
    heapNode[hs] = o;
    heapKey[hs] = 0;
    hs++;
    while (hs > 0) {
      const u = heapNode[0];
      hs--;
      if (hs > 0) {
        heapNode[0] = heapNode[hs];
        heapKey[0] = heapKey[hs];
        let i = 0;
        for (;;) {
          let c = i * 2 + 1;
          if (c >= hs) break;
          if (c + 1 < hs && heapKey[c + 1] < heapKey[c]) c++;
          if (heapKey[c] >= heapKey[i]) break;
          const tn = heapNode[i];
          const tk = heapKey[i];
          heapNode[i] = heapNode[c];
          heapKey[i] = heapKey[c];
          heapNode[c] = tn;
          heapKey[c] = tk;
          i = c;
        }
      }
      if (done[u]) continue;
      done[u] = 1;
      const du = dist[u];
      for (let k = w.adjStart[u]; k < w.adjStart[u + 1]; k++) {
        const v = w.adjTo[k];
        if (done[v]) continue;
        const e = w.adjEdge[k];
        if (w.edgeClosed[e]) continue;
        const jitter =
          0.78 +
          0.44 * ((Math.imul(e * 7919 + o * 104729, 2654435761) >>> 0) / 4294967296);
        const c = cong[e];
        const nd = du + free[e] * (1 + BPR_A * c * c * c * c) * jitter;
        if (nd < dist[v]) {
          dist[v] = nd;
          prevEdge[v] = e;
          heapNode[hs] = v;
          heapKey[hs] = nd;
          let i = hs++;
          while (i > 0) {
            const p = (i - 1) >> 1;
            if (heapKey[p] <= heapKey[i]) break;
            const tn = heapNode[p];
            const tk = heapKey[p];
            heapNode[p] = heapNode[i];
            heapKey[p] = heapKey[i];
            heapNode[i] = tn;
            heapKey[i] = tk;
            i = p;
          }
        }
      }
    }

    const stride = w.routeStride;
    for (let d = 0; d < n; d++) {
      const idx = o * n + d;
      if (d === o) {
        w.routeLen[idx] = 0;
        continue;
      }
      const base = idx * stride;
      let len = 0;
      let cur = d;
      while (cur !== o && len < stride) {
        const e = prevEdge[cur];
        if (e < 0) break;
        w.routeEdges[base + len] = e;
        len++;
        cur = w.edgeA[e] === cur ? w.edgeB[e] : w.edgeA[e];
      }
      for (let a = 0, b = len - 1; a < b; a++, b--) {
        const tmp = w.routeEdges[base + a];
        w.routeEdges[base + a] = w.routeEdges[base + b];
        w.routeEdges[base + b] = tmp;
      }
      w.routeLen[idx] = len;
    }
  }

  // Invalidate cached travel times.
  w.odStamp.fill(0);
  w.odEpoch = 1;
  w.routeEpoch = epoch;
}


/**
 * Routes one individual trip, returning its travel time in minutes and adding
 * the vehicle to the network load. This is the single hottest traffic function:
 * it is called once per commute leg.
 *
 * The mode only changes the load and the time model; the route itself is the
 * same street path for everyone. Walking and cycling ignore car queues (they
 * use free-flow speed), which is what makes them a real alternative in a
 * congested city instead of a slower car.
 */
export function takeTrip(
  w: World,
  origin: number,
  dest: number,
  departMinute: number,
  mode: number = MODE.CAR,
): number {
  if (origin === dest) return 0;
  const D = w.nodeCount;
  const idx = origin * D + dest;
  const peak = departMinute < 720 ? 0 : 1;
  const len = w.routeLen[idx];
  // Unreachable: the street network has no open path. No trip, no load.
  if (len === 0) return -1;
  const base = idx * w.routeStride;
  const re = w.routeEdges;
  const et = w.edgeTime;
  const fl = w.flow;
  const load = MODE_LOAD[mode] ?? 1;
  const factor = MODE_FACTOR[mode] ?? 1;
  const motorised = mode === MODE.CAR || mode === MODE.BUS || mode === MODE.TRUCK;
  let t = 0;
  // Each edge is loaded and timed for the direction actually travelled: on a
  // 1+1 street the opposite direction has its own lane and its own queue.
  let node = origin;
  for (let k = 0; k < len; k++) {
    const e = re[base + k];
    const dir = w.edgeA[e] === node ? 0 : 1;
    node = dir === 0 ? w.edgeB[e] : w.edgeA[e];
    const s = e * 4 + peak * 2 + dir;
    t += motorised ? et[s] : w.edgeFree[e] * factor;
    if (load > 0) fl[s] += load;
  }
  t += MODE_WAIT[mode] ?? 0;
  w.tripsToday++;
  if (w.modeTrips[mode] !== undefined) w.modeTrips[mode]++;
  // Only car trips feed the measured OD time: a bus includes waiting and a
  // walk ignores traffic, so writing those into the cache would corrupt the
  // travel-time estimate that Sims use to plan their day.
  if (mode === MODE.CAR) {
    w.odTime[idx * 2 + peak] = t;
    w.odStamp[idx * 2 + peak] = w.odEpoch;
  }
  return t;
}

/**
 * End-of-day network update: convert today's loads into tomorrow's travel times
 * with exponential smoothing to avoid oscillation, then clear the counters.
 */
export function settleTraffic(w: World): void {
  const E = w.edgeCount;
  const cap = w.edgeCap;
  const free = w.edgeFree;
  const time = w.edgeTime;
  const flow = w.flow;
  const cong = w.edgeCong;
  let weighted = 0;
  let loaded = 0;
  let maxRatio = 0;
  let busy = 0;
  for (let e = 0; e < E; e++) {
    let peakCong = 0;
    for (let p = 0; p < 2; p++) {
      // Separate lanes: each direction gets its own volume-delay curve.
      for (let d = 0; d < 2; d++) {
        const s = e * 4 + p * 2 + d;
        const v = flow[s] / cap[e];
        if (v > maxRatio) maxRatio = v;
        if (v > peakCong) peakCong = v;
        if (v > 0.35) busy++;
        const target = free[e] * Math.min(1 + BPR_A * v * v * v * v, BPR_MAX);
        time[s] = time[s] * (1 - SMOOTH) + target * SMOOTH;
        weighted += (target / free[e]) * flow[s];
        loaded += flow[s];
        flow[s] = 0;
      }
    }
    // Routing uses a slow average of congestion, not the daily spike: drivers
    // change their habitual route over weeks, which keeps the feedback loop
    // stable instead of oscillating between overshoot and underuse.
    cong[e] = cong[e] * (1 - CONG_SMOOTH) + Math.min(peakCong, 3) * CONG_SMOOTH;
  }
  w.peakMaxRatio = maxRatio;
  w.loadedEdges = busy;
  w.lastTrips = w.tripsToday;
  w.tripsToday = 0;
  w.congestionIndex = loaded > 0 ? weighted / loaded : 1;
  w.yearCongestionSum += w.congestionIndex;
  w.yearCongestionDays++;
  w.odEpoch++;
  if (w.odEpoch > 2_000_000_000) {
    w.odEpoch = 1;
    w.odStamp.fill(0);
  }
}
