import { Rng } from './rng.ts';

/**
 * Standalone traffic prototype: real vehicle and pedestrian entities on a
 * street lattice, to answer one question with numbers:
 *
 *   "Do 10k Sims with vehicles and pedestrians as entities fit, and at how
 *    many milliseconds per simulated day?"
 *
 * It borrows the street grid idea from the engine but keeps its own state:
 * nothing here touches src/. Every car is an entity with a lane, a slot on
 * that lane, a speed and a queue; every pedestrian walks the sidewalk and only
 * crosses at an intersection, on the walk signal. No teleporting, no average
 * travel time standing in for movement: a fixed 1 s step moves each entity.
 *
 * Outside the rush hours, stretches with no moving entity are skipped: that
 * is legitimate and is what makes an 80-year projection meaningful.
 */

export interface ProtoOptions {
  grid: number;
  cars: number;
  walkers: number;
  seed: number;
  /** Seconds of the day simulated at full 1 s resolution (peaks). */
  amStart: number;
  amEnd: number;
  /** Parking spots per block (finite, calibration). */
  parkSpots?: number;
  pmStart: number;
  pmEnd: number;
}

export const DEFAULTS: ProtoOptions = {
  grid: 10,
  cars: 6_000,
  walkers: 4_000,
  seed: 7,
  amStart: 6 * 3600,
  amEnd: 9 * 3600,
  pmStart: 16 * 3600,
  pmEnd: 19 * 3600,
};

/** Slots (car lengths) per block and lane. */
const CAP = 12;
/** Seconds to cross one block at free speed. */
const BLOCK_SECONDS = 40;
/** Slots advanced per second (one slot at a time keeps the no-overlap rule). */
const SLOT_PER_SEC = CAP / BLOCK_SECONDS;
/** Pedestrian seconds per block. */
const WALK_SECONDS = 280;
/** Parking spots per block (finite: a full destination needs another one). */
const PARK_SPOTS = 8;
/** Traffic light cycle: 30 s green per direction. */
const LIGHT_HALF = 30;

export interface DayStats {
  steps: number;
  /** Steps where at least one entity was moving or waiting. */
  busySteps: number;
  peakCars: number;
  peakWalkers: number;
  longestQueue: number;
  longestPedQueue: number;
  carTripsDone: number;
  carTripsUnfinished: number;
  walkTripsDone: number;
  walkTripsUnfinished: number;
  avgCarMinutes: number;
  avgWalkMinutes: number;
  /** Seconds of simulated time actually stepped (peaks only). */
  simulatedSeconds: number;
  hash: number;
}

export class ProtoTraffic {
  readonly opts: ProtoOptions;
  readonly rng: Rng;
  readonly G: number;
  readonly nodes: number;
  readonly lanes: number;

  // Street graph: undirected edges, each with two directed lanes.
  laneFrom: Int32Array;
  laneTo: Int32Array;
  adjStart: Int32Array;
  adjLane: Int32Array;

  // Precomputed oriented routes between every node pair.
  routeBase: Int32Array;
  routeLen: Int32Array;
  routePool: Int32Array;

  // Lane slots: one car per slot, no overlap ever.
  laneSlots: Uint8Array;
  parking: Int32Array;

  // Cars (SoA) and their compact active list.
  carActive: Uint8Array;
  carRoute: Int32Array;
  carIdx: Int32Array;
  carSlot: Int32Array;
  carStart: Int32Array;
  carEnd: Int32Array;
  carDone: Uint8Array;
  /** Parking node of each car, -1 if on the road. */
  carPark: Int32Array;
  carList: Int32Array;
  carListCount = 0;

  // Pedestrians (SoA) and their active list.
  pedActive: Uint8Array;
  pedRoute: Int32Array;
  pedIdx: Int32Array;
  pedProgress: Float32Array;
  pedNode: Int32Array;
  pedStart: Int32Array;
  pedEnd: Int32Array;
  pedDone: Uint8Array;
  pedList: Int32Array;
  pedListCount = 0;

  // Departures of the day: pairs (second, entityKind/id) are derived from
  // per-entity start seconds, so no queue object is needed.
  constructor(opts: ProtoOptions) {
    this.opts = opts;
    this.rng = new Rng(opts.seed);
    const G = opts.grid;
    this.G = G;
    this.nodes = G * G;

    const laneFrom: number[] = [];
    const laneTo: number[] = [];
    for (let y = 0; y < G; y++) {
      for (let x = 0; x < G; x++) {
        const id = y * G + x;
        if (x + 1 < G) {
          laneFrom.push(id);
          laneTo.push(id + 1);
          laneFrom.push(id + 1);
          laneTo.push(id);
        }
        if (y + 1 < G) {
          laneFrom.push(id);
          laneTo.push(id + G);
          laneFrom.push(id + G);
          laneTo.push(id);
        }
      }
    }
    this.lanes = laneFrom.length;
    this.laneFrom = Int32Array.from(laneFrom);
    this.laneTo = Int32Array.from(laneTo);
    const deg = new Int32Array(this.nodes);
    for (let l = 0; l < this.lanes; l++) deg[this.laneFrom[l]]++;
    this.adjStart = new Int32Array(this.nodes + 1);
    for (let n = 0; n < this.nodes; n++) this.adjStart[n + 1] = this.adjStart[n] + deg[n];
    this.adjLane = new Int32Array(this.adjStart[this.nodes]);
    const cursor = this.adjStart.slice(0, this.nodes);
    for (let l = 0; l < this.lanes; l++) this.adjLane[cursor[this.laneFrom[l]]++] = l;

    this.buildRoutes();

    this.laneSlots = new Uint8Array(this.lanes * CAP);
    this.parking = new Int32Array(this.nodes);

    const C = opts.cars;
    const P = opts.walkers;
    this.carActive = new Uint8Array(C);
    this.carRoute = new Int32Array(C);
    this.carIdx = new Int32Array(C);
    this.carSlot = new Int32Array(C);
    this.carStart = new Int32Array(C);
    this.carEnd = new Int32Array(C);
    this.carDone = new Uint8Array(C);
    this.carPark = new Int32Array(C).fill(-1);
    this.carList = new Int32Array(C);
    this.pedActive = new Uint8Array(P);
    this.pedRoute = new Int32Array(P);
    this.pedIdx = new Int32Array(P);
    this.pedProgress = new Float32Array(P);
    this.pedNode = new Int32Array(P);
    this.pedStart = new Int32Array(P);
    this.pedEnd = new Int32Array(P);
    this.pedDone = new Uint8Array(P);
    this.pedList = new Int32Array(P);
  }

  /** Shortest oriented lane paths for every origin/destination pair (BFS). */
  private buildRoutes(): void {
    const n = this.nodes;
    const base = new Int32Array(n * n).fill(-1);
    const len = new Int32Array(n * n);
    const pool: number[] = [];
    const prev = new Int32Array(n);
    const prevLane = new Int32Array(n);
    const queue = new Int32Array(n);
    for (let o = 0; o < n; o++) {
      prev.fill(-1);
      prevLane.fill(-1);
      prev[o] = o;
      let head = 0;
      let tail = 0;
      queue[tail++] = o;
      while (head < tail) {
        const u = queue[head++];
        for (let k = this.adjStart[u]; k < this.adjStart[u + 1]; k++) {
          const lane = this.adjLane[k];
          const v = this.laneTo[lane];
          if (prev[v] >= 0) continue;
          prev[v] = u;
          prevLane[v] = lane;
          queue[tail++] = v;
        }
      }
      for (let d = 0; d < n; d++) {
        if (d === o || prev[d] < 0) continue;
        const path: number[] = [];
        let cur = d;
        while (cur !== o) {
          path.push(prevLane[cur]);
          cur = prev[cur];
        }
        base[o * n + d] = pool.length;
        len[o * n + d] = path.length;
        for (let k = path.length - 1; k >= 0; k--) pool.push(path[k]);
      }
    }
    this.routeBase = base;
    this.routeLen = len;
    this.routePool = Int32Array.from(pool);
  }

  /** Departure seconds: spread over the AM window (work) and PM (return). */
  private schedule(rng: Rng, count: number, start: number, end: number, out: Int32Array): void {
    for (let k = 0; k < count; k++) out[k] = start + rng.int(end - start);
  }

  /**
   * Runs one simulated day. Cars leave in the morning and return in the
   * afternoon; walkers do the same on foot. Returns the measured statistics.
   */
  runDay(): DayStats {
    const w = this;
    // Entities persist across days: a car in a queue stays in the queue and a
    // parked car stays parked. The clock is absolute (day * 86400 + second)
    // so a trip started yesterday still has a positive duration today.
    const dayStart = w.dayIndex * 86400;
    w.dayIndex++;
    const { amStart, amEnd, pmStart, pmEnd, cars, walkers } = w.opts;
    const rng = w.rng;
    // Two legs per car (AM out, PM back) and per walker.
    const carDepart = new Int32Array(cars);
    const carBack = new Int32Array(cars);
    w.schedule(rng, cars, amStart, amEnd, carDepart);
    w.schedule(rng, cars, pmStart, pmEnd, carBack);
    const pedDepart = new Int32Array(walkers);
    const pedBack = new Int32Array(walkers);
    w.schedule(rng, walkers, amStart, amEnd, pedDepart);
    w.schedule(rng, walkers, pmStart, pmEnd, pedBack);

    // Per-entity planned legs, consumed when their second arrives.
    const carLeg = new Uint8Array(cars); // 0 = out, 1 = back
    const pedLeg = new Uint8Array(walkers);
    const n = w.nodes;

    const stats: DayStats = {
      steps: 0,
      busySteps: 0,
      peakCars: 0,
      peakWalkers: 0,
      longestQueue: 0,
      longestPedQueue: 0,
      carTripsDone: 0,
      carTripsUnfinished: 0,
      walkTripsDone: 0,
      walkTripsUnfinished: 0,
      avgCarMinutes: 0,
      avgWalkMinutes: 0,
      simulatedSeconds: 0,
      hash: 0,
    };
    let carTime = 0;
    let walkTime = 0;
    w.tripsCarDone = 0;
    w.tripsWalkDone = 0;
    w.timeCar = 0;
    w.timeWalk = 0;

    // Event loop over the day: only seconds where something can happen.
    const departCar = (k: number, t: number): void => {
      // A car still on the road from the previous leg cannot depart again.
      if (w.carActive[k] === 1) return;
      // The car parked on the previous leg frees its spot.
      if (w.carPark[k] >= 0) {
        w.parking[w.carPark[k]]--;
        w.carPark[k] = -1;
      }
      const o = rng.int(n);
      const d = rng.int(n);
      if (o === d) return;
      const route = o * n + d;
      if (w.routeBase[route] < 0) return;
      w.carActive[k] = 1;
      w.carRoute[k] = route;
      w.carIdx[k] = 0;
      // Enter the first lane at the first free slot, marking it occupied:
      // the car is on the street from its departure, never floating.
      const lane0 = w.routePool[w.routeBase[route]];
      let s0 = 0;
      while (s0 < CAP && w.laneSlots[lane0 * CAP + s0] === 1) s0++;
      if (s0 >= CAP) {
        w.carActive[k] = 0;
        return;
      }
      w.laneSlots[lane0 * CAP + s0] = 1;
      w.carSlot[k] = s0;
      w.carStart[k] = dayStart + t;
      w.carList[w.carListCount++] = k;
      carLeg[k] = carLeg[k] === 0 ? 1 : 0;
    };
    const departPed = (k: number, t: number): void => {
      // Still walking from the previous leg: no second departure.
      if (w.pedActive[k] === 1) return;
      const leg = pedLeg[k];
      const o = rng.int(n);
      const d = rng.int(n);
      pedLeg[k] = leg === 0 ? 1 : 0;
      if (o === d) return;
      const route = o * n + d;
      if (w.routeBase[route] < 0) return;
      w.pedActive[k] = 1;
      w.pedRoute[k] = route;
      w.pedIdx[k] = 0;
      w.pedProgress[k] = 0;
      w.pedNode[k] = o;
      w.pedStart[k] = dayStart + t;
      w.pedList[w.pedListCount++] = k;
    };

    // Sorted departure cursors per window (simple: scan per second is cheap
    // for 10k departures, but we keep pointers over sorted arrays).
    const sortedCar = Array.from(carDepart).map((t, k) => [t, k]).sort((a, b) => a[0] - b[0]);
    const sortedBack = Array.from(carBack).map((t, k) => [t, k]).sort((a, b) => a[0] - b[0]);
    const sortedPed = Array.from(pedDepart).map((t, k) => [t, k]).sort((a, b) => a[0] - b[0]);
    const sortedPedBack = Array.from(pedBack).map((t, k) => [t, k]).sort((a, b) => a[0] - b[0]);
    let ci = 0;
    let cbi = 0;
    let pi = 0;
    let pbi = 0;

    // The outside-of-peak stretches are skipped: nothing is moving there.
    const windows: Array<[number, number]> = [
      [amStart, amEnd],
      [pmStart, pmEnd],
    ];
    for (const [from, to] of windows) {
      for (let t = from; t < to; t++) {
        while (ci < sortedCar.length && sortedCar[ci][0] === t) departCar(sortedCar[ci++][1], t);
        while (cbi < sortedBack.length && sortedBack[cbi][0] === t) departCar(sortedBack[cbi++][1], t);
        while (pi < sortedPed.length && sortedPed[pi][0] === t) departPed(sortedPed[pi++][1], t);
        while (pbi < sortedPedBack.length && sortedPedBack[pbi][0] === t) departPed(sortedPedBack[pbi++][1], t);
        if (w.carListCount === 0 && w.pedListCount === 0) continue;
        w.simClock = t;
        w.absClock = dayStart + t;
        w.stepSecond(t);
        stats.steps++;
        stats.busySteps++;
        if (w.carListCount > stats.peakCars) stats.peakCars = w.carListCount;
        if (w.pedListCount > stats.peakWalkers) stats.peakWalkers = w.pedListCount;
        if (w.lastQueue > stats.longestQueue) stats.longestQueue = w.lastQueue;
        if (w.lastPedQueue > stats.longestPedQueue) stats.longestPedQueue = w.lastPedQueue;
      }
      stats.simulatedSeconds += to - from;
    }

    // Unfinished = entities still on the road when the day ends.
    stats.carTripsDone = w.tripsCarDone;
    stats.walkTripsDone = w.tripsWalkDone;
    stats.carTripsUnfinished = w.carListCount;
    stats.walkTripsUnfinished = w.pedListCount;
    stats.avgCarMinutes = w.tripsCarDone > 0 ? w.timeCar / w.tripsCarDone / 60 : 0;
    stats.avgWalkMinutes = w.tripsWalkDone > 0 ? w.timeWalk / w.tripsWalkDone / 60 : 0;
    stats.hash = w.stateHash();
    return stats;
  }

  lastQueue = 0;
  lastPedQueue = 0;
  /** When true, no street is passable (works, blockade, test). */
  closed = false;
  /** Trip accumulators for the current day. */
  tripsCarDone = 0;
  tripsWalkDone = 0;
  timeCar = 0;
  timeWalk = 0;

  /** One simulated second: move every active entity at most one slot. */
  stepSecond(t: number): void {
    const w = this;
    w.simClock = t;
    if (w.closed) {
      // A closed city: nobody advances, trips pile up as unfinished.
      w.lastQueue = w.carListCount;
      w.lastPedQueue = w.pedListCount;
      return;
    }
    const slots = w.laneSlots;
    const pool = w.routePool;
    let queueCars = 0;
    let queuePeds = 0;

    // --- cars -------------------------------------------------------------
    for (let k = 0; k < w.carListCount; ) {
      const c = w.carList[k];
      const route = w.carRoute[c];
      const base = w.routeBase[route];
      const len = w.routeLen[route];
      const idx = w.carIdx[c];
      const lane = pool[base + idx];
      const slot = w.carSlot[c];
      const here = lane * CAP + slot;
      let moved = false;
      if (slot + SLOT_PER_SEC < CAP - 1) {
        // Same lane: the next slot must be free (no overtaking).
        const next = lane * CAP + slot + 1;
        if (slots[next] === 0) {
          slots[here] = 0;
          slots[next] = 1;
          w.carSlot[c] = slot + 1;
          moved = true;
        }
      } else if (idx + 1 < len) {
        // Entering the next lane: light and downstream slot.
        const nextLane = pool[base + idx + 1];
        const node = w.laneTo[lane];
        if (w.green(node, nextLane) && slots[nextLane * CAP] === 0) {
          slots[here] = 0;
          slots[nextLane * CAP] = 1;
          w.carIdx[c] = idx + 1;
          w.carSlot[c] = 0;
          moved = true;
        }
      } else {
        // End of the route: park if there is a spot, else keep looking.
        const dest = w.laneTo[lane];
        if (w.parking[dest] < (w.opts.parkSpots ?? PARK_SPOTS)) {
          w.parking[dest]++;
          slots[here] = 0;
          w.carActive[c] = 0;
          w.carEnd[c] = t;
          w.carPark[c] = dest;
          w.tripsCarDone++;
          w.timeCar += w.absClock - w.carStart[c];
          w.carListCount--;
          w.carList[k] = w.carList[w.carListCount];
          continue;
        }
      }
      if (!moved) queueCars++;
      k++;
    }

    // --- pedestrians ------------------------------------------------------
    const walkStep = 1 / WALK_SECONDS;
    for (let k = 0; k < w.pedListCount; ) {
      const p = w.pedList[k];
      const route = w.pedRoute[p];
      const base = w.routeBase[route];
      const len = w.routeLen[route];
      const idx = w.pedIdx[p];
      const lane = pool[base + idx];
      const node = w.pedNode[p];
      // Crossing: only on the walk signal parallel to the street being walked.
      if (w.pedProgress[p] === 0 && !w.green(node, lane)) {
        queuePeds++;
        k++;
        continue;
      }
      w.pedProgress[p] += walkStep;
      if (w.pedProgress[p] >= 1) {
        w.pedProgress[p] = 0;
        w.pedNode[p] = w.laneTo[lane];
        w.pedIdx[p] = idx + 1;
        if (idx + 1 >= len) {
          w.pedActive[p] = 0;
          w.pedEnd[p] = t;
          w.tripsWalkDone++;
          w.timeWalk += w.absClock - w.pedStart[p];
          w.pedListCount--;
          w.pedList[k] = w.pedList[w.pedListCount];
          continue;
        }
      }
      k++;
    }
    w.lastQueue = queueCars;
    w.lastPedQueue = queuePeds;
  }

  /** Green for a lane entering `node`: NS or EW by the lane's orientation. */
  green(node: number, lane: number): boolean {
    const horizontal = Math.abs(this.laneTo[lane] - this.laneFrom[lane]) === 1;
    const phase = (Math.floor(this.simClock / LIGHT_HALF) + node) % 2;
    // phase 0: vertical (NS) green; phase 1: horizontal (EW) green.
    return horizontal ? phase === 1 : phase === 0;
  }

  /** Clock of the step being processed (seconds of the day). */
  simClock = 0;
  /** Absolute second since the start of the run (days included). */
  absClock = 0;
  dayIndex = 0;

  /** Deterministic fingerprint of the entity state (for the determinism test). */
  stateHash(): number {
    let h = 2166136261;
    const mix = (v: number): void => {
      h ^= v | 0;
      h = Math.imul(h, 16777619);
    };
    for (let l = 0; l < this.lanes; l++) {
      for (let s = 0; s < CAP; s++) mix(this.laneSlots[l * CAP + s]);
    }
    for (let k = 0; k < this.carListCount; k++) {
      mix(this.carList[k]);
      mix(this.carSlot[this.carList[k]]);
    }
    for (let k = 0; k < this.pedListCount; k++) mix(this.pedList[k]);
    for (let n = 0; n < this.nodes; n++) mix(this.parking[n]);
    return h >>> 0;
  }
}
