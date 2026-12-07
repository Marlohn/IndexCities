import type { World } from './world.ts';
import { B } from './balance.ts';
import { clamp } from '../core/math.ts';
import { CAT, MIN_PER_DAY, MIN_PER_YEAR, SEV } from './constants.ts';
import { checkDeath, tryBirth, tryMarriage, tryDivorce, maybeLeaveHome } from './demography.ts';
import { ensurePension, searchJob } from './economy.ts';
import { takeTrip, MODE } from './traffic.ts';
import { eatFromPantry, chooseMode } from './routine.ts';
import { EV } from '../core/hist.ts';
import { hash32 } from '../core/rng.ts';

/**
 * Shift starts in minutes, by sector: retail, services, industry, public.
 * Staggering the shifts is what makes the rush hour emerge from real routines
 * instead of a scripted peak.
 */
const SHIFT_START = [9 * 60, 9 * 60, 7 * 60, 8 * 60];
/** Hours actually worked per day, lunch excluded. */
const WORK_MIN = 8 * 60;
/** Lunch break. */
const LUNCH_MIN = 60;

/**
 * One Sim, one day.
 *
 * The daily event is the atom of individual life: it materialises needs lazily,
 * advances the life course, decides a schedule (work/school/leisure/social),
 * routes the day's trips through the road network, moves money between the Sim,
 * the household, the employer and the treasury, and updates health/happiness.
 *
 * Everything is derived from this Sim's own state and the state of the world at
 * this minute, so the day is fully causal: a bad commute today is caused by the
 * traffic other Sims generated yesterday, and a hungry child next week is
 * caused by the money this household did not have today.
 */
export function planDay(w: World, i: number, now: number): void {
  // ---------------------------------------------------- 1. materialise needs
  const elapsed = now - w.sNeedUpd[i];
  if (elapsed > 0) {
    const h = elapsed / 60;
    const m = w.sMetabolism[i];
    w.sFood[i] = clamp(w.sFood[i] - B.FOOD_DECAY * h * m, 0, 100);
    w.sEnergy[i] = clamp(w.sEnergy[i] - B.ENERGY_DECAY * h * m, 0, 100);
    w.sHygiene[i] = clamp(w.sHygiene[i] - B.HYGIENE_DECAY * h * m, 0, 100);
    w.sSocial[i] = clamp(w.sSocial[i] - B.SOCIAL_DECAY * h * m, 0, 100);
    w.sFun[i] = clamp(w.sFun[i] - B.FUN_DECAY * h * m, 0, 100);
    w.sNeedUpd[i] = now;
  }

  const age = (now - w.sBirth[i]) / MIN_PER_YEAR;
  const day = (now / MIN_PER_DAY) | 0;
  const dow = day % 7;
  const weekend = dow >= 5;
  const idHash = hash32(w.sId[i]) / 4294967296;

  // ------------------------------------------------- 2. life-course milestones
  const su = w.sStudentUntil[i];
  if (su === 18 && age >= 18) {
    // Enter the partnership market on becoming an adult, regardless of
    // whether the Sim goes to university or starts working.
    if (w.sPartner[i] < 0) w.addSingle(i);
    const hh = w.sHousehold[i];
    const wealth = hh >= 0 ? w.hCash[hh] : 0;
    const canUni =
      w.sTalent[i] > 0.55 &&
      w.sEducation[i] >= 10 &&
      w.sAmbition[i] > 0.42 &&
      wealth > 1500;
    if (canUni) {
      w.sStudentUntil[i] = 22;
    } else {
      w.sStudentUntil[i] = 0;
      w.sEducation[i] = Math.max(w.sEducation[i], B.HIGH_SCHOOL_EDU);
      w.hist.add(now, EV.GRADUATE, w.sId[i], 12, w.sEducation[i]);
      w.yearGrad++;
    }
  } else if (su === 22 && age >= 22) {
    w.sStudentUntil[i] = 0;
    w.sEducation[i] = B.UNIVERSITY_EDU;
    w.hist.add(now, EV.GRADUATE, w.sId[i], 16, w.sEducation[i]);
    w.yearGrad++;
  } else if (su > 0) {
    const cap = su === 22 ? B.UNIVERSITY_EDU : B.HIGH_SCHOOL_EDU;
    const target = Math.min(cap, Math.max(w.sEducation[i], age));
    // Attendance matters: a student who cannot reach school most of the month
    // does not progress (SPEC: enrolment alone is not learning).
    const total = w.sSchoolDays[i] + w.sSchoolMissed[i];
    const attending = total === 0 || w.sSchoolDays[i] / total > 0.6;
    if (target > w.sEducation[i] && attending) w.sEducation[i] = target;
  }

  if (age >= 65) ensurePension(w, i, now);

  let cat: number;
  if (age < 6) cat = CAT.CHILD;
  else if (w.sStudentUntil[i] > 0) cat = CAT.STUDENT;
  else if (age >= 65) cat = CAT.RETIRED;
  else if (w.sJob[i] >= 0) cat = CAT.WORKER;
  else cat = CAT.UNEMPLOYED;
  w.sCat[i] = cat;

  // ------------------------------------------------------------- 3. mortality
  if (checkDeath(w, i, age, now)) return;

  // ------------------------------------------------------ 4. family formation
  const partner = w.sPartner[i];
  const female = w.sSex[i] === 1;
  if (partner < 0 && age >= 18 && age < 60) {
    tryMarriage(w, i, age, now);
  }
  if (partner >= 0 && age >= 20) {
    if (w.rng.float() < 0.25) tryDivorce(w, i, age, now);
  }
  if (female && partner >= 0 && age >= 18 && age < 45) {
    tryBirth(w, i, age, now);
  }

  // --------------------------------------------------------- 5. labour market
  if (cat === CAT.UNEMPLOYED && age >= 16 && age < 65) {
    w.sDaysUnemployed[i]++;
    if (w.rng.float() < 0.55) searchJob(w, i, age, now);
  } else {
    w.sDaysUnemployed[i] = 0;
  }
  if (cat === CAT.WORKER && !weekend && w.rng.float() < 0.002) searchJob(w, i, age, now);
  if (age >= 18 && age < 32 && w.rng.float() < 0.05) maybeLeaveHome(w, i, age, now);

  // ------------------------------------------------------------- 6. the day
  const hh = w.sHousehold[i];
  const home = w.sHome[i];
  const origin = home >= 0 ? w.oDistrict[home] : ((idHash * w.nodeCount) | 0);
  // A day starts where the person lives.
  w.sPos[i] = origin;
  w.sStressDest[i] = -1;
  w.sDepartTries[i] = 0;
  w.sReturnTries[i] = 0;
  w.sTripDest[i] = -1;
  w.sTripDepart[i] = -1;
  w.sTripArrive[i] = -1;
  w.sTripBack[i] = -1;

  const firm = w.sJob[i];
  const workDist = firm >= 0 ? w.fDistrict[firm] : origin;
  const sector = firm >= 0 ? w.fSector[firm] : -1;

  let working = false;
  let school = false;
  let commute = 0;
  let trips = 0;
  // Set when the street network has no open path to the workplace/school: the
  // activity does not happen and the Sim loses the day's pay.
  let missedWork = false;
  // First event of the day's chain (departure) and the shift window.
  let departMinute = -1;

  if (cat === CAT.WORKER && (!weekend || (sector === 0 && dow === 5 && idHash < 0.5))) {
    working = true;
  }
  // Stress load (--stress): every adult 18-64 travels twice a day, employed or
  // not, so a high unemployment rate cannot make the measurement cheaper.
  const stressTrip = w.cfg.stress && age >= 18 && age < 65 && cat !== CAT.RETIRED;
  if (!working && stressTrip) {
    working = true;
    if (firm < 0) w.sStressDest[i] = (idHash * w.nodeCount) | 0;
  }
  if (cat === CAT.STUDENT && !weekend) school = true;

  let wake: number;
  let sleepStart: number;
  // When the evening errand/home events happen (overridden by the school end).
  let eveningHome = now + 11 * 60;
  let eveningShop = now + 10 * 60;
  const personal = hash32(w.sId[i] * 7919 + 13) / 4294967296;

  if (working) {
    // Real shift: a start time by sector and the end of the shift. The
    // commute is planned from yesterday's travel times, so a worker wakes up
    // early enough to arrive on time. Only the departure is decided here:
    // the trip, the shift, the pay and the return are separate events.
    const shiftStart = SHIFT_START[sector < 0 ? 1 : sector] + ((personal * 30) | 0);
    const workEnd = shiftStart + 4 * 60 + LUNCH_MIN + 4 * 60;
    const est = w.travelMinutes(origin, workDist, shiftStart - 10);
    if (est < 0) {
      // No open route at planning time: the day is spent at home.
      working = false;
      missedWork = true;
      w.missedWorkToday++;
      wake = 7 * 60 + ((personal * 60) | 0);
      sleepStart = 22 * 60 + ((personal * 90) | 0);
    } else {
      wake = Math.max(300, shiftStart - est - 50);
      departMinute = Math.max(300, shiftStart - est);
      // Absolute minutes: the event clock is absolute, never a minute of day.
      w.sShiftStart[i] = day * MIN_PER_DAY + shiftStart;
      w.sShiftEnd[i] = day * MIN_PER_DAY + workEnd;
      sleepStart = Math.min(23 * 60 + 30, workEnd + 3 * 60 + ((personal * 90) | 0));
    }
  } else if (school) {
    const schoolStart = 7 * 60 + 30 + ((personal * 20) | 0);
    const schoolEnd = schoolStart + 4 * 60 + 30;
    const dest = workDist === origin ? ((origin + 7) % w.nodeCount) : workDist;
    const est = w.travelMinutes(origin, dest, schoolStart - 10);
    if (est < 0) {
      school = false;
      w.sSchoolMissed[i]++;
      wake = 7 * 60 + 30 + ((personal * 60) | 0);
      sleepStart = 20 * 60 + 30 + ((personal * 60) | 0);
    } else {
      wake = Math.max(300, schoolStart - est - 40);
      const mode = chooseMode(w, i, hh, age, est);
      commute = takeTrip(w, origin, dest, Math.max(300, schoolStart - est), mode);
      if (commute >= 0) {
        // Only the outbound leg runs now; the return happens at school end,
        // through the evening chain (HOME takes it with the same mode).
        trips += 1;
        w.sPos[i] = dest;
        w.sTripMode[i] = mode;
        w.sSchoolDays[i]++;
        w.sTripDest[i] = dest;
        w.sTripDepart[i] = day * MIN_PER_DAY + Math.max(300, schoolStart - est);
        w.sTripArrive[i] = w.sTripDepart[i] + Math.ceil(commute);
        w.sTripBack[i] = day * MIN_PER_DAY + schoolEnd;
        // Absolute minutes: the event clock is absolute (a raw minute of day
        // would fire in the past and stamp entities with a relative time).
        eveningHome = day * MIN_PER_DAY + schoolEnd;
        eveningShop = day * MIN_PER_DAY + schoolEnd - 60;
      }
      sleepStart = 21 * 60 + 30 + ((personal * 60) | 0);
    }
  } else if (cat === CAT.RETIRED) {
    wake = 7 * 60 + ((personal * 60) | 0);
    sleepStart = 22 * 60 + ((personal * 90) | 0);
  } else if (cat === CAT.CHILD) {
    wake = 7 * 60 + 30 + ((personal * 60) | 0);
    sleepStart = 20 * 60 + 30 + ((personal * 60) | 0);
  } else {
    wake = 8 * 60 + ((personal * 90) | 0);
    sleepStart = 23 * 60 + ((personal * 60) | 0);
  }

  let sleepH = (MIN_PER_DAY - sleepStart + wake) / 60;
  if (sleepH < 5.5) sleepH = 5.5;
  if (sleepH > 10.5) sleepH = 10.5;
  const awake = 24 - sleepH;
  const m = w.sMetabolism[i];

  let food = w.sFood[i];
  let energy = w.sEnergy[i];
  let hyg = w.sHygiene[i];
  let social = w.sSocial[i];
  let fun = w.sFun[i];

  // Sleep and baseline awake decay.
  energy += B.SLEEP_ENERGY_PER_H * sleepH - B.SLEEP_DECAY_ENERGY * sleepH;
  food -= B.SLEEP_FOOD * sleepH * m;
  hyg -= B.SLEEP_HYGIENE * sleepH * m;
  social -= B.SLEEP_SOCIAL * sleepH * m;
  fun -= B.SLEEP_FUN * sleepH * m;
  food -= B.FOOD_DECAY * awake * m;
  energy -= B.ENERGY_DECAY * awake * m;
  hyg -= B.HYGIENE_DECAY * awake * m;
  social -= B.SOCIAL_DECAY * awake * m;
  fun -= B.FUN_DECAY * awake * m;

  // ------------------------------------------------ 7. consumption and income
  let hCash = hh >= 0 ? w.hCash[hh] : w.sCash[i];
  const price = w.priceLevel;
  const canAfford = hCash > 0;

  let meals = 3;
  if (age < 6) meals = 2;
  // Meals come from the household pantry, filled only by real shopping trips.
  // Eating does not cost money here: the purchase happened at the shop.
  if (meals >= 1) food += eatFromPantry(w, i, B.MEAL_BREAKFAST);
  if (meals >= 2 && !working) food += eatFromPantry(w, i, B.MEAL_LUNCH);

  // Shower / hygiene (diminishing: you cannot get cleaner than clean).
  hyg += (100 - hyg) * 0.8;

  // Family life: shared meals and company.
  if (hh >= 0 && w.hMembers[hh] > 1) {
    social += B.FAMILY_SOCIAL;
    fun += 2;
  }

  // Leisure hours depend on the day's obligations.
  let leisureH: number;
  if (working) leisureH = weekend ? 7 : 3;
  else if (school) leisureH = 4;
  else if (cat === CAT.CHILD) leisureH = 5;
  else if (cat === CAT.RETIRED) leisureH = 6;
  else leisureH = 5;
  fun += B.LEISURE_FUN_PER_H * leisureH;
  social += B.LEISURE_SOCIAL_PER_H * leisureH;

  // Reactive behaviour: a Sim with unmet needs changes the day.
  const wantOut = (social < 45 || fun < 40) && !(cat === CAT.CHILD && age < 10);
  if (wantOut && (weekend || w.rng.float() < 0.5)) {
    const dest = (w.rng.float() * w.nodeCount) | 0;
    const depart = Math.max(360, wake + 6 * 60);
    const mode = chooseMode(w, i, hh, age, -1);
    // A trip only happens if the streets connect the two places.
    if (w.travelMinutes(origin, dest, depart) >= 0) {
      takeTrip(w, origin, dest, depart, mode);
      takeTrip(w, dest, origin, depart + 150, mode);
      trips += 2;
      fun += B.OUTING_FUN;
      social += B.OUTING_SOCIAL;
      const spend = B.PRICE_LEISURE_HOUR * price * 2.5;
      if (w.sCash[i] > spend) {
        w.sCash[i] -= spend;
        w.sectorSpend[1] += spend;
      } else if (hCash > spend) {
        hCash -= spend;
        w.sectorSpend[1] += spend;
      }
    }
  }

  // Weekly shopping trip (also drives retail demand beyond food).
  if (dow === 5 && hCash > 60 && w.rng.float() < 0.6) {
    const dest = (w.rng.float() * w.nodeCount) | 0;
    const mode = chooseMode(w, i, hh, age, -1);
    if (w.travelMinutes(origin, dest, 10 * 60) >= 0) {
      takeTrip(w, origin, dest, 10 * 60, mode);
      takeTrip(w, dest, origin, 11 * 60 + 30, mode);
      trips += 2;
    const spend = 25 * price * (0.6 + w.sPrudence[i]);
    // What the household pays must equal what the firms receive. The old
    // version credited a full `spend` but only debited 0.65 of it, quietly
    // creating money on every Saturday.
    const fromHousehold = Math.min(hCash, spend * 0.7);
    const fromSim = Math.min(w.sCash[i], spend - fromHousehold);
    const paid = fromHousehold + fromSim;
    hCash -= fromHousehold;
    w.sCash[i] -= fromSim;
    w.sectorSpend[0] += paid * 0.5;
    w.sectorSpend[1] += paid * 0.5;
    fun += 5;
    }
  }

  // Physical activity.
  if (age < 70 && w.sVitality[i] > 0.35 && w.rng.float() < 0.35) {
    energy -= B.EXERCISE_ENERGY;
    fun += B.EXERCISE_FUN;
  }

  // Children demand care from their parents.
  if (hh >= 0 && w.hMembers[hh] > 2 && (cat === CAT.WORKER || cat === CAT.UNEMPLOYED)) {
    energy -= 3;
    social += 4;
  }

  // Income that does not depend on the day's work. Wages are paid by the
  // SHIFT_END event, after the Sim has actually worked.
  let netIncome = 0;
  if (cat === CAT.RETIRED) {
    const gross = w.sPension[i] / 365;
    w.treasury -= gross;
    hCash += gross;
    netIncome = gross;
  } else if (cat === CAT.STUDENT && age >= 18) {
    // Higher-education grant: a student living away from their parents has no
    // salary, pension or unemployment benefit. In testing, student couples ran
    // a permanent deficit and were evicted every few months.
    const grant = B.STUDENT_GRANT / 365;
    w.treasury -= grant;
    hCash += grant;
    netIncome = grant;
  } else if (cat === CAT.UNEMPLOYED && hCash < 120) {
    const benefit = 18;
    w.treasury -= benefit;
    hCash += benefit;
    netIncome = benefit;
  }

  // Everyday consumption beyond food: clothing, services, durable goods.
  // This is the main channel through which wages return to firms as revenue;
  // without it the wage bill would exceed what households spend and the city
  // would spiral into a demand collapse.
  if (netIncome > 0 && hCash > 0) {
    const discretionary = Math.min(hCash * 0.2, netIncome * B.CONSUMPTION_PROPENSITY);
    hCash -= discretionary;
    w.sectorSpend[0] += discretionary * 0.35;
    w.sectorSpend[1] += discretionary * 0.45;
    w.sectorSpend[2] += discretionary * 0.2;
  }

  // Expenses paid by the household. Fares for the day's leisure trips are a
  // transfer, not a leak: half pays the transport service and half funds the
  // public transit authority. The work commute pays its own fare in DEPART.
  const fares = trips * B.FARE * price;
  hCash -= fares;
  w.sectorSpend[1] += fares * 0.5;
  w.treasury += fares * 0.5;

  // Wealth recycling: rich households consume part of their savings, which
  // prevents money from piling up forever and keeps demand alive.
  if (hCash > B.LUXURY_THRESHOLD) {
    const lux = (hCash - B.LUXURY_THRESHOLD) * B.LUXURY_RATE;
    hCash -= lux;
    w.sectorSpend[1] += lux;
  }

  if (hh >= 0) {
    w.hCash[hh] = hCash;
  }

  // --------------------------------------------------- 8. health & happiness
  const needAvg = (food + energy + hyg + social + fun) / 5;
  let healthTarget = 88 - Math.max(0, age - 45) * 1.1;
  healthTarget -= (100 - needAvg) * B.HUNGER_HEALTH_PENALTY;
  if (food < 20) healthTarget -= 15;
  // Lack of clean water and power is a health hazard, not a cosmetic number.
  if (w.serviceFactor < 0.95) healthTarget -= (1 - w.serviceFactor) * 12;
  healthTarget = clamp(healthTarget, 5, 100);
  w.sHealth[i] = clamp(w.sHealth[i] + (healthTarget - w.sHealth[i]) * B.HEALTH_RECOVERY, 0, 100);

  let hapTarget =
    30 +
    needAvg * 0.4 +
    (partner >= 0 ? 8 : 0) +
    (cat === CAT.WORKER ? 6 : cat === CAT.RETIRED ? 4 : -4) +
    (w.sHealth[i] - 50) * 0.2;
  if (hCash < 0) hapTarget -= 15;
  if (food < 25) hapTarget -= 10;
  if (missedWork) hapTarget -= 8;
  // Blackouts and water shortages are felt personally.
  if (w.serviceFactor < 0.8) hapTarget -= (0.8 - w.serviceFactor) * 30;
  hapTarget = clamp(hapTarget, 0, 100);
  w.sHappiness[i] = clamp(w.sHappiness[i] + (hapTarget - w.sHappiness[i]) * B.HAPPINESS_RECOVERY, 0, 100);

  // ------------------------------------------------------------- 9. store state
  w.sFood[i] = clamp(food, 0, 100);
  w.sEnergy[i] = clamp(energy, 0, 100);
  w.sHygiene[i] = clamp(hyg, 0, 100);
  w.sSocial[i] = clamp(social, 0, 100);
  w.sFun[i] = clamp(fun, 0, 100);
  w.sNeedUpd[i] = now + MIN_PER_DAY;

  // ------------------------------------------------------- 10. next event
  // The chain always terminates by scheduling tomorrow: one Sim has one
  // pending event. Workers start with the departure; everyone else with the
  // evening errand (or directly the next daily event).
  w.sNextWake[i] = now + MIN_PER_DAY;
  if (working) {
    // Absolute time: `departMinute` is a minute of the day, while the heap
    // runs on absolute minutes. Scheduling it raw made the departure fire in
    // the past (immediately), so the whole work chain ran out of order.
    w.scheduleSim(i, day * MIN_PER_DAY + departMinute, SEV.DEPART);
  } else {
    const h = w.sHousehold[i];
    const pantryLow = h >= 0 && w.hPantry[h] < w.hMembers[h] * 2;
    if (pantryLow && w.shopListCount > 0 && !w.cfg.noShop) w.scheduleSim(i, eveningShop, SEV.SHOP);
    else w.scheduleSim(i, eveningHome, SEV.HOME);
  }
}
