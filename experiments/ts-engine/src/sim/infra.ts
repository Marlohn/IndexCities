import type { World } from './world.ts';
import { B } from './balance.ts';

/**
 * Water, energy and sewage as real municipal systems.
 *
 * Following the IndexCities SPEC (services):
 *  - every resident and every operating firm consumes water and electricity;
 *  - supply is finite: installed capacity, and for wind power the daily wind
 *    factor, so a calm day is a real blackout risk;
 *  - a deficit is not cosmetic: firms lose productivity, homes lose health,
 *    and a prolonged shortage can shut a firm;
 *  - households and firms pay for what they actually consumed, and the money
 *    goes to the city treasury (it is a transfer, never new money);
 *  - capacity is built with real treasury money and costs upkeep every month.
 *
 * Demand, supply and service are aggregates updated once a day, exactly as the
 * SPEC allows ("modelo agregado, sem simular por quadro o fluxo em canos/fios").
 */

/** Smooth deterministic wind: two slow waves plus a seasonal term. */
export function windFactorFor(day: number): number {
  const v =
    0.55 +
    0.22 * Math.sin((day * 2 * Math.PI) / 37) +
    0.13 * Math.sin((day * 2 * Math.PI) / 11.3 + 1.7) +
    0.06 * Math.sin((day * 2 * Math.PI) / 365);
  return Math.min(1, Math.max(0.08, v));
}

/** Daily aggregate demand from residents and operating market firms. */
export function demandOf(w: World): { water: number; energy: number; sewage: number } {
  let workers = 0;
  const af = w.aliveFirms;
  for (let k = 0; k < w.aliveFirmCount; k++) workers += w.fWorkers[af[k]];
  const water = w.population * B.WATER_PER_PERSON + workers * B.WATER_PER_WORKER;
  const energy = w.population * B.ENERGY_PER_PERSON + workers * B.ENERGY_PER_WORKER;
  // Sewage is what people and firms return after using water, minus a share
  // that infiltration and gardens absorb.
  const sewage = water * 0.85;
  return { water, energy, sewage };
}

/**
 * Daily service level. Runs every day after the events, before the monthly
 * pass. A deficit is partial: the served share is proportional, never an
 * abrupt total cut, and the source location only matters through capacity.
 */
export function dailyInfrastructure(w: World, now: number): void {
  const day = (now / 1440) | 0;
  w.windFactor = windFactorFor(day);
  const d = demandOf(w);
  w.waterDemand = d.water;
  w.energyDemand = d.energy;
  w.sewageDemand = d.sewage;
  // Pollution of the source (from untreated sewage) raises the treatment burden,
  // which reduces the potable water actually producible from the same plants.
  w.waterTreatmentCost = 1 + w.pollution * 0.35;
  w.waterSupply = w.waterCapacity / w.waterTreatmentCost;
  w.energySupply = w.energyCapacity * w.windFactor;
  w.waterServed = d.water > 0 ? Math.min(1, w.waterSupply / d.water) : 1;
  w.energyServed = d.energy > 0 ? Math.min(1, w.energySupply / d.energy) : 1;
  w.sewageServed = d.sewage > 0 ? Math.min(1, w.sewageCapacity / d.sewage) : 1;
  // What no treatment handles is dumped into the natural source, polluting it;
  // the pollution then feeds back into the next day's treatment.
  w.pollution = w.pollution * 0.995 + (1 - w.sewageServed) * 0.08;
  if (w.pollution > 3) w.pollution = 3;
  // Effective service for production and for household needs.
  w.serviceFactor = Math.min(w.waterServed, w.energyServed);
}

/**
 * Monthly pass: upkeep, expansion paid by the treasury, and billing for the
 * water and electricity actually served.
 */
export function monthlyInfrastructure(w: World, now: number): void {
  // --- upkeep of the installed plants -------------------------------------
  // Maintenance materials and equipment come from outside the city, so the
  // payment leaves the local money supply: it is counted as imported capital,
  // exactly like a firm buying equipment. It is never silently destroyed.
  const upkeep = w.waterCapacity * B.UPKEEP_WATER + w.energyCapacity * B.UPKEEP_ENERGY;
  w.treasury -= upkeep;
  w.payExternal(upkeep, 'capital');
  w.infraUpkeepMonth = upkeep;

  // --- expansion: keep ~15% headroom, paid with real treasury money --------
  let built = 0;
  if (w.waterDemand > w.waterCapacity * 0.85 && w.treasury > B.COST_WATER_PLANT) {
    w.treasury -= B.COST_WATER_PLANT;
    w.payExternal(B.COST_WATER_PLANT, 'capital');
    w.waterCapacity += B.WATER_PLANT_CAP;
    built++;
  }
  if (w.energyDemand > w.energyCapacity * w.windFactor * 0.85 && w.treasury > B.COST_WIND_TURBINE) {
    w.treasury -= B.COST_WIND_TURBINE;
    w.payExternal(B.COST_WIND_TURBINE, 'capital');
    w.energyCapacity += B.WIND_TURBINE_CAP;
    built++;
  }
  if (w.sewageDemand > w.sewageCapacity * 0.85 && w.treasury > B.COST_SEWAGE_PLANT) {
    w.treasury -= B.COST_SEWAGE_PLANT;
    w.payExternal(B.COST_SEWAGE_PLANT, 'capital');
    w.sewageCapacity += B.SEWAGE_PLANT_CAP;
    built++;
  }
  w.infraBuiltMonth = built;

  // --- billing for what was actually served -------------------------------
  // Households pay for their consumed water and energy; the money is a
  // transfer to the treasury. Unpaid amounts become real debt, never revenue.
  const price = w.priceLevel;
  let billed = 0;
  let received = 0;
  const n = w.aliveHouseholdCount;
  const list = w.aliveHouseholds;
  for (let k = 0; k < n; k++) {
    const h = list[k];
    if (w.hAlive[h] === 0) continue;
    const members = w.hMembers[h] || 1;
    const water = members * B.WATER_PER_PERSON * w.waterServed;
    const energy = members * B.ENERGY_PER_PERSON * w.energyServed;
    const bill = (water * B.WATER_PRICE + energy * B.ENERGY_PRICE) * price * 30;
    billed += bill;
    const pay = Math.min(Math.max(0, w.hCash[h]), bill);
    w.hCash[h] -= pay;
    received += pay;
    w.hDebt[h] += bill - pay;
    // Gradual automatic recovery when the household has money.
    if (w.hDebt[h] > 0 && w.hCash[h] > 500) {
      const recover = Math.min(w.hDebt[h], w.hCash[h] * 0.1);
      w.hCash[h] -= recover;
      w.hDebt[h] -= recover;
      received += recover;
    }
  }
  w.treasury += received;
  w.infraBilledMonth = billed;
  w.infraReceivedMonth = received;
  void now;
}
