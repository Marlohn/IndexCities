/**
 * Min-heap of scheduled events, stored in parallel typed arrays to avoid
 * allocating one object per event (the simulator pushes tens of millions).
 *
 * Events are "lazy": when a Sim reschedules itself the old entry is left in the
 * heap and invalidated by bumping a per-Sim version stamp. Consumers compare the
 * popped version with the current one and drop stale entries. This avoids an
 * indexed heap's bookkeeping on the hot path, which measured faster for the
 * push-heavy access pattern of this simulation.
 *
 * Time unit is one simulated minute (Int32 handles ~4000 years).
 *
 * Events at the same minute are ordered by (Sim, code) before insertion
 * order. The physical traffic completes entities in a different order
 * depending on the pedestrian mode (active list vs wake buckets), and the
 * insertion order alone made the same-minute events run in a different order,
 * changing the RNG draw sequence. The tie-break makes the event order a
 * property of the events, not of how they were pushed.
 */
export class EventHeap {
  t: Int32Array;
  ent: Int32Array;
  code: Uint8Array;
  ver: Int32Array;
  size = 0;
  cap: number;

  // Out-parameters of pop(), avoids allocating a result object per event.
  outT = 0;
  outEnt = 0;
  outCode = 0;
  outVer = 0;

  constructor(cap = 1 << 14) {
    this.cap = cap;
    this.t = new Int32Array(cap);
    this.ent = new Int32Array(cap);
    this.code = new Uint8Array(cap);
    this.ver = new Int32Array(cap);
  }

  get length(): number {
    return this.size;
  }

  /** Strict order: time, then Sim, then event code (insertion order last). */
  private before(t1: number, e1: number, c1: number, t2: number, e2: number, c2: number): boolean {
    if (t1 !== t2) return t1 < t2;
    if (e1 !== e2) return e1 < e2;
    return c1 < c2;
  }

  private grow(): void {
    const cap = this.cap * 2;
    const t = new Int32Array(cap);
    const ent = new Int32Array(cap);
    const code = new Uint8Array(cap);
    const ver = new Int32Array(cap);
    t.set(this.t);
    ent.set(this.ent);
    code.set(this.code);
    ver.set(this.ver);
    this.t = t;
    this.ent = ent;
    this.code = code;
    this.ver = ver;
    this.cap = cap;
  }

  push(time: number, ent: number, code: number, ver: number): void {
    // The time is stored in an Int32Array, so it is truncated anyway. Compare
    // the stored value, not the raw one: comparing 481.5 against a stored 481
    // put the new event below a parent it should precede, breaking the heap.
    time = Math.trunc(time);
    if (this.size === this.cap) this.grow();
    const t = this.t;
    const e = this.ent;
    const c = this.code;
    const v = this.ver;
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.before(time, ent, code, t[p], e[p], c[p])) break;
      t[i] = t[p];
      e[i] = e[p];
      c[i] = c[p];
      v[i] = v[p];
      i = p;
    }
    t[i] = time;
    e[i] = ent;
    c[i] = code;
    v[i] = ver;
  }

  /** Removes and returns the minimum. Sets outT/outEnt/outCode/outVer. */
  pop(): boolean {
    if (this.size === 0) return false;
    const t = this.t;
    const e = this.ent;
    const c = this.code;
    const v = this.ver;
    this.outT = t[0];
    this.outEnt = e[0];
    this.outCode = c[0];
    this.outVer = v[0];

    const last = --this.size;
    if (last === 0) return true;

    const lt = t[last];
    const le = e[last];
    const lc = c[last];
    const lv = v[last];

    let i = 0;
    const half = last >> 1;
    while (i < half) {
      let child = i * 2 + 1;
      const right = child + 1;
      if (right < last && this.before(t[right], e[right], c[right], t[child], e[child], c[child])) child = right;
      if (!this.before(t[child], e[child], c[child], lt, le, lc)) break;
      t[i] = t[child];
      e[i] = e[child];
      c[i] = c[child];
      v[i] = v[child];
      i = child;
    }
    t[i] = lt;
    e[i] = le;
    c[i] = lc;
    v[i] = lv;
    return true;
  }

  peekTime(): number {
    return this.size > 0 ? this.t[0] : 0x7fffffff;
  }

  clear(): void {
    this.size = 0;
  }
}
