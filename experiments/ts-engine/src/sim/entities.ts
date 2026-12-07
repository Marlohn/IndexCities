import type { World } from './world.ts';
import { SEV, MIN_PER_DAY } from './constants.ts';

/**
 * Entity-level traffic integrated into the engine.
 *
 * Every Sim trip becomes an entity (a car occupying lane slots, or a
 * pedestrian walking the sidewalk and crossing on the signal). The entity
 * advances one slot per simulated second while it exists; the Sim's ARRIVE
 * event is only scheduled when the entity physically reaches its destination.
 * Nothing is teleported and nothing resets at midnight: entities persist.
 *
 * This is the prototype's model (proto-traffic) wired to the engine's road
 * graph and route cache. It is opt-in (`physicalTraffic`) so the validated
 * daily-cycle behaviour stays intact while the integration is measured.
 */

/** Slots (car lengths) per block and lane. */
export const CAP = 12;
/** Seconds to cross one block at free speed. */
const BLOCK_SECONDS = 40;
const SLOT_PER_SEC = CAP / BLOCK_SECONDS;
/** Pedestrian seconds per block. */
const WALK_SECONDS = 280;
/** Parking spots per block (finite). 96 is the value validated in the
 * prototype: with 8 spots the network locked up (62% of trips completed). */
const PARK_SPOTS = 96;
/** Traffic light: 30 s green per direction. */
const LIGHT_HALF = 30;
/** Fixed entity capacity: recycled through a free list. */
const ENTITY_CAP = 32_768;
/** Lanes stored per entity route. */
const ROUTE_STRIDE = 48;

export const EKIND = { CAR: 0, PED: 1 } as const;

export class EntityTraffic {
  w: World;
  lanes: number;
  laneFrom: Int32Array;
  laneTo: Int32Array;
  laneEdge: Int32Array;
  adjStart: Int32Array;
  adjLane: Int32Array;
  laneSlots: Uint8Array;
  parking: Int32Array;

  // Entities (SoA) and their active list.
  active: Uint8Array;
  kind: Uint8Array;
  sim: Int32Array;
  routeBase: Int32Array;
  routeLen: Int32Array;
  idx: Int32Array;
  slot: Int32Array;
  start: Int32Array;
  dest: Int32Array;
  /** Event code to schedule when this entity arrives (ARRIVE or HOME). */
  code: Int32Array;
  freeHead = -1;
  next: Int32Array;
  /** Separate active lists: cars and pedestrians never share an index order,
   * so the two systems cannot perturb each other's processing order. */
  carList: Int32Array;
  carListCount = 0;
  pedList: Int32Array;
  pedListCount = 0;
  /** Total active entities (compatibility for the tests). */
  get listCount(): number {
    return this.carListCount + this.pedListCount;
  }
  routePool: Int32Array;
  /** Consecutive blocked seconds per entity (drives rerouting). */
  stuck: Int32Array;
  reroutes = 0;
  /** Diagnostic switches for the port bisection (all on in normal runs). */
  boxRule = true;
  /** Diagnostic: log a long-lived car once per simulated hour. */
  logLongTrips = false;
  rerouteOn = true;
  /** A driver reroutes at most once per trip (no reroute storm). */
  rerouted: Uint8Array;
  /** Per-entity seconds by state, for the trip decomposition. */
  eMove: Int32Array;
  eQueue: Int32Array;
  eLight: Int32Array;
  eNoPark: Int32Array;
  /** Completed car trip durations (seconds), for the distribution. */
  carDurations: number[] = [];
  carRecQueue: number[] = [];
  carRecLight: number[] = [];
  carRecNoPark: number[] = [];
  carRecMove: number[] = [];
  carStarts: number[] = [];
  carEnds: number[] = [];
  carVisits: number[] = [];
  carFirstVisit: number[] = [];
  carMaxGap: number[] = [];
  carMaxGapStart: number[] = [];
  carCodes: number[] = [];
  moveSum = 0;
  queueSum = 0;
  lightSum = 0;
  noParkSum = 0;
  carCompleted = 0;

  // Metrics.
  peakActive = 0;
  arrived = 0;
  /** Completed car trips only (pedestrians counted separately). */
  arrivedCars = 0;
  spawned = 0;
  /** Entities with active=1 (must equal listCount). */
  activeCount = 0;
  /** Film counters (diagnostic): what happens each second. */
  advances = 0;
  laneChanges = 0;
  completedGarage = 0;
  completedStreet = 0;
  completedFoot = 0;
  entries = 0;
  /** Seconds actually stepped (diagnostic). */
  secondsStepped = 0;
  /** Waiting seconds accumulated per lane (diagnostic). */
  laneWait: Int32Array;
  /** Per-entity visit bookkeeping: how often the step loop reached it, and
   * the largest gap between two visits (diagnostic). */
  eVisits: Int32Array;
  eFirstVisit: Int32Array;
  eLastVisit: Int32Array;
  eMaxGap: Int32Array;
  eMaxGapStart: Int32Array;
  /** Sum of the entity's own trip seconds, to compare with the Sim's clock. */
  sumTripSec = 0;
  /** Profile: seconds stepped and entity-iterations. */
  entityIters = 0;
  unfinished = 0;
  blockedSeconds = 0;

  constructor(w: World) {
    this.w = w;
    const edges = w.edgeCount;
    this.lanes = edges * 2;
    this.laneFrom = new Int32Array(this.lanes);
    this.laneTo = new Int32Array(this.lanes);
    this.laneEdge = new Int32Array(this.lanes);
    for (let e = 0; e < edges; e++) {
      this.laneFrom[2 * e] = w.edgeA[e];
      this.laneTo[2 * e] = w.edgeB[e];
      this.laneEdge[2 * e] = e;
      this.laneFrom[2 * e + 1] = w.edgeB[e];
      this.laneTo[2 * e + 1] = w.edgeA[e];
      this.laneEdge[2 * e + 1] = e;
    }
    const deg = new Int32Array(w.nodeCount);
    for (let l = 0; l < this.lanes; l++) deg[this.laneFrom[l]]++;
    this.adjStart = new Int32Array(w.nodeCount + 1);
    for (let n = 0; n < w.nodeCount; n++) this.adjStart[n + 1] = this.adjStart[n] + deg[n];
    this.adjLane = new Int32Array(this.adjStart[w.nodeCount]);
    const cursor = this.adjStart.slice(0, w.nodeCount);
    for (let l = 0; l < this.lanes; l++) this.adjLane[cursor[this.laneFrom[l]]++] = l;

    this.laneSlots = new Uint8Array(this.lanes * CAP);
    this.laneWait = new Int32Array(this.lanes);
    this.eVisits = new Int32Array(ENTITY_CAP);
    this.eFirstVisit = new Int32Array(ENTITY_CAP).fill(-1);
    this.eLastVisit = new Int32Array(ENTITY_CAP).fill(-1);
    this.eMaxGap = new Int32Array(ENTITY_CAP);
    this.eMaxGapStart = new Int32Array(ENTITY_CAP);
    this.parking = new Int32Array(w.nodeCount);

    this.active = new Uint8Array(ENTITY_CAP);
    this.kind = new Uint8Array(ENTITY_CAP);
    this.sim = new Int32Array(ENTITY_CAP).fill(-1);
    this.routeBase = new Int32Array(ENTITY_CAP);
    this.routeLen = new Int32Array(ENTITY_CAP);
    this.idx = new Int32Array(ENTITY_CAP);
    this.slot = new Int32Array(ENTITY_CAP);
    this.start = new Int32Array(ENTITY_CAP);
    this.dest = new Int32Array(ENTITY_CAP);
    this.code = new Int32Array(ENTITY_CAP);
    this.next = new Int32Array(ENTITY_CAP);
    this.carList = new Int32Array(ENTITY_CAP);
    this.pedList = new Int32Array(ENTITY_CAP);
    this.routePool = new Int32Array(ENTITY_CAP * ROUTE_STRIDE);
    this.stuck = new Int32Array(ENTITY_CAP);
    this.rerouted = new Uint8Array(ENTITY_CAP);
    this.eMove = new Int32Array(ENTITY_CAP);
    this.eQueue = new Int32Array(ENTITY_CAP);
    this.eLight = new Int32Array(ENTITY_CAP);
    this.eNoPark = new Int32Array(ENTITY_CAP);
    // Free list: every slot is available, linked.
    for (let k = ENTITY_CAP - 1; k >= 0; k--) {
      this.next[k] = this.freeHead;
      this.freeHead = k;
    }
  }

  /** Allocates one entity slot, or -1 when the capacity is exhausted. */
  alloc(): number {
    if (this.freeHead < 0) return -1;
    const k = this.freeHead;
    this.freeHead = this.next[k];
    this.active[k] = 1;
    this.activeCount++;
    this.rerouted[k] = 0;
    this.stuck[k] = 0;
    this.eMove[k] = 0;
    this.eVisits[k] = 0;
    this.eFirstVisit[k] = -1;
    this.eLastVisit[k] = -1;
    this.eMaxGap[k] = 0;
    this.eMaxGapStart[k] = 0;
    this.eQueue[k] = 0;
    this.eLight[k] = 0;
    this.eNoPark[k] = 0;
    this.routeBase[k] = k * ROUTE_STRIDE;
    this.routeLen[k] = 0;
    this.idx[k] = 0;
    this.slot[k] = 0;
    return k;
  }

  release(k: number): void {
    if (this.active[k] === 1) this.activeCount--;
    this.active[k] = 0;
    this.next[k] = this.freeHead;
    this.freeHead = k;
  }

  /** Absolute second since the run started (entities never reset). */
  private absSecond(dayStart: number, sec: number): number {
    return dayStart * 60 + sec;
  }

  /**
   * Spawns the entity for one Sim trip: the route comes from the engine's
   * cached undirected path, converted to directed lanes. Returns the entity
   * index or -1 when it cannot start (no route, no slot, capacity).
   */
  spawnSim(sim: number, origin: number, dest: number, kind: number, code: number, startAbs = 0): number {
    const w = this.w;
    if (origin === dest) return -1;
    const idx = origin * w.nodeCount + dest;
    const len = w.routeLen[idx];
    if (len === 0) return -1;
    const k = this.alloc();
    if (k < 0) return -1;
    this.sim[k] = sim;
    this.kind[k] = kind;
    this.code[k] = code;
    this.dest[k] = dest;
    // An entity cannot start moving before the clock at which it was created.
    this.start[k] = Math.max(startAbs, w.stepClockAbs);
    // Convert the undirected edge path into directed lanes.
    let cur = origin;
    let n = 0;
    const base = this.routeBase[k];
    for (let j = 0; j < len && n < ROUTE_STRIDE; j++) {
      const e = w.routeEdges[idx * w.routeStride + j];
      const a = w.edgeA[e];
      const b = w.edgeB[e];
      const lane = a === cur ? 2 * e : 2 * e + 1;
      this.routePool[base + n++] = lane;
      cur = a === cur ? b : a;
    }
    if (cur !== dest) {
      this.release(k);
      return -1;
    }
    this.routeLen[k] = n;
    if (kind === EKIND.CAR) {
      // The car enters the first lane at a free slot, or it cannot start.
      const lane0 = this.routePool[base];
      let s0 = 0;
      while (s0 < CAP && this.laneSlots[lane0 * CAP + s0] === 1) s0++;
      if (s0 >= CAP) {
        this.release(k);
        // -2: the street in front is full (the driver waits in the garage).
        return -2;
      }
      this.laneSlots[lane0 * CAP + s0] = 1;
      this.slot[k] = s0;
    }
    if (kind === EKIND.CAR) this.carList[this.carListCount++] = k;
    else this.pedList[this.pedListCount++] = k;
    this.spawned++;
    this.entries++;
    return k;
  }

  /** Green for a lane entering `node` (NS/EW by the lane's orientation). */
  green(node: number, lane: number, sec: number): boolean {
    const horizontal = Math.abs(this.laneTo[lane] - this.laneFrom[lane]) === 1;
    const phase = (Math.floor(sec / LIGHT_HALF) + node) % 2;
    return horizontal ? phase === 1 : phase === 0;
  }

  /** One simulated second. `sec` is seconds since the start of the day. */
  stepSecond(dayStart: number, sec: number): void {
    const w = this.w;
    const slots = this.laneSlots;
    const pool = this.routePool;
    const abs = this.absSecond(dayStart, sec);
    this.secondsStepped++;
    this.entityIters += this.listCount;
    // Two independent passes: cars first, then pedestrians. Each list has its
    // own order and count, so one system cannot perturb the other.
    for (let pass = 0; pass < 2; pass++) {
      const list = pass === 0 ? this.carList : this.pedList;
      for (let k = 0; k < (pass === 0 ? this.carListCount : this.pedListCount); ) {
      const e = list[k];
      this.eVisits[e]++;
      if (this.eFirstVisit[e] < 0) this.eFirstVisit[e] = abs;
      if (this.eLastVisit[e] >= 0) {
        const gap = abs - this.eLastVisit[e];
        if (gap > this.eMaxGap[e]) {
          this.eMaxGap[e] = gap;
          this.eMaxGapStart[e] = this.eLastVisit[e];
        }
      }
      this.eLastVisit[e] = abs;
      const base = this.routeBase[e];
      const len = this.routeLen[e];
      const idx = this.idx[e];
      const lane = pool[base + idx];
      if (this.kind[e] === EKIND.CAR) {
        const slot = this.slot[e];
        const here = lane * CAP + slot;
        if (this.logLongTrips && abs - this.start[e] > 86400 && sec % 3600 === 0) {
          const parkFree = this.parking[this.dest[e]] < PARK_SPOTS ? 1 : 0;
          const atEnd = idx + 1 >= len ? 1 : 0;
          console.error(
            `LONGO e=${e} lane=${lane} idx=${idx}/${len} slot=${slot} dest=${this.dest[e]} ` +
              `reroute=${this.rerouted[e]} parkFree=${parkFree} atEnd=${atEnd}`,
          );
        }
        let moved = false;
        if (slot + SLOT_PER_SEC < CAP - 1) {
          // Do not block the intersection: the last slot (the box) is only
          // entered when the vehicle can leave it - the exit lane has room, or
          // the destination has a parking spot on the final lane.
          const targetSlot = slot + 1;
          const canEnterBox =
            !this.boxRule ||
            targetSlot < CAP - 1 ||
            (idx + 1 < len ? slots[pool[base + idx + 1] * CAP] === 0 : this.parking[this.laneTo[lane]] < PARK_SPOTS);
          const nextSlot = lane * CAP + targetSlot;
          if (canEnterBox && slots[nextSlot] === 0) {
            slots[here] = 0;
            slots[nextSlot] = 1;
            this.slot[e] = targetSlot;
            this.advances++;
            moved = true;
          }
        } else if (idx + 1 < len) {
          const nextLane = pool[base + idx + 1];
          const node = this.laneTo[lane];
          if (this.green(node, nextLane, sec) && slots[nextLane * CAP] === 0) {
            slots[here] = 0;
            slots[nextLane * CAP] = 1;
            this.idx[e] = idx + 1;
            this.slot[e] = 0;
            this.advances++;
            this.laneChanges++;
            moved = true;
          }
        } else {
          const d = this.laneTo[lane];
          // The resident's car returns to its own unit's garage when free
          // (one private spot per unit, never shared), and only falls back to
          // street parking when the garage is taken.
          const sim = this.sim[e];
          const home = sim >= 0 ? w.sHome[sim] : -1;
          const isHome = home >= 0 && w.oDistrict[home] === d;
          if (isHome && w.oGarage[home] === 0) {
            w.oGarage[home] = 1;
            this.completedGarage++;
            slots[here] = 0;
            this.complete(e, d, abs, sec);
            this.carListCount--;
            this.carList[k] = this.carList[this.carListCount];
            continue;
          }
          if (this.parking[d] < PARK_SPOTS) {
            this.parking[d]++;
            this.completedStreet++;
            if (sim >= 0) w.sParkedAt[sim] = d;
            slots[here] = 0;
            this.complete(e, d, abs, sec);
            this.carListCount--;
            this.carList[k] = this.carList[this.carListCount];
            continue;
          }
        }
        if (!moved) {
          this.blockedSeconds++;
          this.laneWait[lane]++;
          this.stuck[e]++;
          // Classify the waiting state for the trip decomposition.
          if (slot >= CAP - 1) {
            if (idx + 1 >= len) this.eNoPark[e]++;
            else if (!this.green(this.laneTo[lane], pool[base + idx + 1], sec)) this.eLight[e]++;
            else this.eQueue[e]++;
          } else {
            this.eQueue[e]++;
          }
          // A driver stopped for five minutes looks for another way out
          // (small local AI decision, pending human review).
          if (this.rerouteOn && this.stuck[e] > 300) {
            if (this.tryReroute(e, sec)) moved = true;
            this.stuck[e] = 0;
          }
        } else {
          this.stuck[e] = 0;
          this.eMove[e]++;
        }
      } else {
        // Pedestrian: crosses only on the walk signal, then walks a block.
        if (this.idx[e] === idx && this.slot[e] === 0 && !this.green(this.laneFrom[lane], lane, sec)) {
          this.blockedSeconds++;
        } else {
          this.slot[e] += 1;
          if (this.slot[e] >= WALK_SECONDS) {
            this.slot[e] = 0;
            this.idx[e] = idx + 1;
            if (idx + 1 >= len) {
              this.completedFoot++;
              this.complete(e, this.dest[e], abs, sec);
              this.pedListCount--;
              this.pedList[k] = this.pedList[this.pedListCount];
              continue;
            }
          }
        }
      }
      k++;
      }
    }
    if (this.listCount > this.peakActive) this.peakActive = this.listCount;
  }

  /**
   * A driver stuck for five minutes looks for another way out: another exit
   * lane of the same intersection with room and a valid path to the
   * destination, or a neighbouring block with parking when already at the
   * destination. Small local AI decision, pending human review.
   */
  private tryReroute(e: number, sec: number): boolean {
    void sec;
    if (this.rerouted[e] === 1) return false;
    const w = this.w;
    const base = this.routeBase[e];
    const lane = this.routePool[base + this.idx[e]];
    const cur = this.laneTo[lane];
    const dest = this.dest[e];
    if (cur === dest) {
      // No parking at the destination: try a neighbour with room.
      for (let k = this.adjStart[cur]; k < this.adjStart[cur + 1]; k++) {
        const cand = this.adjLane[k];
        const to = this.laneTo[cand];
        if (this.parking[to] >= PARK_SPOTS) continue;
        if (!this.setRoute(e, cand, to)) continue;
        this.dest[e] = to;
        this.rerouted[e] = 1;
        this.reroutes++;
        return true;
      }
      return false;
    }
    for (let k = this.adjStart[cur]; k < this.adjStart[cur + 1]; k++) {
      const cand = this.adjLane[k];
      const to = this.laneTo[cand];
      if (this.laneSlots[cand * CAP] === 1) continue;
      if (w.routeLen[to * w.nodeCount + dest] === 0) continue;
      if (!this.setRoute(e, cand, dest)) continue;
      this.rerouted[e] = 1;
      this.reroutes++;
      return true;
    }
    return false;
  }

  /** Replaces the entity's remaining route starting at `firstLane`. */
  private setRoute(e: number, firstLane: number, dest: number): boolean {
    const w = this.w;
    const base = this.routeBase[e];
    const oldLane = this.routePool[base + this.idx[e]];
    const oldSlot = this.slot[e];
    if (this.laneSlots[firstLane * CAP] === 1) return false;
    this.laneSlots[oldLane * CAP + oldSlot] = 0;
    this.laneSlots[firstLane * CAP] = 1;
    let n = 0;
    this.routePool[base + n++] = firstLane;
    let cur = this.laneTo[firstLane];
    const idx = cur * w.nodeCount + dest;
    const len = w.routeLen[idx];
    for (let j = 0; j < len && n < ROUTE_STRIDE; j++) {
      const ed = w.routeEdges[idx * w.routeStride + j];
      const l = w.edgeA[ed] === cur ? 2 * ed : 2 * ed + 1;
      this.routePool[base + n++] = l;
      cur = w.edgeA[ed] === cur ? w.edgeB[ed] : w.edgeA[ed];
    }
    this.routeLen[e] = n;
    this.idx[e] = 0;
    this.slot[e] = 0;
    return true;
  }

  /** The entity reached its destination: schedule the Sim's ARRIVE now. */
  private complete(e: number, node: number, abs: number, sec: number): void {
    const w = this.w;
    const sim = this.sim[e];
    this.arrived++;
    if (this.kind[e] === EKIND.CAR) {
      this.arrivedCars++;
      this.carCompleted++;
      this.carDurations.push(abs - this.start[e]);
      this.carRecQueue.push(this.eQueue[e]);
      this.carRecLight.push(this.eLight[e]);
      this.carRecNoPark.push(this.eNoPark[e]);
      this.carRecMove.push(this.eMove[e]);
      this.carStarts.push(this.start[e]);
      this.carEnds.push(abs);
      this.carVisits.push(this.eVisits[e]);
      this.carFirstVisit.push(this.eFirstVisit[e]);
      this.carMaxGap.push(this.eMaxGap[e]);
      this.carMaxGapStart.push(this.eMaxGapStart[e]);
      this.carCodes.push(this.code[e]);
      this.moveSum += this.eMove[e];
      this.queueSum += this.eQueue[e];
      this.lightSum += this.eLight[e];
      this.noParkSum += this.eNoPark[e];
    }
    this.sumTripSec += Math.max(0, abs - this.start[e]);
    if (sim >= 0) {
      w.sPos[sim] = node;
      // The entity is done: the Sim no longer has one. Without this the slot
      // is recycled and the stale reference points at another Sim's entity
      // (found by the hourly invariant bisection).
      if (w.sEntity[sim] === e) w.sEntity[sim] = -1;
      // Minute of the day when it physically arrived; the ARRIVE event runs
      // then, never before.
      const minute = Math.ceil(sec / 60);
      w.sArriveMinute[sim] = w.day * MIN_PER_DAY + Math.max(0, Math.min(MIN_PER_DAY - 1, minute));
      w.scheduleSim(sim, w.sArriveMinute[sim], this.code[e]);
    }
    this.release(e);
  }

  /** Deterministic fingerprint of the entity state. */
  stateHash(): number {
    let h = 2166136261;
    const mix = (v: number): void => {
      h ^= v | 0;
      h = Math.imul(h, 16777619);
    };
    for (let s = 0; s < this.laneSlots.length; s++) mix(this.laneSlots[s]);
    // Cars then pedestrians, each list in its own order. The hash changes with
    // the split because the mixing order changed - a new baseline, not a
    // behaviour change (documented in the continuity record).
    for (let k = 0; k < this.carListCount; k++) {
      const e = this.carList[k];
      mix(e);
      mix(this.idx[e]);
      mix(this.slot[e]);
    }
    for (let k = 0; k < this.pedListCount; k++) {
      const e = this.pedList[k];
      mix(e);
      mix(this.idx[e]);
      mix(this.slot[e]);
    }
    for (let n = 0; n < this.parking.length; n++) mix(this.parking[n]);
    return h >>> 0;
  }
}
