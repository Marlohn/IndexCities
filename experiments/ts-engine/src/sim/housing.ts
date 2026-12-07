import type { World } from './world.ts';
import { HOME, MIN_PER_YEAR, MIN_PER_DAY } from './constants.ts';
import { B } from './balance.ts';
import { EV } from '../core/hist.ts';
import { payHousehold, householdLiquidity } from './economy.ts';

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
    // Overcrowding is allowed as a last resort: a large family with no unit
    // that fits would otherwise be homeless next to vacant homes. The penalty
    // makes it chosen only when nothing better exists.
    const overload = Math.max(0, w.oOcc[o] + members - w.oCap[o]);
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
    const score =
      w.oQuality[o] * 2.2 - share / 600 + privacy + fit - w.oOcc[o] * 0.03 - overload * 0.8;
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

/**
 * Advances every construction site by one day. A completed work becomes a
 * home; until then the unit does not exist for the housing market.
 */
export function advanceConstruction(w: World): void {
  for (let s = 0; s < w.siteCount; ) {
    w.siteDaysLeft[s]--;
    if (w.siteDaysLeft[s] > 0) {
      s++;
      continue;
    }
    buildHome(w, w.siteKind[s], w.siteDistrict[s]);
    w.siteCount--;
    w.siteKind[s] = w.siteKind[w.siteCount];
    w.siteDistrict[s] = w.siteDistrict[w.siteCount];
    w.siteDaysLeft[s] = w.siteDaysLeft[w.siteCount];
    w.siteCost[s] = w.siteCost[w.siteCount];
  }
}

/**
 * Refreshes the cars a household owns: one per driving-age adult (18-64),
 * capped at three. It bounds how many car entities the family can have on the
 * network at once (SPEC: the car belongs to an adult and relatives ride along).
 */
export function refreshHouseholdCars(w: World, h: number, now: number): void {
  let adults = 0;
  for (let m = w.hHead[h]; m >= 0; m = w.sMemNext[m]) {
    const age = (now - w.sBirth[m]) / MIN_PER_YEAR;
    if (age >= 18 && age < 65) adults++;
  }
  w.hCars[h] = Math.min(3, adults);
}

/** Monthly rent, utilities, eviction, moving decisions and construction. */export function monthlyHousing(w: World, now: number): void {
  const n = w.aliveHouseholdCount;
  const list = w.aliveHouseholds;
  const members = w.hMembers;
  const cash = w.hCash;

  let homeless = 0;

  for (let k = 0; k < n; k++) {
    const h = list[k];
    if (w.hAlive[h] === 0) continue;
    refreshHouseholdCars(w, h, now);
  }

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

    // Shared homes split the rent between their households. An owner-occupant
    // owes no rent to itself (the audit found rent flowing from the owner to
    // the treasury).
    const owner = w.oOwner[home];
    const ownsHome = owner === h;
    const rent = ownsHome ? 0 : w.oRent[home] / Math.max(1, w.oHouseholds[home]);
    w.hRent[h] = rent;
    // Water and electricity are billed separately, by real consumption
    // (monthlyInfrastructure), so the rent charge is only the rent.
    const due = rent;
    // No fictitious negative balance (SPEC): the household pays what it can
    // raise (cash and its members' wallets) and the rest is real arrears owed
    // to the owner or the city.
    const paid = payHousehold(w, h, due);
    if (owner >= 0 && !ownsHome && w.hAlive[owner] === 1) w.hCash[owner] += paid;
    else w.treasury += paid;
    w.hArrears[h] += due - paid;
    // Automatic recovery when there is money: arrears are paid before new
    // spending, to the same creditor.
    if (w.hArrears[h] > 0 && cash[h] > 200) {
      const recover = Math.min(w.hArrears[h], cash[h] * 0.2);
      cash[h] -= recover;
      w.hArrears[h] -= recover;
      if (owner >= 0 && !ownsHome && w.hAlive[owner] === 1) w.hCash[owner] += recover;
      else w.treasury += recover;
    }

    // Savings above three months of expenses return to the household economy
    // (small local AI decision, pending human review): money parked in a
    // wallet neither consumes nor hires, and the SPEC keeps the money supply
    // circulating through real agents.
    const meal = B.PRICE_FOOD * w.priceLevel * w.foodPrice;
    const monthlyFood = Math.max(1, w.hMembers[h]) * 3 * 30 * meal;
    const reserve = 3 * (due + monthlyFood);
    let liquidity = householdLiquidity(w, h);
    if (liquidity > reserve) {
      let excess = liquidity - reserve;
      for (let m2 = w.hHead[h]; m2 >= 0 && excess > 0; m2 = w.sMemNext[m2]) {
        const take = Math.min(Math.max(0, w.sCash[m2]), excess);
        w.sCash[m2] -= take;
        w.hCash[h] += take;
        excess -= take;
      }
    }

    // Property tax (SPEC: six municipal controls by use and density), charged
    // to the real owner of the property, monthly as one twelfth of the annual
    // rate over the market value. Unpaid amounts are arrears like the rent.
    if (w.oOwner[home] === h) {
      const rate = w.oKind[home] === HOME.APARTMENT ? w.cfg.taxResHigh : w.cfg.taxResLow;
      const tax = (w.oPrice[home] * rate) / 12;
      const pay = Math.min(Math.max(0, cash[h]), tax);
      cash[h] -= pay;
      w.treasury += pay;
      w.propertyTaxMonth += pay;
      w.hArrears[h] += tax - pay;
    }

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

    // Means-tested housing aid for households that cannot pay the month's due.
    if (paid < due) {
      const aid = Math.min((due - paid) * 0.6, 700);
      cash[h] += aid;
      w.treasury -= aid;
    }

    // An owner is never evicted from their own home for arrears: the tax debt
    // remains, the property does not move.
    if (!ownsHome && rent > 0 && w.hArrears[h] > rent * 3) {
      // Minors cannot be held responsible for rent: the city keeps them
      // housed (guardianship) instead of evicting children to the street.
      let minorsOnly = true;
      for (let m = w.hHead[h]; m >= 0; m = w.sMemNext[m]) {
        if ((now - w.sBirth[m]) / MIN_PER_YEAR >= 18) minorsOnly = false;
      }
      if (minorsOnly) {
        // The creditor absorbs the debt: arrears are forgiven, no cash moves.
        // Subtracting them from the treasury destroyed money (audit finding).
        w.hArrears[h] = 0;
        continue;
      }
      // Evicted for real arrears: try the cheapest home available, else
      // become homeless. The creditor collects what exists and absorbs the
      // rest as a real loss (SPEC: proportional settlement, no magic debt
      // that follows the family forever and evicts it every month).
      const settle = Math.min(Math.max(0, cash[h]), w.hArrears[h]);
      cash[h] -= settle;
      const creditor = w.hHome[h] >= 0 ? w.oOwner[w.hHome[h]] : -1;
      if (creditor >= 0 && creditor !== h && w.hAlive[creditor] === 1) w.hCash[creditor] += settle;
      else w.treasury += settle;
      w.hArrears[h] = 0;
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

    // Homeownership: a household that can pay the full price buys a vacant
    // municipal home (the city built it and receives the payment), becomes its
    // owner and moves in. No mortgage: the SPEC has no private loans.
    if (w.oOwner[home] < 0 && cash[h] > 20_000 && w.rng.float() < 0.05) {
      const o = findHomeFor(w, h, Math.max(rent, 600), sz);
      if (o >= 0 && w.oHouseholds[o] === 0 && w.oOwner[o] < 0 && cash[h] >= w.oPrice[o]) {
        cash[h] -= w.oPrice[o];
        w.treasury += w.oPrice[o];
        w.oOwner[o] = h;
        w.oOwnerNext[o] = w.hOwnedHead[h];
        w.hOwnedHead[h] = o;
        moveHouseholdTo(w, h, o, now);
        w.homesSold++;
        continue;
      }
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

  // Construction targets one unit per household plus a small vacancy buffer,
  // and also enough *beds* for the people: a family of five in a four-bed unit
  // is overcrowded even when the city has one home per household (47% of
  // households were overcrowded, halving their fertility).
  const targetUnits = Math.ceil(w.householdCount * 1.04);
  let totalBeds = 0;
  for (let k = 0; k < hn; k++) totalBeds += w.oCap[homes[k]];
  const bedGap = Math.ceil(w.population * 1.15) - totalBeds;
  const unitGap = targetUnits - hn;
  let build = unitGap > 0 ? Math.min(20, Math.max(1, Math.ceil(unitGap / 12))) : 0;
  if (bedGap > 0) build = Math.max(build, Math.min(20, Math.max(1, Math.ceil(bedGap / 30))));
  if (homeless > 5) build += 2;
  if (build === 0 && vacancyUnits < 0.02) build = 1;
  for (let b = 0; b < build && w.oHigh + w.siteCount < w.cfg.homeCapacity; b++) {
    if (w.siteCount >= w.siteKind.length) break;
    const district = (w.rng.float() * w.nodeCount) | 0;
    // Construction is a real municipal commitment: materials and equipment
    // are imported, so the treasury pays and the money leaves the local
    // supply (counted as imported capital, like any other capital good).
    // Without money, the city cannot build, however many households wait.
    const cost = 110_000;
    if (w.treasury < cost) break;
    w.treasury -= cost;
    w.payExternal(cost, 'capital');
    // Informal housing appears when poor households cannot afford formal rent.
    // At least one shack per month while there are people on the street gives
    // the poorest a stock they can actually pay for.
    const kind =
      homeless > 10 && (b === 0 || w.rng.float() < 0.4)
        ? HOME.SHACK
        : w.rng.float() < 0.45
          ? HOME.APARTMENT
          : HOME.HOUSE;
    // The home does not exist yet: it is an ordered work that takes time. A
    // household cannot move into it before completion.
    const s = w.siteCount++;
    w.siteKind[s] = kind;
    w.siteDistrict[s] = district;
    w.siteDaysLeft[s] = B.BUILD_DAYS;
    w.siteCost[s] = cost;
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

  // Rent and utilities are paid to the owner of the home (or to the city if it
  // is municipal), not conjured away: see the ownership rule in monthlyHousing.
}
