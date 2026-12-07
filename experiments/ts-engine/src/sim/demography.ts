import type { World } from './world.ts';
import { B } from './balance.ts';
import { clamp, fastExpNeg } from '../core/math.ts';
import { MIN_PER_YEAR, SEV } from './constants.ts';
import { EV } from '../core/hist.ts';
import { findHomeFor, moveHouseholdTo, releaseHome } from './housing.ts';
import { hire, rebuildVacancies, searchJob } from './economy.ts';

/**
 * Demography: the life course of every individual.
 *
 * Deaths follow a Gompertz hazard modulated by the Sim's own health, so an
 * unhealthy 60-year-old can die before a healthy 85-year-old. Births depend on
 * age, partnership, income and crowding. Marriages and divorces move people
 * between households, which changes housing demand, commuting and the labour
 * supply. Nothing here is a fixed rate applied to a cohort: every event is
 * sampled for a named individual with a concrete situation.
 */

function hazardDaily(age: number, health: number): number {
  const gompertz = Math.exp(-10.2 + 0.095 * age);
  let hazard = (gompertz + 0.0004) * (1 + (100 - health) / 55) * B.MORTALITY_SCALE;
  if (age < 1) hazard += 0.02;
  return 1 - fastExpNeg(hazard / 365);
}

export function checkDeath(w: World, i: number, age: number, now: number): boolean {
  const p = hazardDaily(age, w.sHealth[i]);
  if (w.rng.float() >= p) return false;
  killSim(w, i, now, age);
  return true;
}

export function killSim(w: World, i: number, now: number, age: number): void {
  const partner = w.sPartner[i];
  if (partner >= 0 && w.alive[partner] === 1) {
    w.sPartner[partner] = -1;
    w.hist.add(now, EV.WIDOWED, w.sId[partner], w.sId[i], 0);
    if (w.sStudentUntil[partner] === 0) w.addSingle(partner);
  }
  w.sPartner[i] = -1;

  // Children who lose both parents are recorded; they stay in the household.
  const mother = w.sMother[i];
  const father = w.sFather[i];
  if (mother >= 0 && w.alive[mother] === 0) {
    if (father >= 0 && w.alive[father] === 0) {
      let c = w.hHead[w.sHousehold[i]];
      while (c >= 0) {
        if ((w.sMother[c] === mother || w.sFather[c] === father) && w.alive[c] === 1) {
          w.hist.add(now, EV.ORPHANED, w.sId[c], w.sId[i], 0);
        }
        c = w.sMemNext[c];
      }
    }
  }

  w.hist.add(now, EV.DEATH, w.sId[i], Math.round(age * 100), w.sHealth[i]);
  w.yearDeaths++;
  w.dayDeaths++;
  w.sDeath[i] = now;
  w.sAgeAtDeath[i] = age;

  w.detachWorker(i);
  w.removeSingle(i);

  const h = w.sHousehold[i];
  // Pocket money passes to the surviving household as inheritance; if the Sim
  // lived alone, the estate goes to the treasury through freeSim/freeHousehold.
  if (h >= 0 && w.sCash[i] !== 0) {
    w.hCash[h] += w.sCash[i];
    w.sCash[i] = 0;
  }
  w.unlinkMember(i);
  if (h >= 0 && w.hMembers[h] === 0) {
    releaseHome(w, h);
    w.freeHousehold(h);
  }
  w.freeSim(i);
}

// ---------------------------------------------------------------- births

export function birthRateFor(age: number): number {
  if (age < 18 || age >= 45) return 0;
  if (age < 20) return 0.040;
  if (age < 25) return 0.120;
  if (age < 30) return 0.160;
  if (age < 35) return 0.130;
  if (age < 40) return 0.060;
  return 0.016;
}

export function tryBirth(w: World, i: number, age: number, now: number): void {
  const base = birthRateFor(age);
  if (base <= 0) return;
  const h = w.sHousehold[i];
  const cash = h >= 0 ? w.hCash[h] : 0;
  // Money, crowding, education and personal fertility modulate the base rate.
  let mult = w.sFertility[i];
  mult *= cash < 0 ? 0.35 : cash < 200 ? 0.75 : 1;
  mult *= 1 - Math.min(0.45, Math.max(0, w.sEducation[i] - 8) * 0.03);
  if (h >= 0 && w.hHome[h] >= 0) {
    const occ = w.oOcc[w.hHome[h]];
    const cap = w.oCap[w.hHome[h]];
    // Overcrowding lowers fertility, but mildly: a family that shares a small
    // unit should still be able to have children. A harsher factor (0.5)
    // turned crowding into a demographic collapse in the 80-year runs.
    if (occ > cap) mult *= 0.8;
  }
  const p = (base * mult * w.cfg.fertilityScale) / 365;
  if (w.rng.float() >= p) return;
  const father = w.sPartner[i];
  addNewborn(w, i, father, now);
}

export function addNewborn(w: World, mother: number, father: number, now: number): void {
  const child = w.allocSim();
  const sex = w.rng.float() < 0.5 ? 0 : 1;
  w.setSex(child, sex);
  w.sBirth[child] = now;
  w.sMother[child] = mother;
  w.sFather[child] = father;
  w.sStudentUntil[child] = 18;
  w.sFertility[child] = 1;
  w.sTalent[child] = inheritTrait(w.sTalent[mother], father >= 0 ? w.sTalent[father] : 0.5, w);
  w.sAmbition[child] = inheritTrait(w.sAmbition[mother], father >= 0 ? w.sAmbition[father] : 0.5, w);
  w.sSociability[child] = inheritTrait(w.sSociability[mother], father >= 0 ? w.sSociability[father] : 0.5, w);
  w.sVitality[child] = inheritTrait(w.sVitality[mother], father >= 0 ? w.sVitality[father] : 0.5, w);
  w.sPrudence[child] = inheritTrait(w.sPrudence[mother], father >= 0 ? w.sPrudence[father] : 0.5, w);
  w.sMetabolism[child] = 0.85 + w.rng.float() * 0.3;
  w.sHealth[child] = 85 + w.rng.float() * 15;
  w.sHappiness[child] = 70;
  w.sFood[child] = 60 + w.rng.float() * 30;
  w.sEnergy[child] = 80 + w.rng.float() * 20;
  w.sHygiene[child] = 70;
  w.sSocial[child] = 70;
  w.sFun[child] = 70;
  w.sNeedUpd[child] = now;

  const h = w.sHousehold[mother];
  if (h >= 0) w.linkMember(child, h);
  w.scheduleSim(child, now + 1, SEV.DAY);

  w.hist.add(now, EV.BIRTH, w.sId[child], w.sId[mother], father >= 0 ? w.sId[father] : -1);
  w.sChildren[mother]++;
  if (father >= 0) w.sChildren[father]++;
  w.yearBirths++;
  w.dayBirths++;
}

function inheritTrait(a: number, b: number, w: World): number {
  return clamp((a + b) / 2 + w.rng.gauss() * 0.12, 0.02, 0.98);
}

// ------------------------------------------------------------- households

function hasRoom(w: World, h: number): boolean {
  const o = w.hHome[h];
  return o >= 0 && w.oOcc[o] + 1 <= w.oCap[o];
}

export function moveSimToHousehold(w: World, i: number, target: number, now: number): void {
  const old = w.sHousehold[i];
  if (old === target) return;
  w.unlinkMember(i);
  w.linkMember(i, target);
  if (old >= 0 && w.hMembers[old] === 0) {
    // The last member carries the household's savings with them instead of
    // leaving the money attached to a slot that is about to be reused.
    w.hCash[target] += w.hCash[old];
    w.hCash[old] = 0;
    releaseHome(w, old);
    w.freeHousehold(old);
  }
  void now;
}

/** Called on widowhood? no: widows keep their household. Used by marriage. */
function coupleHouseholds(w: World, i: number, j: number, now: number): void {
  const hi = w.sHousehold[i];
  const hj = w.sHousehold[j];
  if (!hasRoom(w, hi) && !hasRoom(w, hj)) {
    // Neither home has space: start a fresh household and move *both* partners
    // into it. Moving only one left the couple married but living apart.
    const h = w.createHousehold();
    const budget = Math.max(700, (w.hCash[hi] + w.hCash[hj]) * 0.1);
    moveSimToHousehold(w, i, h, now);
    moveSimToHousehold(w, j, h, now);
    const o = findHomeFor(w, h, budget, 2);
    if (o >= 0) moveHouseholdTo(w, h, o, now);
  } else if (!hasRoom(w, hj)) {
    moveSimToHousehold(w, j, hi, now);
  } else {
    moveSimToHousehold(w, i, hj, now);
  }
  w.sPartner[i] = j;
  w.sPartner[j] = i;
  w.removeSingle(i);
  w.removeSingle(j);
  w.sHappiness[i] = Math.min(100, w.sHappiness[i] + 8);
  w.sHappiness[j] = Math.min(100, w.sHappiness[j] + 8);
  w.hist.add(now, EV.MARRIAGE, w.sId[i], w.sId[j], w.sHousehold[i]);
  w.yearMarriages++;
  w.dayMarriages++;
}

export function tryMarriage(w: World, i: number, age: number, now: number): void {
  if (w.sPartner[i] >= 0 || age < 18 || age >= 70) return;
  // Annual partnership hazard falls with age: most people pair up in their
  // twenties, a few later. Sampling the hazard here (instead of every day)
  // keeps the marriage market from clearing in a single month.
  const annual = age < 25 ? 0.12 : age < 30 ? 0.1 : age < 40 ? 0.06 : age < 55 ? 0.025 : 0.01;
  if (w.rng.float() >= annual / 365) return;
  const female = w.sSex[i] === 1;
  const buckets = female ? w.singlesM : w.singlesF;
  const lo = Math.max(18, Math.floor(age) - 7);
  const hi = Math.min(69, Math.floor(age) + 7);
  for (let t = 0; t < 6; t++) {
    const a = lo + w.rng.int(hi - lo + 1);
    const list = buckets[a];
    if (list.length === 0) continue;
    const j = list[(w.rng.float() * list.length) | 0];
    if (j === i || w.alive[j] === 0 || w.sPartner[j] >= 0) continue;
    if (w.singleBucket[j] === 0) continue;
    const jAge = (now - w.sBirth[j]) / MIN_PER_YEAR;
    if (jAge < 18 || jAge > 69) continue;
    const attr =
      0.3 + w.sTalent[j] * 0.3 + w.sHealth[j] / 300 + w.sAmbition[j] * 0.2 - Math.abs(age - jAge) * 0.02;
    if (w.rng.float() > 0.18 + attr * 0.35) continue;
    coupleHouseholds(w, i, j, now);
    return;
  }
}

export function tryDivorce(w: World, i: number, age: number, now: number): void {
  const partner = w.sPartner[i];
  if (partner < 0 || w.alive[partner] === 0) return;
  const h = w.sHousehold[i];
  if (h < 0) return;
  const stress = Math.max(0, 50 - Math.min(w.sHappiness[i], w.sHappiness[partner])) / 50;
  const traitGap = Math.abs(w.sAmbition[i] - w.sAmbition[partner]) + Math.abs(w.sPrudence[i] - w.sPrudence[partner]);
  const cashStress = w.hCash[h] < 0 ? 0.5 : 0;
  const p = B.DIVORCE_BASE * (1 + stress * 2 + traitGap + cashStress);
  if (w.rng.float() >= p) return;

  // The man traditionally leaves and the children stay with the mother's home.
  const male = w.sSex[i] === 0 ? i : w.sSex[partner] === 0 ? partner : i;
  const keep = male === i ? partner : i;
  const leaver = male;
  const newH = w.createHousehold();
  const shared = Math.max(0, w.hCash[h] * 0.3);
  w.hCash[h] -= shared;
  w.hCash[newH] = shared;
  w.sPartner[i] = -1;
  w.sPartner[partner] = -1;
  moveSimToHousehold(w, leaver, newH, now);
  w.hist.add(now, EV.DIVORCE, w.sId[i], w.sId[partner], h);
  w.yearDivorces++;
  w.dayDivorces++;

  const o = findHomeFor(w, newH, Math.max(400, shared * 0.08), 1);
  if (o >= 0) moveHouseholdTo(w, newH, o, now);

  if (w.alive[keep] === 1) w.addSingle(keep);
  if (w.alive[leaver] === 1) w.addSingle(leaver);
  void age;
}

export function maybeLeaveHome(w: World, i: number, age: number, now: number): void {
  const h = w.sHousehold[i];
  if (h < 0) return;
  if (w.hHead[h] === i) return;
  const mother = w.sMother[i];
  const father = w.sFather[i];
  const withParent =
    (mother >= 0 && w.alive[mother] === 1 && w.sHousehold[mother] === h) ||
    (father >= 0 && w.alive[father] === 1 && w.sHousehold[father] === h);
  if (!withParent) return;
  if (w.sStudentUntil[i] > 0 && age < 22) return;
  if (w.sCash[i] < 300 && w.hCash[h] < 3000) return;
  const p = age < 22 ? 0.01 : 0.03;
  if (w.rng.float() > p) return;

  const nh = w.createHousehold();
  const share = Math.max(200, Math.min(w.hCash[h] * 0.12, w.sCash[i] * 0.5 + 800));
  w.hCash[h] -= share;
  w.hCash[nh] = share;
  moveSimToHousehold(w, i, nh, now);
  w.hist.add(now, EV.LEFT_HOME, w.sId[i], h, age);
  const budget = Math.max(400, share * 0.1);
  const o = findHomeFor(w, nh, budget, 1);
  if (o >= 0) moveHouseholdTo(w, nh, o, now);
}

/**
 * Number of migrants the city admits this month.
 *
 * A migrant household needs two real things at once: one empty home and one
 * open job. The flow is therefore limited by the smaller of the two stocks,
 * never by how many people the city "would like" to have.
 *
 * The pull fills a small share of the matching pairs and is capped at 0,05%
 * of the population per month. An earlier cap of 0,2% compounded: at 0,2% a
 * month for 68 years the city multiplies by five even with moderating births
 * and deaths (measured: 75k residents by year 68). A slow, self-limiting
 * valve keeps housing and jobs as the pull without turning it into compound
 * interest.
 *
 * Exported for the tests (same reason as `foodPriceFor` in economy.ts).
 */
export function migrationInflow(args: {
  unitsFree: number;
  jobsFree: number;
  population: number;
  unemployment: number;
}): number {
  const { unitsFree, jobsFree, population, unemployment } = args;
  if (population <= 0) return 0;
  // No empty home or no open job: nobody can be received, however attractive.
  const matching = Math.min(unitsFree, jobsFree);
  if (matching <= 0) return 0;
  // High local unemployment closes the valve: outsiders should not arrive
  // while residents cannot find work.
  if (unemployment >= 0.1) return 0;
  // Two percent of the matching stock per month, plus the first arrival that
  // makes any opening meaningful, capped by a slow share of the population.
  const share = Math.floor(matching * 0.02) + 1;
  const cap = Math.max(1, Math.floor(population * 0.0005));
  return Math.min(share, cap, matching);
}

/** Monthly migration: the city attracts people when it has room and work. */
export function monthlyMigration(w: World, now: number): void {
  const adults = w.employed + w.unemployedAdults;
  const unemployment = adults > 0 ? w.unemployedAdults / adults : 0;

  // Real open positions, firm by firm. The count is safe to use raw because
  // migrationInflow saturates it against the population - the old design fed
  // raw positions straight into the flow and the city compounded.
  let jobsFree = 0;
  for (let k = 0; k < w.aliveFirmCount; k++) {
    const f = w.aliveFirms[k];
    const open = w.fPositions[f] - w.fWorkers[f];
    if (open > 0) jobsFree += open;
  }

  // Empty homes: a unit with no household can receive one. The list is kept
  // so migrants are housed in the units we counted, not in a lucky sample.
  const vacant: number[] = [];
  for (let k = 0; k < w.aliveHomeCount; k++) {
    const o = w.aliveHomes[k];
    if (w.oHouseholds[o] === 0) vacant.push(o);
  }

  const inflow = migrationInflow({ unitsFree: vacant.length, jobsFree, population: w.population, unemployment });
  for (let n = 0; n < inflow; n++) {
    if (w.population >= w.cfg.simCapacity - 8) break;
    immigrate(w, now, vacant);
  }

  if (inflow === 0 && unemployment > 0.13 && w.rng.float() < 0.25) {
    // Emigration: an unemployed adult may give up on the city.
    for (let k = 0; k < 40; k++) {
      const i = w.aliveSims[(w.rng.float() * w.aliveSimCount) | 0];
      if (i === undefined) break;
      if (w.alive[i] === 0) continue;
      const age = (now - w.sBirth[i]) / MIN_PER_YEAR;
      if (age < 20 || age > 45 || w.sJob[i] >= 0) continue;
      if (w.sPartner[i] >= 0) continue;
      w.hist.add(now, EV.MIGRATE_OUT, w.sId[i], w.sDaysUnemployed[i], 0);
      w.yearMigrations++;
      const h = w.sHousehold[i];
      w.unlinkMember(i);
      if (h >= 0 && w.hMembers[h] === 0) {
        releaseHome(w, h);
        w.freeHousehold(h);
      }
      w.freeSim(i);
      break;
    }
  }
}

function immigrate(w: World, now: number, vacant: number[]): void {
  const h = w.createHousehold();
  const age = 20 + w.rng.float() * 22;
  const birth = now - Math.round(age * MIN_PER_YEAR);
  const i = w.allocSim();
  w.setSex(i, w.rng.float() < 0.5 ? 0 : 1);
  w.sBirth[i] = birth;
  w.sEducation[i] = 8 + w.rng.float() * 8;
  w.sSkill[i] = w.rng.float() * 0.5;
  w.sTalent[i] = 0.2 + w.rng.float() * 0.7;
  w.sAmbition[i] = 0.2 + w.rng.float() * 0.7;
  w.sSociability[i] = 0.2 + w.rng.float() * 0.7;
  w.sVitality[i] = 0.2 + w.rng.float() * 0.7;
  w.sPrudence[i] = 0.2 + w.rng.float() * 0.7;
  w.sMetabolism[i] = 0.85 + w.rng.float() * 0.3;
  w.sHealth[i] = 80 + w.rng.float() * 20;
  w.sHappiness[i] = 55;
  w.sFood[i] = 70;
  w.sEnergy[i] = 80;
  w.sHygiene[i] = 75;
  w.sSocial[i] = 60;
  w.sFun[i] = 60;
  w.sNeedUpd[i] = now;
  // Migrants bring savings from outside the city. The money is held once, by
  // the household; earlier both sCash and hCash received the full amount,
  // doubling the endowment and inflating the money supply on every arrival.
  // External capital cannot exceed the Global Reserve's balance.
  const savings = Math.min(1_200 + w.rng.float() * 2_400, Math.max(0, w.globalReserve));
  w.sCash[i] = 0;
  w.hCash[h] = savings;
  // They arrive with a couple of days of food, like any household.
  w.hPantry[h] = 3;
  w.receiveExternal(savings, 'migration');
  w.linkMember(i, h);
  w.scheduleSim(i, now + 1 + w.rng.int(60), SEV.DAY);

  // House the migrant in one of the empty units the inflow was counted on;
  // fall back to the normal search when none of them is affordable.
  // The budget comes from the savings they brought (sCash was already zeroed).
  const budget = Math.max(800, savings * 0.15);
  let o = -1;
  while (o < 0 && vacant.length > 0) {
    const candidate = vacant.pop()!;
    if (w.oAlive[candidate] === 1 && w.oHouseholds[candidate] === 0 && w.oRent[candidate] <= budget) {
      o = candidate;
    }
  }
  if (o < 0) o = findHomeFor(w, h, budget, 1);
  if (o >= 0) moveHouseholdTo(w, h, o, now);

  rebuildVacancies(w);
  if (w.vacancyCount > 0) searchJob(w, i, age, now);
  w.hist.add(now, EV.MIGRATE_IN, w.sId[i], h, age);
  w.yearMigrations++;
}
