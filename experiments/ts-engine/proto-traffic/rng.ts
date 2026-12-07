/**
 * Deterministic pseudo-random generator: xoshiro128** (32-bit state).
 *
 * Why: the whole city must be reproducible from a seed so that a history can be
 * replayed, and because determinism makes performance comparisons and bug
 * reports meaningful. xoshiro128** is fast (pure uint32 arithmetic, no BigInt)
 * and has a period of 2^128-1.
 */
function rotl(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

const INV32 = 2.3283064365386963e-10; // 2^-32

export class Rng {
  s0 = 0;
  s1 = 0;
  s2 = 0;
  s3 = 0;
  private spare = 0;
  private hasSpare = false;

  constructor(seed: number) {
    this.reseed(seed);
  }

  /** splitmix32 expansion so that nearby seeds produce very different streams. */
  reseed(seed: number): void {
    let x = (seed ^ 0x9e3779b9) >>> 0;
    const sm = (): number => {
      x = (x + 0x9e3779b9) >>> 0;
      let z = x;
      z = Math.imul(z ^ (z >>> 16), 0x21f0aaad) >>> 0;
      z = Math.imul(z ^ (z >>> 15), 0x735a2d97) >>> 0;
      return (z ^ (z >>> 15)) >>> 0;
    };
    this.s0 = sm();
    this.s1 = sm();
    this.s2 = sm();
    this.s3 = sm();
    if (((this.s0 | this.s1 | this.s2 | this.s3) >>> 0) === 0) this.s0 = 1;
    this.hasSpare = false;
  }

  next(): number {
    let s0 = this.s0;
    let s1 = this.s1;
    let s2 = this.s2;
    let s3 = this.s3;
    const result = Math.imul(rotl(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (s1 << 9) >>> 0;
    s2 = (s2 ^ s0) >>> 0;
    s3 = (s3 ^ s1) >>> 0;
    s1 = (s1 ^ s2) >>> 0;
    s0 = (s0 ^ s3) >>> 0;
    s2 = (s2 ^ t) >>> 0;
    s3 = rotl(s3, 11);
    this.s0 = s0;
    this.s1 = s1;
    this.s2 = s2;
    this.s3 = s3;
    return result;
  }

  /** Uniform float in [0, 1). */
  float(): number {
    return this.next() * INV32;
  }

  /** Uniform integer in [0, n). */
  int(n: number): number {
    return Math.floor(this.float() * n);
  }

  /** Uniform integer in [lo, hi]. */
  range(lo: number, hi: number): number {
    return lo + Math.floor(this.float() * (hi - lo + 1));
  }

  /** Uniform float in [lo, hi). */
  uniform(lo: number, hi: number): number {
    return lo + this.float() * (hi - lo);
  }

  chance(p: number): boolean {
    return this.float() < p;
  }

  /** Standard normal via Box-Muller with cached second value. */
  gauss(): number {
    if (this.hasSpare) {
      this.hasSpare = false;
      return this.spare;
    }
    let u = 0;
    let v = 0;
    let s = 0;
    do {
      u = this.float() * 2 - 1;
      v = this.float() * 2 - 1;
      s = u * u + v * v;
    } while (s >= 1 || s === 0);
    const m = Math.sqrt((-2 * Math.log(s)) / s);
    this.spare = v * m;
    this.hasSpare = true;
    return u * m;
  }

  /** Symmetric triangular noise in [-a, a]; cheaper and bounded. */
  tri(a: number): number {
    return (this.float() - this.float()) * a;
  }

  /** Escapes the linear stream cheaply: used when deriving independent sub-streams. */
  fork(): Rng {
    const r = new Rng(0);
    r.s0 = this.next();
    r.s1 = this.next();
    r.s2 = this.next();
    r.s3 = this.next();
    if (((r.s0 | r.s1 | r.s2 | r.s3) >>> 0) === 0) r.s0 = 1;
    return r;
  }
}

/** Stable 32-bit hash used for deterministic name/identity derivation from an id. */
export function hash32(x: number): number {
  let z = x | 0;
  z = Math.imul(z ^ (z >>> 16), 0x7feb352d) >>> 0;
  z = Math.imul(z ^ (z >>> 15), 0x846ca68b) >>> 0;
  return (z ^ (z >>> 16)) >>> 0;
}
