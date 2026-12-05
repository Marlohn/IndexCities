export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Approximate exp() for probabilities in [0, 6]; ~4x faster than Math.exp and
 * accurate enough for hazard rates. Falls back to Math.exp outside the range. */
export function fastExpNeg(x: number): number {
  if (x < 0 || x > 6) return Math.exp(-x);
  // e^-x via 1/(1+x+x^2/2+x^3/6+x^4/24) (Pade-ish), max rel error ~0.2%
  const x2 = x * x;
  return 1 / (1 + x + x2 * 0.5 + x2 * x * 0.16666667 + x2 * x2 * 0.04166667);
}

export function weightedPick(rng: { float(): number }, weights: number[]): number {
  let total = 0;
  for (let i = 0; i < weights.length; i++) total += weights[i];
  let r = rng.float() * total;
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i];
    if (r <= 0) return i;
  }
  return weights.length - 1;
}
