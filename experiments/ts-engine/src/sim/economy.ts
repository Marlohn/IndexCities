import type { World } from './world.ts';
import { B } from './balance.ts';
import { SECTOR, MIN_PER_DAY } from './constants.ts';
import { EV } from '../core/hist.ts';
import { takeTrip, MODE } from './traffic.ts';

const SECTOR_BASE = [B.WAGE_RETAIL, B.WAGE_SERVICES, B.WAGE_INDUSTRY, B.WAGE_PUBLIC];
const SECTOR_MIN_EDU = [8, 12, 10, 14];
const FIRM_RENT = [650, 900, 1800, 0];

/**
 * Labour market, firm accounting and the money loop.
 *
 * Firms do not have scripted revenue: they earn a share of what households
 * actually spent, weighted by their workforce and productivity. Wages are paid
 * from firm cash into household cash; taxes flow to the treasury; pensions and
 * unemployment benefits flow back. The loop is closed, so a recession has a
 * cause (spending fell / firms went bankrupt) and a consequence (households
 * cannot pay rent, Sims move, births fall).
 */

export function wageFor(w: World, f: number, i: number): number {
  const base = SECTOR_BASE[w.fSector[f]];
  const edu = Math.min(w.sEducation[i], 16);
  const skill = w.sSkill[i];
  const g = 0.5 + (0.45 * edu) / 16 + 0.25 * skill;
  return base * g * (0.9 + 0.25 * w.fQuality[f]);
}

export function hire(w: World, i: number, f: number, now: number): void {
  if (w.sJob[i] === f) return;
  if (w.sJob[i] >= 0) w.detachWorker(i);
  w.attachWorker(i, f);
  w.sJobSince[i] = now;
  w.sSalary[i] = wageFor(w, f, i);
  w.sDaysUnemployed[i] = 0;
  w.sHappiness[i] = Math.min(100, w.sHappiness[i] + 3);
  w.hist.add(now, EV.HIRED, w.sId[i], f, w.sSalary[i]);
  w.yearHires++;
  w.dayHires++;
}

export function fire(w: World, i: number, now: number): void {
  const f = w.detachWorker(i);
  if (f < 0) return;
  w.hist.add(now, EV.FIRED, w.sId[i], f, w.sSalary[i]);
  w.yearFires++;
  w.dayFires++;
  w.sHappiness[i] = Math.max(0, w.sHappiness[i] - 6);
  w.sDaysUnemployed[i] = 0;
}

export function retireSim(w: World, i: number, now: number): void {
  const old = w.sSalary[i];
  w.sLastSalary[i] = old;
  w.sPension[i] = Math.max(B.MIN_PENSION, old * B.PENSION_RATE);
  w.detachWorker(i);
  w.sJob[i] = -1;
  w.hist.add(now, EV.RETIRE, w.sId[i], 0, w.sPension[i]);
  w.sCat[i] = 4;
}

/**
 * Guarantees a pension from age 65.
 *
 * Retiring only when a job is held left everyone who reached 65 unemployed -
 * and every elder created by genesis - with a pension of zero. They paid rent
 * and food out of savings until they went bankrupt, were evicted, rehoused and
 * evicted again. A pension is a right of age, not of the last employment.
 */
export function ensurePension(w: World, i: number, now: number): void {
  if (w.sPension[i] > 0) return;
  if (w.sJob[i] >= 0) {
    retireSim(w, i, now);
    return;
  }
  w.sPension[i] = B.MIN_PENSION;
  w.sLastSalary[i] = 0;
  w.hist.add(now, EV.RETIRE, w.sId[i], 0, w.sPension[i]);
}

export function rebuildVacancies(w: World): void {
  const list = w.vacancyList;
  let n = 0;
  const af = w.aliveFirms;
  for (let k = 0; k < w.aliveFirmCount; k++) {
    const f = af[k];
    if (w.fWorkers[f] < w.fPositions[f]) list[n++] = f;
  }
  w.vacancyCount = n;
}

/** A Sim looks for work. Unemployed Sims search more often than poached ones. */
export function searchJob(w: World, i: number, age: number, now: number): void {
  const edu = w.sEducation[i];
  if (w.vacancyCount === 0) {
    if (age < 65) maybeFoundFirm(w, i, now);
    return;
  }
  const tries = 6;
  for (let t = 0; t < tries; t++) {
    const f = w.vacancyList[(w.rng.float() * w.vacancyCount) | 0];
    if (w.fAlive[f] === 0) continue;
    if (w.fWorkers[f] >= w.fPositions[f]) continue;
    const minEdu = SECTOR_MIN_EDU[w.fSector[f]];
    const fit = edu - minEdu;
    if (fit < -2 && w.rng.float() > 0.25) continue;
    if (fit < -6) continue;
    const before = w.sJob[i];
    hire(w, i, f, now);
    if (before >= 0) {
      // Poached worker: the old job becomes a vacancy; the position itself
      // still exists, so the firm can hire a replacement.
      if (w.fPositions[before] < w.fWorkers[before] + 1) {
        w.fPositions[before] = w.fWorkers[before] + 1;
      }
    }
    return;
  }
  if (age < 65) maybeFoundFirm(w, i, now);
}

function maybeFoundFirm(w: World, i: number, now: number): void {
  if (w.sCash[i] < 12_000) return;
  if (w.sAmbition[i] < 0.55) return;
  if (w.rng.float() > 0.02) return;
  const sector = w.rng.int(3);
  const district = (w.rng.float() * w.nodeCount) | 0;
  const capital = Math.min(w.sCash[i] * 0.7, 60_000);
  w.sCash[i] -= capital;
  const f = w.allocFirm(sector, district, 3 + w.rng.int(4), capital, w.sId[i]);
  w.fQuality[f] = 0.35 + w.sTalent[i] * 0.3;
  w.hist.add(now, EV.FIRM_FOUNDED, w.sId[i], sector, capital);
  w.yearFounded++;
  w.dayFounded++;
  hire(w, i, f, now);
}

/** Smoothed food price from total accessible stock. Exposed for the test. */
export function foodPriceFor(stock: number, cap: number, current: number): number {
  const scarcity = Math.min(1, Math.max(0, 1 - stock / cap));
  return current * 0.8 + (1 + scarcity) * 0.2;
}

/** Daily clearing of consumer spending and external demand into firm revenue. */
export function settleEconomy(w: World): void {
  const spend = w.sectorSpend;
  const rev = w.sectorRevenue;
  const n = w.aliveFirmCount;
  const af = w.aliveFirms;
  const foodSpend = w.foodSpendToday;

  let marketSpend = 0;
  for (let s = 0; s < 4; s++) {
    rev[s] = 0;
    marketSpend += spend[s];
  }
  const consumer = marketSpend + foodSpend;

  // Consumer demand is cleared only among market sectors (0..2). Public
  // services are funded by the treasury in monthlyFirms(). A share of what
  // households spend is imported from outside the city, so it never becomes
  // local firm revenue: this is the leak that keeps the money supply bounded.
  // Food is settled separately: its imports are physical purchases by the
  // shops, so the whole meal sale belongs to the retail sector.
  const localMarket = marketSpend * (1 - B.IMPORT_SHARE);
  const weight = [0, 0, 0, 0];
  let marketWorkers = 0;
  let exportWeight = 0;
  const EXPORT_WEIGHT = [0.6, 0.9, 2.2];
  for (let k = 0; k < n; k++) {
    const f = af[k];
    const workers = w.fWorkers[f];
    if (workers <= 0) continue;
    const s = w.fSector[f];
    if (s === 3) continue;
    weight[s] += workers * w.fProductivity[f] * (0.7 + w.fQuality[f]);
    marketWorkers += workers;
    exportWeight += workers * EXPORT_WEIGHT[s];
  }

  for (let k = 0; k < n; k++) {
    const f = af[k];
    const workers = w.fWorkers[f];
    if (workers <= 0) continue;
    const s = w.fSector[f];
    if (s === 3) continue;
    const tw = weight[s];
    if (tw <= 0) continue;
    // Each sector receives the share of local demand that households actually
    // spent in that sector; splitting the *total* across sectors would create
    // money out of nothing (and did, tripling firm revenue).
    const sectorShare = marketSpend > 0 ? spend[s] / marketSpend : 0;
    const share = (localMarket * sectorShare) / tw;
    const amount = workers * w.fProductivity[f] * (0.7 + w.fQuality[f]) * share;
    w.fRevenue[f] += amount;
    w.fCash[f] += amount;
    rev[s] += amount;
  }

  // The meal money goes to the shops that sold the meals, weighted like any
  // other retail revenue. A shop that pays a supplier or an importer must
  // first receive the customer's payment.
  let retailWeight = 0;
  for (let k = 0; k < n; k++) {
    const f = af[k];
    if (w.fAlive[f] === 0 || w.fSector[f] !== SECTOR.RETAIL) continue;
    const workers = w.fWorkers[f];
    if (workers <= 0) continue;
    retailWeight += workers * w.fProductivity[f] * (0.7 + w.fQuality[f]);
  }
  let foodCleared = 0;
  if (retailWeight > 0 && foodSpend > 0) {
    for (let k = 0; k < n; k++) {
      const f = af[k];
      if (w.fAlive[f] === 0 || w.fSector[f] !== SECTOR.RETAIL) continue;
      const workers = w.fWorkers[f];
      if (workers <= 0) continue;
      const wt = workers * w.fProductivity[f] * (0.7 + w.fQuality[f]);
      const amount = (foodSpend * wt) / retailWeight;
      w.fRevenue[f] += amount;
      w.fCash[f] += amount;
      rev[0] += amount;
      foodCleared += amount;
    }
  }

  // The city sells to the rest of the country, weighted by sector: industry
  // exports manufactures, services export little, retail mostly serves locals.
  const exportPool = (marketWorkers * B.EXPORT_PER_WORKER) / 365;
  if (exportPool > 0 && exportWeight > 0) {
    for (let k = 0; k < n; k++) {
      const f = af[k];
      const workers = w.fWorkers[f];
      if (workers <= 0) continue;
      const s = w.fSector[f];
      if (s === 3) continue;
      const amount = (exportPool * workers * EXPORT_WEIGHT[s]) / exportWeight;
      w.fRevenue[f] += amount;
      w.fCash[f] += amount;
    }
  }

  // Money conservation audit: household spending that no local firm received
  // is an import (including demand in a sector with no active supply), and
  // exports are external money entering the city.
  w.importsTotal += marketSpend - localMarket + (foodSpend - foodCleared);
  w.exportsTotal += exportPool;

  w.gdpToday = consumer + exportPool;
  w.gdpYear += w.gdpToday;
  w.lastSpend = consumer;
  for (let s = 0; s < 4; s++) spend[s] = 0;
  w.foodSpendToday = 0;

  // ------------------------------------------------------- food supply chain
  // Industry firms produce meals into their own warehouse. Retail shops order
  // from them and the order travels by truck over the same roads as everyone
  // else. Only the shops can sell to households, so a delivery bottleneck is a
  // real shortage even while the farms are full. Whatever the local chain
  // cannot deliver is imported at a higher price.

  // Deliveries that completed their trip on a previous day: the goods enter
  // the shop's stock only now, after the transport, never at dispatch time.
  const dayStart = w.day * MIN_PER_DAY;
  for (let s = 0; s < w.shipCount; ) {
    if (w.shipArrive[s] < dayStart) {
      w.foodStock += w.shipUnits[s];
      w.shipCount--;
      w.shipUnits[s] = w.shipUnits[w.shipCount];
      w.shipArrive[s] = w.shipArrive[w.shipCount];
    } else {
      s++;
    }
  }

  let produced = 0;
  void produced;

  // A shop must exist (with staff) for food to reach households: without one,
  // the warehouse stock is inaccessible and meals cannot be bought.
  let openShops = 0;
  let retailWorkers = 0;
  let bestShop = -1;
  let bestShopWorkers = 0;
  for (let k = 0; k < n; k++) {
    const f = af[k];
    if (w.fAlive[f] === 0 || w.fSector[f] !== SECTOR.RETAIL) continue;
    if (w.fWorkers[f] <= 0) continue;
    openShops++;
    retailWorkers += w.fWorkers[f];
    if (w.fWorkers[f] > bestShopWorkers) {
      bestShopWorkers = w.fWorkers[f];
      bestShop = f;
    }
  }
  w.retailOpen = openShops;
  w.shopFirm = bestShop;
  // Without an open shop the food cannot be *sold*, but the warehouse does not
  // vanish: it spoils slowly instead of being wiped in the instant the last
  // shop closes (which made a one-shop city alternate between feast and famine).
  if (openShops === 0) w.foodStock *= 0.9;

  const foodCap = Math.max(100, w.population * B.FOOD_STOCK_DAYS);
  const shopTarget = Math.max(200, w.population * B.FOOD_SHOP_DAYS);
  let need = openShops > 0 ? Math.max(0, shopTarget - w.foodStock) : 0;
  let deliveries = 0;

  // Deliveries: a staffed shop with room orders from a producer with stock.
  // The goods only move if the truck can actually route from the farm to the
  // shop; each truck adds real vehicles to the road network.
  if (need > 0) {
    for (let k = 0; k < n && need > 0 && deliveries < B.FOOD_MAX_DELIVERIES; k++) {
      const shop = af[k];
      if (w.fAlive[shop] === 0 || w.fSector[shop] !== SECTOR.RETAIL) continue;
      if (w.fWorkers[shop] <= 0) continue;
      for (let m = 0; m < n && need > 0 && deliveries < B.FOOD_MAX_DELIVERIES; m++) {
        const farm = af[m];
        if (w.fAlive[farm] === 0 || w.fSector[farm] !== SECTOR.INDUSTRY) continue;
        if (w.fFood[farm] <= 0) continue;
        const units = Math.min(B.FOOD_DELIVERY_CAP, w.fFood[farm], need);
        if (units <= 0) continue;
        // The trip must succeed before the goods move.
        const trip = takeTrip(
          w,
          w.fDistrict[farm],
          w.fDistrict[shop],
          9 * 60 + (deliveries % 8) * 60,
          MODE.TRUCK,
        );
        if (trip < 0) continue;
        w.fFood[farm] -= units;
        need -= units;
        // The goods travel: they are in transit until the trip completes and
        // are delivered by the queue at the top of the next passes.
        if (w.shipCount < w.shipUnits.length) {
          w.shipUnits[w.shipCount] = units;
          w.shipArrive[w.shipCount] = 9 * 60 + (deliveries % 8) * 60 + Math.ceil(trip);
          w.shipCount++;
        } else {
          // No free truck slot: the load stays at the farm.
          w.fFood[farm] += units;
          need += units;
          continue;
        }
        // Wholesale payment: a transfer between firms, never new money.
        const cost = units * B.FOOD_WHOLESALE;
        w.fCash[shop] -= cost;
        w.fCash[farm] += cost;
        w.fPurchases[shop] += cost;
        deliveries++;
      }
    }
  }

  // Imports cover what the local chain could not deliver. They also require a
  // shop and a truck route from the city gate; without either, the shortage is
  // real and households go hungry.
  if (need > 0 && openShops > 0 && retailWorkers > 0) {
    const gate = 0;
    let importShop = -1;
    for (let k = 0; k < n; k++) {
      const f = af[k];
      if (w.fAlive[f] === 1 && w.fSector[f] === SECTOR.RETAIL && w.fWorkers[f] > 0) {
        importShop = f;
        break;
      }
    }
    if (importShop >= 0) {
      const trip = takeTrip(w, gate, w.fDistrict[importShop], 11 * 60, MODE.TRUCK);
      if (trip >= 0 && w.shipCount < w.shipUnits.length) {
        const cost = need * B.FOOD_IMPORT_PRICE;
        for (let k = 0; k < n; k++) {
          const f = af[k];
          if (w.fAlive[f] === 0 || w.fSector[f] !== SECTOR.RETAIL) continue;
          const share = (cost * w.fWorkers[f]) / retailWorkers;
          w.fCash[f] -= share;
          w.fPurchases[f] += share;
        }
        w.importsTotal += cost;
        // Imported meals also travel before reaching the shops.
        w.shipUnits[w.shipCount] = need;
        w.shipArrive[w.shipCount] = 11 * 60 + Math.ceil(trip);
        w.shipCount++;
      }
    }
  }

  w.foodConsumedToday = 0;
  // Price follows total accessible stock (shops + farms), smoothed: the raw
  // stock swings with weekly shopping and would make the price oscillate.
  let totalFood = 0;
  if (openShops > 0) {
    totalFood = w.foodStock;
    for (let k = 0; k < n; k++) {
      const f = af[k];
      if (w.fAlive[f] === 1 && w.fSector[f] === SECTOR.INDUSTRY) totalFood += w.fFood[f];
    }
  }
  w.foodPrice = foodPriceFor(totalFood, foodCap, w.foodPrice);
}

/** Monthly firm pass: rent, profit, layoffs, expansion, bankruptcy. */
export function monthlyFirms(w: World, now: number): void {
  const n = w.aliveFirmCount;
  const af = w.aliveFirms;
  const toFree: number[] = [];

  for (let k = 0; k < n; k++) {
    const f = af[k];
    if (w.fAlive[f] === 0) continue;

    const rent = FIRM_RENT[w.fSector[f]];
    w.fCash[f] -= rent;
    w.treasury += rent;

    // Capital depreciates. Without this, a firm that once upgraded quality
    // would keep it forever and would have no reason to keep investing.
    if (w.fQuality[f] > 0.15) w.fQuality[f] = Math.max(0.15, w.fQuality[f] - 0.0015);

    if (w.fSector[f] === 3) {
      // Public payroll is funded by the treasury; public firms never fail.
      w.treasury -= w.fCost[f] + rent;
      w.fCash[f] += w.fCost[f] + rent;
      w.fProfit[f] = 0;
      w.fLossMonths[f] = 0;
      w.fRevenue[f] = 0;
      w.fCost[f] = 0;
      continue;
    }

    const profit = w.fRevenue[f] - w.fCost[f] - rent - w.fPurchases[f];
    const payroll = w.fCost[f];
    w.fProfit[f] = profit;
    w.fRevenue[f] = 0;
    w.fCost[f] = 0;
    w.fPurchases[f] = 0;

    if (profit > 0) {
      w.fLossMonths[f] = 0;
      // Corporate tax: profits are recycled instead of piling up forever.
      const tax = profit * 0.35;
      w.fCash[f] -= tax;
      w.treasury += tax;
      // Profit sharing: most of the after-tax profit is paid to the workforce.
      // Without this, firm cash grows without bound and the money supply
      // detaches from household demand.
      distributeBonus(w, f, (profit - tax) * 0.75);

      // Profitable firms grow: a firm that is selling more than it pays in
      // wages opens vacancies, absorbing workers displaced from weaker firms.
      // Without this, reallocation was one-sided and a temporary mismatch
      // turned into a persistent unemployment wave.
      if (profit > 0 && w.fWorkers[f] >= w.fPositions[f] - 1 && w.fPositions[f] < 80) {
        w.fPositions[f] += 1;
      }

      // Reinvestment. Equipment is imported from outside the city, so the
      // money leaves the local loop instead of accumulating as an ever-growing
      // firm balance. Quality upgrades and new positions are real capital.
      const reserve = payroll * 3 + 120_000;
      let spare = w.fCash[f] - reserve;
      let steps = 0;
      while (spare > 120_000 && w.fQuality[f] < 0.95 && steps < 4) {
        w.fQuality[f] = Math.min(0.95, w.fQuality[f] + 0.02);
        w.fCash[f] -= 120_000;
        w.capitalImportsTotal += 120_000;
        spare -= 120_000;
        steps++;
      }
      if (spare > B.INVEST_PER_JOB && w.fPositions[f] < 80) {
        w.fPositions[f] += 1;
        w.fCash[f] -= B.INVEST_PER_JOB;
        w.capitalImportsTotal += B.INVEST_PER_JOB;
      }
      // Any remaining excess is paid as an extraordinary dividend so that a
      // mature firm does not sit on decades of retained earnings.
      const excess = w.fCash[f] - reserve;
      if (excess > 500_000) distributeBonus(w, f, excess * 0.4);
    } else {
      w.fLossMonths[f]++;
      // A firm only sheds workers after consecutive loss months and when its
      // cash buffer is exhausted. Firing on the first bad month amplified
      // small shocks into city-wide unemployment.
      if (w.fLossMonths[f] >= 2 && w.fCash[f] < 0 && w.fWorkers[f] > 0) {
        let i = w.fWorkerHead[f];
        const cut = lossMonthsCutOf(w, f);
        while (i >= 0) {
          const next = w.sJobNext[i];
          if (w.rng.float() < cut) fire(w, i, now);
          i = next;
        }
        if (w.fPositions[f] > 0) w.fPositions[f]--;
      }
    }

    // A firm dies when it is insolvent, not merely after a bad streak: a firm
    // with eight loss months but a healthy cash reserve can still recover.
    // The previous rule killed every firm that had started losing at the same
    // time (a synchronized mass bankruptcy in month 8).
    if ((w.fLossMonths[f] >= 8 && w.fCash[f] < 0) || w.fCash[f] < -60_000) {
      toFree.push(f);
    }
  }

  for (const f of toFree) {
    bankruptWithWorkers(w, f, now);
  }
}

/** Small helper to keep the layoff probability in one place. */
export function lossMonthsCutOf(w: World, f: number): number {
  return Math.min(0.15, 0.03 + w.fLossMonths[f] * 0.015);
}

/** Pays a profit share to every worker of a firm, proportional to salary. */
function distributeBonus(w: World, f: number, pool: number): void {
  if (pool <= 0) return;
  let payroll = 0;
  let i = w.fWorkerHead[f];
  while (i >= 0) {
    payroll += Math.max(1, w.sSalary[i]);
    i = w.sJobNext[i];
  }
  if (payroll <= 0) return;
  w.fCash[f] -= pool;
  i = w.fWorkerHead[f];
  while (i >= 0) {
    const share = (pool * Math.max(1, w.sSalary[i])) / payroll;
    const h = w.sHousehold[i];
    if (h >= 0) w.hCash[h] += share;
    else w.sCash[i] += share;
    i = w.sJobNext[i];
  }
}

function bankruptWithWorkers(w: World, f: number, now: number): void {
  let i = w.fWorkerHead[f];
  while (i >= 0) {
    const next = w.sJobNext[i];
    w.detachWorker(i);
    i = next;
  }
  w.hist.add(now, EV.FIRM_BANKRUPT, w.fFounder[f], w.fSector[f], w.fCash[f]);
  w.freeFirm(f);
  w.yearBankrupt++;
  w.dayBankrupt++;
}

/** Monthly skill growth and wage drift for the whole living population. */
export function monthlyPeople(w: World): void {
  const n = w.aliveSimCount;
  const as = w.aliveSims;
  for (let k = 0; k < n; k++) {
    const i = as[k];
    if (w.sJob[i] >= 0) {
      w.sSkill[i] = Math.min(1, w.sSkill[i] + (1 - w.sSkill[i]) * 0.012);
    } else {
      w.sSkill[i] = Math.max(0, w.sSkill[i] - 0.002);
    }
    if (w.sDaysUnemployed[i] > 365 && w.sDaysUnemployed[i] % 30 === 0) {
      w.sHappiness[i] = Math.max(0, w.sHappiness[i] - 1);
    }
  }
}
