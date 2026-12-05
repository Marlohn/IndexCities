import type { World } from './world.ts';
import { HOME, MIN_PER_YEAR, MIN_PER_DAY } from './constants.ts';
import { B } from './balance.ts';
import { EV } from '../core/hist.ts';

/**
 * Housing market.
 *
 * Homes are physical, finite and located in a district, so moving changes a
 * household's commute, which changes traffic, which changes everyone else's
 * commute. Rent is a real monthly cost that can push a family into debt and
 * eventually into a shack or onto the street. Construction responds to vacancy.
 */

export function buildHome(w: World, kind: number, district: number): number {
  const r = w.rng.float();
  let cap: number;
  let quality: number;
  let rent: number;
  let price: number;
  if (kind === HOME.APARTMENT) {
    cap = 4;
    quality = 0.55 + r * 0.35;
    rent = 900 + r * 900;
    price = 260_000 + r * 260_000;
  } else if (kind === HOME.SHACK) {
    cap = 3;
    quality = 0.12 + r * 0.2;
    rent = 180 + r * 160;
    price = 45_000 + r * 30_000;
  } else {
    cap = 3 + (r < 0.35 ? 1 : 0);
    quality = 0.35 + r * 0.4;
    rent = 540 + r * 620;
    price = 150_000 + r * 160_000;
  }
  return w.allocHome(kind, cap, quality, rent, district, price);
}

export function assignHome(w: World, h: number, o: number): void {
  const ww = w;
  const old = ww.hHome[h];
  if (old === o) return;
  if (old >= 0) releaseHome(ww, h);
  ww.hHome[h] = o;
  let i = ww.hHead[h];
  let n = 0;
  while (i >= 0) {
    ww.sHome[i] = o;
    n++;
    i = ww.sMemNext[i];
  }
  ww.oOcc[o] += n;
  ww.oHouseholds[o]++;
  // Shared homes split the rent between their households.
  ww.hRent[h] = ww.oRent[o] / Math.max(1, ww.oHouseholds[o]);
}

export function releaseHome(w: World, h: number): void {
  const o = w.hHome[h];
  if (o < 0) return;
  let i = w.hHead[h];
  let n = 0;
  while (i >= 0) {
    w.sHome[i] = -1;
    n++;
    i = w.sMemNext[i];
  }
  w.oOcc[o] -= n;
  if (w.oOcc[o] < 0) w.oOcc[o] = 0;
  w.oHouseholds[o]--;
  if (w.oHouseholds[o] < 0) w.oHouseholds[o] = 0;
  w.hHome[h] = -1;
  w.hRent[h] = 0;
}

/**
 * Samples the live home list and returns the best affordable match, or -1.
 * Sampling (not a full scan) keeps moving cheap even with 100k homes while
 * still producing sensible choices.
 */
export function findHomeFor(w: World, h: number, budget: number, members: number): number {
  const n = w.aliveHomeCount;
  if (n === 0) return -1;
  const list = w.aliveHomes;
  let best = -1;
  let bestScore = -Infinity;
  const tries = Math.min(28, n);
  for (let t = 0; t < tries; t++) {
    const o = list[(w.rng.float() * n) | 0];
    if (w.oAlive[o] === 0) continue;
    if (w.oOcc[o] + members > w.oCap[o]) continue;
    // What the household would actually pay after joining: rent is split
    // between the families sharing the unit. Affordability must be checked
    // against that share, not against the whole unit rent.
    const after = w.oHouseholds[o] + 1;
    if (after > 4) continue;
    const share = w.oRent[o] / after;
    if (share > budget) continue;
    // People strongly prefer a home of their own: a shared unit carries a
    // privacy penalty and a vacant unit a bonus. Without this, split rent made
    // sharing look cheap and households piled into apartments while a third of
    // the stock stood empty.
    const privacy = after === 1 ? 0.9 : -0.7 * (after - 1);
    const fit = w.oCap[o] >= members ? 0.4 : 0;
    const score = w.oQuality[o] * 2.2 - share / 600 + privacy + fit - w.oOcc[o] * 0.03;
    if (score > bestScore) {
      bestScore = score;
      best = o;
    }
  }
  return best;
}

export function moveHouseholdTo(w: World, h: number, o: number, now: number): void {
  if (o < 0) return;
  assignHome(w, h, o);
  w.hMovedAt[h] = now;
  w.hist.add(now, EV.MOVE_IN, w.hHead[h] >= 0 ? w.sId[w.hHead[h]] : h, h, o);
  w.yearMoves++;
  w.dayMoves++;
}

/** Monthly rent, utilities, eviction, moving decisions and construction. */
export function monthlyHousing(w: World, now: number): void {
  const n = w.aliveHouseholdCount;
  const list = w.aliveHouseholds;
  const members = w.hMembers;
  const cash = w.hCash;

  let homeless = 0;

  for (let k = 0; k < n; k++) {
    const h = list[k];
    if (w.hAlive[h] === 0) continue;
    const home = w.hHome[h];
    const sz = members[h] || 1;

    if (home < 0) {
      homeless++;
      // A homeless household still needs a realistic minimum budget: the
      // cheapest formal rent is around 300-450, and housing aid only reaches
      // households that already have an address. Leaving the budget at 250
      // trapped migrants on the street next to vacant homes.
      const budget = Math.max(800, cash[h] * 0.12);
      const o = findHomeFor(w, h, budget, sz);
      if (o >= 0) moveHouseholdTo(w, h, o, now);
      continue;
    }

    // Shared homes split the rent between their households.
    const rent = w.oRent[home] / Math.max(1, w.oHouseholds[home]);
    w.hRent[h] = rent;
    const utilities = B.UTILITIES_DAY * 30;
    cash[h] -= rent + utilities;
    // Rent and utilities are municipal income, not a leak: they come back as
    // public services and transfers further down.
    w.treasury += rent + utilities;

    // Child benefit: keeps families with young children solvent and makes
    // fertility respond to policy, not only to biology.
    let kids = 0;
    let m = w.hHead[h];
    while (m >= 0) {
      if ((now - w.sBirth[m]) / MIN_PER_YEAR < 18) kids++;
      m = w.sMemNext[m];
    }
    if (kids > 0) {
      const benefit = kids * B.CHILD_BENEFIT;
      cash[h] += benefit;
      w.treasury -= benefit;
    }

    if (cash[h] < 0) {
      // Means-tested housing aid for households that cannot pay rent.
      const aid = Math.min(rent * 0.6, 700);
      cash[h] += aid;
      w.treasury -= aid;
    }

    if (cash[h] < -rent * 3) {
      // Evicted: try the cheapest home available, else become homeless.
      const cheap = findHomeFor(w, h, Math.max(150, rent * 0.7), sz);
      if (cheap >= 0 && cheap !== home) {
        moveHouseholdTo(w, h, cheap, now);
        w.hist.add(now, EV.EVICTED, w.sId[w.hHead[h]], h, rent);
      } else {
        releaseHome(w, h);
        w.hist.add(now, EV.EVICTED, w.sId[w.hHead[h]], h, rent);
      }
      continue;
    }

    // Moving: crowding, a desire for privacy, or aspiration for a better home.
    const occ = w.oOcc[home];
    const cap = w.oCap[home];
    const sharing = w.oHouseholds[home] > 1;
    // Moving is costly and disruptive, so a household stays put for a while
    // after a move. Without this, a privacy move to a cheap empty unit was
    // followed by an aspiration move to a better shared unit and back, every
    // month. Crowding still forces a move immediately.
    const recentlyMoved =
      w.hMovedAt[h] >= 0 && now - w.hMovedAt[h] < B.MOVE_COOLDOWN_DAYS * MIN_PER_DAY;
    const wantsPrivacy =
      !recentlyMoved && sharing && cash[h] > rent * 10 && w.rng.float() < 0.25;
    const wantsBetter =
      !recentlyMoved &&
      cash[h] > rent * 8 &&
      w.oQuality[home] < 0.45 &&
      w.rng.float() < 0.35;
    if (occ > cap || wantsPrivacy || wantsBetter) {
      const budget = Math.max(rent * 1.5, cash[h] * 0.09 + 200);
      const o = findHomeFor(w, h, budget, sz);
      if (o >= 0 && o !== home) {
        const ownUnit = w.oHouseholds[o] === 0;
        const better = w.oQuality[o] > w.oQuality[home] + 0.05;
        // A privacy move accepts any vacant unit; an aspiration move must
        // actually improve quality; a crowding move only needs enough beds.
        if (occ > cap || (wantsPrivacy && ownUnit) || (better && !sharing)) {
          moveHouseholdTo(w, h, o, now);
        }
      }
    }
  }

  // Vacancy is measured in *units*, not beds: a home shared by two families is
  // occupied even if it has spare bed capacity. Basing rents on bed capacity
  // made rents collapse to zero as households doubled up.
  const hn = w.aliveHomeCount;
  const homes = w.aliveHomes;
  let vacantUnits = 0;
  for (let k = 0; k < hn; k++) {
    const o = homes[k];
    if (w.oHouseholds[o] === 0) vacantUnits++;
  }
  const vacancyUnits = hn > 0 ? vacantUnits / hn : 1;

  // Construction targets one unit per household plus a small vacancy buffer.
  // Measuring only empty *units* missed the real shortage: when households
  // double up, vacancy can look healthy while families still share a home.
  const targetUnits = Math.ceil(w.householdCount * 1.04);
  const needed = targetUnits - hn;
  let build = needed > 0 ? Math.min(20, Math.max(1, Math.ceil(needed / 12))) : 0;
  if (homeless > 5) build += 2;
  if (build === 0 && vacancyUnits < 0.02) build = 1;
  for (let b = 0; b < build && w.oHigh < w.cfg.homeCapacity; b++) {
    const district = (w.rng.float() * w.nodeCount) | 0;
    // Informal housing appears when poor households cannot afford formal rent.
    // At least one shack per month while there are people on the street gives
    // the poorest a stock they can actually pay for.
    const kind =
      homeless > 10 && (b === 0 || w.rng.float() < 0.4)
        ? HOME.SHACK
        : w.rng.float() < 0.45
          ? HOME.APARTMENT
          : HOME.HOUSE;
    buildHome(w, kind, district);
  }

  // Rent drift with unit occupancy. Floors differ by kind: a shack can be
  // very cheap, a house or apartment cannot fall below upkeep.
  const drift = vacancyUnits < 0.02 ? 0.006 : vacancyUnits < 0.05 ? 0.003 : vacancyUnits > 0.1 ? -0.004 : 0;
  if (drift !== 0) {
    for (let k = 0; k < hn; k++) {
      const o = homes[k];
      const floor = w.oKind[o] === HOME.SHACK ? 160 : w.oKind[o] === HOME.APARTMENT ? 450 : 300;
      w.oRent[o] = Math.max(floor, w.oRent[o] * (1 + drift));
    }
  }

  // Budget surplus above a reserve is returned to citizens as a dividend,
  // keeping the money supply bounded and demand alive.
  if (w.treasury > B.DIVIDEND_THRESHOLD) {
    const pool = (w.treasury - B.DIVIDEND_THRESHOLD) * B.DIVIDEND_RATE;
    w.treasury -= pool;
    const per = pool / Math.max(1, w.population);
    for (let k = 0; k < n; k++) {
      const h = list[k];
      if (w.hAlive[h] === 1) w.hCash[h] += per * w.hMembers[h];
    }
  }
}
