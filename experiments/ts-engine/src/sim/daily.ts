import type { World } from './world.ts';
import { MIN_PER_DAY } from './constants.ts';
import { settleEconomy, monthlyFirms, monthlyPeople, rebuildVacancies } from './economy.ts';
import { settleTraffic, rebuildRoutes } from './traffic.ts';
import { monthlyHousing, advanceConstruction } from './housing.ts';
import { monthlyMigration } from './demography.ts';
import { dailyInfrastructure, monthlyInfrastructure } from './infra.ts';

/**
 * End-of-day pipeline.
 *
 * Order matters and encodes causality:
 *  1. today's consumption becomes firms' revenue (money closes the loop);
 *  2. today's vehicle load becomes tomorrow's travel times (lagged feedback);
 *  3. once a month, firms settle, households pay rent, builders respond to
 *     vacancy, people age their skills and migrants evaluate the city.
 */
export function finishDay(w: World, dayStart: number): void {
  settleEconomy(w);
  settleTraffic(w);
  // Ordered construction works progress one day at a time.
  advanceConstruction(w);

  const now = dayStart + MIN_PER_DAY;
  // Water, energy and sewage are served (or not) every day: a deficit has
  // immediate consequences for firms and households.
  dailyInfrastructure(w, now);
  if ((w.day + 1) % 30 === 0) {
    monthly(w, now);
  }
  // No fictitious treasury balance: a shortfall becomes a registered loan.
  w.settleTreasury();
}

function monthly(w: World, now: number): void {
  w.rebuildLists();
  rebuildVacancies(w);
  w.propertyTaxMonth = 0;
  // Rent is charged before utility tariffs: a household's shelter obligation
  // has priority, and both unpaid amounts stay as real debts.
  monthlyHousing(w, now);
  monthlyInfrastructure(w, now);
  monthlyPeople(w);
  monthlyFirms(w, now);
  monthlyMigration(w, now);
  recountLabor(w);
  // Drivers learn: next month's routes reflect this month's congestion.
  rebuildRoutes(w);
}

export function recountLabor(w: World): void {
  let employed = 0;
  let unemployed = 0;
  const n = w.aliveSimCount;
  const list = w.aliveSims;
  for (let k = 0; k < n; k++) {
    const i = list[k];
    const age = (w.now() - w.sBirth[i]) / 525_600;
    if (w.sJob[i] >= 0) employed++;
    else if (age >= 18 && age < 65) unemployed++;
  }
  w.employed = employed;
  w.unemployedAdults = unemployed;
}
