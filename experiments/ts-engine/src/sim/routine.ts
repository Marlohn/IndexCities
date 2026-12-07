import type { World } from './world.ts';
import { B } from './balance.ts';
import { clamp } from '../core/math.ts';
import { MIN_PER_DAY, MIN_PER_YEAR, SECTOR, SEV } from './constants.ts';
import { takeTrip, pickMode, MODE } from './traffic.ts';
import { deliverFood, foodShops, stockFood, perShopFoodTarget, householdLiquidity } from './economy.ts';
import { EKIND } from './entities.ts';

/**
 * The working day of one Sim as a chain of independent events.
 *
 * Planning an activity is not executing it. The daily event only decides the
 * schedule and pushes the first event; each following event re-reads the world
 * as it is at that exact minute:
 *
 *   DEPART    - the route is checked again; a street closed after planning
 *               cancels the trip and the day's pay.
 *   ARRIVE    - the Sim is physically at the workplace; the shift end is fixed.
 *   SHIFT_END - production (only for workers present at their firm), wage (only
 *               after working), lunch, then shopping or going home.
 *   SHOP      - a real trip to a shop; meals are bought there, if the shop is
 *               staffed, has stock, and the streets connect it.
 *   HOME      - the return trip, dinner from the pantry, and the next day.
 *
 * `positionAt` in world.ts derives where the Sim is at any minute from the
 * itinerary recorded here, without processing every second.
 */

/** Reference meal price: the cheapest shop price, used for planning only. The
 * price actually paid is the chosen shop's own price (see shop()). */
export function mealPrice(w: World): number {
  let min = Infinity;
  for (let s = 0; s < w.shopListCount; s++) {
    const p = w.fPrice[w.shopList[s]];
    if (p > 0 && p < min) min = p;
  }
  return Number.isFinite(min) ? min : w.priceLevel * 6;
}

/**
 * Drives one car trip: the car only moves if the city has fuel in stock and
 * the household can pay for it. Returns false when the trip must be taken by
 * another mode. This is what makes fuel a real constraint instead of a number.
 */
export function useFuel(w: World, i: number): boolean {
  if (w.fuelStock < B.FUEL_PER_TRIP) return false;
  const h = w.sHousehold[i];
  const cost = B.FUEL_PRICE * B.FUEL_PER_TRIP * w.priceLevel;
  if (h >= 0 && w.hCash[h] < cost) return false;
  w.fuelStock -= B.FUEL_PER_TRIP;
  if (h >= 0) w.hCash[h] -= cost;
  else w.sCash[i] -= cost;
  w.fuelSpendToday += cost;
  return true;
}

/** Meals a household can keep at home. */
export function pantryCapacity(w: World, h: number): number {
  return Math.max(3, w.hMembers[h] * 6);
}

/**
 * Eats one meal from the household pantry and returns the food points it
 * restores. Returns 0 when the pantry is empty: hunger is a real consequence
 * of not having shopped, never a silently conjured meal.
 */
export function eatFromPantry(w: World, i: number, points: number): number {
  const h = w.sHousehold[i];
  if (h < 0) return 0;
  if (w.hPantry[h] < 1) return 0;
  w.hPantry[h] -= 1;
  w.mealsEatenToday++;
  return points;
}

function payFares(w: World, i: number, trips: number): void {
  if (trips <= 0) return;
  const h = w.sHousehold[i];
  const fares = trips * B.FARE * w.priceLevel;
  if (h >= 0) w.hCash[h] -= fares;
  else w.sCash[i] -= fares;
  w.sectorSpend[1] += fares * 0.5;
  w.treasury += fares * 0.5;
}

/**
 * Whether this Sim can drive right now: the city has fuel and the household
 * can pay for it. Used when choosing the mode; the fuel is consumed only when
 * the trip really happens (see depart).
 */
export function canDrive(w: World, i: number): boolean {
  if (w.fuelStock < B.FUEL_PER_TRIP) return false;
  const h = w.sHousehold[i];
  return h < 0 || w.hCash[h] >= B.FUEL_PRICE * B.FUEL_PER_TRIP * w.priceLevel;
}

/** Mode choice with the fuel constraint: no fuel means bus instead of car. */
export function chooseMode(w: World, i: number, hh: number, age: number, est: number): number {
  const mode = pickMode(w, i, hh, age, est);
  if (mode === MODE.CAR && !canDrive(w, i)) return MODE.BUS;
  return mode;
}

/** Entry point called by the world's event loop for non-daily events. */
export function routineEvent(w: World, i: number, now: number, code: number): void {
  switch (code) {
    case SEV.DEPART:
      depart(w, i, now);
      break;
    case SEV.ARRIVE:
      arrive(w, i, now);
      break;
    case SEV.SHIFT_END:
      shiftEnd(w, i, now);
      break;
    case SEV.SHOP:
      shop(w, i, now);
      break;
    case SEV.HOME:
      home(w, i, now);
      break;
    default:
      break;
  }
}

/** Leaving home for work. The route is re-checked against the network now. */
export function depart(w: World, i: number, now: number): void {
  const home = w.sHome[i];
  const origin = home >= 0 ? w.oDistrict[home] : w.sPos[i];
  const f = w.sJob[i];
  // A jobless adult in stress mode still travels to a task/shop destination.
  const dest = f >= 0 ? w.fDistrict[f] : w.sStressDest[i];
  w.sPos[i] = origin;
  const est = dest >= 0 ? w.travelMinutes(origin, dest, now) : -1;
  if (dest < 0 || est < 0) {
    // Cannot reach the workplace: the day is lost, with no pay and no output.
    w.missedWorkToday++;
    w.sTripDest[i] = -1;
    w.scheduleSim(i, now + 5 * 60, SEV.HOME);
    return;
  }
  const age = (now - w.sBirth[i]) / MIN_PER_YEAR;
  w.diagDepart[(f >= 0 ? 0 : 1) * 96 + (((now % MIN_PER_DAY) / 15) | 0)]++;
  const mode = chooseMode(w, i, w.sHousehold[i], age, est);
  // The fuel is consumed only now, when the trip is really taken; if it ran
  // out since the day was planned, the Sim takes the bus.
  if (mode === MODE.CAR) w.carAttempts++;
  const actualMode = mode === MODE.CAR && !useFuel(w, i) ? MODE.BUS : mode;
  const trace = w.traffic !== null && w.traffic.pedOracle && i === 62;
  if (trace) {
    const old = w.sEntity[i];
    w.traffic!.handlerTrail.push(
      `depart sim ${i} now ${now} mode ${mode} actual ${actualMode} sEntity ${old} ` +
        `oldActive ${old >= 0 ? w.traffic!.active[old] : -1} oldWalking ${old >= 0 ? w.traffic!.pedWalking[old] : -1}`,
    );
  }
  if (mode === MODE.CAR && actualMode !== MODE.CAR) w.carFallbacks++;
  if (w.cfg.physicalTraffic && w.traffic) {
    // The trip is an entity: it occupies a lane slot (car) or the sidewalk
    // (pedestrian). ARRIVE is scheduled by the entity on physical arrival.
    // A minor never drives: they walk (a real pedestrian) or ride along.
    const isMinor = (now - w.sBirth[i]) / MIN_PER_YEAR < 18;
    const kind = actualMode === MODE.CAR && !isMinor ? EKIND.CAR : EKIND.PED;
    const homeIdx = w.sHome[i];
    // The car leaves its street spot: the spot is free again.
    if (w.sParkedAt[i] >= 0 && w.traffic) {
      w.traffic.parking[w.sParkedAt[i]]--;
      w.sParkedAt[i] = -1;
    }
    const e = w.traffic.spawnSim(i, origin, dest, kind, SEV.ARRIVE, now * 60);
    if (e === -2) {
      // The street in front is full: the car waits inside its own garage
      // instead of appearing in the lane (SPEC: vehicles leave garages first).
      if (w.sDepartTries[i]++ < 6) {
        w.scheduleSim(i, now + 10, SEV.DEPART);
        return;
      }
    }
    if (e < 0) {
      w.missedWorkToday++;
      w.sTripDest[i] = -1;
      w.scheduleSim(i, now + 5 * 60, SEV.HOME);
      return;
    }
    // The car is now on the street: its private garage spot is free.
    if (homeIdx >= 0) w.oGarage[homeIdx] = 0;
    payFares(w, i, 1);
    w.sEntity[i] = e;
    w.sTripDest[i] = dest;
    w.sTripDepart[i] = now;
    w.sTripArrive[i] = now + Math.ceil(est);
    w.sTripBack[i] = w.sShiftEnd[i];
    w.sTripMode[i] = actualMode;
    if (trace) w.traffic!.handlerTrail.push(`  spawn ret ${e} kind ${kind}`);
    return;
  }
  const trip = takeTrip(w, origin, dest, now, actualMode);
  if (trip < 0) {
    w.missedWorkToday++;
    w.sTripDest[i] = -1;
    w.scheduleSim(i, now + 5 * 60, SEV.HOME);
    return;
  }
  payFares(w, i, 1);
  w.sEnergy[i] = clamp(w.sEnergy[i] - trip * B.COMMUTE_ENERGY_PER_MIN, 0, 100);
  w.sFun[i] = clamp(w.sFun[i] - trip * B.COMMUTE_FUN_PER_MIN, 0, 100);
  const arriveAt = now + Math.ceil(trip);
  w.sTripDest[i] = dest;
  w.sTripDepart[i] = now;
  w.sTripArrive[i] = arriveAt;
  // Shift end is a minute of the day; the itinerary is in absolute minutes.
  w.sTripBack[i] = w.sShiftEnd[i];
  w.sTripMode[i] = actualMode;
  w.scheduleSim(i, arriveAt, SEV.ARRIVE);
}

/** Physically at the workplace: measure lateness and wait for the shift end. */
export function arrive(w: World, i: number, now: number): void {
  w.sPos[i] = w.sTripDest[i];
  if (w.sArriveMinute[i] >= 0) {
    w.arriveDelaySum += now - w.sArriveMinute[i];
    w.arriveDelayN++;

  }
  // The commute is measured where the trip actually ends (analytic or
  // physical arrival), never when it is planned.
  const travelled = w.sTripDepart[i] >= 0 ? now - w.sTripDepart[i] : 0;
  if (travelled > 0) {
    w.sCommute[i] = travelled;
    w.totalCommuteMin += travelled;
    w.commuteSamples++;
    // Car-only average, for the transport criterion (<45 min).
    if (w.sTripMode[i] === MODE.CAR) {
      w.carCommuteSum += travelled;
      w.carCommuteN++;
    }
  }
  w.sLateMin[i] = Math.max(0, Math.min(120, now - w.sShiftStart[i]));
  const end = Math.max(now + 60, w.sShiftEnd[i]);
  w.scheduleSim(i, end, SEV.SHIFT_END);
}

/** End of the shift: work is now done, so production and pay can happen. */
export function shiftEnd(w: World, i: number, now: number): void {
  const h = w.sHousehold[i];
  const f = w.sJob[i];
  const late = w.sLateMin[i];

  w.sEnergy[i] = clamp(w.sEnergy[i] - B.WORK_ENERGY, 0, 100);
  w.sFun[i] = clamp(w.sFun[i] - B.WORK_FUN, 0, 100);
  w.sSocial[i] = clamp(w.sSocial[i] + B.WORK_SOCIAL, 0, 100);
  w.sFood[i] = clamp(w.sFood[i] + eatFromPantry(w, i, B.MEAL_LUNCH), 0, 100);

  if (f >= 0 && w.fAlive[f] === 1) {
    // Production only while the worker is actually present at the firm, and
    // only with the water and power the firm actually receives: a blackout
    // stops the machines, it does not just lower a number.
    if (w.fSector[f] === SECTOR.INDUSTRY) {
      // Adaptive production (SPEC): the farm produces according to real sales
      // and available stock, keeping a simple operational reserve. A farm
      // whose warehouse is full and whose goods do not sell stays idle - its
      // workers are still paid, so overcapacity is a real cost, not free output.
      const target = Math.max(100, w.fSold[f] * 2);
      const room = target - w.fFood[f];
      if (room > 0) {
        const made = Math.min(B.FOOD_PER_WORKER_DAY, room) * w.serviceFactor;
        w.fFood[f] = Math.min(B.FOOD_FIRM_CAP, w.fFood[f] + made);
        w.foodProducedToday += made;
      }
    }
    // The wage is paid after the work, never before the departure.
    const gross = (w.sSalary[i] / 250) * Math.max(0.75, 1 - late / 480);
    const tax = gross * w.cfg.taxRate;
    w.treasury += tax;
    w.fCost[f] += gross;
    w.fCash[f] -= gross;
    const net = gross - tax;
    if (h >= 0) w.hCash[h] += net * 0.85;
    else w.sCash[i] += net * 0.85;
    w.sCash[i] += net * 0.15;
    w.wagesPaidToday += gross;
    w.shiftsWorkedToday++;

    // Everyday consumption out of the wage, as in the daily pass.
    if (h >= 0 && net > 0 && w.hCash[h] > 0) {
      const disc = Math.min(w.hCash[h] * 0.2, net * B.CONSUMPTION_PROPENSITY);
      w.hCash[h] -= disc;
      w.sectorSpend[0] += disc * 0.35;
      w.sectorSpend[1] += disc * 0.45;
      w.sectorSpend[2] += disc * 0.2;
    }
  }

  if (late > 15) w.sHappiness[i] = Math.max(0, w.sHappiness[i] - Math.min(8, late / 10));

  // After work: restock the pantry if it is low, otherwise go home.
  const pantryLow = h >= 0 && w.hPantry[h] < w.hMembers[h] * 2;
  if (pantryLow && w.shopListCount > 0 && !w.cfg.noShop) w.scheduleSim(i, now + 15, SEV.SHOP);
  else w.scheduleSim(i, now + 15, SEV.HOME);
}

/** A real errand to a shop: meals only change hands after the trip. */
export function shop(w: World, i: number, now: number): void {
  const h = w.sHousehold[i];
  // Deliveries that already arrived are unloaded; a low shelf dispatches
  // trucks right now (they arrive after their trip, never instantly).
  deliverFood(w, now);
  const shops = foodShops(w);
  const perShop = perShopFoodTarget(w, shops.openShops);
  let low = false;
  for (let s = 0; s < w.shopListCount && !low; s++) {
    if (w.fFood[w.shopList[s]] < perShop * 0.5) low = true;
  }
  if (low) stockFood(w, now, perShop);

  const home = w.sHome[i];
  const origin = home >= 0 ? w.oDistrict[home] : w.sPos[i];

  // Choose among a few candidate shops: the nearest one with stock (SPEC:
  // price, distance and availability), not just the fullest, which starved
  // every other shop of customers. Bounded search, no full scan per Sim.
  let shopFirm = -1;
  let bestScore = -Infinity;
  const here = w.sPos[i] >= 0 ? w.sPos[i] : origin;
  const G = w.cfg.grid;
  const hx = here % G;
  const hy = (here / G) | 0;
  const tries = Math.min(4, w.shopListCount);
  for (let t = 0; t < tries; t++) {
    const f = w.shopList[(w.rng.float() * w.shopListCount) | 0];
    if (w.fAlive[f] === 0) continue;
    const d = w.fDistrict[f];
    const dist = Math.abs((d % G) - hx) + Math.abs(((d / G) | 0) - hy);
    // Customers weigh availability, distance and this shop's own price.
    const score = (w.fFood[f] > 0 ? 100 : 0) - dist - w.fPrice[f] * 3;
    if (score > bestScore) {
      bestScore = score;
      shopFirm = f;
    }
  }
  if (shopFirm < 0 && w.shopListCount > 0) shopFirm = w.shopList[0];
  const from = w.sPos[i] >= 0 ? w.sPos[i] : origin;
  if (shopFirm < 0 || w.fAlive[shopFirm] === 0) {
    w.scheduleSim(i, now + 30, SEV.HOME);
    return;
  }
  const shopDist = w.fDistrict[shopFirm];
  const there = w.travelMinutes(from, shopDist, now);
  const back = w.travelMinutes(shopDist, origin, now + 30);
  if (there < 0 || back < 0) {
    w.scheduleSim(i, now + 30, SEV.HOME);
    return;
  }
  const age = (now - w.sBirth[i]) / MIN_PER_YEAR;
  const mode = pickMode(w, i, h, age, there);
  const t1 = takeTrip(w, from, shopDist, now, mode);
  if (t1 < 0) {
    w.scheduleSim(i, now + 30, SEV.HOME);
    return;
  }
  const arriveShop = now + Math.ceil(t1);
  // Buy from THIS shop's shelf at THIS shop's price: what it has, what the
  // household can pay and what the pantry can hold. The month's rent is
  // reserved.
  const price = w.fPrice[shopFirm];
  const cash = h >= 0 ? w.hCash[h] : w.sCash[i];
  const reserve = h >= 0 ? w.hRent[h] : 0;
  // The family's money is one pool: cash above the month's rent, plus the
  // wallets of its members if the household cash does not cover the purchase.
  const money = Math.max(0, cash - reserve) + (h >= 0 ? householdLiquidity(w, h) - Math.max(0, cash) : 0);
  const space = h >= 0 ? pantryCapacity(w, h) - w.hPantry[h] : 0;
  const units = Math.floor(Math.min(w.fFood[shopFirm], price > 0 ? money / price : 0, Math.max(0, space)));
  if (units <= 0) {
    // Diagnostic only: why did this purchase fail?
    if (money < price) w.shopFailNoMoney++;
    else if (w.fFood[shopFirm] < 1) w.shopFailNoStock++;
    else w.shopFailNoRoute++;
  }
  if (units > 0 && h >= 0) {
    // Cost of goods sold leaves the shelf value with the goods (average cost).
    const unitCost = w.fFood[shopFirm] > 0 ? w.fStockValue[shopFirm] / w.fFood[shopFirm] : 0;
    w.fFood[shopFirm] -= units;
    w.fStockValue[shopFirm] = Math.max(0, w.fStockValue[shopFirm] - units * unitCost);
    w.foodStock -= units;
    w.hPantry[h] += units;
    const cost = units * price;
    // Pay from household cash above the reserved rent, then from the members'
    // wallets: the family's money is one pool.
    const fromCash = Math.min(Math.max(0, w.hCash[h] - reserve), cost);
    w.hCash[h] -= fromCash;
    let rest = cost - fromCash;
    for (let m = w.hHead[h]; m >= 0 && rest > 0; m = w.sMemNext[m]) {
      const take = Math.min(Math.max(0, w.sCash[m]), rest);
      w.sCash[m] -= take;
      rest -= take;
    }
    // The sale belongs to the shop that made it: who pays is who receives.
    w.fRevenue[shopFirm] += cost;
    w.fCash[shopFirm] += cost;
    w.fMealsSold[shopFirm] += units;
    w.mealsBoughtToday += units;
  }
  const t2 = takeTrip(w, shopDist, origin, arriveShop, mode);
  const homeAt = arriveShop + (t2 >= 0 ? Math.ceil(t2) : 30);
  w.sTripDest[i] = shopDist;
  w.sTripDepart[i] = now;
  w.sTripArrive[i] = arriveShop;
  w.sTripBack[i] = arriveShop;
  w.scheduleSim(i, homeAt, SEV.HOME);
}

/** Back home: dinner from the pantry, then tomorrow's daily event. */
export function home(w: World, i: number, now: number): void {
  const homeIdx = w.sHome[i];
  const origin = homeIdx >= 0 ? w.oDistrict[homeIdx] : w.sPos[i];
  const from = w.sPos[i] >= 0 ? w.sPos[i] : origin;
  if (from !== origin) {
    if (w.cfg.physicalTraffic && w.traffic) {
      const traceH = w.traffic.pedOracle && i === 62;
      if (traceH) {
        const oldH = w.sEntity[i];
        w.traffic.handlerTrail.push(
          `home sim ${i} now ${now} from ${from} origin ${origin} sEntity ${oldH} ` +
            `oldActive ${oldH >= 0 ? w.traffic.active[oldH] : -1} oldWalking ${oldH >= 0 ? w.traffic.pedWalking[oldH] : -1}`,
        );
      }
      w.diagDepart[2 * 96 + (((now % MIN_PER_DAY) / 15) | 0)]++;
      if (w.sParkedAt[i] >= 0) { w.traffic.parking[w.sParkedAt[i]]--; w.sParkedAt[i] = -1; }
      // The return leg is an entity too; HOME runs again when it arrives.
      const isMinor = (now - w.sBirth[i]) / MIN_PER_YEAR < 18;
      const kind = w.sTripMode[i] === MODE.CAR && !isMinor ? EKIND.CAR : EKIND.PED;
      if (kind === EKIND.CAR) w.carAttempts++;
      const e = w.traffic.spawnSim(i, from, origin, kind, SEV.HOME, now * 60);
      if (e === -2) {
        // The street in front is full: wait here and retry, exactly like the
        // departure. Falling through to the analytic trip would teleport the
        // Sim home without an entity (audit finding).
        if (w.sReturnTries[i]++ < 6) {
          w.scheduleSim(i, now + 10, SEV.HOME);
          return;
        }
      }
      if (e >= 0) {
        w.sEntity[i] = e;
        return;
      }
      // The trip could not start at all: stay here, try again tomorrow.
      w.scheduleSim(i, w.sNextWake[i] > now ? w.sNextWake[i] : now + MIN_PER_DAY, SEV.DAY);
      return;
    }
    // Analytic path (no physical entities): the return trip completes as a
    // whole when a route exists. Without a route the Sim stays put.
    if (w.travelMinutes(from, origin, now) >= 0) {
      let m = w.sTripMode[i];
      if (m === MODE.CAR && !useFuel(w, i)) m = MODE.BUS;
      takeTrip(w, from, origin, now, m);
    } else {
      w.scheduleSim(i, w.sNextWake[i] > now ? w.sNextWake[i] : now + MIN_PER_DAY, SEV.DAY);
      return;
    }
  }
  w.sPos[i] = origin;
  // The itinerary is kept until the next daily event resets it: the census and
  // diagnostics can still see where the person was during the day.
  w.sFood[i] = clamp(w.sFood[i] + eatFromPantry(w, i, B.MEAL_DINNER), 0, 100);
  // End of the day: count a hungry day only if the person finishes it hungry,
  // after dinner - the fair daily metric (the morning event is the low point).
  if (w.sFood[i] < 30) w.sHungryDays[i]++;
  // The chain always ends by scheduling tomorrow: one Sim has one pending event.
  w.scheduleSim(i, w.sNextWake[i] > now ? w.sNextWake[i] : now + MIN_PER_DAY, SEV.DAY);
}
