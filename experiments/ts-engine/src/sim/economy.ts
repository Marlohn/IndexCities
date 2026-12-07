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
  const sector = pickDemandSector(w);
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

/**
 * Weighted average unit cost after a purchase (standard inventory
 * accounting): (value + bought × paid) / (qty + bought). Buying at the
 * current average leaves it unchanged, and the order of purchases does not
 * matter - both properties are tested.
 */
export function weightedUnitCost(value: number, qty: number, bought: number, paid: number): number {
  const total = qty + bought;
  return total > 0 ? (value + bought * paid) / total : 0;
}

/**
 * Moves shipments whose truck trip has completed into the shops' stock.
 * Goods only change hands after the transport, never at dispatch time.
 */
export function deliverFood(w: World, now: number): void {
  let inTransit = 0;
  for (let s = 0; s < w.shipCount; ) {
    if (w.shipArrive[s] <= now) {
      // The goods enter the shelf of the shop they were sent to, never a
      // city-wide pool: a shop that paid is the shop that receives.
      const shop = w.shipShop[s];
      if (shop >= 0 && w.fAlive[shop] === 1) {
        const units = w.shipUnits[s];
        const paid = w.shipPrice[s] + B.FOOD_FREIGHT;
        const avg = weightedUnitCost(w.fStockValue[shop], w.fFood[shop], units, paid);
        w.fFood[shop] += units;
        w.fStockValue[shop] = avg * w.fFood[shop];
        w.foodStock += units;
        w.fIncoming[shop] = Math.max(0, w.fIncoming[shop] - units);
      }
      w.shipCount--;
      w.shipUnits[s] = w.shipUnits[w.shipCount];
      w.shipArrive[s] = w.shipArrive[w.shipCount];
      w.shipShop[s] = w.shipShop[w.shipCount];
      w.shipPrice[s] = w.shipPrice[w.shipCount];
    } else {
      inTransit += w.shipUnits[s];
      s++;
    }
  }
  w.foodInTransit = inTransit;
}

/** Scans the firms for staffed shops, records the reference shop and the
 * daily list used for O(1) choices. */
export function foodShops(w: World): { openShops: number; retailWorkers: number } {
  const n = w.aliveFirmCount;
  const af = w.aliveFirms;
  let openShops = 0;
  let retailWorkers = 0;
  let bestShop = -1;
  let bestWorkers = 0;
  let listed = 0;
  for (let k = 0; k < n; k++) {
    const f = af[k];
    if (w.fAlive[f] === 0 || w.fSector[f] !== SECTOR.RETAIL) continue;
    if (w.fWorkers[f] <= 0) continue;
    openShops++;
    retailWorkers += w.fWorkers[f];
    if (listed < w.shopList.length) w.shopList[listed++] = f;
    if (w.fWorkers[f] > bestWorkers) {
      bestWorkers = w.fWorkers[f];
      bestShop = f;
    }
  }
  w.shopListCount = listed;
  w.retailOpen = openShops;
  w.shopFirm = bestShop;
  return { openShops, retailWorkers };
}

/** Shelf target of one shop: enough for its share of the city, and large
 * enough to justify full truckloads. */
export function perShopFoodTarget(w: World, openShops: number): number {
  return Math.max(
    B.FOOD_DELIVERY_MIN * 2,
    (w.population * B.FOOD_SHOP_DAYS) / Math.max(1, openShops),
  );
}

/**
 * Orders food for the shops until each shelf is covered: first from local
 * farms (truck trips that must route), then imported (a truck from the city
 * gate). Orders are shipments tied to a specific shop and arrive only when the
 * trip completes.
 */
export function stockFood(w: World, now: number, perShopTarget: number): void {
  const n = w.aliveFirmCount;
  const af = w.aliveFirms;
  for (let s = 0; s < w.shopListCount; s++) {
    const shop = w.shopList[s];
    if (w.fAlive[shop] === 0) continue;
    let need = perShopTarget - w.fFood[shop] - w.fIncoming[shop];
    if (need < B.FOOD_DELIVERY_MIN) continue;

    for (let m = 0; m < n && need > 0 && w.deliveriesToday < B.FOOD_MAX_DELIVERIES; m++) {
      const farm = af[m];
      if (w.fAlive[farm] === 0 || w.fSector[farm] !== SECTOR.INDUSTRY) continue;
      if (w.fFood[farm] <= 0) continue;
      const units = Math.min(B.FOOD_DELIVERY_CAP, w.fFood[farm], need);
      if (units <= 0) continue;
      const trip = takeTrip(w, w.fDistrict[farm], w.fDistrict[shop], now, MODE.TRUCK);
      if (trip < 0) continue;
      if (w.shipCount >= w.shipUnits.length) return;
      w.fFood[farm] -= units;
      w.fSold[farm] += units;
      need -= units;
      w.deliveriesToday++;
      w.shipUnits[w.shipCount] = units;
      w.shipArrive[w.shipCount] = now + Math.ceil(trip);
      w.shipShop[w.shipCount] = shop;
      w.shipPrice[w.shipCount] = B.FOOD_WHOLESALE;
      w.shipCount++;
      w.fIncoming[shop] += units;
      // Wholesale payment: a transfer between firms, never new money.
      const cost = units * B.FOOD_WHOLESALE;
      w.fCash[shop] -= cost;
      w.fCash[farm] += cost;
      w.fPurchases[shop] += cost;
    }

    // Imports cover the rest for this shop. They need a truck route from the
    // city gate; without it the shortage is real and people go hungry.
    if (need <= 0) continue;
    const trip = takeTrip(w, 0, w.fDistrict[shop], now, MODE.TRUCK);
    if (trip < 0 || w.shipCount >= w.shipUnits.length) continue;
    const cost = need * B.FOOD_IMPORT_PRICE;
    w.fCash[shop] -= cost;
    w.fPurchases[shop] += cost;
    w.payExternal(cost, 'import');
    w.foodImportCost += cost;
    w.shipUnits[w.shipCount] = need;
    w.shipArrive[w.shipCount] = now + Math.ceil(trip);
    w.shipShop[w.shipCount] = shop;
    w.shipPrice[w.shipCount] = B.FOOD_IMPORT_PRICE;
    w.shipCount++;
    w.fIncoming[shop] += need;
  }
}

/** Daily clearing of consumer spending and external demand into firm revenue. */
export function settleEconomy(w: World): void {
  const spend = w.sectorSpend;
  const rev = w.sectorRevenue;
  const n = w.aliveFirmCount;
  const af = w.aliveFirms;
  const shops = foodShops(w);

  let marketSpend = 0;
  for (let s = 0; s < 4; s++) {
    rev[s] = 0;
    marketSpend += spend[s];
  }
  const consumer = marketSpend;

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

  let marketCleared = 0;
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
    marketCleared += amount;
  }

  // The meal money is credited directly by the shop event to the shop that
  // sold it (see routine.shop), so it does not pass through a sector pool.

  // Fuel: drivers paid the shops; the shops import what they sold. Imports are
  // a real external payment (the money leaves the city through the reserve).
  const fuelSpend = w.fuelSpendToday;
  let retailWeight = 0;
  for (let k = 0; k < n; k++) {
    const f = af[k];
    if (w.fAlive[f] === 0 || w.fSector[f] !== SECTOR.RETAIL) continue;
    const workers = w.fWorkers[f];
    if (workers <= 0) continue;
    retailWeight += workers * w.fProductivity[f] * (0.7 + w.fQuality[f]);
  }
  if (retailWeight > 0 && fuelSpend > 0) {
    for (let k = 0; k < n; k++) {
      const f = af[k];
      if (w.fAlive[f] === 0 || w.fSector[f] !== SECTOR.RETAIL) continue;
      const workers = w.fWorkers[f];
      if (workers <= 0) continue;
      const wt = workers * w.fProductivity[f] * (0.7 + w.fQuality[f]);
      const amount = (fuelSpend * wt) / retailWeight;
      w.fRevenue[f] += amount;
      w.fCash[f] += amount;
      rev[0] += amount;
    }
  }
  const fuelTarget = Math.max(500, w.population * 2);
  if (w.fuelStock < fuelTarget && w.retailOpen > 0) {
    const need = fuelTarget - w.fuelStock;
    const cost = need * B.FUEL_IMPORT_PRICE;
    // The shops pay for the fuel they will sell (same share rule as food).
    for (let k = 0; k < n; k++) {
      const f = af[k];
      if (w.fAlive[f] === 0 || w.fSector[f] !== SECTOR.RETAIL) continue;
      const share = (cost * w.fWorkers[f]) / Math.max(1, shops.retailWorkers);
      w.fCash[f] -= share;
      w.fPurchases[f] += share;
    }
    w.fuelStock += need;
    w.payExternal(cost, 'import');
    w.fuelImportCost += cost;
  }
  w.fuelSpendToday = 0;
  w.fuelPrice = 1 + Math.min(1, Math.max(0, 1 - w.fuelStock / fuelTarget));
  w.foodSpendToday = 0;

  // The city sells to the rest of the country, weighted by sector: industry
  // exports manufactures, services export little, retail mostly serves locals.
  // External demand is not infinite (SPEC): the Reserve is the outside
  // balance, so exports never exceed what it still holds.
  const exportWanted = (marketWorkers * B.EXPORT_PER_WORKER) / 365;
  const exportPool = Math.min(exportWanted, Math.max(0, w.globalReserve));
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
  // is an import - including the intentional import share, demand in a sector
  // with no active supply, and food no shop sold. It is never left unaccounted.
  w.payExternal(marketSpend - marketCleared, 'import');
  w.marketImportCost += marketSpend - marketCleared;
  for (let s = 0; s < 4; s++) w.importBySector[s] += spend[s] - rev[s];
  w.receiveExternal(exportPool, 'export');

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

  // The shops are restocked continuously: deliveries in transit are drained
  // now, and new orders are placed when the shelf is low. Called again by the
  // shop event during the day, so the shelf does not run empty between daily
  // passes (528k purchase attempts once found zero stock).
  deliverFood(w, w.day * MIN_PER_DAY + 12 * 60);
  // Food is non-perishable in the initial model (SPEC: quantities change only
  // through production, delivery, purchase and consumption). A closed shop
  // blocks *sales*, it does not destroy the stock.
  if (shops.openShops > 0) {
    stockFood(
      w,
      w.day * MIN_PER_DAY + 12 * 60,
      perShopFoodTarget(w, shops.openShops),
    );
  }

  w.foodConsumedToday = 0;
  // Price follows the stock that can actually be *sold* (the shops), not the
  // farms' warehouse: a delivery bottleneck is a real shortage and must show
  // in the price. Smoothed against weekly shopping swings.
  const foodCap = Math.max(100, w.population * B.FOOD_STOCK_DAYS);
  const totalFood = shops.openShops > 0 ? w.foodStock : 0;
  w.foodPrice = foodPriceFor(totalFood, foodCap, w.foodPrice);
}

/** Monthly firm pass: rent, profit, layoffs, expansion, bankruptcy. */
export function monthlyFirms(w: World, now: number): void {
  const n = w.aliveFirmCount;
  const af = w.aliveFirms;
  const toFree: number[] = [];
  // Price from last month's real costs, before the per-firm pass resets them.
  monthlyFoodPrice(w, now);

  for (let k = 0; k < n; k++) {
    const f = af[k];
    if (w.fAlive[f] === 0) continue;

    const rent = FIRM_RENT[w.fSector[f]];
    w.fCash[f] -= rent;
    w.treasury += rent;
    // Property tax on the establishment (SPEC: commercial/industrial by
    // density, paid by the firm that owns it). Public buildings are exempt.
    if (w.fSector[f] !== SECTOR.PUBLIC) {
      const industry = w.fSector[f] === SECTOR.INDUSTRY;
      const rate = industry ? w.cfg.taxIndLow : w.cfg.taxComLow;
      const value = 60_000 + w.fPositions[f] * 10_000;
      const propertyTax = (value * rate) / 12;
      w.fCash[f] -= propertyTax;
      w.treasury += propertyTax;
      w.propertyTaxMonth += propertyTax;
    }

    // Capital depreciates. Without this, a firm that once upgraded quality
    // would keep it forever and would have no reason to keep investing.
    if (w.fQuality[f] > 0.15) w.fQuality[f] = Math.max(0.15, w.fQuality[f] - 0.0015);
    // Recent sales fade: production targets follow the current demand, not
    // the best month of the past.
    w.fSold[f] *= 0.6;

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
      // SPEC economia: the profit stays in the firm's own cash to fund
      // operation, absorb losses and expand. No dividends or withdrawals to
      // workers or owners in the first model (the earlier profit-sharing
      // contradicted this rule and was removed).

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
        w.payExternal(120_000, 'capital');
        spare -= 120_000;
        steps++;
      }
      if (spare > B.INVEST_PER_JOB && w.fPositions[f] < 80) {
        w.fPositions[f] += 1;
        w.fCash[f] -= B.INVEST_PER_JOB;
        w.payExternal(B.INVEST_PER_JOB, 'capital');
      }
      // Retained earnings stay in the firm (SPEC): no extraordinary dividend.
      // A firm sitting on more than six months of its own costs opens a new
      // establishment in the sector with the most unmet local demand (small
      // local AI decision, pending human review). The establishment pays rent
      // like any firm; the capital is a transfer from the parent's cash.
      const sixMonths = payroll * 6;
      if (w.fCash[f] > sixMonths + 150_000) {
        const sector = pickDemandSector(w);
        const capital = Math.min(w.fCash[f] - sixMonths, 150_000);
        const district = w.fDistrict[f];
        w.fCash[f] -= capital;
        const nf = w.allocFirm(sector, district, 3 + w.rng.int(4), capital, w.fFounder[f]);
        w.fQuality[nf] = Math.max(0.2, w.fQuality[f] * 0.8);
        w.hist.add(now, EV.FIRM_FOUNDED, w.fFounder[f], sector, capital);
        w.yearFounded++;
        w.branchesOpened++;
      }
    } else {
      w.fLossMonths[f]++;
      // A prolonged infrastructure deficit interrupts operation (SPEC
      // services): a firm without water or power counts an extra bad month.
      if (w.serviceFactor < 0.4) w.fLossMonths[f]++;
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

/**
 * Monthly update of the meal price from the shops' real costs: acquisition
 * (wholesale + imports), payroll and rent per meal sold, plus a simple margin.
 * The SPEC's hybrid price model requires the price to come from real costs,
 * not a fixed number that can leave the whole sector selling below cost.
 */
/**
 * Pays `amount` on behalf of a household: first from its cash, then from the
 * wallets of its adults. Returns how much was actually paid. The family's
 * money is one pool for its obligations - the audit found hungry Sims holding
 * R$ 1.5k in a personal wallet that the food purchase never looked at.
 */
export function payHousehold(w: World, h: number, amount: number): number {
  if (h < 0 || amount <= 0) return 0;
  let rest = amount;
  const fromCash = Math.min(Math.max(0, w.hCash[h]), rest);
  w.hCash[h] -= fromCash;
  rest -= fromCash;
  for (let m = w.hHead[h]; m >= 0 && rest > 0; m = w.sMemNext[m]) {
    const take = Math.min(Math.max(0, w.sCash[m]), rest);
    if (take <= 0) continue;
    w.sCash[m] -= take;
    rest -= take;
  }
  return amount - rest;
}

/**
 * Sector with the largest unmet local demand, drawn with weight: a firm
 * opening a business should go where customers are actually being lost to
 * imports, not to a random sector. Diagnostics only feed the weights.
 */
export function pickDemandSector(w: World): number {
  const a = Math.max(0, w.importBySector[0]);
  const b = Math.max(0, w.importBySector[1]);
  const c = Math.max(0, w.importBySector[2]);
  const total = a + b + c;
  if (total <= 0) return w.rng.int(3);
  let r = w.rng.float() * total;
  if ((r -= a) < 0) return 0;
  if ((r -= b) < 0) return 1;
  return 2;
}

/** Money a household can raise: its cash plus the wallets of its members. */
export function householdLiquidity(w: World, h: number): number {
  if (h < 0) return 0;
  let total = Math.max(0, w.hCash[h]);
  for (let m = w.hHead[h]; m >= 0; m = w.sMemNext[m]) total += Math.max(0, w.sCash[m]);
  return total;
}

/**
 * Monthly per-shop pricing and staffing.
 *
 * Price (SPEC economia:119): acquisition cost actually paid by the shop plus
 * freight, times a simple commercial margin. Wages are NOT in the unit price:
 * a shop with few sales does not raise prices, it shrinks its staff.
 *
 * Staffing follows real sales: positions = meals sold / sales per worker
 * (at least one). Surplus workers are laid off; vacancies are then filled by
 * the normal search. A shop that keeps losing money still goes bankrupt
 * through the existing mechanism.
 */
export function monthlyFoodPrice(w: World, now: number): void {
  const af = w.aliveFirms;
  for (let k = 0; k < w.aliveFirmCount; k++) {
    const f = af[k];
    if (w.fAlive[f] === 0 || w.fSector[f] !== SECTOR.RETAIL) continue;
    // Price from the weighted average cost of the shelf (standard inventory
    // accounting), never from this month's cash over this month's sales: a
    // shop that stocks up would otherwise look impossibly expensive.
    if (w.fFood[f] > 0) {
      const unit = w.fStockValue[f] / w.fFood[f];
      w.fPrice[f] = unit * (1 + B.RETAIL_MARGIN);
    }
    const sold = w.fMealsSold[f];
    if (sold > 0) {
      const target = Math.max(1, Math.round(sold / B.SHOP_SALES_PER_WORKER));
      w.fPositions[f] = target;
      while (w.fWorkers[f] > target) {
        const worker = w.fWorkerHead[f];
        if (worker < 0) break;
        fire(w, worker, now);
      }
    }
    w.fMealsSold[f] = 0;
  }
}

/** Monthly skill growth and wage drift for the whole living population. */
export function monthlyPeople(w: World): void {
  const n = w.aliveSimCount;
  const as = w.aliveSims;
  for (let k = 0; k < n; k++) {
    const i = as[k];
    // A new month of attendance counters: last month's ratio already gated
    // the education progress day by day.
    w.sSchoolDays[i] = 0;
    w.sSchoolMissed[i] = 0;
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
