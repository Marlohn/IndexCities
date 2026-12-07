import type { World } from './world.ts';
import { HOME, SECTOR, MIN_PER_YEAR, MIN_PER_DAY, SEV } from './constants.ts';
import { buildHome, findHomeFor, assignHome, releaseHome, refreshHouseholdCars } from './housing.ts';
import { hire } from './economy.ts';
import { recountLabor } from './daily.ts';
import { clamp } from '../core/math.ts';
import { B } from './balance.ts';

/**
 * City genesis.
 *
 * Creates a physically consistent starting city: a housing stock with more
 * capacity than households, a firm stock with slightly more positions than
 * workers, and a population with a believable age pyramid, families, jobs and
 * savings. From there the simulation evolves without any further scripted input.
 */
export function genesis(w: World): void {
  // A one-percent buffer above the requested population keeps the daily count
  // above the configured floor even if the first days have more deaths than
  // births. The benchmark reports the requested 10k, not a razor-thin start.
  const target = w.cfg.pop + Math.max(50, Math.round(w.cfg.pop * 0.01));
  const G = w.cfg.grid;

  // ------------------------------------------------------------- housing stock
  const desiredHomes = Math.ceil((target / 2.3) * 1.16);
  for (let k = 0; k < desiredHomes; k++) {
    const district = (w.rng.float() * w.nodeCount) | 0;
    const dx = (district % G) - (G - 1) / 2;
    const dy = ((district / G) | 0) - (G - 1) / 2;
    const center = 1 - Math.min(1, Math.sqrt(dx * dx + dy * dy) / (G * 0.7));
    const r = w.rng.float();
    let kind: number;
    if (center > 0.55 && r < 0.55) kind = HOME.APARTMENT;
    else if (center < 0.2 && r < 0.22) kind = HOME.SHACK;
    else kind = HOME.HOUSE;
    buildHome(w, kind, district);
  }
  w.rebuildLists();

  // ------------------------------------------------------------------ people
  const adults: number[] = [];
  let created = 0;
  let guard = 0;
  while (created < target && guard++ < target * 3) {
    const r = w.rng.float();
    let nAdults: number;
    let nKids: number;
    let elderly = false;
    if (r < 0.45) {
      nAdults = 2;
      // 0 kids is the most common outcome; a few families have two.
      nKids = w.rng.int(3);
    } else if (r < 0.53) {
      nAdults = 2;
      nKids = 0;
      elderly = true;
    } else if (r < 0.87) {
      nAdults = 1;
      nKids = 0;
    } else {
      nAdults = 1;
      nKids = 1 + w.rng.int(2);
    }

    const h = w.createHousehold();
    const members: number[] = [];

    let headAge: number;
    if (elderly) headAge = 64 + w.rng.float() * 20;
    else if (nAdults === 2) headAge = 24 + w.rng.float() * 30;
    else if (nKids > 0) headAge = 24 + w.rng.float() * 22;
    else headAge = 21 + w.rng.float() * 38;

    const head = makeAdult(w, headAge, 0, h);
    members.push(head);
    w.hHead[h] = head;
    if (headAge >= 18 && headAge < 65) adults.push(head);

    if (nAdults === 2) {
      const partnerAge = clamp(headAge + w.rng.tri(6), 19, 88);
      const partner = makeAdult(w, partnerAge, head, h);
      w.sPartner[head] = partner;
      w.sPartner[partner] = head;
      members.push(partner);
      if (partnerAge >= 18 && partnerAge < 65) adults.push(partner);
    }

    for (let c = 0; c < nKids; c++) {
      const kidAge = Math.min(17, Math.max(0, headAge - 21 - c * 2 - w.rng.float() * 3));
      const kid = makeChild(w, kidAge, head, w.sPartner[head], h);
      members.push(kid);
    }

    const wealth = 400 + w.rng.float() * 6_000 + (nAdults === 2 ? 2_000 : 0);
    w.hCash[h] = wealth;
    // A day of meals at home: the first day must not start with a famine
    // before anyone has had a chance to shop.
    w.hPantry[h] = members.length * 3;
    for (const m of members) w.sCash[m] = w.rng.float() * Math.min(2_000, wealth * 0.2);

    // Use the same affordability rule as the monthly housing market. A lower
    // genesis budget left thousands of families technically homeless next to
    // vacant units, a numerical artefact rather than a housing crisis.
    const budget = Math.max(800, wealth * 0.12 + 200);
    const home = findHomeFor(w, h, budget, members.length);
    if (home >= 0) {
      assignHome(w, h, home);
    } else {
      // The city starts with a physical stock; a family should not begin on
      // the street while suitable units stand empty merely because the
      // sampled affordable match failed. The monthly market can still evict
      // a household that cannot pay, but the initial state must be coherent.
      for (let o = 0; o < w.oHigh; o++) {
        if (w.oAlive[o] === 0 || w.oHouseholds[o] !== 0) continue;
        if (w.oOcc[o] + members.length > w.oCap[o]) continue;
        assignHome(w, h, o);
        break;
      }
    }

    refreshHouseholdCars(w, h, 0);
    created += members.length;
  }

  w.rebuildLists();

  // ---------------------------------------------------------------- firm stock
  // Sector mix mirrors demand: food and goods flow mostly through retail,
  // services absorb discretionary spending, industry also exports. Mismatched
  // initial employment causes a wave of layoffs in year one.
  const desiredFirms = Math.max(1, Math.ceil(adults.length / 10));
  const totalPositions = Math.ceil(adults.length * 1.12);
  for (let k = 0; k < desiredFirms; k++) {
    const r = w.rng.float();
    const sector =
      r < 0.45 ? SECTOR.RETAIL : r < 0.72 ? SECTOR.SERVICES : r < 0.9 ? SECTOR.INDUSTRY : SECTOR.PUBLIC;
    const district = (w.rng.float() * w.nodeCount) | 0;
    const positions = Math.max(2, Math.round(totalPositions / desiredFirms) + w.rng.int(3) - 1);
    const capital = sector === SECTOR.PUBLIC ? 0 : 30_000 + w.rng.float() * 90_000;
    const f = w.allocFirm(sector, district, positions, capital, 0);
    w.fQuality[f] = 0.3 + w.rng.float() * 0.5;
  }
  w.treasury = 2_000_000;
  // Initial infrastructure sized for the genesis city: one water plant, a wind
  // farm, one sewage plant. Capacity is finite from day one.
  w.waterCapacity = B.WATER_PLANT_CAP;
  w.energyCapacity = 8 * B.WIND_TURBINE_CAP;
  w.sewageCapacity = B.SEWAGE_PLANT_CAP;
  // Three days of meals in the warehouse: enough to start without a first-day
  // famine while production ramps up.
  w.foodStock = target * 3;
  // Two weeks of car trips in the fuel tanks.
  w.fuelStock = target * 12;
  w.rebuildLists();

  // ---------------------------------------------------------- initial jobs
  let cursor = 0;
  for (const sim of adults) {
    if (w.sJob[sim] >= 0) continue;
    for (let t = 0; t < w.aliveFirmCount; t++) {
      const f = w.aliveFirms[(cursor + t) % w.aliveFirmCount];
      if (f < 0) continue;
      if (w.fWorkers[f] >= w.fPositions[f]) continue;
      hire(w, sim, f, 0);
      cursor = (cursor + t + 1) % w.aliveFirmCount;
      break;
    }
  }

  // Pair some singles so the city begins with families, not atomised adults.
  pairInitialSingles(w);

  w.rebuildLists();
  recountLabor(w);

  // Genesis is the initial state, not history: clear the chronicle and the
  // year counters so year 1 measures the simulation, not the setup.
  w.hist.n = 0;
  w.yearHires = 0;
  w.yearFires = 0;
  w.yearBirths = 0;
  w.yearDeaths = 0;
  w.yearMarriages = 0;
  w.yearDivorces = 0;
  w.yearMoves = 0;
  w.yearFounded = 0;
  w.yearBankrupt = 0;
  w.yearGrad = 0;
  w.yearMigrations = 0;
}

function makeAdult(w: World, age: number, partner: number, h: number): number {
  const i = w.allocSim();
  w.setSex(i, w.rng.float() < 0.5 ? 0 : 1);
  w.sBirth[i] = -Math.round(age * MIN_PER_YEAR);
  w.sHousehold[i] = -1;
  w.sPartner[i] = partner;
  w.sStudentUntil[i] = 0;
  w.sEducation[i] = pickEducation(w, age);
  w.sTalent[i] = w.rng.float();
  w.sSkill[i] = w.rng.float() * 0.55;
  w.sAmbition[i] = w.rng.float();
  w.sSociability[i] = w.rng.float();
  w.sVitality[i] = w.rng.float();
  w.sPrudence[i] = w.rng.float();
  w.sMetabolism[i] = 0.85 + w.rng.float() * 0.3;
  w.sFertility[i] = 0.75 + w.rng.float() * 0.5;
  if (age >= 65) {
    // Genesis elders are already retired when the chronicle starts. They had
    // no pension at all: 96% of residents aged 65+ began with zero income.
    w.sPension[i] = B.MIN_PENSION + Math.max(0, w.sEducation[i] - 8) * 250;
    w.sLastSalary[i] = w.sPension[i] / B.PENSION_RATE;
  }
  w.sHealth[i] = clamp(100 - Math.max(0, age - 45) * 0.75, 25, 100);
  w.sHappiness[i] = 55 + w.rng.float() * 20;
  w.sFood[i] = 75 + w.rng.float() * 20;
  w.sEnergy[i] = 75 + w.rng.float() * 20;
  w.sHygiene[i] = 80 + w.rng.float() * 15;
  w.sSocial[i] = 60 + w.rng.float() * 30;
  w.sFun[i] = 60 + w.rng.float() * 30;
  w.sNeedUpd[i] = 0;
  w.linkMember(i, h);
  w.scheduleSim(i, w.rng.int(MIN_PER_DAY), SEV.DAY);
  if (age >= 18 && age < 60 && partner < 0) w.addSingle(i);
  return i;
}

function makeChild(w: World, age: number, mother: number, father: number, h: number): number {
  const i = w.allocSim();
  w.setSex(i, w.rng.float() < 0.5 ? 0 : 1);
  w.sBirth[i] = -Math.round(age * MIN_PER_YEAR);
  w.sMother[i] = mother;
  w.sFather[i] = father;
  w.sStudentUntil[i] = 18;
  w.sEducation[i] = Math.min(12, age);
  w.sTalent[i] = clamp(
    (w.sTalent[mother] + (father >= 0 ? w.sTalent[father] : 0.5)) / 2 + w.rng.gauss() * 0.1,
    0.02,
    0.98,
  );
  w.sAmbition[i] = w.rng.float();
  w.sSociability[i] = w.rng.float();
  w.sVitality[i] = w.rng.float();
  w.sPrudence[i] = w.rng.float();
  w.sMetabolism[i] = 0.85 + w.rng.float() * 0.3;
  w.sHealth[i] = 95 - Math.max(0, age - 8) * 0.3;
  w.sHappiness[i] = 65 + w.rng.float() * 20;
  w.sFood[i] = 70 + w.rng.float() * 25;
  w.sEnergy[i] = 80 + w.rng.float() * 20;
  w.sHygiene[i] = 70 + w.rng.float() * 25;
  w.sSocial[i] = 65 + w.rng.float() * 25;
  w.sFun[i] = 65 + w.rng.float() * 25;
  w.sNeedUpd[i] = 0;
  w.linkMember(i, h);
  w.scheduleSim(i, w.rng.int(MIN_PER_DAY), SEV.DAY);
  return i;
}

function pickEducation(w: World, age: number): number {
  const r = w.rng.float();
  if (age < 25) return r < 0.15 ? 16 : r < 0.7 ? 12 : 8;
  if (r < 0.24) return 16;
  if (r < 0.7) return 12;
  return 8;
}

/** Pairs a fraction of initial singles so the city starts with families. */
function pairInitialSingles(w: World): void {
  w.rebuildLists();
  const n = w.aliveSimCount;
  const list = w.aliveSims;
  for (let k = 0; k < n; k++) {
    const i = list[k];
    if (w.alive[i] === 0 || w.sPartner[i] >= 0) continue;
    const age = (w.now() - w.sBirth[i]) / MIN_PER_YEAR;
    if (age < 20 || age > 50) continue;
    if (w.rng.float() > 0.4) continue;
    const female = w.sSex[i] === 1;
    const buckets = female ? w.singlesM : w.singlesF;
    const a = Math.max(18, Math.round(age));
    for (let d = 0; d <= 6; d++) {
      const bucket = buckets[a + d] ?? buckets[a - d];
      if (!bucket || bucket.length === 0) continue;
      const j = bucket[(w.rng.float() * bucket.length) | 0];
      if (j === i || w.alive[j] === 0 || w.sPartner[j] >= 0) continue;
      const jAge = (w.now() - w.sBirth[j]) / MIN_PER_YEAR;
      if (jAge < 18 || jAge > 60) continue;
      w.sPartner[i] = j;
      w.sPartner[j] = i;
      w.removeSingle(i);
      w.removeSingle(j);
      const hi = w.sHousehold[i];
      const hj = w.sHousehold[j];
      if (hi !== hj) {
        w.unlinkMember(j);
        w.linkMember(j, hi);
        if (w.hMembers[hj] === 0) {
          w.hCash[hi] += w.hCash[hj];
          w.hCash[hj] = 0;
          releaseHome(w, hj);
          w.freeHousehold(hj);
        }
      }
      break;
    }
  }
}
