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
const CAP = 12;
/** Seconds to cross one block at free speed. */
const BLOCK_SECONDS = 40;
const SLOT_PER_SEC = CAP / BLOCK_SECONDS;
/** Pedestrian seconds per block. */
const WALK_SECONDS = 280;
/** Parking spots per block (finite). */
const PARK_SPOTS = 8;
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
  list: Int32Array;
  listCount = 0;
  routePool: Int32Array;

  // Metrics.
  peakActive = 0;
  arrived = 0;
  spawned = 0;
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
    this.list = new Int32Array(ENTITY_CAP);
    this.routePool = new Int32Array(ENTITY_CAP * ROUTE_STRIDE);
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
    this.routeBase[k] = k * ROUTE_STRIDE;
    this.routeLen[k] = 0;
    this.idx[k] = 0;
    this.slot[k] = 0;
    this.list[this.listCount++] = k;
    return k;
  }

  release(k: number): void {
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
  spawnSim(sim: number, origin: number, dest: number, kind: number, code: number): number {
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
    this.start[k] = w.day * MIN_PER_DAY * 60;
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
      this.listCount--;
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
        this.listCount--;
        this.release(k);
        return -1;
      }
      this.laneSlots[lane0 * CAP + s0] = 1;
      this.slot[k] = s0;
    }
    this.spawned++;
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
    for (let k = 0; k < this.listCount; ) {
      const e = this.list[k];
      const base = this.routeBase[e];
      const len = this.routeLen[e];
      const idx = this.idx[e];
      const lane = pool[base + idx];
      if (this.kind[e] === EKIND.CAR) {
        const slot = this.slot[e];
        const here = lane * CAP + slot;
        let moved = false;
        if (slot + SLOT_PER_SEC < CAP - 1) {
          const nextSlot = lane * CAP + slot + 1;
          if (slots[nextSlot] === 0) {
            slots[here] = 0;
            slots[nextSlot] = 1;
            this.slot[e] = slot + 1;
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
            moved = true;
          }
        } else {
          const d = this.laneTo[lane];
          if (this.parking[d] < PARK_SPOTS) {
            this.parking[d]++;
            slots[here] = 0;
            this.complete(e, d, abs, sec);
            this.listCount--;
            this.list[k] = this.list[this.listCount];
            continue;
          }
        }
        if (!moved) this.blockedSeconds++;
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
              this.complete(e, this.dest[e], abs, sec);
              this.listCount--;
              this.list[k] = this.list[this.listCount];
              continue;
            }
          }
        }
      }
      k++;
    }
    if (this.listCount > this.peakActive) this.peakActive = this.listCount;
  }

  /** The entity reached its destination: schedule the Sim's ARRIVE now. */
  private complete(e: number, node: number, abs: number, sec: number): void {
    const w = this.w;
    const sim = this.sim[e];
    this.arrived++;
    if (sim >= 0) {
      w.sPos[sim] = node;
      // Minute of the day when it physically arrived; the ARRIVE event runs
      // then, never before.
      const minute = Math.ceil(sec / 60);
      w.scheduleSim(sim, w.day * MIN_PER_DAY + Math.max(0, Math.min(MIN_PER_DAY - 1, minute)), this.code[e]);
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
    for (let k = 0; k < this.listCount; k++) {
      const e = this.list[k];
      mix(e);
      mix(this.idx[e]);
      mix(this.slot[e]);
    }
    for (let n = 0; n < this.parking.length; n++) mix(this.parking[n]);
    return h >>> 0;
  }
}
